// Dashboard.js - Panel de gastos de "Cuentas Claras": listado, alta, edición, baja lógica,
// gráficos, respaldo en OPFS, importación/exportación de la base y reportes CSV/PDF.
// Todos los movimientos pertenecen al usuario activo (window.idUsuarioActivo, definido en login.js).

// Clave de ImgBB (https://api.imgbb.com). Mientras tenga este valor de ejemplo,
// la subida se considera fallida y el gasto se guarda sin comprobante (NULL).
const IMGBB_API_KEY = "TU_API_KEY_DE_IMGBB";

document.addEventListener("DOMContentLoaded", () => {
  const gastoForm = document.getElementById("gastoForm");
  const gastoId = document.getElementById("gastoId");
  const gastoMonto = document.getElementById("gastoMonto");
  const gastoFecha = document.getElementById("gastoFecha");
  const gastoCategoria = document.getElementById("gastoCategoria");
  const gastoDescripcion = document.getElementById("gastoDescripcion");
  const gastoTipo = document.getElementById("gastoTipo");
  const inputComprobante = document.getElementById("comprobante");
  const btnGastoSubmit = document.getElementById("btnGastoSubmit");
  const btnCancelEdit = document.getElementById("btnCancelEdit");
  const listaGastos = document.getElementById("listaGastos");
  const totalGastadoEl = document.getElementById("totalGastado");

  // Fecha de hoy según el reloj de la computadora (hora local, formato AAAA-MM-DD)
  function fechaHoy() {
    const ahora = new Date();
    const mes = String(ahora.getMonth() + 1).padStart(2, "0");
    const dia = String(ahora.getDate()).padStart(2, "0");
    return `${ahora.getFullYear()}-${mes}-${dia}`;
  }

  // El campo de fecha no admite días futuros: el máximo es siempre el día de hoy.
  // Si la página queda abierta pasada la medianoche, el máximo (y la fecha sugerida) se renuevan solos.
  let hoyAnterior = null;
  function actualizarFechaMaxima() {
    const hoy = fechaHoy();
    gastoFecha.max = hoy;
    if (!gastoId.value && (!gastoFecha.value || gastoFecha.value === hoyAnterior)) {
      gastoFecha.value = hoy;
    }
    hoyAnterior = hoy;
  }

  actualizarFechaMaxima();
  setInterval(actualizarFechaMaxima, 30 * 1000);
  window.addEventListener("focus", actualizarFechaMaxima);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) actualizarFechaMaxima();
  });
  gastoFecha.addEventListener("focus", actualizarFechaMaxima);

  // Evita que texto escrito por el usuario se interprete como HTML
  function escaparHtml(texto) {
    return String(texto ?? "").replace(/[&<>"']/g, (c) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));
  }

  // 1. Cargar y mostrar los movimientos del usuario activo
  window.cargarGastos = function() {
    if (!window.db || !window.idUsuarioActivo) return;

    try {
      const stmt = window.db.prepare(
        `SELECT id_gasto, monto, fecha, categoria, descripcion, url_comprobante, tipo_movimiento
         FROM gastos WHERE activo = 1 AND id_usuario = ? ORDER BY fecha DESC`
      );
      stmt.bind([window.idUsuarioActivo]);

      let html = "";
      let total = 0;

      while (stmt.step()) {
        const [id_gasto, monto, fecha, categoria, descripcion, comprobante, tipo] = stmt.get();

        if (!monto || !categoria) continue;

        const montoNum = parseFloat(monto) || 0;
        const esIngreso = tipo === "ingreso";
        total += esIngreso ? montoNum : -montoNum;

        const botonComprobante = comprobante
          ? `<a href="${escaparHtml(comprobante)}" target="_blank" rel="noopener" class="btn-link" style="margin-right: 10px; font-size: 0.85rem; color: var(--link-color);">Abrir comprobante 🧾</a>`
          : "";

        html += `
          <div class="gasto-item">
            <div class="gasto-info">
              <p><strong>${escaparHtml(categoria)}</strong> - ${escaparHtml(descripcion) || "Sin detalle"}</p>
              <small>${escaparHtml(fecha) || "Sin fecha"} | <strong class="${esIngreso ? "monto-ingreso" : "monto-egreso"}">${esIngreso ? "+" : "-"}$${montoNum.toFixed(2)}</strong></small>
            </div>
            <div class="gasto-actions">
              ${botonComprobante}
              <button class="btn-secondary" type="button" aria-label="Editar movimiento" onclick="prepararEdicion(${id_gasto})">✏️</button>
              <button class="btn-danger" type="button" aria-label="Quitar movimiento" onclick="eliminarGasto(${id_gasto})">Quitar</button>
            </div>
          </div>
        `;
      }

      stmt.free();

      listaGastos.innerHTML = html || "<p style='font-size: 0.85rem; color: var(--text-muted); text-align: center;'>Todavía no cargaste ningún gasto.</p>";
      totalGastadoEl.textContent = `${total < 0 ? "-" : ""}$${Math.abs(total).toFixed(2)}`;
      window.renderizarGraficos();
    } catch (error) {
      console.error("No se pudieron cargar los gastos:", error);
    }
  };

  // ---------------------------------------------------------------------
  // GRÁFICOS (Chart.js) alimentados por consultas SQL de agregación (db.js)
  // ---------------------------------------------------------------------
  const PALETA_CATEGORIAS = ["#0f766e", "#f0b43c", "#c2410c", "#3b82a0", "#7a8f3c", "#8a5a9e"];

  function colorDelTema(variable) {
    return getComputedStyle(document.body).getPropertyValue(variable).trim();
  }

  function formatoMoneda(valor) {
    return `$${Number(valor).toFixed(2)}`;
  }

  function prepararLienzo(id) {
    const lienzo = document.getElementById(id);
    if (!lienzo) return null;
    const previo = Chart.getChart(lienzo);
    if (previo) previo.destroy();
    return lienzo;
  }

  window.renderizarGraficos = function() {
    if (typeof Chart === "undefined" || !window.db) return;

    try {
      const colorTexto = colorDelTema("--text-secondary");
      const colorBorde = colorDelTema("--border-card");
      const colorFondo = colorDelTema("--bg-input");

      // 1) Dona: distribución de egresos acumulados por categoría
      const lienzoDona = prepararLienzo("graficoGastos");
      if (lienzoDona) {
        const egresos = window.obtenerEgresosPorCategoria();
        const hayDatos = egresos.length > 0;

        lienzoDona.setAttribute("role", "img");
        lienzoDona.setAttribute(
          "aria-label",
          hayDatos
            ? "Gráfico de dona con los egresos por categoría: " +
              egresos.map(e => `${e.categoria} ${formatoMoneda(e.total)}`).join(", ")
            : "Gráfico de dona sin datos: todavía no hay egresos registrados"
        );

        new Chart(lienzoDona, {
          type: "doughnut",
          data: {
            labels: hayDatos ? egresos.map(e => e.categoria) : ["Sin egresos todavía"],
            datasets: [{
              data: hayDatos ? egresos.map(e => e.total) : [1],
              backgroundColor: hayDatos
                ? egresos.map((_, i) => PALETA_CATEGORIAS[i % PALETA_CATEGORIAS.length])
                : [colorBorde],
              borderColor: colorFondo,
              borderWidth: 2
            }]
          },
          options: {
            aspectRatio: 1.3,
            cutout: "58%",
            plugins: {
              legend: { position: "bottom", labels: { color: colorTexto, boxWidth: 14 } },
              tooltip: {
                enabled: hayDatos,
                callbacks: {
                  label: (ctx) => {
                    const total = ctx.dataset.data.reduce((a, b) => a + b, 0);
                    const porcentaje = ((ctx.parsed / total) * 100).toFixed(1);
                    return ` ${ctx.label}: ${formatoMoneda(ctx.parsed)} (${porcentaje}%)`;
                  }
                }
              }
            }
          }
        });
      }

      // 2) Barras: comparativa global de ingresos vs. egresos
      const lienzoBarras = prepararLienzo("graficoBalance");
      if (lienzoBarras) {
        const totales = window.obtenerTotalesPorTipo();

        lienzoBarras.setAttribute("role", "img");
        lienzoBarras.setAttribute(
          "aria-label",
          `Gráfico de barras: ingresos ${formatoMoneda(totales.ingreso)} y egresos ${formatoMoneda(totales.egreso)}`
        );

        new Chart(lienzoBarras, {
          type: "bar",
          data: {
            labels: ["Ingresos", "Egresos"],
            datasets: [{
              label: "Total acumulado",
              data: [totales.ingreso, totales.egreso],
              backgroundColor: ["#15803d", "#c2410c"],
              borderRadius: 4,
              maxBarThickness: 90
            }]
          },
          options: {
            aspectRatio: 1.6,
            scales: {
              x: { ticks: { color: colorTexto }, grid: { display: false } },
              y: {
                beginAtZero: true,
                ticks: { color: colorTexto, callback: (v) => `$${v}` },
                grid: { color: colorBorde }
              }
            },
            plugins: {
              legend: { display: false },
              tooltip: { callbacks: { label: (ctx) => ` ${formatoMoneda(ctx.parsed.y)}` } }
            }
          }
        });
      }
    } catch (error) {
      console.error("No se pudieron dibujar los gráficos:", error);
    }
  };

  // Redibujar los gráficos cuando se cambia entre modo claro y oscuro
  new MutationObserver(() => window.renderizarGraficos())
    .observe(document.body, { attributes: true, attributeFilter: ["class"] });

  // Escuchar cuando la base de datos esté lista
  window.addEventListener("dbReady", () => {
    window.cargarGastos();
  });

  if (window.db) {
    window.cargarGastos();
  }

  // 2. Alta o edición de un movimiento
  window.resetearFormularioGasto = function() {
    gastoId.value = "";
    gastoForm.reset();
    btnGastoSubmit.textContent = "Añadir Gasto";
    btnCancelEdit.classList.add("hidden");
    actualizarFechaMaxima();
  };

  btnCancelEdit.addEventListener("click", window.resetearFormularioGasto);

  // Sube la imagen a la API REST. Devuelve la URL pública o null si falla o se omite.
  async function subirComprobante(archivo) {
    const formData = new FormData();
    formData.append("image", archivo);

    try {
      const respuesta = await fetch(`https://api.imgbb.com/1/upload?key=${IMGBB_API_KEY}`, {
        method: "POST",
        body: formData
      });
      if (!respuesta.ok) throw new Error(`La API respondió con estado ${respuesta.status}`);
      const datos = await respuesta.json();
      const url = datos.data?.url;
      if (!url) throw new Error("La API no devolvió una URL.");
      return { url, omitido: false };
    } catch (error) {
      console.error("Falló la subida de la imagen:", error);
      const guardarSinFoto = confirm(
        "No se pudo subir la foto del comprobante.\n¿Querés guardar el movimiento igual, sin comprobante?"
      );
      return { url: null, omitido: !guardarSinFoto };
    }
  }

  gastoForm.addEventListener("submit", async (e) => {
    e.preventDefault();

    if (!window.db) {
      alert("La base de datos todavía se está iniciando. Probá de nuevo en un segundo.");
      return;
    }
    if (!window.idUsuarioActivo) {
      alert("Iniciá sesión para cargar movimientos.");
      return;
    }

    const id = gastoId.value;
    const monto = parseFloat(gastoMonto.value);
    const fecha = gastoFecha.value;
    const categoria = gastoCategoria.value;
    const descripcion = gastoDescripcion.value.trim();
    const tipo = gastoTipo.value;
    const metodoPago = document.getElementById("gastoMetodoPago").value;
    const archivo = inputComprobante?.files?.[0];

    if (!(monto > 0)) {
      alert("El importe tiene que ser mayor a cero.");
      return;
    }
    if (!fecha || fecha > fechaHoy()) {
      alert("La fecha no puede ser posterior a hoy.");
      return;
    }

    let urlComprobante = null;
    if (archivo) {
      const resultado = await subirComprobante(archivo);
      if (resultado.omitido) return; // el usuario prefirió cancelar el guardado
      urlComprobante = resultado.url;
    }

    try {
      if (id) {
        window.db.run(
          "UPDATE gastos SET monto = ?, fecha = ?, categoria = ?, descripcion = ?, tipo_movimiento = ?, metodo_pago = ? WHERE id_gasto = ? AND id_usuario = ?",
          [monto, fecha, categoria, descripcion, tipo, metodoPago, id, window.idUsuarioActivo]
        );
        if (urlComprobante) {
          window.db.run(
            "UPDATE gastos SET url_comprobante = ? WHERE id_gasto = ? AND id_usuario = ?",
            [urlComprobante, id, window.idUsuarioActivo]
          );
        }
      } else {
        window.db.run(
          "INSERT INTO gastos (id_usuario, monto, fecha, categoria, descripcion, tipo_movimiento, metodo_pago, url_comprobante, activo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
          [window.idUsuarioActivo, monto, fecha, categoria, descripcion, tipo, metodoPago, urlComprobante]
        );
      }

      if (typeof window.guardarBaseDatos === "function") {
        window.guardarBaseDatos();
      }

      window.resetearFormularioGasto();
      window.cargarGastos();
    } catch (error) {
      console.error("No se pudo guardar el movimiento:", error);
      alert(`No se pudo guardar el movimiento.\n\nDetalle técnico: ${error.message}`);
    }
  });

  // 3. Cargar un movimiento en el formulario para editarlo
  window.prepararEdicion = function(id_gasto) {
    const res = window.db.exec(
      "SELECT id_gasto, monto, fecha, categoria, descripcion, tipo_movimiento, metodo_pago FROM gastos WHERE id_gasto = ? AND id_usuario = ? AND activo = 1",
      [id_gasto, window.idUsuarioActivo]
    );
    if (!res.length || !res[0].values.length) return;

    const [idG, monto, fecha, categoria, descripcion, tipo, metodoPago] = res[0].values[0];
    gastoId.value = idG;
    gastoMonto.value = monto;
    gastoFecha.value = fecha;
    gastoCategoria.value = categoria;
    gastoDescripcion.value = descripcion;
    gastoTipo.value = tipo;
    document.getElementById("gastoMetodoPago").value = metodoPago || "";

    btnGastoSubmit.textContent = "Guardar Cambios";
    btnCancelEdit.classList.remove("hidden");
    gastoMonto.focus();
  };

  // 4. Baja lógica (activo = 0): nunca se borra la fila
  window.eliminarGasto = function(id_gasto) {
    if (!confirm("¿Querés quitar este gasto del historial?")) return;

    try {
      window.db.run(
        "UPDATE gastos SET activo = 0 WHERE id_gasto = ? AND id_usuario = ?",
        [id_gasto, window.idUsuarioActivo]
      );

      if (typeof window.guardarBaseDatos === "function") {
        window.guardarBaseDatos();
      }

      window.cargarGastos();
    } catch (error) {
      console.error("No se pudo quitar el gasto:", error);
    }
  };

  // =========================================================================
  // RESPALDO OPFS, IMPORTACIÓN/EXPORTACIÓN Y REPORTES CSV/PDF
  // =========================================================================

  async function persistirEnOPFS(uint8ArrayData) {
    if (!('storage' in navigator && 'getDirectory' in navigator.storage)) return;
    const root = await navigator.storage.getDirectory();
    const fileHandle = await root.getFileHandle('sgg_database.sqlite', { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(uint8ArrayData);
    await writable.close();
  }

  // Exportar la base de datos SQLite actual
  document.getElementById('btnExportarSQLite')?.addEventListener('click', () => {
    try {
      const baseActiva = window.db || db;
      if (!baseActiva) {
        alert('La base de datos todavía no está lista.');
        return;
      }
      const binaryArray = baseActiva.export();
      const blob = new Blob([binaryArray], { type: 'application/x-sqlite3' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `copia_cuentas_claras_${new Date().toISOString().slice(0, 10)}.sqlite`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error(error);
      alert('No se pudo exportar la base de datos.');
    }
  });

  // Importar y restaurar un archivo .sqlite
  document.getElementById('inputImportarSQLite')?.addEventListener('change', async (e) => {
    const archivo = e.target.files[0];
    if (!archivo) return;
    try {
      const buffer = await archivo.arrayBuffer();
      const uint8Array = new Uint8Array(buffer);

      const header = new TextDecoder().decode(uint8Array.slice(0, 15));
      if (header !== 'SQLite format 3') {
        alert('Ese archivo no es una base SQLite válida.');
        return;
      }

      const SqlEngine = window.SQL || SQL;
      window.db = new SqlEngine.Database(uint8Array);
      await persistirEnOPFS(uint8Array);

      alert('Copia restaurada con éxito. Se va a recargar el panel.');
      location.reload();
    } catch (error) {
      console.error(error);
      alert('No se pudo importar el archivo SQLite.');
    }
  });

  function obtenerMovimientosUsuario() {
    const baseActiva = window.db || db;
    if (!baseActiva || !window.idUsuarioActivo) return [];

    const query = `
      SELECT fecha, categoria, descripcion, tipo_movimiento, metodo_pago, monto, url_comprobante
      FROM gastos
      WHERE activo = 1 AND id_usuario = ?
      ORDER BY fecha DESC`;

    try {
      const res = baseActiva.exec(query, [window.idUsuarioActivo]);
      if (!res || res.length === 0) return [];

      const columnas = res[0].columns;
      return res[0].values.map(fila => {
        const obj = {};
        columnas.forEach((col, i) => { obj[col] = fila[i]; });
        return obj;
      });
    } catch (err) {
      console.warn('No se pudo consultar la tabla de gastos:', err);
      return [];
    }
  }

  // Exportar reporte en CSV (compatible con Excel)
  document.getElementById('btnExportarCSV')?.addEventListener('click', () => {
    const movimientos = obtenerMovimientosUsuario();
    if (movimientos.length === 0) {
      alert('No hay gastos para exportar todavía.');
      return;
    }

    const headers = Object.keys(movimientos[0]);
    const filas = movimientos.map(row =>
      headers.map(h => `"${String(row[h] ?? '').replace(/"/g, '""')}"`).join(';')
    );

    const csvContenido = '\uFEFF' + [headers.join(';'), ...filas].join('\n');
    const blob = new Blob([csvContenido], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gastos_cuentas_claras_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Resumen imprimible (se guarda como PDF desde el diálogo de impresión)
  document.getElementById('btnReporteImprimible')?.addEventListener('click', () => {
    const movimientos = obtenerMovimientosUsuario();
    const usuario = window.nombreUsuarioActivo || 'Usuario';
    let totalGeneral = 0;

    const filasHTML = movimientos.map(m => {
      const monto = parseFloat(m.monto || 0);
      const esIngreso = m.tipo_movimiento === 'ingreso';
      totalGeneral += esIngreso ? monto : -monto;

      return `<tr>
        <td>${m.fecha || '-'}</td>
        <td>${m.categoria || '-'}</td>
        <td>${m.descripcion || '-'}</td>
        <td>${esIngreso ? 'Ingreso' : 'Egreso'}</td>
        <td>${m.metodo_pago || '-'}</td>
        <td style="text-align:right;">${esIngreso ? '+' : '-'}$${monto.toFixed(2)}</td>
      </tr>`;
    }).join('');

    const ventanaReporte = window.open('', '_blank');
    ventanaReporte.document.write(`
      <!DOCTYPE html>
      <html lang="es">
      <head>
        <meta charset="UTF-8">
        <title>Cuentas Claras - Resumen de gastos</title>
        <style>
          body { font-family: "Segoe UI", Arial, sans-serif; padding: 28px; color: #10292b; }
          h1 { font-family: Georgia, "Times New Roman", serif; font-size: 22px; margin-bottom: 4px; color: #0f766e; }
          .meta { color: #5d7d7a; font-size: 12px; margin-bottom: 20px; }
          .resumen { margin-bottom: 20px; padding: 12px 14px; background: #e9f0ee; border-left: 4px solid #0f766e; font-size: 14px; }
          table { width: 100%; border-collapse: collapse; font-size: 12px; }
          th, td { border-bottom: 1px solid #cfdcd8; padding: 8px; text-align: left; }
          th { background: #0f766e; color: #ffffff; }
          tr:nth-child(even) td { background: #f4f8f7; }
        </style>
      </head>
      <body>
        <h1>Cuentas Claras - Resumen de gastos</h1>
        <div class="meta">Cuenta: <strong>${usuario}</strong> | Emitido el ${new Date().toLocaleDateString('es-AR')}</div>
        <div class="resumen">
          <strong>Balance:</strong> ${totalGeneral < 0 ? "-" : ""}$${Math.abs(totalGeneral).toFixed(2)}
        </div>
        <table>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Categoría</th>
              <th>Detalle</th>
              <th>Tipo</th>
              <th>Forma de pago</th>
              <th style="text-align:right;">Importe</th>
            </tr>
          </thead>
          <tbody>
            ${filasHTML || '<tr><td colspan="6" style="text-align:center;">Todavía no hay gastos cargados.</td></tr>'}
          </tbody>
        </table>
        <script>window.onload = () => { window.print(); };<\/script>
      </body>
      </html>
    `);
    ventanaReporte.document.close();
  });

}); // Fin del listener principal de Dashboard.js