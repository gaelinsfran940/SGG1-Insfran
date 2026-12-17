// Vincula una cuenta con su fila en "usuarios" (la crea la primera vez) y devuelve su id.
// La contraseña real vive en el módulo de acceso (login.js); aquí solo se guarda un marcador.
window.obtenerOCrearUsuarioBD = function(email, nombre) {
  const existente = db.exec("SELECT id_usuario FROM usuarios WHERE email = ?", [email]);
  if (existente.length && existente[0].values.length) {
    return existente[0].values[0][0];
  }
  db.run("INSERT INTO usuarios (nombre, email, password) VALUES (?, ?, ?)", [nombre, email, "gestionada-por-login"]);
  const id = db.exec("SELECT last_insert_rowid()")[0].values[0][0];
  window.guardarBaseDatos();
  return id;
};

// Totales por tipo de movimiento del usuario activo (gráfico de barras Ingresos vs. Egresos)
window.obtenerTotalesPorTipo = function() {
  const totales = { ingreso: 0, egreso: 0 };
  if (!db || !window.idUsuarioActivo) return totales;
  const filas = filasComoObjetos(db.exec(`
    SELECT tipo_movimiento, SUM(monto) AS total
    FROM gastos
    WHERE activo = 1 AND id_usuario = ?
    GROUP BY tipo_movimiento
  `, [window.idUsuarioActivo]));
  filas.forEach(f => { totales[f.tipo_movimiento] = f.total || 0; });
  return totales;
};

// Egresos del usuario activo agrupados por categoría (gráfico de dona)
window.obtenerEgresosPorCategoria = function() {
  if (!db || !window.idUsuarioActivo) return [];
  return filasComoObjetos(db.exec(`
    SELECT categoria, SUM(monto) AS total
    FROM gastos
    WHERE activo = 1 AND tipo_movimiento = 'egreso' AND id_usuario = ?
    GROUP BY categoria
    ORDER BY total DESC
  `, [window.idUsuarioActivo]));
};

// Balance general acumulado = ingresos - egresos
window.obtenerBalance = function() {
  const totales = window.obtenerTotalesPorTipo();
  return totales.ingreso - totales.egreso;
};

let db = null;
let SQLEngine = null; // motor sql.js, necesario para reemplazar la base al restaurar una copia
const DB_FILE_NAME = "sgg_database.sqlite";

async function initDatabase() {
  try {
    const SQL = await initSqlJs({
      locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/${file}`
    });
    SQLEngine = SQL;

    let savedData = null;
    try {
      if (!navigator.storage || !navigator.storage.getDirectory) {
        throw new Error("OPFS no está disponible en este navegador.");
      }

      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(DB_FILE_NAME);
      const file = await handle.getFile();
      savedData = new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      console.log("No se encontró base de datos previa, se creará una nueva.");
    }

    try {
      db = savedData ? new SQL.Database(savedData) : new SQL.Database();
    } catch (error) {
      console.warn("La base de datos guardada está corrupta o es inválida. Se recreará una nueva.", error);
      db = new SQL.Database();
    }

    crearTablas();
    migrarEsquema();
    window.db = db;
    console.log("¡Base de datos SQLite conectada con éxito!");

    // Avisar que la BD ya está lista
    window.dispatchEvent(new Event("dbReady"));
  } catch (err) {
    console.error("Error al inicializar SQLite:", err);
  }
}

function crearTablas() {
  if (!db) return;

  db.run(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id_usuario INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      fecha_registro TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS gastos (
      id_gasto INTEGER PRIMARY KEY AUTOINCREMENT,
      id_usuario INTEGER,
      monto REAL NOT NULL,
      fecha TEXT NOT NULL,
      categoria TEXT NOT NULL,
      descripcion TEXT NOT NULL,
      tipo_movimiento TEXT NOT NULL DEFAULT 'egreso' CHECK (tipo_movimiento IN ('ingreso', 'egreso')),
      metodo_pago TEXT,
      url_comprobante TEXT,
      activo INTEGER DEFAULT 1,
      FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario)
    );
  `);
}

// Devuelve los nombres de las columnas de una tabla
function columnasDe(tabla) {
  const res = db.exec(`PRAGMA table_info(${tabla})`);
  return res.length ? res[0].values.map(fila => fila[1]) : [];
}

// Actualiza bases creadas con versiones anteriores del esquema
// (CREATE TABLE IF NOT EXISTS no modifica una tabla que ya existe).
function migrarEsquema() {
  if (!db) return;

  let huboCambios = false;
  let columnas = columnasDe("gastos");

  // Nombres de versiones anteriores
  if (columnas.includes("estado_activo") && !columnas.includes("activo")) {
    db.run("ALTER TABLE gastos RENAME COLUMN estado_activo TO activo");
    huboCambios = true;
  }
  if (columnas.includes("comprobante") && !columnas.includes("url_comprobante")) {
    db.run("ALTER TABLE gastos RENAME COLUMN comprobante TO url_comprobante");
    huboCambios = true;
  }

  // Columnas que la aplicación necesita y que una base antigua puede no tener
  const requeridas = [
    ["id_usuario", "INTEGER"],
    ["tipo_movimiento", "TEXT NOT NULL DEFAULT 'egreso' CHECK (tipo_movimiento IN ('ingreso', 'egreso'))"],
    ["metodo_pago", "TEXT"],
    ["url_comprobante", "TEXT"],
    ["activo", "INTEGER DEFAULT 1"]
  ];
  columnas = columnasDe("gastos");
  requeridas.forEach(([nombre, definicion]) => {
    if (!columnas.includes(nombre)) {
      db.run(`ALTER TABLE gastos ADD COLUMN ${nombre} ${definicion}`);
      huboCambios = true;
    }
  });

  // Un cambio de estructura no es un cambio de datos: no hace falta volver a subir a la nube
  if (huboCambios && typeof window.guardarBaseDatos === "function") {
    window.guardarBaseDatos({ sinSincronizar: true });
  }
}

// Convierte el resultado de db.exec en un array de objetos
function filasComoObjetos(res) {
  if (!res || res.length === 0) return [];
  const columnas = res[0].columns;
  return res[0].values.map(fila => {
    const obj = {};
    columnas.forEach((col, i) => { obj[col] = fila[i]; });
    return obj;
  });
}

// Totales por tipo de movimiento (alimenta el gráfico de barras Ingresos vs. Egresos)
window.obtenerTotalesPorTipo = function() {
  if (!db) return { ingreso: 0, egreso: 0 };
  const filas = filasComoObjetos(db.exec(`
    SELECT tipo_movimiento, SUM(monto) AS total
    FROM gastos
    WHERE activo = 1
    GROUP BY tipo_movimiento
  `));
  const totales = { ingreso: 0, egreso: 0 };
  filas.forEach(f => { totales[f.tipo_movimiento] = f.total || 0; });
  return totales;
};

// Egresos agrupados por categoría (alimenta el gráfico de dona)
window.obtenerEgresosPorCategoria = function() {
  if (!db) return [];
  return filasComoObjetos(db.exec(`
    SELECT categoria, SUM(monto) AS total
    FROM gastos
    WHERE activo = 1 AND tipo_movimiento = 'egreso'
    GROUP BY categoria
    ORDER BY total DESC
  `));
};

// Balance general acumulado = ingresos - egresos
window.obtenerBalance = function() {
  const totales = window.obtenerTotalesPorTipo();
  return totales.ingreso - totales.egreso;
};

// Cantidad de movimientos activos del usuario actual (para saber si el dispositivo es "nuevo")
window.contarMovimientosUsuario = function() {
  if (!db || !window.idUsuarioActivo) return 0;
  const res = db.exec("SELECT COUNT(*) FROM gastos WHERE id_usuario = ?", [window.idUsuarioActivo]);
  return res.length ? res[0].values[0][0] : 0;
};

// Instala una base descargada (por ejemplo, la copia de la nube) en memoria y en OPFS
window.reemplazarBaseDatos = async function(bytes) {
  db = new SQLEngine.Database(bytes);
  window.db = db;
  migrarEsquema();
  await window.guardarBaseDatos({ sinSincronizar: true });
  window.dispatchEvent(new Event("dbReady"));
};

// Guarda el binario .sqlite en OPFS y, salvo que se indique lo contrario,
// avisa que hay cambios pendientes de subir a la nube.
window.guardarBaseDatos = async function(opciones = {}) {
  if (!db) return;
  try {
    const data = db.export();
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(DB_FILE_NAME, { create: true });
    const writable = await handle.createWritable();
    await writable.write(data);
    await writable.close();
  } catch (err) {
    console.error("Error al guardar en OPFS:", err);
  }

  if (!opciones.sinSincronizar) {
    localStorage.setItem("nube_pendiente", "1");
    if (typeof window.programarSubidaNube === "function") window.programarSubidaNube();
  }
};

document.addEventListener("DOMContentLoaded", initDatabase);