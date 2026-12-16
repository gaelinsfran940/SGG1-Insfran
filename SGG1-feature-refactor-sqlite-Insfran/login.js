// login.js - Cuentas Claras: acceso, registro, recuperación de contraseña, tema y sesión.
// Los movimientos viven en SQLite (db.js / Dashboard.js); aquí solo se gestiona la identidad
// y se vincula la cuenta activa con su fila en la tabla "usuarios".

const CLAVE_CUENTAS = "cuentasSGG";
const CLAVE_SESION = "usuarioActivo";
const CLAVE_TEMA = "tema";
const MAX_INTENTOS = 3;
const SEGUNDOS_BLOQUEO = 30;
const EDAD_MINIMA = 14;

// Cuentas de prueba
if (!localStorage.getItem(CLAVE_CUENTAS)) {
  const cuentasIniciales = {
    usuario1: { password: "Clave*123", email: "usuario1@empresa.com", nombre: "Juan", apellido: "Perez" },
    admin: { password: "Admin*2026", email: "admin@corporativo.org", nombre: "Carlos", apellido: "SGG" }
  };
  localStorage.setItem(CLAVE_CUENTAS, JSON.stringify(cuentasIniciales));
}

function leerCuentas() {
  try {
    return JSON.parse(localStorage.getItem(CLAVE_CUENTAS)) || {};
  } catch (error) {
    return {};
  }
}

function guardarCuentas(cuentas) {
  localStorage.setItem(CLAVE_CUENTAS, JSON.stringify(cuentas));
}

// ---- Reglas de validación (reutilizadas por registro y recuperación) ----
const REGLAS_PASSWORD = [
  { sufijo: "Len", texto: "Mínimo 8 caracteres", cumple: (p) => p.length >= 8 },
  { sufijo: "May", texto: "Al menos 1 Mayúscula", cumple: (p) => /[A-ZÁÉÍÓÚÑ]/.test(p) },
  { sufijo: "Min", texto: "Al menos 1 Minúscula", cumple: (p) => /[a-záéíóúñ]/.test(p) },
  { sufijo: "Num", texto: "Al menos 1 Número", cumple: (p) => /\d/.test(p) },
  { sufijo: "Esp", texto: "Al menos 1 Carácter especial (!@#$%)", cumple: (p) => /[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ\s]/.test(p) }
];

const REGEX_NOMBRE = /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+(?:[ '-][A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)*$/;
const REGEX_EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)*\.[A-Za-z]{2,}$/;

function calcularEdad(fechaIso) {
  const nacimiento = new Date(fechaIso + "T00:00:00");
  if (Number.isNaN(nacimiento.getTime())) return -1;
  const hoy = new Date();
  let edad = hoy.getFullYear() - nacimiento.getFullYear();
  const aunNoCumplio =
    hoy.getMonth() < nacimiento.getMonth() ||
    (hoy.getMonth() === nacimiento.getMonth() && hoy.getDate() < nacimiento.getDate());
  if (aunNoCumplio) edad--;
  return edad;
}

document.addEventListener("DOMContentLoaded", () => {
  // ---- Componentes del DOM ----
  const themeToggle = document.getElementById("themeToggle");
  const mensajeDiv = document.getElementById("mensajeResultado");
  const togglePasswordButtons = document.querySelectorAll(".toggle-password-btn");

  const loginSection = document.getElementById("loginSection");
  const registerSection = document.getElementById("registerSection");
  const recoverSection = document.getElementById("recoverSection");
  const dashboardSection = document.getElementById("dashboardSection");

  const linkToRegister = document.getElementById("linkToRegister");
  const linkToRecover = document.getElementById("linkToRecover");
  const linksToLogin = document.querySelectorAll(".linkToLogin");

  const loginForm = document.getElementById("loginForm");
  const btnLoginSubmit = document.getElementById("btnLoginSubmit");
  const registerForm = document.getElementById("registerForm");
  const btnRegisterSubmit = document.getElementById("btnRegisterSubmit");
  const recoverForm = document.getElementById("recoverForm");
  const btnRecoverSubmit = document.getElementById("btnRecoverSubmit");

  const welcomeUser = document.getElementById("welcomeUser");
  const btnLogout = document.getElementById("btnLogout");

  let usuarioActivo = localStorage.getItem(CLAVE_SESION) || null;

  // ---- Mensajes ----
  mensajeDiv.setAttribute("role", "status");

  function mostrarMensaje(texto, tipo) {
    mensajeDiv.textContent = texto;
    mensajeDiv.className = `message ${tipo}`;
  }

  function ocultarMensaje() {
    mensajeDiv.textContent = "";
    mensajeDiv.className = "message hidden";
  }

  // ---- Control de tema ----
  function aplicarTema(esOscuro) {
    if (esOscuro) {
      document.body.classList.add("dark-mode");
      if (themeToggle) themeToggle.textContent = "☀️ Modo Claro";
      localStorage.setItem(CLAVE_TEMA, "oscuro");
    } else {
      document.body.classList.remove("dark-mode");
      if (themeToggle) themeToggle.textContent = "🌙 Modo Oscuro";
      localStorage.setItem(CLAVE_TEMA, "claro");
    }
  }

  aplicarTema(localStorage.getItem(CLAVE_TEMA) === "oscuro");

  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      aplicarTema(!document.body.classList.contains("dark-mode"));
    });
  }

  // ---- Mostrar / ocultar contraseña ----
  togglePasswordButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const campo = document.getElementById(btn.getAttribute("data-target"));
      if (!campo) return;
      const oculto = campo.type === "password";
      campo.type = oculto ? "text" : "password";
      btn.textContent = oculto ? "🙈" : "👁️";
      btn.setAttribute("aria-label", oculto ? "Ocultar contraseña" : "Mostrar contraseña");
    });
  });

  // ---- Navegación entre vistas ----
  function conmutarVista(vistaDestino) {
    [loginSection, registerSection, recoverSection, dashboardSection].forEach((v) => v.classList.add("hidden"));
    vistaDestino.classList.remove("hidden");
    ocultarMensaje();
  }

  if (linkToRegister) linkToRegister.addEventListener("click", (e) => { e.preventDefault(); conmutarVista(registerSection); });
  if (linkToRecover) linkToRecover.addEventListener("click", (e) => { e.preventDefault(); conmutarVista(recoverSection); });
  linksToLogin.forEach((link) => link.addEventListener("click", (e) => { e.preventDefault(); conmutarVista(loginSection); }));

  // ---- Lista de requisitos de contraseña en tiempo real ----
  // prefijo "reg" o "rec": coincide con los id del HTML (regReqLen, recReqMay, ...)
  function evaluarPassword(prefijo, valor) {
    const lista = document.getElementById(`${prefijo}ReqList`);
    if (lista) lista.classList.remove("hidden");

    let todasOk = true;
    REGLAS_PASSWORD.forEach((regla) => {
      const item = document.getElementById(`${prefijo}Req${regla.sufijo}`);
      const ok = regla.cumple(valor);
      if (!ok) todasOk = false;
      if (item) {
        item.textContent = `${ok ? "✅" : "❌"} ${regla.texto}`;
        item.className = ok ? "req-valid" : "req-invalid";
      }
    });
    return todasOk;
  }

  function actualizarBoton(boton, prefijo, campoPass, campoConfirm) {
    const reglasOk = evaluarPassword(prefijo, campoPass.value);
    const coinciden = campoPass.value !== "" && campoPass.value === campoConfirm.value;
    boton.disabled = !(reglasOk && coinciden);
  }

  const regPassword = document.getElementById("regPassword");
  const regPasswordConfirm = document.getElementById("regPasswordConfirm");
  const recPassword = document.getElementById("recPassword");
  const recPasswordConfirm = document.getElementById("recPasswordConfirm");

  [regPassword, regPasswordConfirm].forEach((campo) =>
    campo.addEventListener("input", () => actualizarBoton(btnRegisterSubmit, "reg", regPassword, regPasswordConfirm))
  );
  [recPassword, recPasswordConfirm].forEach((campo) =>
    campo.addEventListener("input", () => actualizarBoton(btnRecoverSubmit, "rec", recPassword, recPasswordConfirm))
  );

  // ---- Registro ----
  registerForm.addEventListener("submit", (e) => {
    e.preventDefault();

    const nombre = document.getElementById("regNombre").value.trim();
    const apellido = document.getElementById("regApellido").value.trim();
    const usuario = document.getElementById("regUser").value.trim();
    const email = document.getElementById("regEmail").value.trim();
    const fechaNacimiento = document.getElementById("regBirth").value;
    const password = regPassword.value;

    if (!REGEX_NOMBRE.test(nombre) || !REGEX_NOMBRE.test(apellido)) {
      mostrarMensaje("El nombre y el apellido solo pueden tener letras.", "error");
      return;
    }
    if (!usuario || /\s/.test(usuario)) {
      mostrarMensaje("El nombre de usuario no puede estar vacío ni tener espacios.", "error");
      return;
    }
    if (!REGEX_EMAIL.test(email)) {
      mostrarMensaje("Revisá el correo: tiene que ser algo como nombre@dominio.com.", "error");
      return;
    }
    if (calcularEdad(fechaNacimiento) < EDAD_MINIMA) {
      mostrarMensaje(`Tenés que tener al menos ${EDAD_MINIMA} años para registrarte.`, "error");
      return;
    }
    if (password !== regPasswordConfirm.value) {
      mostrarMensaje("Las contraseñas no coinciden.", "error");
      return;
    }

    const cuentas = leerCuentas();
    if (cuentas[usuario]) {
      mostrarMensaje("Ese nombre de usuario ya está en uso.", "error");
      return;
    }
    const emailRepetido = Object.values(cuentas).some((c) => c.email.toLowerCase() === email.toLowerCase());
    if (emailRepetido) {
      mostrarMensaje("Ya existe una cuenta con ese correo.", "error");
      return;
    }

    cuentas[usuario] = { password, email, nombre, apellido, fechaNacimiento };
    guardarCuentas(cuentas);

    registerForm.reset();
    btnRegisterSubmit.disabled = true;
    conmutarVista(loginSection);
    mostrarMensaje("Cuenta creada. Ya podés ingresar.", "success");
  });

  // ---- Recuperación de contraseña ----
  recoverForm.addEventListener("submit", (e) => {
    e.preventDefault();

    const usuario = document.getElementById("recUser").value.trim();
    const email = document.getElementById("recEmail").value.trim();
    const nuevaPassword = recPassword.value;

    const cuentas = leerCuentas();
    const cuenta = cuentas[usuario];

    if (!cuenta || cuenta.email.toLowerCase() !== email.toLowerCase()) {
      mostrarMensaje("El usuario y el correo no coinciden con ninguna cuenta.", "error");
      return;
    }
    if (nuevaPassword !== recPasswordConfirm.value) {
      mostrarMensaje("Las contraseñas no coinciden.", "error");
      return;
    }
    if (nuevaPassword === cuenta.password) {
      mostrarMensaje("La nueva contraseña tiene que ser distinta de la actual.", "error");
      return;
    }

    cuenta.password = nuevaPassword;
    guardarCuentas(cuentas);

    recoverForm.reset();
    btnRecoverSubmit.disabled = true;
    conmutarVista(loginSection);
    mostrarMensaje("Contraseña actualizada. Ingresá con la nueva.", "success");
  });

  // ---- Inicio de sesión con bloqueo por intentos fallidos ----
  let intentosFallidos = 0;

  function bloquearIngreso() {
    let restantes = SEGUNDOS_BLOQUEO;
    btnLoginSubmit.disabled = true;
    mostrarMensaje(`Demasiados intentos. Volvé a probar en ${restantes} segundos.`, "error");

    const temporizador = setInterval(() => {
      restantes--;
      if (restantes <= 0) {
        clearInterval(temporizador);
        intentosFallidos = 0;
        btnLoginSubmit.disabled = false;
        ocultarMensaje();
      } else {
        mostrarMensaje(`Demasiados intentos. Volvé a probar en ${restantes} segundos.`, "error");
      }
    }, 1000);
  }

  loginForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const usuario = document.getElementById("username").value.trim();
    const password = document.getElementById("password").value;
    const cuentas = leerCuentas();

    if (!cuentas[usuario] || cuentas[usuario].password !== password) {
      intentosFallidos++;
      if (intentosFallidos >= MAX_INTENTOS) {
        bloquearIngreso();
      } else {
        mostrarMensaje(`Usuario o contraseña incorrectos. Intento ${intentosFallidos} de ${MAX_INTENTOS}.`, "error");
      }
      return;
    }

    intentosFallidos = 0;
    loginForm.reset();
    iniciarSesion(usuario);
  });

  // ---- Sesión y vínculo con la base de datos ----
  function iniciarSesion(usuario) {
    usuarioActivo = usuario;
    localStorage.setItem(CLAVE_SESION, usuario);
    conmutarVista(dashboardSection);
    vincularUsuarioConBD();
  }

  // Asocia la cuenta activa con su fila en la tabla "usuarios" (clave foránea de "gastos")
  function vincularUsuarioConBD() {
    const cuenta = leerCuentas()[usuarioActivo];
    if (!cuenta) {
      cerrarSesion();
      return;
    }

    welcomeUser.textContent = `Hola, ${cuenta.nombre}`;
    window.nombreUsuarioActivo = `${cuenta.nombre} ${cuenta.apellido}`;

    if (!window.db) return; // se completa cuando llegue el evento dbReady

    window.idUsuarioActivo = window.obtenerOCrearUsuarioBD(cuenta.email, cuenta.nombre);
    if (typeof window.cargarGastos === "function") window.cargarGastos();
  }

  function cerrarSesion() {
    usuarioActivo = null;
    window.idUsuarioActivo = null;
    window.nombreUsuarioActivo = null;
    localStorage.removeItem(CLAVE_SESION);

    if (typeof window.resetearFormularioGasto === "function") window.resetearFormularioGasto();
    const lista = document.getElementById("listaGastos");
    if (lista) lista.innerHTML = "";

    conmutarVista(loginSection);
  }

  btnLogout.addEventListener("click", cerrarSesion);

  window.addEventListener("dbReady", () => {
    if (usuarioActivo) vincularUsuarioConBD();
  });

  // Sesión persistida al recargar la página
  if (usuarioActivo) {
    conmutarVista(dashboardSection);
    vincularUsuarioConBD();
  }
});