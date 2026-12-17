// supabase.js - Respaldo y sincronización del archivo .sqlite con Supabase Storage (BaaS).
//
// Idea: la base vive en OPFS (offline-first). Al ingresar se autentica al usuario en Supabase,
// se compara la copia local con la de la nube y, si hace falta, se descarga e instala en OPFS.
// Después, cada cambio se sube en segundo plano.
//
// CONFIGURACIÓN (una sola vez):
//  1. Crear un proyecto en https://supabase.com y copiar la URL y la clave pública
//     (Project Settings > API Keys: "Publishable key" o la "anon key" antigua).
//     Nunca uses la clave secreta / service_role en el navegador.
//  2. Authentication > Providers > Email: desactivar "Confirm email" (para el prototipo).
//  3. Storage > New bucket: nombre "respaldos", PRIVADO.
//  4. SQL Editor: ejecutar las políticas de seguridad del bloque de más abajo.

const SUPABASE_URL = "https//gnotmwtecketgsmxsilw.supabase.com";
const SUPABASE_CLAVE_PUBLICA = "sb_publishable_MbTkBWO9dnUIK8XIujabpQ_fveh8HY9";
const SUPABASE_BUCKET = "respaldos";
const NOMBRE_ARCHIVO_NUBE = "sgg_database.sqlite";

/* Políticas para el SQL Editor de Supabase (cada usuario solo accede a su carpeta):

create policy "respaldos_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'respaldos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "respaldos_select" on storage.objects for select to authenticated
  using (bucket_id = 'respaldos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "respaldos_update" on storage.objects for update to authenticated
  using (bucket_id = 'respaldos' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'respaldos' and (storage.foldername(name))[1] = (select auth.uid())::text);
*/

(() => {
  const CLAVE_PENDIENTE = "nube_pendiente";       // hay cambios locales sin subir
  const CLAVE_ULTIMA_SYNC = "nube_ultima_sync";   // fecha de la copia de la nube con la que coincidimos
  const ESPERA_SUBIDA_MS = 2500;

  let sesion = null; // { token, refresh, uid } solo en memoria
  let temporizador = null;

  const configurada = () =>
    !SUPABASE_URL.includes("TU-PROYECTO") && SUPABASE_CLAVE_PUBLICA !== "TU_CLAVE_PUBLICA";

  function estado(texto) {
    const el = document.getElementById("estadoNube");
    if (el) el.textContent = texto;
    console.log("[nube]", texto);
  }

  const horaActual = () => new Date().toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });

  async function textoError(respuesta) {
    try {
      const datos = await respuesta.json();
      return datos.error_description || datos.msg || datos.message || datos.error || `error ${respuesta.status}`;
    } catch (e) {
      return `error ${respuesta.status}`;
    }
  }

  // ---------------- Autenticación ----------------
  async function pedirToken(cuerpo, tipo) {
    return fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=${tipo}`, {
      method: "POST",
      headers: { apikey: SUPABASE_CLAVE_PUBLICA, "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo)
    });
  }

  async function guardarSesion(respuesta) {
    const datos = await respuesta.json();
    sesion = { token: datos.access_token, refresh: datos.refresh_token, uid: datos.user.id };
  }

  async function iniciarSesionNube(email, password) {
    if (!configurada()) return { ok: false, motivo: "sin configurar" };

    let r = await pedirToken({ email, password }, "password");
    if (r.status === 400) {
      // Si la cuenta todavía no existe en la nube, se crea con las mismas credenciales
      const alta = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
        method: "POST",
        headers: { apikey: SUPABASE_CLAVE_PUBLICA, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      });
      if (alta.ok) r = await pedirToken({ email, password }, "password");
    }
    if (!r.ok) {
      const motivo = await textoError(r);
      return { ok: false, motivo: /invalid|credentials/i.test(motivo)
        ? "la contraseña no coincide con la de la cuenta en la nube" : motivo };
    }
    await guardarSesion(r);
    return { ok: true };
  }

  async function refrescarSesion() {
    if (!sesion?.refresh) return false;
    const r = await pedirToken({ refresh_token: sesion.refresh }, "refresh_token");
    if (!r.ok) { sesion = null; return false; }
    await guardarSesion(r);
    return true;
  }

  // fetch con credenciales del usuario; reintenta una vez si venció el token
  async function conAuth(url, opciones = {}, reintento = true) {
    const r = await fetch(url, {
      ...opciones,
      headers: {
        ...(opciones.headers || {}),
        apikey: SUPABASE_CLAVE_PUBLICA,
        Authorization: `Bearer ${sesion.token}`
      }
    });
    if (r.status === 401 && reintento && (await refrescarSesion())) {
      return conAuth(url, opciones, false);
    }
    return r;
  }

  // ---------------- Storage ----------------
  const rutaObjeto = () => `${sesion.uid}/${NOMBRE_ARCHIVO_NUBE}`;

  async function infoRemota() {
    const r = await conAuth(`${SUPABASE_URL}/storage/v1/object/list/${SUPABASE_BUCKET}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefix: sesion.uid, limit: 10, search: NOMBRE_ARCHIVO_NUBE })
    });
    if (!r.ok) throw new Error(await textoError(r));
    const lista = await r.json();
    const objeto = lista.find((o) => o.name === NOMBRE_ARCHIVO_NUBE);
    return objeto ? { existe: true, actualizado: objeto.updated_at || objeto.created_at } : { existe: false };
  }

  async function subir() {
    if (!sesion || !window.db) return false;
    const bytes = window.db.export();
    const r = await conAuth(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${rutaObjeto()}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "x-upsert": "true" },
      body: bytes
    });
    if (!r.ok) throw new Error(await textoError(r));

    localStorage.removeItem(CLAVE_PENDIENTE);
    const info = await infoRemota();
    if (info.existe) localStorage.setItem(CLAVE_ULTIMA_SYNC, info.actualizado);
    estado(`Copia en la nube actualizada a las ${horaActual()}.`);
    return true;
  }

  async function descargar() {
    const r = await conAuth(`${SUPABASE_URL}/storage/v1/object/authenticated/${SUPABASE_BUCKET}/${rutaObjeto()}`);
    if (r.status === 400 || r.status === 404) return null; // todavía no hay copia
    if (!r.ok) throw new Error(await textoError(r));
    const bytes = new Uint8Array(await r.arrayBuffer());
    const cabecera = new TextDecoder().decode(bytes.slice(0, 15));
    if (cabecera !== "SQLite format 3") throw new Error("el archivo de la nube no es una base SQLite válida");
    return bytes;
  }

  async function instalarCopiaRemota(bytes, fechaRemota) {
    await window.reemplazarBaseDatos(bytes);
    localStorage.removeItem(CLAVE_PENDIENTE);
    if (fechaRemota) localStorage.setItem(CLAVE_ULTIMA_SYNC, fechaRemota);
    estado(`Datos restaurados desde la nube a las ${horaActual()}.`);
  }

  // Decide qué copia manda al ingresar (flujo offline-first)
  async function reconciliar() {
    const info = await infoRemota();
    const pendiente = localStorage.getItem(CLAVE_PENDIENTE) === "1";
    const ultimaSync = localStorage.getItem(CLAVE_ULTIMA_SYNC);

    if (!info.existe) {
      estado("Creando la primera copia en la nube...");
      await subir();
      return;
    }

    const localVacio = window.contarMovimientosUsuario() === 0;
    const nubeMasNueva = !ultimaSync || new Date(info.actualizado) > new Date(ultimaSync);

    if (localVacio || (nubeMasNueva && !pendiente)) {
      // Dispositivo nuevo, o la nube trae cambios hechos desde otro dispositivo
      const bytes = await descargar();
      if (bytes) await instalarCopiaRemota(bytes, info.actualizado);
      return;
    }

    if (nubeMasNueva && pendiente) {
      const usarNube = confirm(
        "Hay cambios nuevos en la nube y también cambios sin subir en este dispositivo.\n\n" +
        "Aceptar: usar la copia de la nube (se pierden los cambios de este dispositivo).\n" +
        "Cancelar: conservar este dispositivo y subirlo a la nube."
      );
      if (usarNube) {
        const bytes = await descargar();
        if (bytes) await instalarCopiaRemota(bytes, info.actualizado);
        return;
      }
      await subir();
      return;
    }

    if (pendiente) {
      await subir();
    } else {
      estado("Tu copia está al día con la nube.");
    }
  }

  // ---------------- API pública para el resto de la app ----------------
  window.nubeAlIngresar = async function(email, password) {
    if (!configurada()) {
      estado("Respaldo en la nube sin configurar (completá supabase.js).");
      return;
    }
    estado("Conectando con la nube...");
    try {
      const r = await iniciarSesionNube(email, password);
      if (!r.ok) {
        estado(`Sin respaldo en la nube: ${r.motivo}.`);
        return;
      }
      await reconciliar();
    } catch (error) {
      console.error("Error de sincronización:", error);
      estado("No se pudo sincronizar (¿sin conexión?). Seguís trabajando sin conexión y se reintenta después.");
    }
  };

  // db.js la llama después de cada cambio guardado en OPFS
  window.programarSubidaNube = function() {
    if (!sesion) return;
    clearTimeout(temporizador);
    temporizador = setTimeout(async () => {
      try {
        await subir();
      } catch (error) {
        console.error("No se pudo subir la copia:", error);
        estado("Cambios guardados en este dispositivo. Se subirán a la nube cuando haya conexión.");
      }
    }, ESPERA_SUBIDA_MS);
  };

  window.nubeCerrarSesion = function() {
    clearTimeout(temporizador);
    sesion = null;
    estado("");
  };

  window.addEventListener("online", () => {
    if (sesion && localStorage.getItem(CLAVE_PENDIENTE) === "1") window.programarSubidaNube();
  });

  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("btnSubirNube")?.addEventListener("click", async () => {
      if (!configurada()) return estado("Respaldo en la nube sin configurar (completá supabase.js).");
      if (!sesion) return estado("Cerrá sesión y volvé a ingresar para conectar con la nube.");
      try {
        estado("Subiendo copia...");
        await subir();
      } catch (error) {
        estado(`No se pudo subir la copia: ${error.message}`);
      }
    });

    document.getElementById("btnBajarNube")?.addEventListener("click", async () => {
      if (!configurada()) return estado("Respaldo en la nube sin configurar (completá supabase.js).");
      if (!sesion) return estado("Cerrá sesión y volvé a ingresar para conectar con la nube.");
      if (!confirm("Esto reemplaza los datos de este dispositivo por la copia de la nube. ¿Continuar?")) return;
      try {
        estado("Descargando copia...");
        const info = await infoRemota();
        const bytes = info.existe ? await descargar() : null;
        if (!bytes) return estado("Todavía no hay ninguna copia en la nube.");
        await instalarCopiaRemota(bytes, info.actualizado);
      } catch (error) {
        estado(`No se pudo restaurar: ${error.message}`);
      }
    });
  });
})();