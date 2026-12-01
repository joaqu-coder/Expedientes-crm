/*
 * Impresión de Parques: listado y ficha, directo a papel (sin diálogo).
 *
 * Criterios de la especificación (2026-11-28), con el cambio del 2026-11-28:
 * imprime directo desde los botones, sin diálogo previo.
 *   CA-1  botón "Imprimir listado (N)" en Empresas; imprime el listado
 *   CA-2  botón "Imprimir" en la ficha; imprime esa empresa
 *   CA-3  el papel dice el parque activo
 *   CA-4  las filas del papel = las empresas visibles
 *   CA-5  filtrar por situación cambia el papel
 *   CA-6  sin empresas, el botón está deshabilitado
 *   CA-8  una fila por empresa, orden alfabético
 *   CA-9  el listado tiene solo Empresa, Representante, Teléfono y Mail
 *   CA-10 cada fila trae representante, teléfono y mail de su empresa
 *   CA-11 ninguna celda vacía (dice "Sin dato")
 *   CA-34 cada celda del listado lleva el centrado en línea (no depende de la hoja de estilos)
 *   CA-12 el listado va alineado: encabezados centrados; Empresa, Representante y Mail a la izquierda; Teléfono centrado
 *   CA-13 lotes libres en sección aparte, con su título y cantidad
 *   CA-14 lote libre sin superficie: "A revisar"
 *   CA-15 encabezado de tabla repetido en cada hoja; filas que no se cortan
 *   CA-16 lote con varias matrículas: todas en la ficha
 *   CA-17 contacto vacío: "Sin [campo] cargado"
 *   CA-18 ficha con bloques Empresa, Lotes y Contacto
 *   CA-19 en impresión sale solo el papel
 *   CA-20 listado apaisado; ficha vertical
 *   CA-21 papel en blanco y negro
 *   CA-22 imprimir no cambia los filtros de la pantalla
 *   CA-23 menú ⋮ y Ctrl+P imprimen directo: la ficha si hay una abierta, si no el listado
 *
 * Ajuste del 2026-11-30 (ficha de empresa en papel):
 *   CA-24 sin «Impreso el…» en el encabezado (la fecha no se imprime)
 *   CA-25 encabezado: «Parque Industrial de Güemes» (Salta: «Parque Industrial Salta»),
 *         «Ficha de empresa» y, abajo, el nombre de la empresa
 *   CA-26 sin líneas: ni bajo el encabezado ni bajo Empresa, Lotes y Contacto
 *   CA-27 cada etiqueta de Empresa y Contacto lleva dos puntos
 *   CA-28 jerarquía de tamaños: parque > título > sección > cuerpo
 *   CA-29 interlineado 1,5 en el cuerpo
 *   CA-30 entre bloques hay 1,5 veces el tamaño del cuerpo
 *   CA-31 una tabla de lotes larga puede partirse entre hojas (no se corre entera)
 *   CA-32 Empresa y Contacto no se parten entre hojas
 *   CA-33 ALIMENTOS SOFIA (22 lotes) sale en 2 hojas como mucho, no deja hoja casi vacía
 *
 * Ids que usa la implementación: #btnImprimirListado, #btnImprimirEmpresa,
 * #hojaImpresion (data-tipo, data-orientacion), .hoja-tabla, .hoja-lotes-libres,
 * .hoja-encabezado, .hoja-parque.
 *
 * Se corre con: npm run test:impresion
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let chromium;
try {
  ({ chromium } = await import('/opt/node22/lib/node_modules/playwright/index.mjs'));
} catch {
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    console.log('SKIP: Playwright no está disponible en este entorno.');
    process.exit(0);
  }
}

const HTML = fs.readFileSync(path.join(RAIZ, 'public/parques.html'), 'utf8');
const DATOS = JSON.parse(fs.readFileSync(path.join(RAIZ, 'parques.json'), 'utf8'));
const HEADER_JS = fs.readFileSync(path.join(RAIZ, 'public/header.js'), 'utf8');
const UI_KIT = fs.readFileSync(path.join(RAIZ, 'public/ui-kit.css'), 'utf8');
const DESIGN_SYSTEM = fs.readFileSync(path.join(RAIZ, 'public/design-system.css'), 'utf8');
const CONFIRMAR_JS = fs.readFileSync(path.join(RAIZ, 'public/confirmar-cambios.js'), 'utf8');

let fallas = 0;
const ok = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? '  OK   ' : '  FALLA') + ': ' + msg);
};

// ---- Datos de referencia, calculados desde parques.json ----
const delParque = (x, p) => (x.id_parque || 'guemes') === p;
const lotesDe = (p) => DATOS.lotes.filter((l) => delParque(l, p));
const empresasDe = (p) => DATOS.empresas.filter((e) => delParque(e, p));
const libresDe = (p) => lotesDe(p).filter((l) => !l.id_empresa);
const nombreEmp = (id) => (DATOS.empresas.find((e) => e.id_empresa === id) || {}).nombre_empresa;
// Cómo se llama cada parque en el papel (encabezado), no en los chips de pantalla.
const parqueEsperado = { guemes: 'Parque Industrial de Güemes', salta: 'Parque Industrial Salta' };

function servidor() {
  return http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url.startsWith('/api/')) {
      if (req.method === 'POST') {
        req.resume();
        req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(DATOS));
    }
    const estaticos = {
      '/header.js': ['application/javascript', HEADER_JS],
      '/modal-foco.js': ['application/javascript', fs.readFileSync(path.join(RAIZ, 'public/modal-foco.js'), 'utf8')],
      '/calendario.js': ['application/javascript', fs.readFileSync(path.join(RAIZ, 'public/calendario.js'), 'utf8')],
      '/ui-kit.css': ['text/css', UI_KIT],
      '/design-system.css': ['text/css', DESIGN_SYSTEM],
      '/confirmar-cambios.js': ['application/javascript', CONFIRMAR_JS],
    };
    if (estaticos[url]) {
      res.writeHead(200, { 'Content-Type': estaticos[url][0] });
      return res.end(estaticos[url][1]);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
  });
}

async function abrirParques(browser, puerto, viewport) {
  const server = servidor();
  await new Promise((r) => server.listen(puerto, r));
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('alert: ' + d.message()); await d.dismiss(); });
  await page.goto(`http://localhost:${puerto}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
  // Contamos las llamadas a imprimir y guardamos la hoja que había en ese momento.
  await page.evaluate(() => {
    window.__impresiones = 0;
    window.__hojaAlImprimir = null;
    window.print = () => {
      window.__impresiones++;
      const h = document.getElementById('hojaImpresion');
      window.__hojaAlImprimir = h ? { tipo: h.dataset.tipo, orientacion: h.dataset.orientacion } : null;
    };
  });
  return { server, context, page, problemas };
}


// El tag «Filtros» cierra su panel por defecto (y al recargar). Abrirlo es
// idempotente: si ya está abierto, no hace nada.
async function abrirFiltros(page, vista) {
  const btn = page.locator('#btnFiltros');
  if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
}

// Elige un chip del filtro de situación (valor vacío = «Todos los estados»).
async function elegirSituacion(page, valor) {
  await page.click(`#filterEstadoEmpresas [data-valor="${valor}"]`);
}

async function cambiarParque(page, nombre) {
  await abrirFiltros(page, 'Empresas');
  await page.locator('[data-parque-switch]:visible [data-parque]', { hasText: nombre }).click();
  await page.waitForTimeout(200);
}

// Lee el papel del DOM (aunque esté oculto en pantalla).
async function leerHoja(page) {
  return page.evaluate(() => {
    const h = document.getElementById('hojaImpresion');
    if (!h) return null;
    const filas = (sel) => Array.from(h.querySelectorAll(sel)).map((tr) => Array.from(tr.children).map((td) => td.textContent.trim()));
    return {
      tipo: h.dataset.tipo,
      orientacion: h.dataset.orientacion,
      parque: (h.querySelector('.hoja-parque') || {}).textContent || '',
      meta: (h.querySelector('.hoja-meta') || {}).textContent || '',
      filasListado: filas(':scope > .hoja-tabla tbody tr'),
      encabezados: Array.from(h.querySelectorAll(':scope > .hoja-tabla thead th')).map((th) => th.textContent.trim()),
      texto: h.textContent,
      html: h.outerHTML,
    };
  });
}

// Centrado del texto en el papel (media print): para cada celda con texto,
// el centro del texto tiene que caer en el centro de la celda (±2px).
// Se mide con Range sobre el texto, no con el valor de text-align.
async function centradoEnPapel(page) {
  // Se mide con el ancho del papel, no con el de la pantalla: A4 apaisado con
  // márgenes de 12 mm son 1032 px a 96 dpi, también en un celular.
  const pantalla = page.viewportSize();
  await page.setViewportSize({ width: 1032, height: pantalla.height });
  await page.evaluate(() => document.body.classList.add('imprimiendo'));
  await page.emulateMedia({ media: 'print' });
  const resultado = await page.evaluate(() => {
    const h = document.getElementById('hojaImpresion');
    const celdas = Array.from(h.querySelectorAll('.hoja-tabla th, .hoja-tabla td')).filter((c) => c.textContent.trim());
    const fuera = [];
    let alineadas = 0;
    for (const c of celdas) {
      const rango = document.createRange();
      rango.selectNodeContents(c);
      const t = rango.getBoundingClientRect();
      const b = c.getBoundingClientRect();
      const texto = `"${c.textContent.trim().slice(0, 24)}"`;
      // Columnas de datos de empresas: Empresa, Representante y Mail van a la
      // izquierda (el texto arranca en el borde izquierdo de la celda); el resto
      // va centrado en su columna. Los encabezados van centrados.
      const enEmpresas = c.closest('.hoja-tabla-empresas');
      const aIzquierda = enEmpresas && c.tagName === 'TD' && c.cellIndex !== 2;
      if (aIzquierda) {
        const corrimiento = t.left - b.left;
        if (corrimiento >= 0 && corrimiento <= 24) alineadas++;
        else fuera.push(`${texto} (a la izquierda: ${corrimiento.toFixed(1)}px del borde)`);
        continue;
      }
      const desvio = Math.abs((t.left + t.right) / 2 - (b.left + b.right) / 2);
      if (desvio <= 2) alineadas++;
      else fuera.push(`${texto} (${desvio.toFixed(1)}px)`);
    }
    return { total: celdas.length, alineadas, fuera };
  });
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => document.body.classList.remove('imprimiendo'));
  await page.setViewportSize(pantalla);
  return resultado;
}

// Simula el papel: body.imprimiendo + media print, como lo ve el navegador al imprimir.
async function estadoEnPapel(page) {
  await page.evaluate(() => document.body.classList.add('imprimiendo'));
  await page.emulateMedia({ media: 'print' });
  const estado = await page.evaluate(() => {
    const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const h = document.getElementById('hojaImpresion');
    const thead = h && h.querySelector('.hoja-tabla thead');
    const colores = [];
    h && h.querySelectorAll('*').forEach((el) => {
      const c = getComputedStyle(el).color.match(/\d+/g);
      if (c && !(c[0] === c[1] && c[1] === c[2])) colores.push(el.tagName + ':' + getComputedStyle(el).color);
    });
    return {
      papel: vis(h),
      barra: vis(document.querySelector('.app-header, .header-global')),
      pestanas: vis(document.getElementById('viewEmpresas')),
      botones: vis(document.getElementById('btnMenu')),
      theadRepite: !!thead && getComputedStyle(thead).display === 'table-header-group',
      filaPartida: Array.from(h ? h.querySelectorAll('tbody tr') : []).some((tr) => getComputedStyle(tr).breakInside !== 'avoid'),
      colores,
      pagina: h ? getComputedStyle(h).getPropertyValue('page').trim() : '',
    };
  });
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => document.body.classList.remove('imprimiendo'));
  return estado;
}

// Medidas del papel de la ficha en media print: líneas, dos puntos, tamaños,
// interlineado y separación entre bloques. Se leen con getComputedStyle, así
// que miden lo que el navegador va a imprimir, no lo que dice el CSS.
async function medidasEnPapel(page) {
  await page.evaluate(() => document.body.classList.add('imprimiendo'));
  await page.emulateMedia({ media: 'print' });
  const medidas = await page.evaluate(() => {
    const h = document.getElementById('hojaImpresion');
    const px = (el) => (el ? parseFloat(getComputedStyle(el).fontSize) : NaN);
    const ancho = (el) => (el ? parseFloat(getComputedStyle(el).borderBottomWidth) || 0 : 0);
    const titulos = Array.from(h.querySelectorAll('h2'));
    const dts = Array.from(h.querySelectorAll('.hoja-datos dt'));
    const dd = h.querySelector('.hoja-datos dd');
    const bloques = Array.from(h.querySelectorAll('.hoja-bloque'));
    const fsCuerpo = dd ? parseFloat(getComputedStyle(dd).fontSize) : NaN;
    const lh = dd ? parseFloat(getComputedStyle(dd).lineHeight) : NaN;
    const tituloLotes = titulos.find((t) => t.textContent.trim() === 'Lotes');
    return {
      romperLotes: tituloLotes ? getComputedStyle(tituloLotes.parentElement).breakInside : 'sin sección Lotes',
      romperDatos: Array.from(h.querySelectorAll('.hoja-datos')).map((d) => getComputedStyle(d).breakInside),
      bordesEncabezado: ancho(h.querySelector('.hoja-encabezado')),
      bordesTitulos: titulos.map(ancho),
      etiquetas: dts.map((dt) => getComputedStyle(dt, '::after').content.replace(/["']/g, '')),
      px: { parque: px(h.querySelector('.hoja-parque')), titulo: px(h.querySelector('.hoja-titulo')), seccion: px(titulos[0]), cuerpo: fsCuerpo },
      interlineado: lh / fsCuerpo,
      separacion: bloques[1] ? parseFloat(getComputedStyle(bloques[1]).marginTop) : NaN,
    };
  });
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => document.body.classList.remove('imprimiendo'));
  return medidas;
}

async function correrTodo(viewport, puerto) {
  const etiqueta = viewport.width >= 1000 ? 'DESKTOP' : 'MOBILE';
  console.log(`\n=== IMPRESIÓN PARQUES (${etiqueta} ${viewport.width}x${viewport.height}) ===`);
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const { server, context, page, problemas } = await abrirParques(browser, puerto, viewport);

  try {
    const visiblesEmpresas = () => page.locator('#empresasList .emp-tile').count();

    // ---------- CA-1 / CA-4: listado ----------
    // Ya no hay botón en la barra de filtros (2026-11-28): el listado sale del
    // menú ⋮ («Imprimir...» sin ficha abierta).
    ok(await page.locator('#btnImprimirListado').count() === 0, 'CA-1: no hay botón "Imprimir listado" en la barra de filtros');
    const visibles = await visiblesEmpresas();
    const btnListado = {
      click: async () => {
        await page.locator('#btnMenu').click();
        await page.locator('.app-menu__item', { hasText: 'Imprimir' }).click().catch(() => {});
      },
    };
    await btnListado.click();
    await page.waitForTimeout(150);
    let hoja = await leerHoja(page);
    const impresos1 = await page.evaluate(() => window.__impresiones);
    ok(impresos1 === 1 && hoja && hoja.tipo === 'listado', 'CA-1: "Imprimir listado" manda el listado a imprimir directo (sin diálogo)');
    ok(hoja && hoja.filasListado.length === visibles,
      `CA-4: las filas del papel coinciden con las empresas visibles (${hoja ? hoja.filasListado.length : 0} de ${visibles})`);

    // ---------- CA-3: parque ----------
    ok(hoja && hoja.parque === parqueEsperado.guemes, `CA-3: el papel dice el parque activo ("${hoja && hoja.parque}")`);

    // ---------- CA-5: filtro por situación ----------
    await abrirFiltros(page, 'Empresas');
    const hayActiva = await page.locator('#filterEstadoEmpresas [data-valor="Activa"]').count();
    if (hayActiva) {
      await elegirSituacion(page, 'Activa').catch(() => {});
      await page.waitForTimeout(150);
      await btnListado.click().catch(() => {});
      await page.waitForTimeout(150);
      const hojaActiva = await leerHoja(page);
      // El listado ya no tiene columna Situación: se compara la cantidad con la
      // pantalla filtrada (y que sea menos que sin filtro).
      const visiblesActiva = await visiblesEmpresas();
      const soloActivas = hojaActiva && hojaActiva.filasListado.length > 0 &&
        hojaActiva.filasListado.length === visiblesActiva && visiblesActiva < visibles;
      ok(soloActivas, `CA-5: con el filtro "Activa", el papel trae solo esas empresas (${hojaActiva && hojaActiva.filasListado.length} filas; ${visiblesActiva} visibles de ${visibles})`);
      await elegirSituacion(page, '').catch(() => {});
      await page.waitForTimeout(150);
    } else {
      ok(false, 'CA-5: existe la opción "Activa" en el filtro de situación');
    }

    // ---------- CA-22: imprimir no cambia la pantalla ----------
    const filtroAntes = await page.locator('#filterEstadoEmpresas [aria-pressed="true"]').getAttribute('data-valor');
    const cantAntes = await visiblesEmpresas();
    await btnListado.click().catch(() => {});
    await page.waitForTimeout(150);
    const filtroDespues = await page.locator('#filterEstadoEmpresas [aria-pressed="true"]').getAttribute('data-valor');
    const cantDespues = await visiblesEmpresas();
    ok(filtroAntes === filtroDespues && cantAntes === cantDespues, 'CA-22: imprimir no cambia el filtro ni la cantidad de empresas visibles');

    // ---------- CA-6: sin empresas, deshabilitado ----------
    await page.fill('#searchEmpresas', 'zzzz-sin-resultados-zzzz');
    await page.waitForTimeout(250);
    const antes = await page.evaluate(() => window.__impresiones);
    await btnListado.click();
    await page.waitForTimeout(150);
    const despues = await page.evaluate(() => window.__impresiones);
    ok(antes === despues, 'CA-6: sin empresas en la lista, imprimir desde el menú no manda nada al papel');
    await page.fill('#searchEmpresas', '');
    await page.waitForTimeout(150);

    // Dejamos el listado completo en el papel para el resto de los chequeos.
    await btnListado.click().catch(() => {});
    await page.waitForTimeout(150);
    hoja = await leerHoja(page);
    const filas = hoja ? hoja.filasListado : [];

    // ---------- CA-8 a CA-12: contenido del listado ----------
    const encabezadosEsperados = ['Empresa', 'Representante', 'Teléfono', 'Mail'];
    ok(hoja && JSON.stringify(hoja.encabezados) === JSON.stringify(encabezadosEsperados),
      `CA-9: el listado tiene solo Empresa, Representante, Teléfono y Mail (dice ${JSON.stringify(hoja && hoja.encabezados)})`);

    if (filas.length) {
      const nombres = filas.map((f) => f[0]);
      const orden = [...nombres].sort((a, b) => a.localeCompare(b));
      ok(JSON.stringify(nombres) === JSON.stringify(orden), 'CA-8: las filas están en orden alfabético');
      ok(nombres.length === visibles, `CA-8: una fila por empresa (${nombres.length} filas, ${visibles} visibles)`);

      // Cada fila = [empresa, representante, teléfono, mail] según parques.json.
      const esperados = new Map(empresasDe('guemes').map((e) => [e.nombre_empresa, [
        e.nombre_empresa,
        [e.contacto_nombre, e.cargo].map((v) => String(v ?? '').trim()).filter(Boolean).join(' · ') || 'Sin dato',
        String(e.telefono ?? '').trim() || 'Sin dato',
        String(e.mail ?? '').trim() || 'Sin dato',
      ]]));
      const malas = filas.filter((f) => JSON.stringify(esperados.get(f[0])) !== JSON.stringify(f));
      ok(malas.length === 0,
        `CA-10: cada fila trae representante, teléfono y mail de su empresa (${malas.length} no coinciden${malas[0] ? ': ' + JSON.stringify(malas[0]) : ''})`);

      const vacias = filas.flat().filter((c) => c === '');
      ok(vacias.length === 0, `CA-11: ninguna celda vacía (${vacias.length} vacías)`);
    } else {
      for (const c of ['CA-8: orden alfabético', 'CA-8: una fila por empresa', 'CA-10: representante, teléfono y mail', 'CA-11: sin celdas vacías']) {
        ok(false, c + ' (no se verifica: el listado no tiene filas)');
      }
    }

    // ---------- CA-13 / CA-14: lotes libres ----------
    const libres = libresDe('guemes');
    const tieneSeccion = hoja && hoja.html.includes('hoja-lotes-libres');
    ok(tieneSeccion, 'CA-13: el papel tiene la sección de lotes libres');
    if (tieneSeccion) {
      const titulo = `Lotes libres (${libres.length})`;
      ok(hoja.texto.includes(titulo), `CA-13: título "${titulo}"`);
    } else {
      ok(false, 'CA-13: el papel tiene la sección de lotes libres');
    }

    // ---------- CA-20 / CA-19 / CA-21 / CA-15: el listado en papel ----------
    ok(hoja && hoja.tipo === 'listado' && hoja.orientacion === 'apaisada', 'CA-20: el listado sale apaisado');
    const papelListado = await estadoEnPapel(page);
    ok(papelListado.papel && !papelListado.barra && !papelListado.pestanas && !papelListado.botones,
      'CA-19: en impresión solo sale el papel (sin barra, pestañas ni botones)');
    ok(papelListado.colores.length === 0, `CA-21: texto en escala de grises (${papelListado.colores.length} con color: ${papelListado.colores.slice(0, 2).join(', ')})`);
    ok(papelListado.theadRepite && !papelListado.filaPartida && filas.length > 0,
      'CA-15: el encabezado de la tabla se repite y ninguna fila se corta entre hojas');

    // ---------- CA-34: la alineación va en cada celda, no en la hoja de estilos ----------
    // Una alineación que depende de una regla de hoja de estilos se pierde si el
    // navegador no la aplica al imprimir. Por eso va en la celda: encabezados
    // centrados; Empresa, Representante y Mail a la izquierda; Teléfono centrado.
    const sinAlineacionEnCelda = await page.evaluate(() => Array.from(
      document.querySelectorAll('#hojaImpresion .hoja-tabla-empresas tr')
    ).flatMap((tr) => Array.from(tr.children)).filter((c) => {
      const esperado = c.tagName === 'TH' ? 'center'
        : (c.cellIndex === 2 ? 'center' : 'left');
      return c.style.textAlign !== esperado;
    }).map((c) => c.textContent.trim().slice(0, 20)));
    ok(sinAlineacionEnCelda.length === 0,
      `CA-34: cada celda del listado lleva su alineación en línea (${sinAlineacionEnCelda.length} sin ella: ${sinAlineacionEnCelda.slice(0, 3).join(', ')})`);

    // ---------- CA-12: listado alineado (encabezados centrados; datos según columna) ----------
    const centrado = await centradoEnPapel(page);
    ok(centrado.total > 0 && centrado.fuera.length === 0,
      `CA-12: cada celda va en su alineación (encabezados y Teléfono centrados; Empresa, Representante y Mail a la izquierda) (${centrado.alineadas} de ${centrado.total}${centrado.fuera.length ? '; fuera: ' + centrado.fuera.slice(0, 3).join(', ') : ''})`);

    // ---------- Ficha: CA-2, CA-16, CA-17, CA-18, CA-20 ----------
    // Ficha de una empresa de Güemes: bloques y datos.
    const empresaFicha = empresasDe('guemes')[0];
    await page.locator('#empresasList .emp-tile', { hasText: empresaFicha.nombre_empresa }).first().click().catch(() => {});
    await page.waitForTimeout(250);
    const btnFicha = page.locator('#btnImprimirEmpresa');
    ok(await btnFicha.count() === 1, 'CA-2: con una ficha abierta aparece el botón "Imprimir"');
    await btnFicha.click().catch(() => {});
    await page.waitForTimeout(150);
    const ficha = await leerHoja(page);
    ok(ficha && ficha.tipo === 'empresa' && ficha.orientacion === 'vertical', 'CA-2 / CA-20: la ficha sale vertical, de esa empresa');
    if (ficha) {
      ok(['Empresa', 'Lotes', 'Contacto'].every((t) => ficha.html.includes(`<h2>${t}</h2>`)),
        'CA-18: la ficha tiene los bloques Empresa, Lotes y Contacto');
      ok(ficha.texto.includes(empresaFicha.nombre_empresa), 'CA-2: la ficha es de la empresa abierta');

      // Ajuste del 2026-11-30: encabezado, líneas, dos puntos, tamaños y espacios.
      ok(!ficha.texto.includes('Impreso'), 'CA-24: el papel no dice "Impreso el…"');
      ok(ficha.parque === parqueEsperado.guemes, `CA-25: el encabezado dice "${parqueEsperado.guemes}" (dice "${ficha.parque}")`);
      ok(ficha.html.includes('<div class="hoja-titulo">Ficha de empresa</div>'), 'CA-25: debajo del parque, "Ficha de empresa"');
      ok(ficha.meta === empresaFicha.nombre_empresa, `CA-25: debajo, el nombre de la empresa (dice "${ficha.meta}")`);

      const m = await medidasEnPapel(page);
      ok(m.bordesEncabezado === 0 && m.bordesTitulos.every((b) => b === 0),
        `CA-26: sin líneas bajo el encabezado ni bajo Empresa, Lotes y Contacto (anchos: ${[m.bordesEncabezado, ...m.bordesTitulos].join(', ')})`);
      ok(m.etiquetas.length === 9 && m.etiquetas.every((c) => c === ':'),
        `CA-27: cada etiqueta lleva dos puntos (${m.etiquetas.length} etiquetas: ${m.etiquetas.join(' ')})`);
      const p = m.px;
      ok(p.parque > p.titulo && p.titulo > p.seccion && p.seccion > p.cuerpo,
        `CA-28: jerarquía parque > título > sección > cuerpo (${p.parque}px > ${p.titulo}px > ${p.seccion}px > ${p.cuerpo}px)`);
      ok(Math.abs(m.interlineado - 1.5) < 0.01, `CA-29: interlineado 1,5 (es ${m.interlineado.toFixed(2)})`);
      ok(m.romperLotes !== 'avoid', `CA-31: la sección Lotes puede partirse entre hojas (break-inside: ${m.romperLotes})`);
      ok(m.romperDatos.length === 2 && m.romperDatos.every((b) => b === 'avoid'),
        `CA-32: Empresa y Contacto no se parten entre hojas (${m.romperDatos.join(', ')})`);
      ok(Math.abs(m.separacion / p.cuerpo - 1.5) < 0.02,
        `CA-30: entre bloques hay 1,5 veces el tamaño del cuerpo (${m.separacion}px = ${(m.separacion / p.cuerpo).toFixed(2)} × cuerpo)`);
    }
    const papelFicha = await estadoEnPapel(page);
    ok(papelFicha.pagina === 'ficha', `CA-20: la ficha usa la página vertical (page: "${papelFicha.pagina}")`);
    ok(papelFicha.colores.length === 0, 'CA-21: la ficha también va en blanco y negro');
    ok(papelFicha.papel && !papelFicha.barra, 'CA-19: en la ficha impresa no sale la barra ni la pantalla');

    // Cerramos la ficha con Escape antes de seguir.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // CA-33: una ficha con tabla de lotes larga no deja una hoja casi vacía.
    // Se mide el PDF real con pdfinfo (poppler); sin pdfinfo no se puede contar.
    const cantLotes = (e) => lotesDe('guemes').filter((l) => l.id_empresa === e.id_empresa).length;
    const larga = empresasDe('guemes').find((e) => cantLotes(e) >= 15);
    if (larga) {
      await page.locator('#empresasList .emp-tile', { hasText: larga.nombre_empresa }).first().click().catch(() => {});
      await page.waitForTimeout(250);
      await page.locator('#btnImprimirEmpresa').click().catch(() => {});
      await page.waitForTimeout(100);
      const fl = await leerHoja(page);
      ok(fl && fl.texto.includes(larga.nombre_empresa), `CA-33: ficha de "${larga.nombre_empresa}" (${cantLotes(larga)} lotes) preparada`);
      await page.evaluate(() => document.body.classList.add('imprimiendo'));
      await page.emulateMedia({ media: 'print' });
      const pdf = await page.pdf({ preferCSSPageSize: true });
      await page.emulateMedia({ media: 'screen' });
      await page.evaluate(() => document.body.classList.remove('imprimiendo'));
      const archivo = path.join(os.tmpdir(), `ficha-larga-${process.pid}-${viewport.width}.pdf`);
      fs.writeFileSync(archivo, pdf);
      let hojas = null;
      try {
        const salida = execFileSync('pdfinfo', [archivo], { encoding: 'utf8' });
        hojas = Number((salida.match(/^Pages:\s+(\d+)/m) || [])[1]);
      } catch {
        console.log('  SKIP : CA-33 no se contó: pdfinfo no está disponible en este entorno');
      } finally {
        fs.rmSync(archivo, { force: true });
      }
      if (hojas !== null) {
        ok(hojas <= 2, `CA-33: "${larga.nombre_empresa}" sale en ${hojas} hojas (máximo 2; antes salía en 3 con hoja 1 casi vacía)`);
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    } else {
      ok(false, 'CA-33: hay una empresa de Güemes con 15 o más lotes para verificar');
    }

    // CA-17 en otra ficha: contacto incompleto.
    const sinContacto = empresasDe('guemes').find((e) => !e.telefono || !e.mail);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    if (sinContacto) {
      await page.locator('#empresasList .emp-tile', { hasText: sinContacto.nombre_empresa }).first().click().catch(() => {});
      await page.waitForTimeout(250);
      await page.locator('#btnImprimirEmpresa').click().catch(() => {});
      await page.waitForTimeout(150);
      const fichaCont = await leerHoja(page);
      const faltante = !sinContacto.telefono ? 'Sin teléfono cargado' : 'Sin mail cargado';
      ok(fichaCont && fichaCont.texto.includes(faltante), `CA-17: contacto incompleto de "${sinContacto.nombre_empresa}" dice "${faltante}"`);
    } else {
      ok(false, 'CA-17: hay una empresa de Güemes con contacto incompleto para verificar');
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // ---------- CA-23: menú ⋮ y Ctrl+P ----------
    const antesMenu = await page.evaluate(() => window.__impresiones);
    await page.click('#btnMenu');
    await page.waitForTimeout(150);
    await page.locator('.app-menu__item', { hasText: 'Imprimir' }).click().catch(() => {});
    await page.waitForTimeout(200);
    const despuesMenu = await page.evaluate(() => window.__impresiones);
    const tipoMenu = await page.evaluate(() => window.__hojaAlImprimir && window.__hojaAlImprimir.tipo);
    ok(despuesMenu === antesMenu + 1 && tipoMenu === 'listado', 'CA-23: "Imprimir..." del menú sin ficha abierta imprime el listado directo');

    const antesCtrl = await page.evaluate(() => window.__impresiones);
    await page.keyboard.press('Control+p');
    await page.waitForTimeout(200);
    const despuesCtrl = await page.evaluate(() => window.__impresiones);
    ok(despuesCtrl === antesCtrl + 1, 'CA-23: Ctrl+P imprime directo (sin pasar por el diálogo nativo de la pantalla)');

    // Con una ficha abierta, el menú imprime esa ficha.
    await page.locator('#empresasList .emp-tile', { hasText: empresaFicha.nombre_empresa }).first().click().catch(() => {});
    await page.waitForTimeout(250);
    const antesFicha = await page.evaluate(() => window.__impresiones);
    await page.keyboard.press('Control+p');
    await page.waitForTimeout(200);
    const tipoFicha = await page.evaluate(() => window.__hojaAlImprimir && window.__hojaAlImprimir.tipo);
    ok((await page.evaluate(() => window.__impresiones)) === antesFicha + 1 && tipoFicha === 'empresa',
      'CA-23: Ctrl+P con una ficha abierta imprime esa empresa');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // ---------- Parque separado: Salta ----------
    await abrirFiltros(page, 'Empresas');
    const haySalta = await page.locator('[data-parque-switch]:visible [data-parque]', { hasText: 'Salta' }).count();
    if (haySalta) {
      await cambiarParque(page, 'Salta');
      await btnListado.click().catch(() => {});
      await page.waitForTimeout(150);
      const hojaSalta = await leerHoja(page);
      const nombresSalta = empresasDe('salta').map((e) => e.nombre_empresa);
      const soloSalta = hojaSalta && hojaSalta.filasListado.length > 0 &&
        hojaSalta.filasListado.every((f) => nombresSalta.includes(f[0]));
      ok(soloSalta, `parque: el listado de Salta tiene filas y ninguna es de Güemes (${hojaSalta && hojaSalta.filasListado.length} filas)`);
      ok(hojaSalta && hojaSalta.parque === parqueEsperado.salta, `parque: el papel de Salta dice "${parqueEsperado.salta}" (dice "${hojaSalta && hojaSalta.parque}")`);
      const visiblesSalta = await visiblesEmpresas();
      ok(hojaSalta && hojaSalta.filasListado.length === visiblesSalta,
        `borde: el listado de Salta tiene todas las empresas visibles (${hojaSalta && hojaSalta.filasListado.length} de ${visiblesSalta})`);
    } else {
      ok(false, 'parque: existe el selector de parque con "Salta"');
    }

    // ---------- Salta: fichas con varias matrículas (CA-16) y superficie faltante (CA-14) ----------
    if (haySalta) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      const multi = empresasDe('salta').find((e) => lotesDe('salta').some((l) => l.id_empresa === e.id_empresa && Array.isArray(l.matriculas) && l.matriculas.length > 1));
      if (multi) {
        await page.locator('#empresasList .emp-tile', { hasText: multi.nombre_empresa }).first().click().catch(() => {});
        await page.waitForTimeout(250);
        await page.locator('#btnImprimirEmpresa').click().catch(() => {});
        await page.waitForTimeout(150);
        const fm = await leerHoja(page);
        const lote = lotesDe('salta').find((l) => l.id_empresa === multi.id_empresa && Array.isArray(l.matriculas) && l.matriculas.length > 1);
        const m2 = String(lote.matriculas[1].matricula);
        ok(fm && fm.texto.includes(m2), `CA-16: en Salta, "${multi.nombre_empresa}" muestra todas sus matrículas (falta ${m2})`);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
      } else {
        ok(false, 'CA-16: hay un lote con varias matrículas en Salta para verificar');
      }
      const conSupFaltante = lotesDe('salta').find((l) => l.id_empresa && l.superficie_m2 == null);
      const titularSup = conSupFaltante && empresasDe('salta').find((e) => e.id_empresa === conSupFaltante.id_empresa);
      if (titularSup) {
        await page.locator('#empresasList .emp-tile', { hasText: titularSup.nombre_empresa }).first().click().catch(() => {});
        await page.waitForTimeout(250);
        await page.locator('#btnImprimirEmpresa').click().catch(() => {});
        await page.waitForTimeout(150);
        const fs2 = await leerHoja(page);
        ok(fs2 && fs2.texto.includes('A revisar'), `CA-14: en la ficha de "${titularSup.nombre_empresa}", el lote sin superficie dice "A revisar"`);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
      } else {
        ok(false, 'CA-14: hay un lote de empresa sin superficie en Salta para verificar');
      }
    }

    ok(problemas.length === 0, 'sin errores de página ni diálogos nativos' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  } catch (e) {
    ok(false, 'excepción durante el recorrido: ' + e.message);
  } finally {
    await browser.close();
    server.close();
  }
}

await correrTodo({ width: 1440, height: 900 }, 8780);
await correrTodo({ width: 390, height: 844 }, 8781);

console.log(fallas === 0 ? '\nImpresión Parques: todos los criterios OK' : `\nImpresión Parques: ${fallas} fallas`);
process.exit(fallas === 0 ? 0 : 1);
