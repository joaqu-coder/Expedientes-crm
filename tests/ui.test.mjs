/*
 * Test de UI contra un navegador real (Chromium vía Playwright).
 *
 * Levanta un server local que imita al Worker, así no toca producción ni la
 * red. Corre el mismo recorrido en desktop y en mobile porque los bugs del
 * 2026-09-28 eran específicos de un viewport.
 *
 * Los tests unitarios no encontraron ninguno de esos cuatro bugs: todos
 * aparecieron solo al abrir la página. Por eso este archivo existe.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Playwright viene como paquete global en el entorno de Claude Code on the web.
let chromium;
try {
  ({ chromium } = await import('/opt/node22/lib/node_modules/playwright/index.mjs'));
} catch {
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    console.log('SKIP: Playwright no está disponible en este entorno.');
    console.log('      Los demás tests (test:ids, test:worker) no lo necesitan.');
    process.exit(0);
  }
}

const HTML = fs.readFileSync(path.join(RAIZ, 'public/seguimiento.html'), 'utf8');
// Las 4 apps cargan el header común con <script src="/header.js">, así que los
// servidores de prueba tienen que servirlo o la página queda sin cabecera.
const HEADER_JS = fs.readFileSync(path.join(RAIZ, 'public/header.js'), 'utf8');
const UI_KIT = fs.readFileSync(path.join(RAIZ, 'public/ui-kit.css'), 'utf8');
const DESIGN_SYSTEM = fs.readFileSync(path.join(RAIZ, 'public/design-system.css'), 'utf8');
// La tarjeta «¿Desea guardar los cambios?» también es compartida: sin este
// archivo, el <script> cae al HTML de relleno y la página tira SyntaxError.
const CONFIRMAR_JS = fs.readFileSync(path.join(RAIZ, 'public/confirmar-cambios.js'), 'utf8');
// Los dos archivos compartidos por las 5 páginas. Si el server de un test no
// los sirve, esa pantalla corre sin header, sin botones con estilo y sin la
// lupa de la búsqueda — y el test falla por una razón que no es la que
// estaba probando.
function servirJsPublico(req, res) {
  if (!req.url.endsWith('.js')) return false;
  const ruta = path.join(RAIZ, 'public', req.url.split('?')[0]);
  if (!fs.existsSync(ruta)) return false;
  res.writeHead(200, { 'Content-Type': 'text/javascript' });
  res.end(fs.readFileSync(ruta));
  return true;
}
function servirHeaderJs(req, res) {
  // calendario.js (feriados de Seguimiento y Proyectos) y modal-foco.js (foco de
  // los modales de Parques y Resoluciones) también son compartidos: si no se sirven,
  // la página tira ReferenceError y el test falla por el server.
  for (const f of ['calendario.js', 'plazos.js', 'modal-foco.js']) {
    if (req.url.startsWith('/' + f)) {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(path.join(RAIZ, 'public', f), 'utf8'));
      return true;
    }
  }
  // design-system.css es dependencia DURA de ui-kit.css desde el 2026-10-19:
  // los --ui-* ya no tienen valor de respaldo, los leen de los --ds-*. Si un
  // server de prueba no lo sirve, los botones salen sin alto y sin radio y el
  // test falla por el server, no por el código.
  if (req.url.startsWith('/design-system.css')) {
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
    res.end(DESIGN_SYSTEM);
    return true;
  }
  if (req.url.startsWith('/ui-kit.css')) {
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
    res.end(UI_KIT);
    return true;
  }
  if (req.url.startsWith('/confirmar-cambios.js')) {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(CONFIRMAR_JS);
    return true;
  }
  if (!req.url.startsWith('/header.js')) return false;
  res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
  res.end(HEADER_JS);
  return true;
}
const NUMERO = '363 – 1254/2026-01'; // guión medio a propósito: la app debe normalizarlo

let fallas = 0;
// La configuración y "Actualizar datos" viven ahora en el menú ⋮ del header
// común (header.js), no en botones sueltos de cada pantalla.
async function abrirDesdeMenu(page, etiqueta) {
  await page.click('#btnMenu');
  await page.waitForTimeout(150);
  await page.locator('.app-menu__item', { hasText: etiqueta }).click();
  await page.waitForTimeout(250);
}

const ok = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? '  OK   ' : '  FALLA') + ': ' + msg);
};

function levantarServer(puerto) {
  let ultimoPost = null;
  const ctl = { fallar: false, codigoFalla: 500, demoraMs: 0, posts: 0, datos: null };
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/sync')) {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const responder = () => {
            if (ctl.fallar) {
              res.writeHead(ctl.codigoFalla, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ error: 'simulado' }));
            }
            ultimoPost = JSON.parse(body);
            ctl.posts++;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          };
          ctl.demoraMs ? setTimeout(responder, ctl.demoraMs) : responder();
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(ctl.datos || ultimoPost || { expedientes: [], areas: [], responsables: [] }));
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
  });
  return { server, ctl, getUltimoPost: () => ultimoPost };
}

async function recorrido(nombre, viewport, puerto) {
  console.log(`\n=== ${nombre} (${viewport.width}x${viewport.height}) ===`);

  const ctx = levantarServer(puerto);
  await new Promise((r) => ctx.server.listen(puerto, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('alert: ' + d.message()); await d.dismiss(); });

  await page.goto(`http://localhost:${puerto}/`, { waitUntil: 'networkidle' });

  // Un solo panel de configuración: el popup. El inline del sidebar se eliminó
  // porque duplicaba los id y dejaba al popup sin efecto.
  ok((await page.locator('text=Configuración').count()) === 1, 'hay un solo bloque "Configuración"');
  ok(!(await page.locator('#configOverlay').isVisible()), 'el popup arranca cerrado');

  await abrirDesdeMenu(page, 'Áreas y agentes');
  ok(await page.locator('#configOverlay').isVisible(), 'el popup abre con el engranaje');

  const areasAntes = await page.locator('#areasConfigList .config-item').count();
  ok(areasAntes > 0, `el popup lista las áreas (${areasAntes}) — quedaba vacío con los id duplicados`);

  await page.fill('#inputArea', 'Área de Prueba');
  await page.locator('#areasConfigList + .config-input-group button').click();
  await page.waitForTimeout(300);
  ok((await page.locator('#areasConfigList .config-item').count()) === areasAntes + 1,
     'agregar un área desde el popup funciona');

  await page.fill('#inputResponsable', 'Joaquín Pérez');
  await page.locator('#responsablesConfigList + .config-input-group button').click();
  await page.waitForTimeout(300);
  ok((await page.locator('#responsablesConfigList .config-item').count()) > 0,
     'agregar un responsable desde el popup funciona');

  await page.click('#configClose');
  await page.waitForTimeout(300);
  ok(!(await page.locator('#configOverlay').isVisible()), 'el popup cierra con la cruz');

  // El bug reportado: en desktop no se podía crear un expediente.
  ok(await page.locator('#fabNuevo').isVisible(), 'el botón + es visible (estaba oculto >=1024px)');
  await page.click('#fabNuevo');
  await page.waitForTimeout(300);
  ok(await page.locator('#modalOverlay').isVisible(), 'el modal de expediente abre');
  ok(await page.locator('#btnGuardar').isVisible(), 'el botón Guardar es visible');

  await page.fill('#numero', NUMERO);
  await page.fill('#tema', 'Expediente de prueba — Ñandú y café ☕');
  await page.fill('#fechaInicio', '2026-09-28');
  await page.fill('#diasPlazo', '10');
  await page.selectOption('#parque', { index: 1 });
  await page.selectOption('#area', { index: 1 });
  await page.selectOption('#responsable', { index: 1 });
  await page.click('#btnGuardar');
  await page.waitForTimeout(800);

  ok((await page.locator('#expedientesList').textContent()).includes('1254/2026'),
     'el expediente aparece en la lista tras guardar');

  const post = ctx.getUltimoPost();
  ok(post !== null, 'la app hizo POST a /api/sync al guardar');
  if (post) {
    const exp = post.expedientes?.[0];
    ok(/^363\s*-\s*1254\/2026\s*-\s*01$/.test(exp?.numero || ''),
       `el número se normalizó al guión del teclado ("${exp?.numero}")`);
    ok(exp?.tema === 'Expediente de prueba — Ñandú y café ☕',
       'UTF-8 (ñ, tildes, emoji) viaja intacto');
    ok(post.areas?.includes('Área de Prueba'), 'el área agregada también se sincroniza');
  }

  // Con todo en orden el estado NO ocupa lugar en pantalla: el aviso está
  // oculto y el detalle se consulta en el menú ⋮.
  ok(await page.locator('#syncAviso').isHidden(), 'con la sync al día no hay cartel ocupando pantalla');
  await page.click('#btnMenu');
  await page.waitForTimeout(150);
  ok(/Al día/.test(await page.locator('.app-menu__estado').textContent()),
     'el menú ⋮ informa que la sincronización está al día');
  await page.keyboard.press('Escape');

  // El MIME del sw.js es ruido del server de prueba, no un bug de la app.
  const reales = problemas.filter((p) => !p.includes('MIME'));
  ok(reales.length === 0, 'sin errores de JS ni alerts' + (reales.length ? ': ' + reales.join(' | ') : ''));

  await browser.close();
  ctx.server.close();
}


// ---------- Paquete 1: correctness ----------

// Fechas: el plazo debe calcularse igual en cualquier zona horaria. Antes, en UTC-3,
// viernes + 1 día hábil daba sábado porque 'YYYY-MM-DD' se parseaba como UTC.
async function testFechas() {
  console.log('\n=== FECHAS (zonas horarias) ===');
  const ctx = levantarServer(8797);
  await new Promise((r) => ctx.server.listen(8797, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  for (const tz of ['America/Argentina/Buenos_Aires', 'UTC', 'Pacific/Auckland', 'America/Los_Angeles']) {
    const context = await browser.newContext({ timezoneId: tz });
    const page = await context.newPage();
    await page.goto('http://localhost:8797/', { waitUntil: 'networkidle' });
    const r = await page.evaluate(() => {
      const f = (ini, n) => fechaISO(calcularFechaFin(ini, n));
      return {
        vieSig: f('2026-10-02', 1),      // vie + 1 hábil = lun 5/10
        finde: f('2026-10-03', 1),       // sáb + 1 hábil = lun 5/10
        feriado: f('2026-10-09', 1),     // vie + 1 hábil, lun 12/10 es feriado = mar 13/10
        cinco: f('2026-09-28', 5),       // lun + 5 hábiles = lun 5/10
      };
    });
    ok(r.vieSig === '2026-10-05', `[${tz}] viernes + 1 día hábil = lunes (${r.vieSig})`);
    ok(r.finde === '2026-10-05', `[${tz}] sábado + 1 día hábil = lunes (${r.finde})`);
    ok(r.feriado === '2026-10-13', `[${tz}] salta el feriado del 12/10 (${r.feriado})`);
    ok(r.cinco === '2026-10-05', `[${tz}] lunes + 5 días hábiles = lunes siguiente (${r.cinco})`);
    await context.close();
  }
  await browser.close();
  ctx.server.close();
}

// Feriados y tope de plazo (auditoría de Seguimiento, 2026-10-22). Las fechas
// de Viernes Santo y Carnaval se calculan desde Pascua (Meeus/Jones/Butcher)
// en vez de copiarse de la tabla: si la tabla y el calendario discrepan, falla.
async function testFeriadosYPlazoMaximo() {
  console.log('\n=== FERIADOS Y TOPE DE PLAZO ===');
  const ctx = levantarServer(8797);
  await new Promise((r) => ctx.server.listen(8797, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await (await browser.newContext()).newPage();
  await page.goto('http://localhost:8797/', { waitUntil: 'networkidle' });

  const r = await page.evaluate(() => {
    const pascua = (y) => {
      const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
      const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
      const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
      const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
      const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
      return new Date(y, mes - 1, dia);
    };
    const resta = (f, n) => { const x = new Date(f); x.setDate(x.getDate() - n); return fechaISO(x); };
    const faltan = [];
    for (let y = 2024; y <= 2028; y++) {
      const p = pascua(y);
      for (const [nombre, n] of [['Viernes Santo', 2], ['Carnaval lunes', 48], ['Carnaval martes', 47]]) {
        const f = resta(p, n);
        if (!FERIADOS.includes(f)) faltan.push(`${nombre} ${f}`);
      }
    }
    // Trasladables (Ley 27.399): martes/miércoles -> lunes anterior; jueves/viernes -> lunes siguiente.
    const trasladado = (y, m, d) => {
      const f = new Date(y, m - 1, d), w = f.getDay();
      if (w === 2 || w === 3) f.setDate(f.getDate() - (w - 1));
      else if (w === 4 || w === 5) f.setDate(f.getDate() + (8 - w));
      return fechaISO(f);
    };
    const mal = [];
    for (let y = 2026; y <= 2028; y++) {
      for (const [m, d] of [[6, 17], [8, 17], [10, 12], [11, 20]]) {
        const esperado = trasladado(y, m, d);
        const diaSemana = new Date(esperado + 'T12:00:00').getDay();
        if (diaSemana !== 0 && diaSemana !== 6 && !FERIADOS.includes(esperado)) mal.push(`${y}: falta ${esperado}`);
        const orig = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const w = new Date(y, m - 1, d).getDay();
        if (esperado !== orig && w !== 0 && w !== 6 && FERIADOS.includes(orig)) mal.push(`${y}: sobra ${orig}`);
      }
    }
    return {
      faltan, mal,
      ultimo: [...FERIADOS].sort().pop(),
      // jueves 2/4 Malvinas y viernes 3/4 Viernes Santo: 1/4 + 2 hábiles = martes 7/4
      semanaSanta: fechaISO(calcularFechaFin('2026-04-01', 2)),
      carnaval2025: fechaISO(calcularFechaFin('2025-02-28', 1)), // vie + 1 hábil, lun 3/3 y mar 4/3 feriados = mié 5/3
    };
  });
  ok(r.faltan.length === 0, 'Viernes Santo y Carnaval 2024-2028 coinciden con Pascua' + (r.faltan.length ? ': faltan ' + r.faltan.join(', ') : ''));
  ok(r.mal.length === 0, 'los feriados trasladables 2026-2028 caen donde corresponde' + (r.mal.length ? ': ' + r.mal.join(', ') : ''));
  ok(r.ultimo >= '2028-12-25', `la tabla llega hasta fines de 2028 (último: ${r.ultimo})`);
  ok(r.semanaSanta === '2026-04-07', `Semana Santa 2026 se saltea Malvinas y Viernes Santo (${r.semanaSanta})`);
  ok(r.carnaval2025 === '2025-03-05', `Carnaval 2025 es 3 y 4 de marzo (${r.carnaval2025})`);

  // Tope de plazo: un typo no puede colgar la pantalla ni quedar guardado.
  await page.click('#fabNuevo');
  await page.fill('#tema', 'Plazo desmedido');
  await page.selectOption('#parque', { index: 1 });
  await page.selectOption('#area', { index: 1 });
  await page.selectOption('#responsable', { index: 1 });
  await page.fill('#fechaInicio', '2026-09-28');
  for (const malo of ['3000000', '1e2', '1000', '2.5']) {
    await page.fill('#diasPlazo', malo);
    const t0 = Date.now();
    await page.click('#btnGuardar');
    const ms = Date.now() - t0;
    const guardados = await page.evaluate(() => expedientes.length);
    ok(guardados === 0, `plazo «${malo}» no se guarda`);
    ok(await page.locator('#error-diasPlazo').count() === 1, `plazo «${malo}» muestra el error en el campo`);
    ok(ms < 1500, `plazo «${malo}» no cuelga la pantalla (${ms} ms)`);
  }
  await page.fill('#diasPlazo', '999');
  await page.click('#btnGuardar');
  ok(await page.evaluate(() => expedientes.length) === 1, 'plazo 999 (el máximo) sí se guarda');

  // Un dato que ya viene envenenado de otro dispositivo tampoco congela el render.
  const ms = await page.evaluate(() => {
    expedientes[0].diasPlazo = 50000000;
    const t0 = performance.now();
    renderizar();
    return performance.now() - t0;
  });
  ok(ms < 1500, `un plazo envenenado ya guardado no congela el render (${Math.round(ms)} ms)`);

  await browser.close();
  ctx.server.close();
}

// Problemas menores de la auditoría de Seguimiento (2026-10-22).
// ===== IMPRIMIR (áreas de coordinación y legal) =====
async function testImprimir() {
  console.log('\n=== SEGUIMIENTO: IMPRIMIR ÁREAS DE COORDINACIÓN Y LEGAL ===');
  const ctx = levantarServer(8798);
  await new Promise((r) => ctx.server.listen(8798, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  await page.goto('http://localhost:8798/seguimiento.html', { waitUntil: 'networkidle' });
  // Interceptamos el diálogo del navegador: lo que importa es qué se mandaría al papel.
  await page.evaluate(() => { window.__impresiones = 0; window.print = () => { window.__impresiones++; }; });

  const base = { numero: '', responsable: 'María García', parque: 'Güemes', estado: 'activo', intervenciones: [], fechaInicio: '2099-01-05', diasPlazo: 30 };
  await page.evaluate((lista) => { expedientes = lista; guardarEnLS(false); renderizar(); }, [
    { ...base, id: 'i1', numero: '363-000001/2026-01', tema: 'Coord A', area: 'Coordinación', intervenciones: [{ hora: '01/10 09:00', texto: 'Nota <b>negrita</b>' }] },
    { ...base, id: 'i2', tema: 'Coord B', area: 'Coordinación' },
    { ...base, id: 'i3', tema: 'Legal cerrado', area: 'Jurídica', estado: 'archivado', fechaResolucion: '2026-10-01', motivoFinal: 'Cerrado por resolución' },
    { ...base, id: 'i4', tema: 'Operativo', area: 'Operación' },
    { ...base, id: 'i5', tema: 'Devuelto a Proyectos', area: 'Coordinación', estado: 'devuelto' },
  ]);

  // La opción vive en el menú ⋮ del encabezado, no en el listado.
  const abrirImprimir = async () => {
    await page.click('#btnMenu');
    await page.click('.app-menu__item:has-text("Imprimir")');
    await page.waitForSelector('#printOverlay.active');
  };
  const marcadas = () => page.evaluate(() => [...document.querySelectorAll('#printOverlay input[name="printArea"]:checked')].map((i) => i.value));
  const imprimir = () => page.click('#printOverlay .modal-footer .btn-primary');

  // 1. El botón existe en la pantalla y abre el diálogo con coordinación y legal marcadas por defecto.
  await page.click('#btnMenu');
  ok(await page.isVisible('.app-menu__item:has-text("Imprimir")'), 'el menú ⋮ tiene la opción Imprimir');
  await page.click('.app-menu__item:has-text("Imprimir")');
  await page.waitForSelector('#printOverlay.active');
  const defecto = await marcadas();
  ok(defecto.includes('Coordinación') && defecto.includes('Jurídica') && !defecto.includes('Operación'),
     `por defecto se marcan Coordinación y Jurídica, no Operación (${JSON.stringify(defecto)})`);

  // 1b. La opción del menú lleva icono de impresora y el atajo a la derecha, como en el navegador.
  await page.keyboard.press('Escape');
  await page.waitForSelector('#printOverlay:not(.active)', { state: 'attached' });
  await page.click('#btnMenu');
  const itemImprimir = await page.evaluate(() => {
    const b = [...document.querySelectorAll('.app-menu__item')].find((x) => x.textContent.includes('Imprimir'));
    const atajo = b && b.querySelector('.app-menu__atajo');
    const icono = b && b.querySelector('svg.app-menu__icono');
    const r = icono && icono.getBoundingClientRect();
    const rAtajo = atajo && atajo.getBoundingClientRect();
    const rItem = b && b.getBoundingClientRect();
    return {
      etiqueta: b && b.querySelector('span').textContent,
      atajo: atajo && atajo.textContent,
      tieneIcono: !!icono && r.width === 18,
      iconoIzq: !!icono && r.left < b.querySelector('span').getBoundingClientRect().left,
      atajoDerecha: !!atajo && Math.abs(rAtajo.right - (rItem.right - 12)) <= 2,
    };
  });
  ok(itemImprimir.etiqueta === 'Imprimir...', `la opción dice "Imprimir..." (${itemImprimir.etiqueta})`);
  ok(itemImprimir.tieneIcono && itemImprimir.iconoIzq, 'la opción Imprimir tiene el icono de impresora a la izquierda');
  ok(itemImprimir.atajo === 'Ctrl+P' && itemImprimir.atajoDerecha, `el atajo ${itemImprimir.atajo} queda alineado a la derecha`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.app-menu', { state: 'hidden' });

  // 1c. Ctrl+P abre la misma pantalla de impresión (y no dispara la impresión del navegador).
  await page.keyboard.press('Control+p');
  await page.waitForSelector('#printOverlay.active');
  ok(await page.evaluate(() => window.__impresiones) === 0, 'Ctrl+P abre la pantalla de impresión sin imprimir todavía');

  // 2. Imprimir: entran los activos y archivados de esas áreas; no los devueltos ni otras áreas.
  await imprimir();
  ok(await page.evaluate(() => window.__impresiones) === 1, 'Imprimir llama a la impresión una vez');
  const papel = await page.evaluate(() => ({
    cantidad: document.querySelectorAll('#printArea .print-exp').length,
    texto: document.getElementById('printArea').textContent,
    grupos: [...document.querySelectorAll('#printArea .print-grupo h2')].map((h) => h.textContent),
    negritaEscapada: document.querySelectorAll('#printArea b').length === 0 && document.getElementById('printArea').textContent.includes('<b>negrita</b>')
  }));
  ok(papel.cantidad === 3, `en el papel hay 3 expedientes (Coordinación 2 + Jurídica 1 archivado), hay ${papel.cantidad}`);
  ok(!papel.texto.includes('Operativo') && !papel.texto.includes('Devuelto a Proyectos'),
     'no entran expedientes de otras áreas ni los devueltos a Proyectos');
  // El orden del papel es el de la lista de áreas del diálogo (no un orden fijo de este test).
  const ordenLista = await page.evaluate(() => [...document.querySelectorAll('#printOverlay input[name="printArea"]')]
    .map((i) => i.value).filter((a) => ['Coordinación', 'Jurídica'].includes(a)));
  const ordenPapel = papel.grupos.map((g) => g.replace(/ \(\d+\)$/, ''));
  ok(JSON.stringify(ordenPapel) === JSON.stringify(ordenLista) && papel.grupos.length === 2,
     `un grupo por área, en el orden de la lista (papel ${JSON.stringify(ordenPapel)} · lista ${JSON.stringify(ordenLista)})`);
  ok(papel.negritaEscapada, 'una nota con HTML («<b>») sale como texto, no como negrita');

  // 3. Vista de impresión: el listado queda invisible y solo el papel se ve.
  await page.emulateMedia({ media: 'print' });
  const vista = await page.evaluate(() => ({
    app: getComputedStyle(document.querySelector('.app')).visibility,
    papel: getComputedStyle(document.getElementById('printArea')).visibility,
    papelDisplay: getComputedStyle(document.getElementById('printArea')).display
  }));
  await page.emulateMedia({ media: null });
  ok(vista.app === 'hidden' && vista.papel === 'visible' && vista.papelDisplay === 'block',
     `en impresión, la app queda oculta y el papel se ve (${JSON.stringify(vista)})`);

  // 4. Aviso si hay cambios de este dispositivo sin subir: el papel no pasa por limpio.
  await page.evaluate(() => marcarPendiente(true));
  await abrirImprimir();
  await imprimir();
  const aviso = await page.evaluate(() => !!document.querySelector('#printArea .print-aviso'));
  await page.evaluate(() => marcarPendiente(false));
  ok(aviso, 'con cambios sin subir, el papel lo dice');

  // 5. Escape cierra el diálogo sin imprimir.
  await abrirImprimir();
  const impresionesAntes = await page.evaluate(() => window.__impresiones);
  await page.keyboard.press('Escape');
  const cerrado = await page.evaluate(() => !document.getElementById('printOverlay').classList.contains('active'));
  ok(cerrado && await page.evaluate(() => window.__impresiones) === impresionesAntes, 'Escape cierra el diálogo y no imprime');

  // 6. Sin áreas marcadas, o un filtro sin expedientes, avisa en vez de imprimir un papel vacío.
  await abrirImprimir();
  await page.evaluate(() => document.querySelectorAll('input[name="printArea"]').forEach((i) => { i.checked = false; }));
  await imprimir();
  const sinArea = await page.evaluate(() => document.getElementById('printMensaje').hidden === false);
  ok(sinArea && await page.evaluate(() => window.__impresiones) === impresionesAntes, 'sin áreas marcadas avisa y no imprime');

  await page.evaluate(() => document.querySelectorAll('input[name="printArea"]').forEach((i) => { i.checked = i.value === 'Jurídica'; }));
  await page.evaluate(() => { document.querySelector('input[name="printEstado"][value="archivado"]').checked = false; });
  await imprimir();
  const sinExp = await page.evaluate(() => document.getElementById('printMensaje').textContent);
  ok(sinExp.includes('No hay expedientes') && await page.evaluate(() => window.__impresiones) === impresionesAntes,
     `Jurídica sin archivados no imprime un papel vacío («${sinExp}»)`);
  await page.keyboard.press('Escape');

  // 7. En celular, el botón entra en el ancho de la pantalla.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#btnMenu');
  const caja = await page.evaluate(() => { const el = [...document.querySelectorAll('.app-menu__item')].find((b) => b.textContent.includes('Imprimir')); const r = el.getBoundingClientRect(); return { derecha: r.right, ancho: window.innerWidth }; });
  ok(caja.derecha <= caja.ancho, `en 390px la opción Imprimir del menú no sale de la pantalla (borde ${caja.derecha} de ${caja.ancho})`);

  ok(problemas.length === 0, 'sin errores de página' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  ctx.server.close();
}

async function testMenoresSeguimiento() {
  console.log('\n=== SEGUIMIENTO: PROBLEMAS MENORES DE LA AUDITORÍA ===');
  const ctx = levantarServer(8797);
  await new Promise((r) => ctx.server.listen(8797, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await (await browser.newContext()).newPage();
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  await page.goto('http://localhost:8797/', { waitUntil: 'networkidle' });

  const base = { numero: '', area: 'Jurídica', responsable: 'María García', parque: 'Güemes', estado: 'activo', intervenciones: [], fechaInicio: '2099-01-05', diasPlazo: 30 };
  const sembrar = (lista) => page.evaluate((l) => { expedientes = l; guardarEnLS(false); renderizar(); }, lista);

  // 1. Un valor que ya no está en la lista no se pierde al editar.
  await sembrar([{ ...base, id: 'o1', tema: 'Huérfano', parque: 'Parque Viejo', area: 'Área Vieja', responsable: 'Agente Viejo' }]);
  await page.evaluate(() => abrirEditar('o1'));
  const sel = await page.evaluate(() => ({ p: parque.value, a: area.value, r: responsable.value }));
  ok(sel.p === 'Parque Viejo' && sel.a === 'Área Vieja' && sel.r === 'Agente Viejo',
     `tag, área y agente fuera de la lista siguen seleccionados al editar (${JSON.stringify(sel)})`);
  await page.click('#btnGuardar');
  const tras = await page.evaluate(() => ({ p: expedientes[0].parque, a: expedientes[0].area, r: expedientes[0].responsable }));
  ok(tras.p === 'Parque Viejo' && tras.a === 'Área Vieja' && tras.r === 'Agente Viejo', 'guardar sin tocarlos no los pierde');

  // 2. La búsqueda ignora tildes y mayúsculas, y también mira el tag.
  await sembrar([
    { ...base, id: 's1', tema: 'Alfa', area: 'Jurídica', parque: 'Güemes' },
    { ...base, id: 's2', tema: 'Beta', area: 'Obras', parque: 'Rosario' }
  ]);
  const buscar = async (q) => {
    await page.fill('#searchInput', q);
    return page.evaluate(() => [...document.querySelectorAll('.expediente-card-new')].map((c) => c.dataset.id));
  };
  ok(JSON.stringify(await buscar('juridica')) === '["s1"]', 'buscar «juridica» (sin tilde) encuentra el área Jurídica');
  ok(JSON.stringify(await buscar('GUEMES')) === '["s1"]', 'buscar «GUEMES» encuentra el tag Güemes');
  ok(JSON.stringify(await buscar('rosario')) === '["s2"]', 'buscar «rosario» encuentra por tag');
  ok((await buscar('zzz')).length === 0, 'una búsqueda sin coincidencias no devuelve nada');
  await page.fill('#searchInput', '');
  await page.evaluate(() => filtrarBusqueda());

  // 3. Deshacer actúa sobre el expediente de hoy, no sobre una copia vieja.
  await sembrar([{ ...base, id: 'u1', tema: 'Para resolver' }]);
  await page.evaluate(() => { archivarExpediente('u1'); finalMotivo.value = 'm'; confirmarFinal(); expedientes = JSON.parse(JSON.stringify(expedientes)); }); // llega una descarga
  await page.click('#toastAccion');
  ok(await page.evaluate(() => expedientes[0].estado) === 'activo', 'Deshacer de Archivar funciona aunque la lista se haya reemplazado');
  await page.evaluate(() => { cambiarPestana('archivados'); cambiarPestana(null); archivarExpediente('u1'); finalMotivo.value = 'm'; confirmarFinal(); reabrirExpediente('u1'); expedientes = JSON.parse(JSON.stringify(expedientes)); });
  await page.click('#toastAccion');
  ok(await page.evaluate(() => expedientes[0].estado) === 'archivado', 'Deshacer de Reabrir funciona aunque la lista se haya reemplazado');

  // 4. Quitar un área que estaba filtrada no deja la lista vacía sin salida.
  await sembrar([{ ...base, id: 'f1', tema: 'Visible' }]);
  const filtro = await page.evaluate(() => { filtrarArea('Obras'); eliminarArea('Obras'); return filtroArea; });
  ok(filtro === null, `al quitar el área filtrada el filtro vuelve a «Total» (${filtro})`);
  ok(await page.locator('.expediente-card-new').count() === 1, 'y la lista vuelve a mostrar los expedientes');

  // 5. Editar un expediente que desapareció avisa en vez de quedarse mudo.
  await sembrar([{ ...base, id: 'd1', tema: 'Se va' }]);
  await page.evaluate(() => abrirEditar('d1'));
  await page.evaluate(() => { expedientes = []; renderizar(); }); // lo borraron desde otro dispositivo
  await page.click('#btnGuardar');
  await page.waitForTimeout(200);
  ok(!(await page.locator('#modalOverlay').isVisible()), 'el formulario se cierra si el expediente ya no existe');
  ok(await page.locator('#alertOverlay').isVisible() && /ya no existe/i.test(await page.locator('#alertMessage').textContent()),
     'y avisa que el expediente ya no existe');
  if (await page.locator('#alertOverlay').isVisible()) await page.click('#alertBtn');
  if (await page.locator('#modalOverlay').isVisible()) await page.click('#btnCancelar');

  // 6. Dos altas en el mismo milisegundo no comparten id.
  await sembrar([]);
  await page.evaluate(() => { Date.now = () => 1700000000000; });
  for (const tema of ['Gemela A', 'Gemela B']) {
    await page.click('#fabNuevo');
    await page.fill('#tema', tema);
    await page.selectOption('#parque', { index: 1 });
    await page.selectOption('#area', { index: 1 });
    await page.selectOption('#responsable', { index: 1 });
    await page.fill('#fechaInicio', '2099-01-05');
    await page.fill('#diasPlazo', '10');
    await page.click('#btnGuardar');
  }
  const ids = await page.evaluate(() => expedientes.map((e) => e.id));
  ok(ids.length === 2 && new Set(ids).size === 2, `dos altas en el mismo milisegundo tienen ids distintos (${ids.join(', ')})`);
  await page.evaluate(() => { delete Date.now; });

  // 7. Un rechazo del servidor (4xx) no se hace pasar por falta de conexión.
  ctx.ctl.fallar = true; ctx.ctl.codigoFalla = 422;
  await page.evaluate(() => { expedientes[0].tema = 'Cambio rechazado'; guardarEnLS(); });
  await page.waitForTimeout(700);
  const aviso = await page.locator('#syncAviso').textContent();
  ok(/rechaz/i.test(aviso) && !/Sin conexión/i.test(aviso), `un 422 dice que el servidor rechazó los datos («${aviso.slice(0, 50)}…»)`);
  ctx.ctl.codigoFalla = 500;
  await page.evaluate(() => { expedientes[0].tema = 'Cambio sin red'; guardarEnLS(); });
  await page.waitForTimeout(700);
  ok(/Sin conexión/i.test(await page.locator('#syncAviso').textContent()), 'un 500 sigue diciendo «Sin conexión»');
  ctx.ctl.fallar = false;

  ok(problemas.length === 0, 'sin errores de JS' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  ctx.server.close();
}

// Sync y HTML: cada caso corresponde a un bug real de la auditoría del 2026-09-29.
async function testSyncYEscape() {
  console.log('\n=== SYNC Y ESCAPE DE HTML ===');
  const ctx = levantarServer(8796);
  await new Promise((r) => ctx.server.listen(8796, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('dialog: ' + d.message()); await d.dismiss(); });
  await page.goto('http://localhost:8796/', { waitUntil: 'networkidle' });
  // El estado de sync ya no es un cartel permanente: el aviso aparece solo si
  // algo falla. "visible" es, entonces, la señal de problema.
  const avisoVisible = async () => await page.locator('#syncAviso').isVisible();
  const avisoTexto = async () => (await page.locator('#syncAviso').textContent()).trim();

  // --- XSS / comillas ---
  const tema = `<img src=x onerror="window.__xss=1"> "comillas" & 'simples'`;
  await abrirDesdeMenu(page, 'Áreas y agentes');
  await page.fill('#inputArea', "D'Angelo <b>");
  await page.locator('#areasConfigList + .config-input-group button').click();
  await page.click('#configClose');
  await page.click('#fabNuevo');
  await page.fill('#tema', tema);
  await page.fill('#diasPlazo', '10');
  await page.selectOption('#parque', { index: 1 });
  await page.selectOption('#area', "D'Angelo <b>");
  await page.selectOption('#responsable', { index: 1 });
  await page.click('#btnGuardar');
  await page.waitForTimeout(500);
  ok(await page.evaluate(() => window.__xss === undefined), 'un tema con HTML no ejecuta código (XSS)');
  ok((await page.locator('#expedientesList').textContent()).includes(tema), 'el tema con HTML/comillas se muestra literal');
  ok((await page.locator('#expedientesList').textContent()).includes('Sin expediente'), 'expediente sin número muestra "Sin expediente"');
  await page.locator('.expediente-header-urgencia').first().click();
  await page.locator('.expediente-actions button', { hasText: 'Editar' }).first().click();
  ok((await page.inputValue('#tema')) === tema, 'al editar, el tema con comillas vuelve intacto');
  ok((await page.inputValue('#area')) === "D'Angelo <b>", 'al editar, el área con apóstrofe queda seleccionada');
  await page.click('#btnCancelar');
  await abrirDesdeMenu(page, 'Áreas y agentes');
  // Un área en uso no se puede borrar: se avisa en vez de dejar expedientes huérfanos.
  await page.locator('#areasConfigList .config-item', { hasText: "D'Angelo" }).locator('button').click();
  ok(await page.locator('#alertOverlay').isVisible() && /1 expediente/.test(await page.locator('#alertMessage').textContent()),
     'borrar un área en uso avisa cuántos expedientes la usan');
  await page.click('#alertBtn');
  ok(await page.evaluate(() => AREAS.includes("D'Angelo <b>")), 'el área en uso NO se borró');
  // Un área sin uso con apóstrofe sí se borra (el onclick viejo se rompía con el apóstrofe).
  await page.fill('#inputArea', "L'Étoile");
  await page.locator('#areasConfigList + .config-input-group button').click();
  const antes = await page.locator('#areasConfigList .config-item').count();
  await page.locator('#areasConfigList .config-item', { hasText: "L'Étoile" }).locator('button').click();
  ok((await page.locator('#areasConfigList .config-item').count()) === antes - 1, "eliminar un área sin uso con apóstrofe funciona");
  await page.click('#configClose');
  ok(await page.evaluate(() => AREAS.every(a => !a.includes("L'Étoile"))), "el área con apóstrofe se eliminó del estado");

  // --- indicador honesto cuando el POST falla ---
  await page.waitForTimeout(400);
  ctx.ctl.fallar = true;
  await page.evaluate(() => { expedientes[0].tema = 'cambio con red caída'; guardarEnLS(); });
  await page.waitForTimeout(600);
  ok(await avisoVisible(), 'si el POST falla, el aviso de sincronización se hace visible');
  ok(/Sin conexión/i.test(await avisoTexto()), `el aviso explica qué pasó ("${(await avisoTexto()).slice(0, 40)}…")`);
  ok(await page.evaluate(() => hayPendiente()), 'el cambio queda marcado como pendiente');

  // --- reintento al volver la red ---
  ctx.ctl.fallar = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(600);
  ok(!(await avisoVisible()), 'al volver la red se reintenta y el aviso desaparece solo');
  // Se busca por contenido, no por posición: la fusión no garantiza el orden del arreglo.
  const temasSubidos = (ctx.getUltimoPost()?.expedientes || []).map((e) => e.tema);
  ok(temasSubidos.filter((t) => t === 'cambio con red caída').length === 1, `el cambio pendiente llegó al servidor (temas subidos: ${JSON.stringify(temasSubidos)})`);
  ok(!(await page.evaluate(() => hayPendiente())), 'ya no queda pendiente');

  // --- edit durante un POST en vuelo ---
  ctx.ctl.demoraMs = 500;
  await page.evaluate(() => { expedientes[0].tema = 'edit A'; guardarEnLS(); });
  await page.waitForTimeout(250); // el POST de A está en vuelo
  await page.evaluate(() => { expedientes[0].tema = 'edit B'; guardarEnLS(); });
  await page.waitForTimeout(1500);
  ok(ctx.getUltimoPost()?.expedientes?.[0]?.tema === 'edit B',
     `el edit hecho durante un sync en vuelo también se sube ("${ctx.getUltimoPost()?.expedientes?.[0]?.tema}")`);
  ctx.ctl.demoraMs = 0;

  const reales = problemas.filter((p) => !p.includes('MIME'));
  ok(reales.length === 0, 'sin errores de JS ni dialogs' + (reales.length ? ': ' + reales.join(' | ') : ''));
  await browser.close();
  ctx.server.close();
}

// Cambios hechos sin conexión no se pierden al reabrir: la descarga inicial no debe pisarlos.
async function testPendienteAlAbrir() {
  console.log('\n=== CAMBIOS OFFLINE AL REABRIR ===');
  const ctx = levantarServer(8795);
  await new Promise((r) => ctx.server.listen(8795, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('expedientes_crm_expedientes', JSON.stringify([{
      id: '1', numero: '', tema: 'hecho sin conexión', area: 'Jurídica', responsable: 'Ana',
      fechaInicio: '2026-09-28', diasPlazo: 10, estado: 'activo', intervenciones: [],
    }]));
    localStorage.setItem('expedientes_crm_pendiente', '1');
  });
  await page.goto('http://localhost:8795/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  ok((await page.locator('#expedientesList').textContent()).includes('hecho sin conexión'),
     'el expediente cargado sin conexión sigue en pantalla (el servidor estaba vacío)');
  ok(ctx.getUltimoPost()?.expedientes?.[0]?.tema === 'hecho sin conexión', 'se subió al servidor en vez de perderse');
  await browser.close();
  ctx.server.close();
}

// Pegar un número desde Word/PDF (guiones largos, texto extra) y usar Ctrl+V/Backspace.
async function testCampoNumero() {
  console.log('\n=== CAMPO NÚMERO (pegado y teclas) ===');
  const ctx = levantarServer(8794);
  await new Promise((r) => ctx.server.listen(8790, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const context = await browser.newContext();
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost:8794' });
  const page = await context.newPage();
  await page.goto('http://localhost:8790/', { waitUntil: 'networkidle' });
  await page.click('#fabNuevo');
  await page.click('#numero');

  await page.evaluate(() => navigator.clipboard.writeText('Expte. 363—1254/2025–01'));
  await page.keyboard.press('Control+V');
  ok((await page.inputValue('#numero')) === '363-1254/2025-01', `Ctrl+V pega y normaliza guiones/letras ("${await page.inputValue('#numero')}")`);
  ok(await page.locator('#numero.valid').count() === 1, 'el número pegado queda válido (verde)');

  await page.keyboard.press('Backspace');
  ok((await page.inputValue('#numero')) === '363-1254/2025-0', 'Backspace funciona');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('36a3');
  ok((await page.inputValue('#numero')) === '363', 'las letras tipeadas se descartan');

  // El cursor no salta al final al corregir un carácter en el medio.
  await page.fill('#numero', '363-1254/2025-01');
  await page.evaluate(() => { const i = document.getElementById('numero'); i.setSelectionRange(3, 3); });
  await page.keyboard.type('x');
  const pos = await page.evaluate(() => document.getElementById('numero').selectionStart);
  ok(pos === 3, `el cursor se queda donde estaba al descartar un carácter (pos=${pos})`);

  await browser.close();
  ctx.server.close();
}

// ---------- Paquete 2: tarjeta y estados ----------
async function testPlazosYTarjetas() {
  console.log('\n=== PLAZOS Y TARJETAS ===');
  const ctx = levantarServer(8793);
  await new Promise((r) => ctx.server.listen(8793, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  await page.goto('http://localhost:8793/', { waitUntil: 'networkidle' });

  // Lógica pura con "hoy" fijo: vence hoy != vencido (antes ambos daban 0 días).
  const r = await page.evaluate(() => {
    const local = (s) => parsearFecha(s);
    const p = (hoy) => { const x = calcularPlazo('2026-09-28', 5, local(hoy)); return { v: x.vencido, h: x.venceHoy, d: x.diasRestantes, a: x.diasVencido, t: textoPlazo(x), c: obtenerSemaforo(x).color }; };
    return {
      antes: p('2026-10-02'),      // vence lun 5/10, hoy vie 2/10 → 1 hábil
      hoy: p('2026-10-05'),
      ayer: p('2026-10-06'),       // vencido hace 1 hábil
      finde: (() => { const x = calcularPlazo('2026-09-25', 5, local('2026-10-03')); return { v: x.vencido, t: textoPlazo(x) }; })(), // fin vie 2/10, hoy sáb
    };
  });
  ok(r.antes.d === 1 && !r.antes.v && r.antes.c === 'naranja' && r.antes.t === '1 d háb.', `1 día hábil restante: naranja (${r.antes.t})`);
  ok(r.hoy.h && !r.hoy.v && r.hoy.t === 'Vence hoy' && r.hoy.c === 'rojo', `vence hoy se distingue de vencido (${r.hoy.t})`);
  ok(r.ayer.v && r.ayer.a === 1 && r.ayer.t === 'Vencido hace 1 d háb.' && r.ayer.c === 'rojo', `vencido dice hace cuánto (${r.ayer.t})`);
  ok(r.finde.v && r.finde.t === 'Vencido', `vencido un sábado sin días hábiles de atraso dice "Vencido" (${r.finde.t})`);

  // Tarjetas reales
  await page.evaluate(() => {
    const base = { area: 'Jurídica', responsable: 'Ana', estado: 'activo', intervenciones: [] };
    expedientes = [
      { ...base, id: 'lejos', numero: '363-1/2026-01', tema: 'Plazo lejano', fechaInicio: '2099-01-05', diasPlazo: 30 },
      { ...base, id: 'viejo', numero: '363-2/2026-01', tema: 'Muy vencido', fechaInicio: '2020-01-06', diasPlazo: 5 },
      { ...base, id: 'arch', numero: '363-3/2026-01', tema: 'Ya resuelto', fechaInicio: '2020-01-06', diasPlazo: 5, estado: 'archivado', fechaResolucion: '2026-09-20' },
      { ...base, id: 'otra', area: 'Obras', numero: '363-4/2026-01', tema: 'Otra área', fechaInicio: '2099-01-05', diasPlazo: 10 },
    ];
    renderizar();
  });
  const cards = page.locator('.expediente-card-new');
  ok((await cards.count()) === 1, 'Para mover lista solo lo que lleva más de 30 días quieto (1)');
  ok((await cards.first().textContent()).includes('Muy vencido'), 'el quieto desde 2020 está para mover');
  ok(await cards.first().locator('.fila-cifra.es-alerta').count() === 1, 'y su cantidad de días va en alerta');
  ok(/Vencido hace \d+ d háb\./.test(await cards.first().locator('.expediente-urgencia-dias').textContent()), 'el badge del vencido lleva texto, no solo color');
  // Punto de color delante del plazo, como el de Proyectos: dentro del mismo
  // renglón, del color del texto y centrado con él.
  const punto = await cards.first().locator('.expediente-urgencia-dias').evaluate((el) => {
    const d = el.querySelector(':scope > .exp-dot');
    if (!d) return null;
    const rd = d.getBoundingClientRect(), re = el.getBoundingClientRect();
    return {
      ancho: parseFloat(getComputedStyle(d).width),
      fondo: getComputedStyle(d).backgroundColor,
      color: getComputedStyle(el).color,
      dy: Math.abs((rd.top + rd.height / 2) - (re.top + re.height / 2))
    };
  });
  ok(punto && punto.ancho === 8 && punto.fondo === punto.color, `el plazo lleva un punto de 8px del color del texto (${JSON.stringify(punto)})`);
  ok(punto && punto.dy < 2, 'el punto queda centrado con el texto del plazo');
  ok(await cards.first().locator('.expediente-header-urgencia.rojo').count() === 1, 'el vencido es rojo');
  // La fecha de vencimiento está en el cuerpo, que se arma al abrir la tarjeta
  // (perf: no se pinta el cuerpo de las colapsadas). Se abre antes de leerla.
  await page.locator('.pestana-btn', { hasText: 'En movimiento' }).click();
  ok((await cards.count()) === 2, 'En movimiento lista los otros dos activos');
  ok((await cards.first().textContent()).includes('Otra área'), 'En movimiento va primero el que vence antes');
  await cards.nth(1).locator('.expediente-header-urgencia').click();
  ok(/Vence:\s*\w+ \d\d\/\d\d\/2099/.test(await cards.nth(1).textContent()), 'la tarjeta muestra la fecha de vencimiento al abrirla');
  // El contador va pegado al nombre y SIN paréntesis ("Total 3"), igual que
  // en Parques y Proyectos — el paréntesis se sacó a pedido del usuario.
  await cards.nth(1).locator('.expediente-header-urgencia').click(); // cerrar la ficha: tapa las pestañas
  ok(/^Total\s*2$/.test((await page.locator('.area-btn').first().textContent()).trim()), 'Total cuenta la pestaña a la vista (2), sin paréntesis');
  ok(/Jurídica\s*1/.test(await page.locator('#areaBotones').textContent()), 'el contador de área respeta la pestaña (Jurídica = 1)');
  ok(/^En movimiento\s*2$/.test((await page.locator('.pestana-btn.active').textContent()).trim()), 'la pestaña En movimiento muestra su cantidad, sin paréntesis');
  ok(/^Archivados\s*1$/.test((await page.locator('.pestana-btn').nth(2).textContent()).trim()), 'la pestaña Archivados muestra su cantidad, sin paréntesis');
  ok(await page.locator('.pestana-btn.active .count').count() === 1, 'el contador de la pestaña va en su propio <span class="count">');
  ok(await page.locator('.area-btn .count').first().evaluate((el) => getComputedStyle(el).fontWeight) === '400', 'el contador de un chip se pinta sin negrita (400)');

  await page.locator('.pestana-btn', { hasText: 'Archivados' }).click();
  ok((await cards.count()) === 1, 'la pestaña Archivados lista 1');
  const arch = cards.first();
  ok(/Archivado el .*20\/09\/2026/.test(await arch.locator('.expediente-urgencia-dias').textContent()), 'la archivada dice "Archivado el …"');
  ok(await arch.locator('.exp-dot').count() === 0, 'la archivada no lleva punto de plazo: no tiene plazo');
  ok(await arch.locator('.expediente-header-urgencia.archivado').count() === 1 && !(await arch.textContent()).includes('Vencido'), 'la archivada va en gris, sin semáforo ni "Vencido"');
  ok(/^Total\s*1$/.test((await page.locator('.area-btn').first().textContent()).trim()), 'en Archivados, Total = 1');
  ok(/Archivados/.test(await page.locator('.pestana-btn.active').textContent()), 'la pestaña activa se marca sin depender del evento global');

  await page.fill('#searchInput', 'zzz');
  ok((await page.locator('#expedientesList').textContent()).includes('Sin resultados para «zzz»'), 'búsqueda sin resultados tiene su propio mensaje');
  await page.fill('#searchInput', '');
  // La búsqueda de activos cruza los dos grupos: desde Para mover aparece uno en movimiento.
  await page.locator('.pestana-btn', { hasText: 'Para mover' }).click();
  await page.fill('#searchInput', 'lejano');
  ok((await cards.count()) === 1 && (await cards.first().textContent()).includes('Plazo lejano'), 'buscar desde Para mover encuentra también lo que está en movimiento');
  await page.fill('#searchInput', '');
  await page.evaluate(() => { expedientes = []; renderizar(); });
  ok((await page.locator('#expedientesList').textContent()).includes('Tocá Nuevo para cargar uno'), 'estado vacío invita a crear el primero');

  ok(problemas.length === 0, 'sin errores de JS' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  ctx.server.close();
}

// ---------- Paquete 3: móvil y accesibilidad ----------
// Expande la tarjeta si está cerrada (el estado abierto se conserva al redibujar).
async function expandir(page, texto) {
  const h = page.locator('.expediente-card-new', { hasText: texto }).locator('.expediente-header-urgencia');
  if ((await h.getAttribute('aria-expanded')) !== 'true') await h.click();
}

const SEMBRAR = () => {
  const base = { area: 'Jurídica', responsable: 'Ana', estado: 'activo', intervenciones: [] };
  expedientes = Array.from({ length: 14 }, (_, i) => ({
    ...base, id: 'e' + i, numero: `363-${100 + i}/2026-01`, tema: `Expediente número ${i}`,
    fechaInicio: '2099-01-05', diasPlazo: 30 + i,
  }));
  renderizar();
};

// Proyectos y Resoluciones abren en una sola pestaña (En tratamiento, el último
// año). Los tests que cuentan todo el archivo se paran primero en «Todas».
async function verTodas(page) {
  await page.evaluate(() => { const b = document.querySelector('[data-sit=""], [data-anio=""]'); if (b) b.click(); });
}

async function testMovilTactil() {
  console.log('\n=== MÓVIL TÁCTIL (390x844, touch) ===');
  const ctx = levantarServer(8792);
  await new Promise((r) => ctx.server.listen(8792, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  await page.goto('http://localhost:8792/', { waitUntil: 'networkidle' });
  await page.evaluate(SEMBRAR);

  // Búsqueda: 14px y Roboto por pedido del usuario (2026-10-20). Antes era
  // ≥16px para que iOS no hiciera zoom; el pedido lo cambia y queda anotado.
  const fuente = (sel) => page.evaluate((s) => parseFloat(getComputedStyle(document.querySelector(s)).fontSize), sel);
  ok((await fuente('#searchInput')) === 14, `el buscador tiene fuente de 14px (${await fuente('#searchInput')}px)`);

  // Objetivos táctiles de 44px.
  const alto = async (sel) => (await page.locator(sel).first().boundingBox()).height;
  ok((await alto('#btnMenu')) >= 44, `el menú ⋮ mide ≥44px de alto (${Math.round(await alto('#btnMenu'))}px)`);
  // Los chips de filtro y, desde el ui-kit, también los botones de acción
  // miden menos a la vista (38 y 40px, las medidas pedidas) y extienden el
  // objetivo táctil a 44px con un pseudo-elemento. Por eso no se mide el alto
  // del rect sino lo que importa de verdad: que un dedo que cae en esa franja
  // active el control.
  for (const [sel, nombre] of [['.area-btn', 'chip de área'], ['.pestana-btn', 'pestaña']]) {
    const r = await page.evaluate((s) => {
      const el = document.querySelector(s);
      const b = el.getBoundingClientRect();
      const x = b.left + b.width / 2;
      const centro = b.top + b.height / 2;
      // Borde del objetivo de 44px: 22px arriba y abajo del centro (1px adentro).
      const arriba = document.elementFromPoint(x, centro - 21);
      const abajo = document.elementFromPoint(x, centro + 21);
      return { alto: b.height, arriba: el.contains(arriba), abajo: el.contains(abajo) };
    }, sel);
    if (sel === '.area-btn') ok(Math.round(r.alto) === 38, `${nombre} mide 38px a la vista, igual que en Parques/Proyectos (${Math.round(r.alto)}px)`);
    ok(r.arriba && r.abajo, `${nombre} responde al toque en los 44px completos (arriba=${r.arriba}, abajo=${r.abajo})`);
  }
  // Con la ficha abierta, búsqueda y pestañas se guardan: por eso se abre recién acá.
  await page.locator('.expediente-header-urgencia').first().click();
  ok(await page.locator('.sticky-top-inner').isHidden(), 'la ficha abierta no comparte pantalla con la búsqueda ni las pestañas');
  // Mismo criterio para los botones de acción: 40px a la vista (la medida de
  // la especificación) y 44px de área táctil.
  const resolver = await page.evaluate(() => {
    const el = document.querySelector('.expediente-actions .btn');
    // Al centro de la pantalla antes de medir: si el botón queda abajo de
    // todo, quien recibe el toque es la barra de navegación y el test falla
    // por dónde estaba parada la página, no por el tamaño del objetivo.
    el.scrollIntoView({ block: 'center' });
    const b = el.getBoundingClientRect();
    const x = b.left + b.width / 2;
    const centro = b.top + b.height / 2;
    const ha = document.elementFromPoint(x, centro - 21);
    const hb = document.elementFromPoint(x, centro + 21);
    return {
      alto: b.height,
      arriba: el.contains(ha),
      abajo: el.contains(hb),
      quien: (ha ? ha.className : 'null') + ' / ' + (hb ? hb.className : 'null'),
      y: Math.round(b.top)
    };
  });
  ok(Math.round(resolver.alto) === 40, `Archivar mide los 40px de la especificación (${Math.round(resolver.alto)}px)`);
  ok(resolver.arriba && resolver.abajo,
     `Archivar responde al toque en los 44px completos (arriba=${resolver.arriba}, abajo=${resolver.abajo}, y=${resolver.y}, tapa=${resolver.quien})`);

  // Archivar y Editar van uno al lado del otro, del mismo ancho y en la misma
  // línea (pedido del usuario 2026-10-21: antes apilados a todo el ancho).
  const filaAcciones = await page.evaluate(() => {
    const botones = [...document.querySelector('.expediente-actions').querySelectorAll('.btn')];
    const cajas = botones.map((b) => b.getBoundingClientRect());
    return {
      cantidad: botones.length,
      mismaLinea: new Set(cajas.map((b) => Math.round(b.top))).size === 1,
      anchos: cajas.map((b) => Math.round(b.width))
    };
  });
  ok(filaAcciones.cantidad === 2 && filaAcciones.mismaLinea,
     `Archivar y Editar van en la misma fila (${filaAcciones.cantidad} botones, misma línea=${filaAcciones.mismaLinea})`);
  ok(Math.max(...filaAcciones.anchos) - Math.min(...filaAcciones.anchos) <= 1,
     `Archivar y Editar miden lo mismo de ancho (${filaAcciones.anchos.join(' / ')}px)`);
  await page.locator('.expediente-card-new.abierta .expediente-header-urgencia').click();
  ok(await page.locator('.sticky-top-inner').isVisible(), 'cerrar la ficha devuelve la búsqueda y las pestañas');

  // Distancias (2026-12-01): 0,5 mm entre el ⋮ y la búsqueda (2px) y 8px entre
  // la fila de chips y la primera tarjeta, la misma que en las demás apps. Los
  // chips ya están en el bloque fijo, así que la separación la da ese bloque.
  const distancias = await page.evaluate(() => {
    // Arriba de todo: el test anterior bajó la página para medir Resolver, y
    // con la página bajada el ⋮ ya no está al lado de la búsqueda.
    window.scrollTo(0, 0);
    const menu = document.querySelector('#btnMenu').getBoundingClientRect();
    const busqueda = document.querySelector('.search-bar').getBoundingClientRect();
    const chip = document.querySelector('.area-btn').getBoundingClientRect();
    const tarjeta = document.querySelector('.expediente-card-new').getBoundingClientRect();
    return { menuBusqueda: busqueda.top - menu.bottom, chipTarjeta: tarjeta.top - chip.bottom };
  });
  ok(Math.abs(distancias.menuBusqueda - 2) < 0.6,
     `el ⋮ y la búsqueda quedan a 2px, 0,5 mm (${distancias.menuBusqueda.toFixed(2)}px)`);
  ok(Math.abs(distancias.chipTarjeta - 30) < 0.6,
     `entre los chips de área y la primera fila entra la línea de guía (30px) (${distancias.chipTarjeta.toFixed(2)}px)`);
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('#areaBotones')).borderBottomWidth) === '0px',
     'no hay línea divisoria bajo los chips de área');
  // Los chips de área son una fila con scroll horizontal en el celular, sin
  // recorte propio: la barra de desplazamiento queda oculta (scrollbar-width y
  // ::-webkit-scrollbar), igual que las pestañas. Lo que no entra se desplaza.
  const filaChips = await page.evaluate(() => {
    const fila = document.querySelector('#areaBotones');
    const cs = getComputedStyle(fila);
    return { overflowX: cs.overflowX, enFijo: !!fila.closest('.sticky-top'), sinBarra: cs.scrollbarWidth === 'none' };
  });
  ok(filaChips.overflowX === 'auto' && filaChips.enFijo && filaChips.sinBarra,
     `la fila de chips de área scrollea sin barra y está en el bloque fijo (overflow-x ${filaChips.overflowX})`);

  // Orden de la presentación de la tarjeta: Tema, Expediente, Vencimiento. El
  // fondo de alarma se mantiene (el color del semáforo, no blanco).
  const presentacion = await page.evaluate(() => {
    const hdr = document.querySelector('.expediente-header-urgencia');
    return {
      orden: [...hdr.querySelectorAll('.expediente-urgencia-title > *')].map((e) => e.className),
      fondo: getComputedStyle(hdr).backgroundColor
    };
  });
  ok(presentacion.orden[0].includes('urgencia-tema') && presentacion.orden[1].includes('urgencia-label')
     && presentacion.orden[presentacion.orden.length - 1].includes('urgencia-dias'),
     `la tarjeta muestra Tema, Expediente y Vencimiento en ese orden (${presentacion.orden.join(' > ')})`);
  // Rediseño 2026-12-23: el color va en la cifra y en el plazo, no en toda la fila.
  ok(presentacion.fondo === 'rgba(0, 0, 0, 0)', `la fila no se pinta entera (${presentacion.fondo})`);

  // Los chips de área van en una sola fila con scroll horizontal.
  const chips = await page.evaluate(() => {
    const c = document.getElementById('areaBotones');
    const tops = new Set([...c.children].map((b) => Math.round(b.getBoundingClientRect().top)));
    return { filas: tops.size, scroll: c.scrollWidth > c.clientWidth };
  });
  ok(chips.filas === 1 && chips.scroll, `los chips de área ocupan 1 fila con scroll horizontal (filas=${chips.filas})`);

  // Barra fija: al hacer scroll, header + pestañas quedan arriba y nada se superpone.
  await page.evaluate(() => window.scrollTo(0, 600));
  await page.waitForTimeout(100);
  const fija = await page.evaluate(() => {
    const r = document.querySelector('.sticky-top').getBoundingClientRect();
    return { top: r.top, alto: r.height };
  });
  ok(fija.top === 0, `header + pestañas siguen fijos arriba tras scrollear (top=${fija.top})`);
  // El contenido que queda justo debajo de la barra fija tiene que ser
  // contenido, no la barra: si la barra se hace más alta, el punto de prueba
  // se corre con ella.
  const tapado = await page.evaluate(() => {
    const primera = document.querySelector('.expediente-card-new');
    const r = primera.getBoundingClientRect();
    const barra = document.querySelector('.sticky-top').getBoundingClientRect();
    const el = document.elementFromPoint(r.x + r.width / 2, Math.max(r.y, barra.bottom) + 10);
    return el ? !!el.closest('.sticky-top') : false;
  });
  ok(!tapado, 'ningún panel fijo tapa el contenido al scrollear');
  await page.evaluate(() => window.scrollTo(0, 0));

  // El formulario ocupa toda la pantalla.
  await page.click('#fabNuevo');
  const caja = await page.locator('.modal-form').boundingBox();
  ok(Math.round(caja.width) === 390 && Math.round(caja.height) === 844, `el formulario es pantalla completa (${Math.round(caja.width)}x${Math.round(caja.height)})`);
  // Formulario (pedido 2026-10-20): campo a 12px sobre --surface-2 y etiqueta a 14px
  // en --text. Los tokens se comparan con un elemento de prueba, no con hex.
  ok((await fuente('#tema')) === 16, `los campos del formulario tienen fuente de 16px, el criterio común (${await fuente('#tema')}px)`);
  ok(await page.evaluate(() => {
    const etiqueta = getComputedStyle(document.querySelector('label[for="tema"]'));
    const campo = getComputedStyle(document.getElementById('tema'));
    const prueba = document.createElement('i');
    prueba.style.color = 'var(--text)';
    prueba.style.background = 'var(--surface-2)';
    document.body.appendChild(prueba);
    const token = getComputedStyle(prueba);
    const resultado = etiqueta.fontSize === '14px' && etiqueta.color === token.color && campo.backgroundColor === token.backgroundColor;
    prueba.remove();
    return resultado;
  }), 'la etiqueta mide 14px en --text y el campo tiene fondo --surface-2');
  ok(await page.evaluate(() => document.activeElement.getAttribute('role') === 'dialog'),
     'en táctil el foco va al diálogo (no abre el teclado de golpe)');
  ok(await page.evaluate(() => document.getElementById('btnGuardar').getBoundingClientRect().bottom <= innerHeight),
     'Guardar queda visible sin scrollear');

  ok(problemas.length === 0, 'sin errores de JS' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  ctx.server.close();
}

async function testTecladoYFoco() {
  console.log('\n=== TECLADO, FOCO Y ERRORES EN LÍNEA (desktop) ===');
  const ctx = levantarServer(8791);
  await new Promise((r) => ctx.server.listen(8791, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('dialog: ' + d.message()); await d.dismiss(); });
  await page.goto('http://localhost:8791/', { waitUntil: 'networkidle' });
  await page.evaluate(SEMBRAR);

  // Desktop: el contenido no se estira a 1440px.
  const ancho = (await page.locator('.expediente-card-new').first().boundingBox()).width;
  ok(ancho <= 960, `las tarjetas no se estiran en pantallas anchas (${Math.round(ancho)}px)`);

  // Semántica
  ok((await page.locator('[role="tab"][aria-selected="true"]').count()) === 1, 'una sola pestaña con aria-selected="true"');
  await page.locator('.pestana-btn').nth(2).click();
  ok(/Archivados/.test(await page.locator('[role="tab"][aria-selected="true"]').textContent()), 'aria-selected sigue a la pestaña activa');
  await page.locator('.pestana-btn').nth(1).click(); // SEMBRAR carga todo con inicio futuro: en movimiento
  for (const sel of ['#btnMenu', '#fabNuevo', '#modalClose', '#configClose']) {
    ok(!!(await page.locator(sel).getAttribute('aria-label')), `${sel} tiene aria-label`);
  }
  ok((await page.locator('[role="dialog"], [role="alertdialog"]').count()) === 5, 'los 5 modales tienen role dialog/alertdialog (incluye Imprimir)');

  // Abrir con teclado: la tarjeta es un botón real
  const boton = page.locator('.expediente-header-urgencia').first();
  await boton.focus();
  await page.keyboard.press('Enter');
  ok((await boton.getAttribute('aria-expanded')) === 'true', 'Enter sobre la tarjeta la expande (aria-expanded)');
  await page.locator('.expediente-actions button', { hasText: 'Editar' }).first().focus();
  await page.keyboard.press('Enter');
  ok(await page.locator('#modalOverlay').isVisible(), 'Enter sobre Editar abre el expediente');
  ok(await page.evaluate(() => document.activeElement.id === 'tema'), 'al abrir, el foco va al primer campo (Tema)');
  ok(await page.evaluate(() => document.querySelector('label[for="tema"]') !== null && document.querySelector('label[for="area"]') !== null), 'los labels están asociados a sus campos');

  // Trampa de foco: 40 Tab no sacan el foco del modal
  let afuera = 0;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    if (!(await page.evaluate(() => !!document.activeElement.closest('#modalOverlay')))) afuera++;
  }
  ok(afuera === 0, `Tab no saca el foco del modal (${afuera} escapes en 40 Tab)`);
  await page.keyboard.press('Shift+Tab');
  ok(await page.evaluate(() => !!document.activeElement.closest('#modalOverlay')), 'Shift+Tab tampoco escapa');

  // Escape cierra y devuelve el foco a la tarjeta
  await page.keyboard.press('Escape');
  ok(!(await page.locator('#modalOverlay').isVisible()), 'Escape cierra el modal');
  ok(await page.evaluate(() => document.activeElement.textContent.includes('Editar')), 'el foco vuelve al botón Editar de la tarjeta');

  // Errores en línea (sin popup): formulario vacío
  await page.click('#fabNuevo');
  await page.fill('#numero', '363-12');
  await page.fill('#diasPlazo', '');
  await page.click('#btnGuardar');
  ok(!(await page.locator('#alertOverlay').isVisible()), 'los errores del formulario no abren un popup');
  ok((await page.locator('.form-error').count()) >= 5, `se marcan todos los campos con problema (${await page.locator('.form-error').count()})`);
  ok(await page.evaluate(() => document.activeElement.id === 'numero'), 'el foco va al primer campo con error (Nro Expediente)');
  ok(/formato/i.test(await page.locator('#error-numero').textContent()), 'el error del número explica el formato');
  ok((await page.locator('#tema').getAttribute('aria-invalid')) === 'true', 'el campo inválido tiene aria-invalid');
  await page.fill('#tema', 'algo');
  ok((await page.locator('#error-tema').count()) === 0 && (await page.locator('#tema.invalid').count()) === 0, 'el error se limpia al corregir el campo');

  // Enter guarda desde un input
  await page.fill('#numero', '363-1254/2026-01');
  await page.fill('#diasPlazo', '10');
  await page.selectOption('#parque', { index: 1 });
  await page.selectOption('#area', { index: 1 });
  await page.selectOption('#responsable', { index: 1 });
  await page.focus('#tema');
  await page.keyboard.press('Enter');
  ok(!(await page.locator('#modalOverlay').isVisible()), 'Enter en un campo guarda y cierra');
  ok((await page.locator('#expedientesList').textContent()).includes('363-1254/2026-01'), 'el expediente guardado con Enter aparece en la lista');

  // Configuración: Escape cierra y devuelve el foco al engranaje
  await abrirDesdeMenu(page, 'Áreas y agentes');
  ok(await page.evaluate(() => document.activeElement.id === 'inputArea'), 'al abrir configuración el foco va al campo de área');
  await page.keyboard.press('Escape');
  ok(!(await page.locator('#configOverlay').isVisible()), 'Escape cierra configuración');
  ok(await page.evaluate(() => document.activeElement.id === 'btnMenu'), 'el foco vuelve al botón ⋮ que abrió la configuración');

  ok(problemas.length === 0, 'sin errores de JS ni dialogs' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  ctx.server.close();
}

// ---------- Paquete 4: flujo ----------
async function testFlujo() {
  console.log('\n=== FLUJO: TOAST, DESHACER, REFRESCO ===');
  const ctx = levantarServer(8786);
  await new Promise((r) => ctx.server.listen(8786, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('dialog nativo: ' + d.message()); await d.dismiss(); });
  await page.goto('http://localhost:8786/', { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    const base = { area: 'Jurídica', responsable: 'Ana', estado: 'activo', intervenciones: [], fechaInicio: '2099-01-05', diasPlazo: 30 };
    expedientes = [{ ...base, id: 'a', numero: '363-1/2026-01', tema: 'Primero' }, { ...base, id: 'b', numero: '363-2/2026-01', tema: 'Segundo' }];
    guardarEnLS(false); renderizar();
  });
  const toast = page.locator('#toast');

  // Archivar: diálogo con motivo, toast con Deshacer, sin popup de alerta
  await expandir(page, 'Primero');
  await page.locator('.expediente-card-new', { hasText: 'Primero' }).locator('button', { hasText: 'Archivar' }).click();
  await page.fill('#finalMotivo', 'Cumplido');
  await page.click('#finalConfirmar');
  ok(await toast.isVisible() && /archivado/.test(await toast.textContent()), 'Archivar muestra un toast "archivado"');
  ok(!(await page.locator('#alertOverlay').isVisible()), 'Archivar no abre el popup de alerta');
  ok((await page.locator('.expediente-card-new').count()) === 1, 'el expediente salió de Activos');
  await page.click('#toastAccion');
  ok((await page.locator('.expediente-card-new').count()) === 2, 'Deshacer lo devuelve a Activos');
  ok(await page.evaluate(() => expedientes.find(e => e.id === 'a').fechaResolucion === undefined && expedientes.find(e => e.id === 'a').estado === 'activo'), 'Deshacer restaura estado y quita fechaResolucion');
  ok(!(await toast.isVisible()), 'el toast se cierra al deshacer');
  await page.waitForTimeout(400);
  ok(ctx.getUltimoPost()?.expedientes?.find(e => e.id === 'a')?.estado === 'activo', 'el deshacer también se sincroniza');

  // El toast se cierra solo
  await page.evaluate(() => mostrarToast('temporal', { accion: () => {}, duracion: 200 }));
  await page.waitForTimeout(400);
  ok(!(await toast.isVisible()), 'el toast desaparece solo');

  // Eliminar: sin confirm() nativo, con Deshacer y misma posición
  await expandir(page, '363-1/2026-01');
  await page.locator('.expediente-card-new', { hasText: '363-1/2026-01' }).locator('button', { hasText: 'Editar' }).click();
  await page.click('#btnEliminar');
  ok(!(await page.locator('#modalOverlay').isVisible()) && /eliminado/.test(await toast.textContent()), 'Eliminar cierra el modal y muestra un toast (sin confirm nativo)');
  ok((await page.locator('.expediente-card-new').count()) === 1, 'el expediente se eliminó');
  await page.click('#toastAccion');
  ok(await page.evaluate(() => expedientes.map(e => e.id).join() === 'a,b'), 'Deshacer restaura el expediente en su posición original');

  // Área sin uso: se borra con Deshacer
  await abrirDesdeMenu(page, 'Áreas y agentes');
  await page.fill('#inputArea', 'Temporal');
  await page.locator('#areasConfigList + .config-input-group button').click();
  await page.locator('#areasConfigList .config-item', { hasText: 'Temporal' }).locator('button').click();
  ok(!(await page.evaluate(() => AREAS.includes('Temporal'))) && /eliminada/.test(await toast.textContent()), 'un área sin uso se elimina con toast');
  await page.click('#toastAccion');
  ok(await page.evaluate(() => AREAS.includes('Temporal')), 'Deshacer restaura el área');
  ok((await page.locator('#configOverlay button', { hasText: 'Guardar cambios' }).count()) === 0, 'la config ya no tiene el botón "Guardar cambios" redundante');
  ok((await page.locator('#configOverlay button', { hasText: 'Listo' }).count()) === 1, 'la config cierra con "Listo"');
  await page.keyboard.press('Escape');

  // Refresco al volver a la app (otro dispositivo cambió los datos)
  ctx.ctl.datos = { expedientes: [{ id: 'z', numero: '363-9/2026-01', tema: 'Creado en el celular', area: 'Jurídica', responsable: 'Ana', estado: 'activo', intervenciones: [], fechaInicio: '2099-01-05', diasPlazo: 30 }], areas: ['Jurídica'], responsables: ['Ana'] };
  await page.waitForTimeout(600); // deja terminar los sync de los pasos anteriores
  await page.evaluate(() => { ultimaDescarga = 0; document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(500);
  ok((await page.locator('#expedientesList').textContent()).includes('Creado en el celular'), 'al volver a la app se traen los cambios del otro dispositivo');

  // Reintento manual tocando el aviso de sincronización
  ctx.ctl.datos = null;
  ctx.ctl.fallar = true;
  await page.evaluate(() => { expedientes[0].tema = 'editado sin red'; guardarEnLS(); });
  await page.waitForTimeout(500);
  ok(await page.locator('#syncAviso').isVisible(), 'sin red aparece el aviso de sincronización');
  ok(/Sin conexión/.test(await page.locator('#syncAviso').textContent()), 'el aviso explica que no hay conexión');
  ctx.ctl.fallar = false;
  await page.click('#syncAviso');
  await page.waitForTimeout(600);
  ok(await page.locator('#syncAviso').isHidden(), 'tocar el aviso reintenta, sincroniza y el aviso se va');
  const temasEditados = (ctx.getUltimoPost()?.expedientes || []).map((e) => e.tema);
  ok(temasEditados.filter((t) => t === 'editado sin red').length === 1, `el cambio pendiente llegó al servidor (temas subidos: ${JSON.stringify(temasEditados)})`);

  ok(problemas.length === 0, 'sin errores de JS ni diálogos nativos' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  ctx.server.close();
}

/*
 * Parques en Seguimiento (pedido del usuario, 2026-10-22). La lista se administra
 * desde Configuración, se elige en el formulario justo después de Tema y se ve
 * como tag en la tarjeta, entre el expediente y el vencimiento. Un parque en uso
 * no se puede quitar, y la lista viaja con el resto de los datos al servidor.
 */
async function testParquesEnSeguimiento() {
  console.log('\n=== SEGUIMIENTO: PARQUES EN CONFIGURACIÓN, FORMULARIO Y TARJETA ===');
  const ctx = levantarServer(8785);
  await new Promise((r) => ctx.server.listen(8785, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('dialog nativo: ' + d.message()); await d.dismiss(); });
  await page.goto('http://localhost:8785/', { waitUntil: 'networkidle' });

  // Configuración: los siete tags, en el orden pedido, y se puede agregar y quitar uno sin uso
  const esperados = ['Parque Salta', 'Güemes', 'Rosario', 'Mosconi', 'Pichanal', 'San Antonio', 'Egpais'];
  await abrirDesdeMenu(page, 'Áreas y agentes');
  const enConfig = await page.locator('#parquesConfigList .config-item span').allTextContents();
  ok(JSON.stringify(enConfig) === JSON.stringify(esperados), 'Configuración lista los parques en el orden pedido');
  await page.fill('#inputParque', 'Temporal');
  await page.locator('#parquesConfigList + .config-input-group button').click();
  ok(await page.evaluate(() => PARQUES.includes('Temporal')), 'se puede agregar un parque desde Configuración');
  await page.locator('#parquesConfigList .config-item', { hasText: 'Temporal' }).locator('button').click();
  ok(!(await page.evaluate(() => PARQUES.includes('Temporal'))), 'un parque sin uso se quita desde Configuración');

  // Un parque en uso no se quita: avisa y lo deja como estaba
  await page.evaluate(() => { expedientes = [{ id: 'p', numero: '363-7/2026-01', tema: 'Usa Rosario', area: 'Jurídica', responsable: 'Ana', estado: 'activo', intervenciones: [], fechaInicio: '2099-01-05', diasPlazo: 30, parque: 'Rosario' }]; guardarEnLS(false); renderizar(); });
  await page.locator('#parquesConfigList .config-item', { hasText: 'Rosario' }).locator('button').click();
  ok(await page.locator('#alertOverlay').isVisible() && await page.evaluate(() => PARQUES.includes('Rosario')), 'un parque en uso no se quita y avisa');
  await page.locator('#alertOverlay button').first().click();
  await page.keyboard.press('Escape');

  // Formulario: Tema → Parque industrial → Área responsable, con la lista de la configuración
  await page.evaluate(() => abrirNuevo());
  const etiquetas = (await page.locator('#formularioModal .form-label').allTextContents()).map((t) => t.replace(/\(opcional\)/, '').trim());
  const orden = ['Nro Expediente', 'Tema', 'Tag', 'Área responsable', 'Agente', 'Fecha de Inicio', 'Plazo en Días Hábiles', 'Fecha de Vencimiento'];
  ok(JSON.stringify(etiquetas.filter((e) => orden.includes(e))) === JSON.stringify(orden), 'el formulario va Nro → Tema → Tag → Área → Agente → fechas');
  const opciones = await page.locator('#parque option').allTextContents();
  ok(JSON.stringify(opciones) === JSON.stringify(['Elegí un tag', ...esperados]), 'el selector de tag ofrece los parques de la configuración');
  ok(await page.locator('#parque').getAttribute('aria-required') === 'true', 'el tag es obligatorio');

  // Sin tag no se guarda: el campo marca el error y no sale ningún POST
  await page.fill('#numero', '363-1254/2026-01');
  await page.fill('#tema', 'Expediente con parque');
  await page.selectOption('#area', 'Jurídica');
  await page.selectOption('#responsable', 'María García');
  await page.fill('#diasPlazo', '30');
  const postsSinTag = ctx.getUltimoPost();
  await page.click('#btnGuardar');
  await page.waitForTimeout(300);
  ok((await page.locator('#error-parque').textContent()).includes('Elegí un tag'), 'sin tag el formulario muestra el error y no guarda');
  ok(ctx.getUltimoPost() === postsSinTag, 'sin tag no sale ningún POST');

  // Guardar con parque: aparece como tag en la tarjeta, entre expediente y vencimiento
  await page.fill('#numero', '363-1254/2026-01');
  await page.fill('#tema', 'Expediente con parque');
  await page.selectOption('#parque', 'Rosario');
  await page.selectOption('#area', 'Jurídica');
  await page.selectOption('#responsable', 'María García');
  await page.fill('#diasPlazo', '30');
  await page.click('#btnGuardar');
  await page.waitForTimeout(500);
  const hijos = await page.evaluate(() => {
    const tarjeta = [...document.querySelectorAll('.expediente-card-new')].find((c) => c.textContent.includes('Expediente con parque'));
    return tarjeta ? [...tarjeta.querySelector('.expediente-urgencia-title').children].map((h) => h.className.split(' ')[0]) : [];
  });
  ok(JSON.stringify(hijos) === JSON.stringify(['expediente-urgencia-tema', 'expediente-urgencia-label', 'expediente-parque-tag', 'expediente-ultima-nota', 'expediente-agente', 'expediente-urgencia-dias']), 'la fila muestra Tema → Expediente → Parque → Última nota → Agente → Vencimiento');
  ok((await page.locator('.expediente-parque-tag').first().textContent()).trim() === 'Rosario', 'el tag de la tarjeta dice Rosario');
  const tag = await page.locator('.expediente-parque-tag').first().evaluate((p) => { const c = getComputedStyle(p); return { fondo: c.backgroundColor, radio: c.borderRadius }; });
  ok(tag.fondo === 'rgba(0, 0, 0, 0)' && tag.radio === '0px', 'el tag va como línea de texto, sin chip de fondo');
  ok(ctx.getUltimoPost()?.expedientes?.find((e) => e.tema === 'Expediente con parque')?.parque === 'Rosario', 'el parque elegido se sincroniza con el expediente');
  ok(JSON.stringify(ctx.getUltimoPost()?.parques) === JSON.stringify(esperados), 'la lista de parques se sincroniza con el servidor');

  // Un expediente sin parque no dibuja tag vacío
  await page.evaluate(() => { expedientes.push({ id: 'sin', numero: '363-2/2026-01', tema: 'Sin parque', area: 'Jurídica', responsable: 'Ana', estado: 'activo', intervenciones: [], fechaInicio: '2099-01-05', diasPlazo: 30 }); guardarEnLS(false); renderizar(); });
  ok((await page.locator('.expediente-card-new', { hasText: 'Sin parque' }).locator('.expediente-parque-tag').count()) === 0, 'sin parque no se dibuja tag');

  // Refresco desde el servidor: la lista de parques viaja con los datos
  await page.waitForTimeout(600);
  ctx.ctl.datos = { expedientes: [], areas: ['Jurídica'], responsables: ['Ana'], parques: ['Güemes', 'Mosconi'] };
  await page.evaluate(() => { ultimaDescarga = 0; document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(500);
  ok(await page.evaluate(() => JSON.stringify(PARQUES) === JSON.stringify(['Güemes', 'Mosconi'])), 'al bajar datos se trae la lista de parques del servidor');

  ok(problemas.length === 0, 'sin errores de JS ni diálogos nativos' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  ctx.server.close();
}

/*
 * Resoluciones: la página carga el archivo histórico real (resoluciones.json,
 * 422 registros) desde un server local que imita al Worker. Existe porque esta
 * página pasó de 3 ejemplos a 422 registros reales con texto resolutivo, y los
 * tests estáticos no ven ni el paginado, ni los filtros, ni la ficha.
 */
async function testResoluciones(viewport, puerto) {
  console.log(`\n=== RESOLUCIONES (${viewport.width}x${viewport.height}) ===`);
  const html = fs.readFileSync(path.join(RAIZ, 'public/resoluciones.html'), 'utf8');
  const datos = JSON.parse(fs.readFileSync(path.join(RAIZ, 'resoluciones.json'), 'utf8'));
  let ultimoPost = null;

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          ultimoPost = JSON.parse(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(datos));
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(puerto, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('alert: ' + d.message()); await d.dismiss(); });
  await page.goto(`http://localhost:${puerto}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('.res-card').length > 0); await verTodas(page);

  const total = datos.resoluciones.length;
  ok(total === 422, `el archivo trae las ${total} resoluciones`);
  ok(!datos.resoluciones.some((r) => r.ejemplo), 'no quedó ninguna resolución de ejemplo');
  ok((await page.locator('#resCount').textContent()).includes(String(total)),
     'el contador muestra el total');

  // Paginado: 422 tarjetas de una sola vez es una lista infinita en el celular.
  const primeraTanda = await page.locator('.res-card').count();
  ok(primeraTanda === 100, `la primera tanda pinta 100 tarjetas (pintó ${primeraTanda})`);
  await page.click('#btnMas');
  await page.waitForTimeout(200);
  ok((await page.locator('.res-card').count()) === 200, '"Mostrar más" suma otra tanda');

  // Orden: más nueva primero. El N° va con ceros a la izquierda justamente
  // para que el sort por string no ponga "031" arriba de "100".
  const primera = await page.locator('.res-card-title').first().textContent();
  ok(/\/2025$/.test(primera), `la primera tarjeta es del año más nuevo (${primera})`);

  // Filtros: los desplegables viven en el panel que abre «Filtros».
  await page.click('#btnFiltros');
  await page.selectOption('#filterAnio', '2016');
  await page.waitForTimeout(150);
  const esperado2016 = datos.resoluciones.filter((r) => r.anio === '2016').length;
  ok((await page.locator('#resCount').textContent()).startsWith(esperado2016 + ' de '),
     `el filtro por año deja ${esperado2016} resoluciones de 2016`);
  await page.selectOption('#filterTema', 'Intimación');
  await page.waitForTimeout(150);
  const esperadoTema = datos.resoluciones.filter((r) => r.anio === '2016' && r.tema === 'Intimación').length;
  ok((await page.locator('#resCount').textContent()).startsWith(esperadoTema + ' de '),
     `año + tema combinan (${esperadoTema})`);

  // El enum de temas tiene que ser exactamente el del archivo: ni un tema de
  // los datos fuera del filtro, ni una opción del filtro que no filtre nada.
  const enum_ = await page.$$eval('#filterTema option', (o) => o.map((x) => x.value).filter(Boolean));
  const enDatos = [...new Set(datos.resoluciones.map((r) => r.tema))];
  ok(enDatos.every((t) => t && enum_.includes(t)),
     'todos los temas de los datos están en el filtro');
  ok(enum_.every((t) => enDatos.includes(t)),
     'ninguna opción del filtro queda sin resoluciones');
  ok(enum_.length === 30, `el filtro ofrece las 30 clasificaciones (ofrece ${enum_.length})`);
  await page.selectOption('#filterAnio', '');
  await page.selectOption('#filterTema', '');

  // La búsqueda tiene que entrar al texto resolutivo, no solo a los metadatos.
  await page.fill('#search', 'petroandina');
  await page.waitForTimeout(150);
  ok((await page.locator('.res-card').count()) === 1, 'la búsqueda encuentra texto del contenido');
  await page.fill('#search', '');
  await page.waitForTimeout(150);

  // ---- Análisis: tres KPIs en su propia pestaña, como en Proyectos ----
  // Los valores esperados se calculan acá desde resoluciones.json, no se
  // hardcodean: si el archivo crece, el test sigue siendo el mismo.
  const conteo = (arr, fn) => arr.reduce((o, r) => {
    const k = fn(r);
    if (k) o[k] = (o[k] || 0) + 1;
    return o;
  }, {});
  const maxDe = (o) => Math.max(...Object.values(o));
  const claveMax = (o) => Object.keys(o).find((k) => o[k] === maxDe(o));
  const porAnio = conteo(datos.resoluciones, (r) => r.anio);
  const porTema = conteo(datos.resoluciones, (r) => r.tema);
  // «Sn expediente» (109) y «Falta» (15) son marcadores del archivo, no
  // expedientes: contarlos hacía que el primero del ranking fuera un
  // placeholder. Se excluyen igual que en la app.
  const esMarcador = (e) => /^(sn\b|s\/n|falta$)/i.test(e);
  const porExpte = conteo(datos.resoluciones, (r) => (esMarcador(r.nro_expediente) ? null : r.nro_expediente));
  const temaAnio2016 = conteo(datos.resoluciones.filter((r) => r.anio === '2016'), (r) => r.tema);

  await page.evaluate(() => document.getElementById('tabDash').click());
  await page.waitForSelector('#viewDash:not([hidden])');
  ok(await page.locator('#viewList').isHidden(), 'la pestaña Análisis oculta el listado');
  ok(page.url().includes('#analisis'), 'la pestaña Análisis queda en el hash (#analisis)');

  const desbordeX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(desbordeX <= 0, `Análisis no desborda en horizontal (${desbordeX}px de más)`);

  // KPI 1: resoluciones por año. Una barra por año, y cada una con su cantidad.
  const filasAnio = page.locator('[data-kpi="anio"] .kpi-row');
  ok((await filasAnio.count()) === Object.keys(porAnio).length,
     `el gráfico por año tiene una barra por año (${Object.keys(porAnio).length})`);
  const malAnio = await filasAnio.evaluateAll((els, esp) =>
    els.filter((e) => esp[e.dataset.clave] !== Number(e.dataset.n)).map((e) => e.dataset.clave), porAnio);
  ok(malAnio.length === 0, `cada año muestra su cantidad exacta${malAnio.length ? ': mal en ' + malAnio.join(',') : ''}`);
  ok((await page.locator('#kpiAnioTotal').textContent()).includes(String(total)),
     'el KPI por año muestra el total del archivo');

  // KPI 2: temas. Ranking de los 10 principales, y el selector de año lo recorta.
  const filasTema = page.locator('[data-kpi="tema"] .kpi-row');
  ok((await filasTema.count()) === 10, 'el ranking de temas muestra los 10 principales');
  const temaTop = claveMax(porTema);
  ok((await filasTema.first().getAttribute('data-clave')) === temaTop &&
     Number(await filasTema.first().getAttribute('data-n')) === maxDe(porTema),
     `el tema principal es "${temaTop}" (${maxDe(porTema)})`);
  await page.selectOption('#kpiTemaAnio', '2016');
  await page.waitForTimeout(100);
  ok((await filasTema.first().getAttribute('data-clave')) === claveMax(temaAnio2016) &&
     Number(await filasTema.first().getAttribute('data-n')) === maxDe(temaAnio2016),
     `con año 2016 el tema principal es "${claveMax(temaAnio2016)}" (${maxDe(temaAnio2016)})`);
  await page.selectOption('#kpiTemaAnio', '');

  // La tarjeta «Expedientes con más resoluciones» se quitó del análisis; el
  // número de expedientes distintos sigue en el resumen de arriba.
  ok((await page.locator('[data-kpi="expte"]').count()) === 0, 'Expedientes con más resoluciones ya no aparece en el análisis');
  const expDistintos = Object.keys(porExpte).length;
  ok((await page.locator('#resExpedientes').textContent()).trim() === String(expDistintos),
     `el resumen dice cuántos expedientes distintos hay (${expDistintos})`);

  // Resumen (arriba del análisis, como el de Proyectos): totales, firmantes y
  // período de cada firmante, y el botón de imprimir.
  const firmantes = {};
  datos.resoluciones.forEach((r) => {
    const k = (r.autoridad || '').trim() || '(sin firma)';
    const f = firmantes[k] || (firmantes[k] = { n: 0, desde: r.anio, hasta: r.anio });
    f.n++;
    if (r.anio < f.desde) f.desde = r.anio;
    if (r.anio > f.hasta) f.hasta = r.anio;
  });
  const nFirmantes = Object.keys(firmantes).length;
  const anios = Object.keys(porAnio).sort();
  ok((await page.locator('#resTotal').textContent()).trim() === String(total),
     `el resumen muestra el total de resoluciones (${total})`);
  ok((await page.locator('#resAnios').textContent()).includes(anios[0]) &&
     (await page.locator('#resAnios').textContent()).includes(anios[anios.length - 1]),
     `el resumen muestra el período ${anios[0]}–${anios[anios.length - 1]}`);
  ok((await page.locator('#resFirmantesN').textContent()).trim() === String(nFirmantes),
     `el resumen cuenta los ${nFirmantes} firmantes distintos`);
  const filasFirm = page.locator('[data-firma]');
  ok((await filasFirm.count()) === nFirmantes, `la tabla de firmantes tiene una fila por firmante (${nFirmantes})`);
  const malFirm = await filasFirm.evaluateAll((els, esp) => els.filter((e) => {
    const f = esp[e.dataset.firma];
    return !f || Number(e.dataset.n) !== f.n || e.dataset.desde !== f.desde || e.dataset.hasta !== f.hasta;
  }).map((e) => e.dataset.firma), firmantes);
  ok(malFirm.length === 0, `cada firmante tiene su cantidad y su período exactos${malFirm.length ? ': mal en ' + malFirm.join(', ') : ''}`);
  const ordFirm = await filasFirm.evaluateAll((els) => els.map((e) => Number(e.dataset.n)))
    .then((ns) => ns.every((n, i) => i === 0 || ns[i - 1] >= n));
  ok(ordFirm, 'los firmantes salen de mayor a menor cantidad');
  // La impresión vive en el menú ⋮ (con su icono y el atajo Ctrl+P), no en la página.
  ok((await page.locator('#resImprimir').count()) === 0, 'no hay un botón Imprimir suelto en la página');
  await page.evaluate(() => { window.__printed = 0; window.print = function(){ window.__printed++; }; });
  await page.click('#menuBtn, .app-header__menu');
  await page.waitForSelector('.app-menu__item:has-text("Imprimir")');
  const atajoImp = await page.evaluate(() => {
    const b = [...document.querySelectorAll('.app-menu__item')].find((x) => x.textContent.includes('Imprimir'));
    return b ? (b.querySelector('.app-menu__atajo') || {}).textContent || '' : null;
  });
  ok(atajoImp === 'Ctrl+P', `el menú ⋮ tiene Imprimir con el atajo Ctrl+P (${atajoImp})`);
  await page.click('.app-menu__item:has-text("Imprimir")');
  ok((await page.evaluate(() => window.__printed)) === 1, 'Imprimir desde el menú llama a window.print una vez');

  // Ctrl+P nativo: aunque esté abierto el listado, el papel sale con el análisis.
  await page.evaluate(() => document.getElementById('tabList').click());
  await page.waitForSelector('#viewList:not([hidden])');
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  ok(await page.locator('#viewDash').isVisible() && await page.locator('#viewList').isHidden(),
     'al imprimir (Ctrl+P) en Listado, el papel sale con el análisis');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  ok(await page.locator('#viewList').isVisible(), 'al terminar la impresión vuelve el Listado');
  await page.evaluate(() => document.getElementById('tabDash').click());
  await page.waitForSelector('#viewDash:not([hidden])');

  await page.evaluate(() => document.getElementById('tabList').click());
  await page.waitForSelector('#viewList:not([hidden])');
  ok(await page.locator('#viewDash').isHidden(), 'volver a Listado oculta el análisis');
  ok((await page.locator('.res-card').count()) > 0, 'el listado vuelve con sus tarjetas');

  // ---- Análisis en 3D: escenas pintadas, tablas que suman el total y clics que llevan al listado ----
  await page.evaluate(() => document.getElementById('tabDash').click());
  await page.waitForSelector('#viewDash:not([hidden])');
  const ESCENAS = ['anAnio', 'anFirma', 'anTemas', 'anMes', 'anCompl'];
  const vacias3d = await page.evaluate(async (ids) => {
    const r = [];
    for (const id of ids) {
      const c = document.getElementById(id);
      c.scrollIntoView({ block: 'center' });
      await new Promise((k) => setTimeout(k, 1700));
      const d = c.width ? c.getContext('2d').getImageData(0, 0, c.width, c.height).data : [];
      let pintados = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 200) pintados++;
      if (pintados < 300) r.push(id);
    }
    return r;
  }, ESCENAS);
  ok(!vacias3d.length, `las 5 escenas 3D pintan (${vacias3d.join(', ') || 'ninguna vacía'})`);

  const sumaData = (sel) => page.locator(sel).evaluateAll((els) => els.reduce((a, e) => a + Number(e.dataset.n), 0));
  ok((await sumaData('[data-kpi="anio"] .kpi-row')) === total, `la tabla por año suma el total (${total})`);
  ok((await sumaData('[data-firma]')) === total, 'la tabla de firmantes suma el total');
  const conMes = datos.resoluciones.filter((r) => r.anio && /^\d{2}\/(0[1-9]|1[0-2])\/\d{4}$/.test(r.fecha || '')).length;
  ok((await sumaData('[data-kpi="mes"] .kpi-row')) === conMes,
     `el mapa por mes cuenta solo fechas con mes válido (${conMes} de ${total})`);
  const faltanN = datos.resoluciones.filter((r) => r.tema === 'Falta').length;
  ok(Number(await page.locator('#resCompl .kpi-row').first().getAttribute('data-n')) === total - faltanN,
     `la completitud dice cuántas resoluciones tienen texto (${total - faltanN})`);
  ok((await page.locator('#anFirmaLey [data-key]').count()) === nFirmantes,
     `la leyenda de firmantes tiene un color por firmante (${nFirmantes})`);

  // Leyenda: tocar un firmante lo aísla en la escena; tocarlo de nuevo lo suelta.
  const botonFirm = page.locator('#anFirmaLey [data-key]').first();
  await botonFirm.click();
  ok((await botonFirm.getAttribute('aria-pressed')) === 'true', 'tocar un firmante en la leyenda lo marca');
  await botonFirm.click();
  ok((await botonFirm.getAttribute('aria-pressed')) === 'false', 'tocarlo de nuevo lo suelta');

  // Tocar la escena abre el globo. Como el canvas no tiene elementos del DOM, se
  // recorre una rejilla de puntos hasta que una pieza responda.
  const tocarHasta = async (globoId, canvasId) => {
    const c = page.locator('#' + canvasId);
    await c.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1600);
    const box = await c.boundingBox();
    for (let fy = 0.2; fy <= 0.9; fy += 0.1) {
      for (let fx = 0.05; fx <= 0.95; fx += 0.1) {
        await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
        if (await page.locator('#' + globoId).isVisible()) return true;
      }
    }
    return false;
  };

  ok(await tocarHasta('anFirmaGlobo', 'anFirma'), 'tocar una porción de «Quién firma» abre el globo');
  const nombreFirma = (await page.locator('#anFirmaGlobo b').first().textContent()).trim();
  await page.click('#anFirmaGlobo button');
  await page.waitForSelector('#viewList:not([hidden])');
  ok((await page.inputValue('#search')) === nombreFirma,
     `«Ver en el listado» busca a «${nombreFirma}» en el listado`);
  ok((await page.locator('.res-card').count()) > 0, 'el listado filtrado por firmante tiene resoluciones');

  await page.evaluate(() => document.getElementById('tabDash').click());
  await page.waitForSelector('#viewDash:not([hidden])');
  await page.evaluate(() => document.getElementById('search').value = '');
  ok(await tocarHasta('anAnioGlobo', 'anAnio'), 'tocar una columna por año abre el globo');
  const cabeAnio = (await page.locator('#anAnioGlobo b').first().textContent()).trim();
  const anioTocado = cabeAnio.split(' · ')[0];
  await page.click('#anAnioGlobo button');
  await page.waitForSelector('#viewList:not([hidden])');
  ok((await page.inputValue('#filterAnio')) === anioTocado, `«Ver en el listado» filtra por el año ${anioTocado}`);
  await page.evaluate(() => document.getElementById('anioTabs').querySelector('[data-anio=""]').click());

  await page.evaluate(() => document.getElementById('tabDash').click());
  await page.waitForSelector('#viewDash:not([hidden])');
  ok(await tocarHasta('anTemasGlobo', 'anTemas'), 'tocar una barra de temas abre el globo');
  const temaTocado = (await page.locator('#anTemasGlobo b').first().textContent()).trim();
  await page.click('#anTemasGlobo button');
  await page.waitForSelector('#viewList:not([hidden])');
  ok((await page.inputValue('#filterTema')) === temaTocado, `«Ver en el listado» filtra por el tema «${temaTocado}»`);
  await page.evaluate(() => { document.getElementById('filterTema').value = ''; document.getElementById('filterTema').dispatchEvent(new Event('change')); });

  // Restablece el listado para el resto de la prueba.
  await page.evaluate(() => document.getElementById('anioTabs').querySelector('[data-anio=""]').click());
  await page.evaluate(() => { document.getElementById('search').value = ''; document.getElementById('search').dispatchEvent(new Event('input')); });
  await page.waitForTimeout(150);

  // Ficha: el contenido es el dato principal de una resolución.
  await page.locator('.res-card').first().click();
  await page.waitForSelector('.view-texto');
  const ficha = await page.locator('#modal').textContent();
  ok(ficha.includes('Contenido'), 'la ficha muestra la sección Contenido');
  ok((await page.locator('.view-texto').first().textContent()).length > 40,
     'la ficha trae el texto resolutivo completo');

  // Editar: el contenido tiene que ir y volver por el POST.
  await page.click('#btnEdit');
  await page.waitForSelector('#f_contenido');
  ok((await page.inputValue('#f_contenido')).length > 40, 'el formulario precarga el contenido');
  await page.fill('#f_contenido', 'Texto editado — ñandú ☕');
  await page.click('#resForm button[type=submit]');
  await page.waitForTimeout(600);
  ok(ultimoPost?.resoluciones?.length === total, 'el POST sube las 422 resoluciones');
  ok(ultimoPost.resoluciones.some((r) => r.contenido === 'Texto editado — ñandú ☕'),
     'el contenido editado llega al servidor con tildes y emoji intactos');

  ok(problemas.length === 0, 'sin errores de JS ni diálogos nativos' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  server.close();
}

async function testProyectos(viewport, puerto) {
  console.log(`\n=== PROYECTOS (${viewport.width}x${viewport.height}) ===`);
  const html = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
  const datos = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'));
  let ultimoPost = null;
  const SHA = 'sha-fijo-de-prueba';

  // Expedientes sintéticos, bien por encima del umbral de archivado
  // automático (132 días hábiles ≈ 6 meses hábiles): sirven para probar el
  // archivado sin tocar el archivo real. Uno Sin_tratamiento (debe
  // archivarse) y uno En_tratamiento con la misma fecha vieja (NO debe
  // archivarse — "en tratamiento" significa que alguien lo está trabajando,
  // aunque no haya quedado nota en la app).
  const expedienteViejo = {
    id: 'exp_archivo_test', nro_expediente: '999-00000/2020-0',
    nombre_empresa: 'Archivable De Prueba S.A.', fecha_inicio: '01/01/2020',
    parque_industrial: 'Salta', rubro: 'Manufactura', situacion: 'Sin_tratamiento',
    fecha_ultimo_movimiento: '01/01/2020 00:00', intervenciones: [],
    contacto_mail: 'solo.uno@ejemplo.com', contacto_mail_2: ''
  };
  const expedienteEnTratamientoViejo = {
    id: 'exp_no_archivo_test', nro_expediente: '999-00001/2020-0',
    nombre_empresa: 'No Archivable En Tratamiento S.A.', fecha_inicio: '01/01/2020',
    parque_industrial: 'Salta', rubro: 'Manufactura', situacion: 'En_tratamiento',
    fecha_ultimo_movimiento: '01/01/2020 00:00', intervenciones: []
  };
  const datosConViejo = Object.assign({}, datos, {
    expedientes: [expedienteViejo, expedienteEnTratamientoViejo, ...datos.expedientes]
  });

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/version-cartas')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: SHA }));
      return;
    }
    if (req.url.startsWith('/api/sync-cartas')) {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          ultimoPost = JSON.parse(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(Object.assign({}, ultimoPost || datosConViejo, { _meta: { existe: true, sha: SHA } })));
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(puerto, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('alert: ' + d.message()); await d.dismiss(); });
  await page.goto(`http://localhost:${puerto}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('.exp-card').length > 0); await verTodas(page);

  const total = datos.expedientes.length; // el archivo real, sin el sintético
  const totalServido = datosConViejo.expedientes.length; // + el sintético que agrega este test
  // Piso, no cifra: el archivo cambia con cada carga manual (157 → 158 el
  // 2026-10-20). Lo que importa es que sea la base real y no un fixture chico.
  ok(total >= 100, `el archivo trae los ${total} expedientes reales`);
  // No asume que el listado pinta los 157 tarjetas: con el archivado
  // automático, cuántas quedan activas depende de la fecha de hoy contra
  // fecha_ultimo_movimiento de cada una — es una propiedad real de los
  // datos, no una constante. Lo que SÍ tiene que valer siempre es la
  // conservación: nadie desaparece, cada expediente servido está en el
  // listado o en Archivo, nunca en ningún otro lado ni en los dos.
  const activosInicial = await page.locator('.exp-card').count();
  await page.evaluate(() => document.getElementById('tabArchivo').click());
  await page.waitForSelector('#archivoList');
  const archivadosInicial = await page.locator('#archivoList .exp-card').count();
  ok(activosInicial + archivadosInicial === totalServido,
     `listado (${activosInicial}) + archivo (${archivadosInicial}) suman los ${totalServido} expedientes servidos`);
  ok((await page.locator('#archivoList').textContent()).includes('Archivable De Prueba'),
     'el expediente sintético Sin_tratamiento (último movimiento en 2020) está en Archivo');
  ok(!(await page.locator('#archivoList').textContent()).includes('No Archivable En Tratamiento'),
     'el expediente sintético En_tratamiento NO entra a Archivo aunque tenga la misma fecha vieja');
  ok((await page.locator('#archivoList').textContent()).includes('Archivado el'),
     'las tarjetas en Archivo muestran la fecha de archivado');

  // Búsqueda en Archivo: la misma barra que en el listado, con el mismo
  // criterio. Filtra los archivados, dice cuántos quedaron y, sin resultados,
  // lo dice con su propia leyenda (no con la de "no hay archivados").
  const plural = (n) => `${n} expediente${n === 1 ? '' : 's'} archivado${n === 1 ? '' : 's'}`;
  ok(await page.locator('#busquedaListado').isVisible(), 'la búsqueda se ve en Archivo');
  await page.fill('#search', 'archivable de prueba');
  await page.waitForTimeout(100);
  ok((await page.locator('#archivoList .exp-card').count()) === 1,
     'buscar en Archivo deja solo el expediente que coincide');
  ok((await page.locator('#archivoCount').textContent()) === `1 de ${plural(archivadosInicial)}`,
     `el contador de Archivo dice "1 de N" (dice "${await page.locator('#archivoCount').textContent()}")`);
  await page.fill('#search', 'zzz-sin-coincidencia');
  await page.waitForTimeout(100);
  ok((await page.locator('#archivoList').textContent()).includes('Ningún expediente archivado coincide con la búsqueda'),
     'sin resultados en Archivo, la leyenda dice que ninguno coincide');
  await page.fill('#search', '');
  await page.waitForTimeout(100);
  ok((await page.locator('#archivoList .exp-card').count()) === archivadosInicial,
     'al borrar la búsqueda vuelven todos los archivados');
  ok((await page.locator('#archivoCount').textContent()) === plural(archivadosInicial),
     'sin búsqueda, el contador vuelve al total de archivados');

  await page.evaluate(() => document.getElementById('tabList').click());
  await page.waitForSelector('#expList');
  ok((await page.locator('.exp-card', { hasText: 'No Archivable En Tratamiento' }).count()) === 1,
     'el expediente En_tratamiento sigue en el listado normal');

  // Dashboard: las 5 secciones que reemplazaron a las tarjetas sueltas.
  await page.evaluate(() => document.getElementById('tabDash').click());
  await page.waitForSelector('.dash-section');
  for (const sec of ['Resumen', 'Situación', 'Parques', 'Rubros', 'Urgencias']) {
    await page.click(`[data-sec="${sec === 'Resumen' ? 'resumen' : sec === 'Situación' ? 'situacion' : sec === 'Parques' ? 'parques' : sec === 'Rubros' ? 'rubros' : 'urgencias'}"]`);
    await page.waitForTimeout(100);
    ok((await page.locator('.dash-section-head h2').first().textContent()).length > 0,
       `la sección "${sec}" del dashboard renderiza`);
  }
  await page.evaluate(() => document.getElementById('tabList').click());
  await page.waitForSelector('#expList');

  // Ficha + edición: el POST tiene que llegar con tildes/ñ intactas.
  // Una carta con fecha de inicio: el formulario la exige y varias viejas no la tienen.
  const conFecha = datos.expedientes.find((e) => e.situacion === 'En_tratamiento' && !e.archivado && e.fecha_inicio && e.nombre_empresa);
  await page.locator('#expList .exp-card', { hasText: conFecha.nombre_empresa }).first().click();
  await page.waitForSelector('#btnEdit');
  await page.click('#btnEdit');
  await page.waitForSelector('#f_nombre_empresa');
  await page.fill('#f_nombre_empresa', 'Editado — Güemes ñandú ☕ S.A.');
  await page.click('#expForm button[type=submit]');
  // Esta app debounce la subida 1500ms (DEBOUNCE_MS), a diferencia de
  // Seguimiento/Resoluciones que suben casi al instante.
  await page.waitForTimeout(2000);
  ok(ultimoPost?.expedientes?.length === totalServido, `el POST sube los ${totalServido} expedientes`);
  ok(ultimoPost.expedientes.some((e) => e.nombre_empresa === 'Editado — Güemes ñandú ☕ S.A.'),
     'el nombre editado llega al servidor con tildes, ñ y emoji intactos');

  // Contacto: dos teléfonos y dos mails, cada uno en su campo, con los rótulos
  // pedidos (2026-10-22). El formulario y la ficha usan los mismos nombres.
  await page.locator('.exp-card', { hasText: 'Editado — Güemes' }).first().click();
  await page.waitForSelector('#btnEdit');
  await page.click('#btnEdit');
  await page.waitForSelector('#f_contacto_tel');
  const rotulos = await page.evaluate(() => Object.fromEntries(
    ['f_representante_nombre', 'f_contacto_tel', 'f_contacto_tel_2', 'f_contacto_mail', 'f_contacto_mail_2']
      .map((id) => {
        const l = document.querySelector('label[for="' + id + '"]');
        return [id, l ? l.textContent.replace(/\*/g, '').trim() : null];
      })));
  ok(rotulos.f_representante_nombre === 'Representante (Nombre y Apellido)',
     `el rótulo del representante es "Representante (Nombre y Apellido)" (${rotulos.f_representante_nombre})`);
  ok(rotulos.f_contacto_tel === 'Tel (1)' && rotulos.f_contacto_tel_2 === 'Tel (2)'
     && rotulos.f_contacto_mail === 'Email (1)' && rotulos.f_contacto_mail_2 === 'Email (2)',
     `los contactos se rotulan Tel (1), Tel (2), Email (1), Email (2) (${JSON.stringify(rotulos)})`);
  await page.fill('#f_contacto_tel', '3875-111222');
  await page.fill('#f_contacto_tel_2', '3874-333444');
  await page.fill('#f_contacto_mail', 'primero@ejemplo.com');
  await page.fill('#f_contacto_mail_2', 'segundo@ejemplo.com');
  await page.click('#expForm button[type=submit]');
  await page.waitForTimeout(2000);
  const conContacto = ultimoPost?.expedientes?.find((e) => e.nombre_empresa === 'Editado — Güemes ñandú ☕ S.A.');
  ok(conContacto?.contacto_tel === '3875-111222' && conContacto?.contacto_tel_2 === '3874-333444'
     && conContacto?.contacto_mail === 'primero@ejemplo.com' && conContacto?.contacto_mail_2 === 'segundo@ejemplo.com',
     'los cuatro contactos llegan al servidor, cada uno en su campo');
  await page.locator('.exp-card', { hasText: 'Editado — Güemes' }).first().click();
  // Contacto como en Parques: una fila por dato, con ícono, rótulo y link
  // real (tel:/mailto:) hacia el número o la dirección.
  const filasContacto = page.locator('#modal .contact-row');
  await filasContacto.first().waitFor();
  const detalle = await filasContacto.evaluateAll((els) => els.map((a) => ({
    rotulo: a.querySelector('.contact-label').textContent,
    valor: a.querySelector('.contact-value').textContent,
    href: a.getAttribute('href'),
  })));
  const hrefDe = (rotulo) => detalle.find((f) => f.rotulo === rotulo)?.href;
  ok(hrefDe('Tel (1)') === 'tel:3875111222' && hrefDe('Tel (2)') === 'tel:3874333444',
     'cada teléfono es un link tel: hacia su número');
  ok(hrefDe('Email (1)') === 'mailto:primero@ejemplo.com' && hrefDe('Email (2)') === 'mailto:segundo@ejemplo.com',
     'cada mail es un link mailto: hacia su dirección');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // Rescatar: el expediente sintético vuelve del Archivo al listado.
  await page.evaluate(() => document.getElementById('tabArchivo').click());
  await page.waitForSelector('#archivoList');
  await page.locator('#archivoList .exp-card', { hasText: 'Archivable De Prueba' }).first().click();
  await page.waitForSelector('#btnRescatar');
  ok((await page.locator('#modal').textContent()).includes('Archivado el'),
     'la ficha del expediente archivado muestra cuándo se archivó');
  // Pedido del usuario (2026-10-21). Este expediente es el caso completo: está
  // archivado, tiene situación y tiene la nota automática de archivado, así que
  // si alguno de los tres vuelve al primer panel o el cartel "SISTEMA" vuelve a
  // dibujarse, el test lo ve.
  const panel = await page.evaluate(() => {
    const head = document.querySelector('#modal .view-head');
    return {
      extra: [...head.querySelectorAll('*')].filter((el) => !el.matches('.view-empresa, .view-exp')).length,
      texto: head.textContent.replace(/\s+/g, ' ').trim(),
      empresa: document.querySelector('#modal .view-empresa').textContent.trim(),
      nro: document.querySelector('#modal .view-exp').textContent.trim(),
      sys: document.querySelectorAll('#modal .notas-seccion .sys').length,
      notas: document.querySelector('#modal .notas-seccion').textContent,
      grilla: document.querySelector('#modal .view-section').textContent,
    };
  });
  const sinEspacios = (t) => t.replace(/\s+/g, '');
  ok(panel.extra === 0 && sinEspacios(panel.texto) === sinEspacios(panel.empresa + panel.nro),
     `el primer panel de la ficha muestra la empresa y el número, nada más ("${panel.texto}")`);
  ok(panel.grilla.includes('Situación') && panel.grilla.includes('Archivado el'),
     'la situación y la fecha de archivado bajaron a la grilla de Expediente, no se perdieron');
  ok(panel.sys === 0 && !/SISTEMA/i.test(panel.notas) && panel.notas.includes('Archivado automáticamente'),
     'la nota de archivado automático se lee sin el cartel "SISTEMA"');
  // Contacto: solo se dibuja lo que tiene dato. Este expediente tiene un
  // solo mail cargado (Email (2) vacío): no puede aparecer una fila vacía.
  const filasViejo = await page.locator('#modal .contact-row').evaluateAll((els) => els.map((a) => ({
    rotulo: a.querySelector('.contact-label').textContent, href: a.getAttribute('href') })));
  ok(JSON.stringify(filasViejo) === JSON.stringify([{ rotulo: 'Email (1)', href: 'mailto:solo.uno@ejemplo.com' }]),
     `con un solo mail cargado, la ficha dibuja solo esa fila (${JSON.stringify(filasViejo)})`);
  await page.click('#btnRescatar');
  await page.waitForTimeout(2000); // debounce de la subida
  ok(ultimoPost?.expedientes?.find((e) => e.id === 'exp_archivo_test' && e.archivado === false) != null,
     'rescatarlo sube archivado:false al servidor');
  await page.evaluate(() => document.getElementById('tabList').click());
  await page.waitForSelector('#expList');
  ok((await page.locator('.exp-card', { hasText: 'Archivable De Prueba' }).count()) === 1,
     'el expediente rescatado vuelve a aparecer en el listado');

  ok(problemas.length === 0, 'sin errores de JS ni diálogos nativos' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  server.close();
}

/*
 * Proyectos: dos cargas manuales seguidas, la segunda mientras la primera
 * todavía sube. Antes la segunda se perdía: el POST que terminaba borraba la
 * marca de pendiente sin mirar si había llegado algo nuevo, nunca se enviaba,
 * y la descarga siguiente la pisaba en el dispositivo. Además el POST no
 * devolvía su sha, así que cada guardado posterior daba 409 contra sí mismo.
 */
async function testProyectosCargaSolapada() {
  console.log('\n=== PROYECTOS: CARGAS SOLAPADAS NO SE PIERDEN ===');
  const html = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
  const inicial = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'));
  const POST_MS = 1500;
  let store = JSON.parse(JSON.stringify(inicial));
  // Copia del servidor con el nombre anterior del parque: al cargar tiene que
  // aparecer como Rosario, no como un parque que la lista no reconoce.
  store.expedientes[0].parque_industrial = 'RDLF';
  let sha = 'sha-0';
  const respuestas = [];

  const server = http.createServer((req, res) => {
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/api/version-cartas')) return json(200, { version: sha });
    if (req.url.startsWith('/api/sync-cartas')) {
      if (req.method === 'GET') return json(200, Object.assign({}, store, { _meta: { existe: true, sha } }));
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const p = JSON.parse(body);
        // Mismo contrato que el Worker: 409 si la base cambió desde _baseSha.
        if (p._baseSha && p._baseSha !== sha) {
          respuestas.push(409);
          return json(409, { error: 'conflicto', actual: Object.assign({}, store, { _meta: { existe: true, sha } }) });
        }
        setTimeout(() => {
          const nuevo = Object.assign({}, p);
          delete nuevo._baseSha; delete nuevo._meta;
          store = nuevo;
          sha = 'sha-' + (respuestas.length + 1);
          respuestas.push(200);
          json(200, { ok: true, sha });
        }, POST_MS);
      });
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(8791, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { await d.dismiss(); });
  await page.goto('http://localhost:8791/', { waitUntil: 'networkidle' });
  await page.waitForSelector('.app-fab'); await verTodas(page);

  const cargar = async (nombre) => {
    await page.click('.app-fab');
    await page.waitForSelector('#f_nombre_empresa');
    await page.fill('#f_nombre_empresa', nombre);
    await page.fill('#f_fecha_inicio', '2026-10-09');
    await page.click('#expForm button[type=submit]');
  };
  const enServidor = (n) => store.expedientes.some((e) => e.nombre_empresa === n);

  const guardadoAlCargar = await page.evaluate(() => JSON.parse(localStorage.getItem('cartas_intencion_parques_v3') || '[]'));
  ok(!guardadoAlCargar.some((e) => e.parque_industrial === 'RDLF') && guardadoAlCargar.some((e) => e.id === store.expedientes[0].id && e.parque_industrial === 'Rosario'),
     'una copia del servidor con RDLF se lee como Rosario');

  // Alta: calendario nativo igual que Expediente, arranca con la fecha de hoy,
  // título «Nuevo proyecto» y el parque aparece como Rosario.
  await page.click('.app-fab');
  await page.waitForSelector('#f_nombre_empresa');
  const formulario = await page.evaluate(() => {
    const fecha = document.getElementById('f_fecha_inicio');
    const hoy = new Date();
    const iso = hoy.getFullYear() + '-' + String(hoy.getMonth() + 1).padStart(2, '0') + '-' + String(hoy.getDate()).padStart(2, '0');
    const parques = [...document.getElementById('f_parque_industrial').options].map((o) => o.value);
    return { tipo: fecha.type, valor: fecha.value, iso,
      titulo: document.querySelector('.modal-head h2').textContent,
      rosario: parques.includes('Rosario'), rdlf: parques.includes('RDLF'),
      etiqueta: getComputedStyle(document.querySelector('label[for="f_nombre_empresa"]')).fontSize };
  });
  ok(formulario.tipo === 'date', 'la fecha de inicio usa el calendario nativo, igual que Expediente');
  ok(formulario.valor === formulario.iso, `el alta arranca con la fecha de hoy (${formulario.valor})`);
  ok(formulario.titulo === 'Nuevo proyecto', `el título del alta es «Nuevo proyecto» (${formulario.titulo})`);
  ok(formulario.rosario && !formulario.rdlf, 'el parque aparece como Rosario, no como RDLF');
  ok(formulario.etiqueta === '14px', `las etiquetas miden 14px (${formulario.etiqueta})`);
  await page.click('#xClose');
  await page.waitForTimeout(150);

  await cargar('CARGA SOLAPADA A');
  await page.waitForTimeout(2000); // A ya está subiendo (arranca a los 1500 ms)
  await cargar('CARGA SOLAPADA B'); // se guarda mientras A vuela

  for (let i = 0; i < 20 && !enServidor('CARGA SOLAPADA B'); i++) await page.waitForTimeout(500);
  ok(enServidor('CARGA SOLAPADA A'), 'la carga A llega al servidor');
  ok(store.expedientes.find((e) => e.nombre_empresa === 'CARGA SOLAPADA A')?.fecha_inicio === '09/10/2026',
     'la fecha del calendario se guarda en el formato dd/mm/aaaa de siempre');
  ok(enServidor('CARGA SOLAPADA B'), 'la carga hecha mientras A subía llega al servidor (antes se perdía)');
  ok(await page.evaluate(() => localStorage.getItem('cartas_intencion_parques_v3')).then((r) => JSON.parse(r).some((e) => e.nombre_empresa === 'CARGA SOLAPADA B')),
     'y sigue en el dispositivo');
  ok(!respuestas.includes(409), 'ningún 409 espurio: el POST devuelve el sha y el siguiente lo usa como base');
  ok(problemas.length === 0, 'sin errores de JS' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  server.close();
}

/*
 * Proyectos, dos casos de pérdida o desorden de datos:
 *  - Arranque con copia vieja: el dispositivo tiene una marca de pendiente y
 *    una copia local sin la carga que otro dispositivo ya subió. Antes subía
 *    esa copia con _baseSha null y el servidor perdía la carga ajena.
 *  - Archivo: ordenado por fecha de archivado de verdad, no por texto
 *    dd/mm/aaaa (20/12/2025 quedaba antes que 15/01/2026).
 */
async function testProyectosArranqueYArchivo() {
  console.log('\n=== PROYECTOS: ARRANQUE CON COPIA VIEJA Y ORDEN DEL ARCHIVO ===');
  const html = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
  const inicial = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'));
  const store = JSON.parse(JSON.stringify(inicial));
  store.expedientes.push({
    id: 'exp_otro_dispositivo', nro_expediente: '363-99999/2026-01',
    nombre_empresa: 'CARGA DEL OTRO DISPOSITIVO', fecha_inicio: '09/10/2026',
    situacion: 'Sin_tratamiento', intervenciones: [],
    actualizado_en: new Date().toISOString()
  });
  let sha = 'sha-7';
  const posts = [];

  const server = http.createServer((req, res) => {
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/api/version-cartas')) return json(200, { version: sha });
    if (req.url.startsWith('/api/sync-cartas')) {
      if (req.method === 'GET') return json(200, Object.assign({}, store, { _meta: { existe: true, sha } }));
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const p = JSON.parse(body);
        posts.push({ baseSha: p._baseSha, tieneOtro: p.expedientes.some((e) => e.id === 'exp_otro_dispositivo') });
        // Mismo contrato que el Worker: 409 si la base cambió desde _baseSha.
        if (p._baseSha && p._baseSha !== sha) {
          return json(409, { error: 'conflicto', actual: Object.assign({}, store, { _meta: { existe: true, sha } }) });
        }
        store.expedientes = p.expedientes;
        sha = 'sha-' + (posts.length + 7);
        json(200, { ok: true, sha });
      });
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(8789, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { await d.dismiss(); });
  const url = 'http://localhost:8789/';

  // 1) Copia vieja + pendiente, sin la carga ajena.
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.evaluate((base) => {
    localStorage.setItem('cartas_intencion_parques_v3', JSON.stringify(base));
    localStorage.setItem('cartas_intencion_sync_pendiente_v2', '1');
  }, inicial.expedientes);
  await page.reload({ waitUntil: 'networkidle' });
  for (let i = 0; i < 16 && !store.expedientes.some((e) => e.id === 'exp_otro_dispositivo'); i++) await page.waitForTimeout(500);
  ok(store.expedientes.some((e) => e.id === 'exp_otro_dispositivo'),
     'la carga que otro dispositivo ya subió sobrevive al arranque con copia vieja');
  ok(posts.length > 0 && posts.every((p) => p.baseSha === 'sha-7'),
     'el POST del arranque lleva el sha del servidor como base, no null');
  ok(await page.evaluate(() => JSON.parse(localStorage.getItem('cartas_intencion_parques_v3')).some((e) => e.id === 'exp_otro_dispositivo')),
     'y el dispositivo también la tiene después de fusionar');

  // 2) Orden del Archivo con fechas que cruzan años.
  const archivados = [
    ['ARCH 20 DIC 2025', '20/12/2025 10:00'],
    ['ARCH 05 ENE 2026', '05/01/2026 09:00'],
    ['ARCH 01 DIC 2025', '01/12/2025 08:00'],
    ['ARCH 15 ENE 2026', '15/01/2026 09:00']
  ].map(([nombre, fecha], i) => ({
    id: 'exp_arch_' + i, nro_expediente: '999-0000' + i + '/2025-0', nombre_empresa: nombre,
    fecha_inicio: '01/01/2025', situacion: 'Sin_tratamiento', archivado: true,
    fecha_archivado: fecha, intervenciones: []
  }));
  store.expedientes.push(...archivados);
  sha = 'sha-8';
  await page.evaluate(() => { localStorage.clear(); });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('.exp-card').length > 0); await verTodas(page);
  await page.evaluate(() => document.getElementById('tabArchivo').click());
  await page.waitForSelector('#archivoList .exp-card');
  const orden = await page.locator('#archivoList .exp-card').allTextContents();
  const posiciones = ['ARCH 15 ENE 2026', 'ARCH 05 ENE 2026', 'ARCH 20 DIC 2025', 'ARCH 01 DIC 2025']
    .map((n) => orden.findIndex((t) => t.includes(n)));
  ok(posiciones.every((p) => p >= 0) && posiciones.every((p, i) => i === 0 || p > posiciones[i - 1]),
     'el Archivo muestra el más reciente primero: 15/01/2026, 05/01/2026, 20/12/2025, 01/12/2025');

  ok(problemas.length === 0, 'sin errores de JS' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  server.close();
}

/*
 * Proyectos, puntos de la auditoría 3 a 6:
 *  3. El número de expediente se valida (formato y duplicado) cuando es nuevo
 *     o cambió; los registros viejos con otra forma se pueden editar.
 *  4. Dentro de un color del semáforo, lo más urgente va primero.
 *  5. Escape y el clic afuera no cierran un formulario con texto sin guardar.
 */
/*
 * Proyectos: las salidas de la ficha y el borrado con Deshacer. Cada caso
 * existe por un defecto real que se encontró leyendo el código y se confirmó
 * antes de tocarlo: (1) un clic sobre el fondo que nace de seleccionar texto
 * dentro de la ficha abría la tarjeta sin que nadie quisiera salir; (2) el
 * botón atrás cambiaba la vista con la ficha sucia, sin preguntar y con la URL
 * desfasada de la pantalla; (3) Eliminar usaba confirm() nativo.
 */
async function testProyectosSalidasYDeshacer() {
  console.log('\n=== PROYECTOS: SALIDAS DE LA FICHA Y DESHACER ===');
  const html = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
  const inicial = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'));
  const store = JSON.parse(JSON.stringify(inicial));
  const objetivo = store.expedientes.find((e) => e.nombre_empresa && !e.archivado);
  let sha = 'sha-0';
  const posts = [];

  const server = http.createServer((req, res) => {
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/api/version-cartas')) return json(200, { version: sha });
    if (req.url.startsWith('/api/sync-cartas')) {
      if (req.method === 'GET') return json(200, Object.assign({}, store, { _meta: { existe: true, sha } }));
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const p = JSON.parse(body);
        posts.push(p);
        if (p._baseSha && p._baseSha !== sha) return json(409, { error: 'conflicto', actual: Object.assign({}, store, { _meta: { existe: true, sha } }) });
        store.expedientes = p.expedientes;
        store.eliminados = p.eliminados || [];
        sha = 'sha-' + (posts.length + 1);
        json(200, { ok: true, sha });
      });
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(8785, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  // Ningún diálogo nativo: ni confirm() ni alert(). Si aparece, es regresión.
  page.on('dialog', async (d) => { problemas.push('dialog nativo: ' + d.message()); await d.dismiss(); });
  await page.goto('http://localhost:8785/', { waitUntil: 'networkidle' });
  await page.waitForSelector('.app-fab'); await verTodas(page);
  const modalAbierto = async () => !(await page.locator('#veil').evaluate((v) => v.hidden));
  const tarjetaVisible = () => page.isVisible('.cc-card');
  const esperar = (ms) => page.waitForTimeout(ms);
  const abrirFicha = async () => {
    await page.locator('.exp-card', { hasText: objetivo.nombre_empresa }).first().click();
    await page.waitForSelector('#btnEdit');
  };

  // A) Clic sobre el fondo que nace de seleccionar texto dentro de la ficha:
  // el gesto empieza en el campo y termina afuera. No debe abrir la tarjeta.
  await abrirFicha();
  await page.click('#btnEdit');
  await page.waitForSelector('#f_nombre_empresa');
  await page.fill('#f_nombre_empresa', 'TEXTO A SELECCIONAR');
  const campo = await page.locator('#f_nombre_empresa').boundingBox();
  await page.mouse.move(campo.x + 5, campo.y + campo.height / 2);
  await page.mouse.down();
  await page.mouse.move(5, 5, { steps: 5 });   // arrastre hasta el fondo
  await page.mouse.up();
  await esperar(150);
  ok(!(await tarjetaVisible()) && (await modalAbierto()),
     'arrastrar desde la ficha hasta el fondo no abre la tarjeta (el gesto no empezó afuera)');

  // B) Clic real en el fondo con texto sin guardar: sí pregunta.
  await page.mouse.click(5, 5);
  await esperar(150);
  ok(await tarjetaVisible(), 'un clic que empieza y termina en el fondo sí pregunta con texto sin guardar');
  await page.click('.cc-card [data-opcion="seguir"]');
  await esperar(100);

  // C) Botón atrás (hash) con la ficha sucia: pregunta, y «Seguir editando»
  // deja la ficha abierta y la URL de vuelta en la vista que se ve.
  await page.evaluate(() => { location.hash = '#archivo'; });
  await esperar(200);
  ok(await tarjetaVisible() && (await modalAbierto()), 'cambiar la vista con la ficha sucia pregunta antes de hacerlo');
  await page.click('.cc-card [data-opcion="seguir"]');
  await esperar(200);
  ok((await page.evaluate(() => location.hash)) === '#listado' && (await modalAbierto()) &&
     (await page.locator('#viewList').isVisible()),
     'con «Seguir editando» la URL vuelve a #listado y la vista no cambia');

  // D) Mismo caso, «No guardar»: la ficha se cierra y la vista cambia.
  await page.evaluate(() => { location.hash = '#archivo'; });
  await esperar(200);
  await page.click('.cc-card [data-opcion="descartar"]');
  await esperar(200);
  ok(!(await modalAbierto()) && (await page.locator('#viewArchivo').isVisible()),
     '«No guardar» cierra la ficha y muestra la vista pedida');
  await page.evaluate(() => { location.hash = '#listado'; });
  await esperar(200);

  // E) Mismo caso, «Guardar» con un error de validación: la ficha queda
  // abierta con el error y la URL vuelve a la vista que se ve.
  await abrirFicha();
  await page.click('#btnEdit');
  await page.waitForSelector('#f_fecha_inicio');
  await page.fill('#f_fecha_inicio', '');   // sin fecha: el calendario no admite una inválida
  await page.evaluate(() => { location.hash = '#dashboard'; });
  await esperar(200);
  await page.click('.cc-card [data-opcion="guardar"]');
  await esperar(300);
  ok((await modalAbierto()) && (await page.evaluate(() => location.hash)) === '#listado',
     'Guardar con error de validación deja la ficha abierta y la URL en la vista que se ve');
  await page.click('#xClose');
  await esperar(150);
  await page.click('.cc-card [data-opcion="descartar"]');
  await esperar(150);

  // F) Eliminar: sin confirm nativo, borra al instante y ofrece Deshacer.
  const cantAntes = store.expedientes.length;
  await abrirFicha();
  await page.click('#btnEdit');
  await page.waitForSelector('#btnDelete');
  await page.click('#btnDelete');
  await esperar(250);
  // La subida va con debounce de 1500 ms (DEBOUNCE_MS): esperar al POST, no adivinarlo.
  const toast = page.locator('#toast');
  ok(!(await toast.isHidden()) && (await page.locator('#toastAccion').isVisible()),
     'Eliminar muestra el toast con Deshacer');
  await esperar(2200);
  const ultimo = posts[posts.length - 1];
  ok(ultimo && ultimo.expedientes.length === cantAntes - 1,
     'el expediente sale de la lista y el resto de los datos queda igual');
  ok(ultimo && !ultimo.expedientes.some((e) => e.id === objetivo.id) && ultimo.eliminados.some((t) => t.id === objetivo.id),
     'el borrado sube con su lápida (eliminados), para que no reaparezca en otro dispositivo');
  await page.click('#toastAccion');
  await esperar(2200);
  const restaurado = posts[posts.length - 1];
  ok(restaurado && restaurado.expedientes.some((e) => e.id === objetivo.id) && !restaurado.eliminados.some((t) => t.id === objetivo.id),
     'Deshacer restaura el expediente y saca su lápida; el POST lo lleva de vuelta');
  ok(await toast.isHidden(), 'después de Deshacer el toast se oculta');

  ok(problemas.length === 0, 'sin errores de JS ni diálogos nativos' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  server.close();
}

async function testProyectosValidacionYOrden() {
  console.log('\n=== PROYECTOS: NÚMERO, ORDEN DEL SEMÁFORO Y FORMULARIO SUCIO ===');
  const html = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
  const inicial = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'));
  const formato = /^\d{3}\s*[-–—]\s*\d{1,6}\/\d{4}\s*[-–—]\s*\d{1,2}$/;
  const valido = inicial.expedientes.find((e) => formato.test(e.nro_expediente));
  const legacy = inicial.expedientes.find((e) =>
    !/^\d{3}-\d{1,6}\/\d{4}-\d{1,2}$/.test(e.nro_expediente) &&
    inicial.expedientes.filter((x) => x.nombre_empresa === e.nombre_empresa).length === 1);
  const store = JSON.parse(JSON.stringify(inicial));
  // Dos vencidos en rojo con fechas distintas: el de 2020 tiene que ir primero.
  const vencidoViejo = { id: 'exp_rojo_2020', nro_expediente: '999-00001/2020-0', nombre_empresa: 'ROJO DE 2020 S.A.',
    fecha_inicio: '01/01/2020', situacion: 'Sin_tratamiento', intervenciones: [] };
  const vencidoReciente = { id: 'exp_rojo_2025', nro_expediente: '999-00002/2025-0', nombre_empresa: 'ROJO DE 2025 S.A.',
    fecha_inicio: '01/06/2025', situacion: 'Sin_tratamiento', intervenciones: [] };
  store.expedientes.push(vencidoReciente, vencidoViejo);
  let sha = 'sha-0';
  const posts = [];

  const server = http.createServer((req, res) => {
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/api/version-cartas')) return json(200, { version: sha });
    if (req.url.startsWith('/api/sync-cartas')) {
      if (req.method === 'GET') return json(200, Object.assign({}, store, { _meta: { existe: true, sha } }));
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const p = JSON.parse(body);
        posts.push(p);
        if (p._baseSha && p._baseSha !== sha) return json(409, { error: 'conflicto', actual: Object.assign({}, store, { _meta: { existe: true, sha } }) });
        store.expedientes = p.expedientes;
        sha = 'sha-' + (posts.length + 1);
        json(200, { ok: true, sha });
      });
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(8788, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { await d.dismiss(); });
  await page.goto('http://localhost:8788/', { waitUntil: 'networkidle' });
  await page.waitForSelector('.app-fab'); await verTodas(page);
  const modalTexto = () => page.locator('#modal').textContent();
  const modalAbierto = async () => !(await page.locator('#veil').evaluate((v) => v.hidden));

  // 3a) Alta con formato inválido: no se guarda y lo dice.
  await page.click('.app-fab');
  await page.waitForSelector('#f_nro_expediente');
  await page.fill('#f_nro_expediente', '123');
  await page.fill('#f_nombre_empresa', 'ALTA CON NRO MAL');
  await page.fill('#f_fecha_inicio', '2026-10-09');
  await page.click('#expForm button[type=submit]');
  await page.waitForTimeout(2000);
  ok((await modalTexto()).includes('Formato: 363-1254/2025-01'), 'un número mal formado se rechaza con el formato esperado');
  // El archivado automático de la carga (Sin_tratamiento vencidos) también hace POST:
  // lo que importa es que ningún POST lleve el alta rechazada.
  ok(!posts.some((p) => p.expedientes.some((e) => e.nombre_empresa === 'ALTA CON NRO MAL' || e.nro_expediente === '123')),
     'y no sale ningún POST con ese número');

  // 3b) Alta con un número que ya existe, escrito con otros guiones y espacios.
  await page.fill('#f_nro_expediente', valido.nro_expediente.replace('-', ' – '));
  const postsAntes3b = posts.length;
  await page.click('#expForm button[type=submit]');
  await page.waitForTimeout(300);
  ok((await modalTexto()).includes('Ya existe un expediente con ese número'),
     'un número repetido se rechaza aunque venga con otros guiones o espacios');
  ok(posts.length === postsAntes3b, 'y tampoco sale POST');

  // 3c) Editar un registro viejo con otra forma sin tocar su número: se guarda.
  // Quedó texto sin guardar del 3b: la × ahora pregunta con la tarjeta, y el
  // test elige «No guardar» para seguir con el registro viejo.
  await page.click('#xClose');
  await page.waitForTimeout(200);
  await page.click('.cc-card [data-opcion="descartar"]');
  await page.waitForTimeout(200);
  await page.locator('.exp-card', { hasText: legacy.nombre_empresa }).first().click();
  await page.click('#btnEdit');
  await page.waitForSelector('#f_nombre_empresa');
  await page.fill('#f_nombre_empresa', legacy.nombre_empresa + ' EDITADO');
  await page.click('#expForm button[type=submit]');
  await page.waitForTimeout(2200);
  ok(posts.some((p) => p.expedientes.some((e) => e.nombre_empresa === legacy.nombre_empresa + ' EDITADO' && e.nro_expediente === legacy.nro_expediente)),
     'editar un expediente con número en otro formato guarda, sin tocar el número');

  // 5) Escape con texto sin guardar no cierra ni descarta.
  await page.click('.app-fab');
  await page.waitForSelector('#f_nombre_empresa');
  await page.fill('#f_nombre_empresa', 'TEXTO QUE NO SE PIERDE');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  ok(await modalAbierto(), 'Escape con texto sin guardar no cierra la ficha');
  ok(await page.isVisible('.cc-card'), 'Escape con texto sin guardar muestra la tarjeta «¿Desea guardar los cambios?»');
  ok((await page.inputValue('#f_nombre_empresa')) === 'TEXTO QUE NO SE PIERDE', 'y lo escrito sigue ahí');
  await page.click('.cc-card [data-opcion="seguir"]'); // seguir editando: no pierde nada
  await page.waitForTimeout(150);
  ok(await modalAbierto() && !(await page.isVisible('.cc-card')), 'Seguir editando deja la ficha abierta y cierra la tarjeta');
  await page.click('#xClose'); // la × pregunta de nuevo
  await page.waitForTimeout(150);
  await page.click('.cc-card [data-opcion="descartar"]'); // no guardar: descarte explícito
  await page.waitForTimeout(150);
  ok(!(await modalAbierto()), 'la × + «No guardar» descarta y cierra la ficha');

  // 4) Orden dentro del rojo: el vencido hace más tiempo va antes.
  await page.waitForSelector('#expList .exp-card');
  await verTodas(page);
  await page.selectOption('#ordenLista', 'demora');
  const nombres = await page.locator('#expList .exp-card').allTextContents();
  const iViejo = nombres.findIndex((t) => t.includes('ROJO DE 2020'));
  const iReciente = nombres.findIndex((t) => t.includes('ROJO DE 2025'));
  ok(iViejo >= 0 && iReciente >= 0 && iViejo < iReciente,
     'dentro del rojo, el vencido desde 2020 aparece antes que el de 2025');

  ok(problemas.length === 0, 'sin errores de JS' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  server.close();
}

/*
 * Parques: lotes y empresas de Güemes, importados de la base SQLite
 * normalizada que pasó el usuario (no de las planillas de Drive). Protocolo
 * simple, como Resoluciones. Existe porque los tests estáticos no ven el
 * cruce lote<->empresa (titularidad, sublocación vía ocupaciones) ni el
 * guardado por el modal.
 */
// Proyectos: orden de la pantalla, filtros desplegables y configuración del
// semáforo con Guardar / Cancelar. Pedido del usuario (2026-10-20): el plazo
// sale del encabezado y vive en Análisis › Urgencias.
// Las tarjetas de expediente van en grilla: 2 por fila en el celular y tantas
// como entren en desktop. Se mide por las pistas que calcula el navegador
// (grid-template-columns), no por el CSS escrito.
async function testProyectosGrillaTarjetas(viewport, puerto) {
  console.log(`\n=== PROYECTOS: GRILLA DE TARJETAS (${viewport.width}x${viewport.height}) ===`);
  const html = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
  const store = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'));
  const server = http.createServer((req, res) => {
    const json = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/api/version-cartas')) return json({ version: 'sha-grilla' });
    if (req.url.startsWith('/api/sync-cartas')) return json(Object.assign({}, store, { _meta: { existe: true, sha: 'sha-grilla' } }));
    if (req.url.startsWith('/api/')) return json({});
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(puerto, r));

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport });
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  await page.goto(`http://localhost:${puerto}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('#expList .exp-card').length > 0); await verTodas(page);

  // Rediseño 2026-12-23: una carta por fila, a todo el ancho, con los m² adelante.
  const filas = await page.$$eval('#expList .exp-card', (els) => els.slice(0, 4).map((e) => {
    const r = e.getBoundingClientRect(), c = e.querySelector('.fila-cifra').getBoundingClientRect();
    return { top: Math.round(r.top), ancho: r.width, cifraPrimero: c.left < e.querySelector('.exp-card-main').getBoundingClientRect().left };
  }));
  const anchoLista = await page.$eval('#expList', (el) => el.getBoundingClientRect().width);
  ok(new Set(filas.map((f) => f.top)).size === filas.length, 'cada carta ocupa su propia fila');
  ok(filas.every((f) => Math.abs(f.ancho - anchoLista) < 1 && f.cifraPrimero), 'la fila usa todo el ancho y empieza por los m²');

  const desbordeX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(desbordeX <= 0, `la grilla no desborda en horizontal (${desbordeX}px de más)`);
  ok(problemas.length === 0, 'sin errores de JS' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  server.close();
}

async function testProyectosLayoutYFiltros() {
  console.log('\n=== PROYECTOS: ORDEN DE LA PANTALLA, FILTROS Y CONFIGURACIÓN ===');
  const html = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
  const store = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'));
  let sha = 'sha-fil-1';
  const posts = [];

  const server = http.createServer((req, res) => {
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/api/version-cartas')) return json(200, { version: sha });
    if (req.url.startsWith('/api/sync-cartas')) {
      if (req.method === 'GET') return json(200, Object.assign({}, store, { _meta: { existe: true, sha } }));
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const p = JSON.parse(body);
        posts.push(p);
        sha = 'sha-fil-' + (posts.length + 1);
        json(200, { ok: true, sha });
      });
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(8788, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  await page.goto('http://localhost:8788/proyectos.html', { waitUntil: 'networkidle' });

  // Orden: título → búsqueda → pestañas → contenido.
  const orden = await page.evaluate(() => {
    const y = (sel) => document.querySelector(sel).getBoundingClientRect().top;
    return { titulo: y('.app-header__titulo'), busqueda: y('#busquedaListado'), pestanas: y('.app-tabs'), contenido: y('#viewList') };
  });
  ok(orden.titulo < orden.busqueda && orden.busqueda < orden.pestanas && orden.pestanas < orden.contenido,
    `el orden es título → búsqueda → pestañas → contenido (${JSON.stringify(orden)})`);

  // La búsqueda filtra Listado y Archivo: se oculta solo en Análisis.
  ok(await page.locator('#busquedaListado').isVisible(), 'la búsqueda se ve en el listado');
  await page.evaluate(() => document.getElementById('tabArchivo').click());
  ok(await page.locator('#busquedaListado').isVisible(), 'la búsqueda se ve en Archivo');
  await page.evaluate(() => document.getElementById('tabDash').click());
  ok(!(await page.locator('#busquedaListado').isVisible()), 'la búsqueda se oculta en Análisis');
  await page.evaluate(() => document.getElementById('tabList').click());
  ok(await page.locator('#busquedaListado').isVisible(), 'la búsqueda vuelve al listado');

  // Ningún control de plazo queda en el encabezado del listado.
  ok(await page.locator('#plazoDias').count() === 0 && await page.locator('.settings-row').count() === 0,
    'el plazo ya no está en el listado');

  // Filtros avanzados: cerrados por defecto, se abren desde el botón.
  ok(await page.locator('#filtrosPanel').isHidden(), 'los filtros avanzados arrancan plegados');
  ok((await page.getAttribute('#filtrosToggle', 'aria-expanded')) === 'false', 'el botón Filtros dice que está cerrado');
  await page.click('#filtrosToggle');
  ok(await page.locator('#filtrosPanel').isVisible(), 'el botón Filtros despliega el panel');
  ok((await page.getAttribute('#filtrosToggle', 'aria-expanded')) === 'true', 'el botón Filtros dice que está abierto');
  await page.selectOption('#filterRubro', 'Servicios');
  ok((await page.textContent('#filtrosN')).trim() === '1', 'el botón muestra cuántos filtros hay puestos (1)');
  await page.click('#filtrosToggle');
  ok(await page.locator('#filtrosPanel').isHidden(), 'el botón Filtros vuelve a plegar el panel');
  ok((await page.textContent('#filtrosN')).trim() === '1', 'con el panel cerrado sigue viéndose el filtro puesto');
  await page.click('#filtrosToggle');
  await page.selectOption('#filterRubro', '');

  // Configuración en Análisis › Urgencias: nada se aplica sin Guardar.
  await page.evaluate(() => document.getElementById('tabDash').click());
  await page.click('[data-sec="urgencias"]');
  const original = await page.inputValue('#uPlazo');
  const nuevo = original === '45' ? '60' : '45';
  await page.fill('#uPlazo', nuevo);
  ok((await page.evaluate(() => localStorage.getItem('cartas_intencion_plazo_v1'))) !== nuevo,
    'cambiar el plazo sin Guardar no lo aplica');
  await page.click('#cfgCancelar');
  ok((await page.inputValue('#uPlazo')) === original, 'Cancelar vuelve el plazo al valor guardado');

  await page.fill('#uPlazo', nuevo);
  await page.click('#cfgGuardar');
  ok((await page.evaluate(() => localStorage.getItem('cartas_intencion_plazo_v1'))) === nuevo,
    `Guardar aplica el plazo (${nuevo} días hábiles)`);
  // La subida va en background, con debounce: se espera a que llegue al servidor.
  for (let i = 0; i < 40 && !posts.some((p) => p.plazoDias === Number(nuevo)); i++) await page.waitForTimeout(150);
  ok(posts.some((p) => p.plazoDias === Number(nuevo)), 'el plazo guardado llega al servidor en el POST');

  ok(problemas.length === 0, 'sin errores de JS (' + problemas.join(' | ') + ')');
  await browser.close();
  server.close();
}

/* Escala tipográfica de la ficha de Proyectos (design-system.css, --ds-text-*).
   Se mide en el navegador: el CSS puede declarar un token y la página no usarlo.
   Lo que se exige: el primer panel (empresa + número de expediente) a 16px y
   alineado al mismo borde izquierdo, subtítulos 14 y el resto de la ficha 13,
   nunca otro tamaño; rótulos en negrita; respuestas en el gris global (--muted).
   El primer panel queda fuera de la escala 14/13 a propósito: es un pedido
   explícito del usuario (2026-10-21), anotado acá para que no se "corrija". */
async function testProyectosEscalaFicha(viewport) {
  console.log(`\n=== PROYECTOS: ESCALA TIPOGRÁFICA DE LA FICHA (${viewport.nombre}) ===`);
  const html = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
  const store = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'));
  const sha = 'sha-escala-1';

  const server = http.createServer((req, res) => {
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/api/version-cartas')) return json(200, { version: sha });
    if (req.url.startsWith('/api/sync-cartas')) return json(200, Object.assign({}, store, { _meta: { existe: true, sha } }));
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(8789, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: viewport.ancho, height: viewport.alto } });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  await page.goto('http://localhost:8789/proyectos.html', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('.exp-card').length > 0); await verTodas(page);
  await page.selectOption('#ordenLista', 'demora'); // la primera por demora tiene contacto y notas
  await page.locator('.exp-card').first().click();
  await page.waitForSelector('#modal .view-section');

  const medidas = await page.evaluate(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    const probe = document.createElement('i');
    probe.style.color = 'var(--muted)';
    document.body.appendChild(probe);
    const grisGlobal = getComputedStyle(probe).color;
    probe.remove();

    // Todo texto del cuerpo de la ficha. El primer panel va aparte: tiene su
    // propio tamaño (16px) pedido por el usuario.
    const zonas = ['.view-section', '.notas-seccion'];
    const tamanos = new Set();
    const fuera = [];
    for (const z of zonas) {
      document.querySelectorAll('#modal ' + z + ', #modal ' + z + ' *').forEach((el) => {
        const tieneTexto = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!tieneTexto) return;
        const st = getComputedStyle(el);
        tamanos.add(st.fontSize);
        if (!['14px', '13px'].includes(st.fontSize)) fuera.push(el.className + ' ' + st.fontSize);
      });
    }
    const head = document.querySelector('#modal .view-head');
    const empresa = document.querySelector('#modal .view-empresa');
    const nro = document.querySelector('#modal .view-exp');
    return {
      grisGlobal,
      // Qué hay en el primer panel, además de los dos textos pedidos: cualquier
      // badge, pastilla de urgencia o fecha de archivado contaría acá.
      headExtra: [...head.querySelectorAll('*')]
        .filter((el) => !el.matches('.view-empresa, .view-exp'))
        .map((el) => el.className || el.tagName),
      headTexto: head.textContent.replace(/\s+/g, ' ').trim(),
      headIzquierda: Math.abs(empresa.getBoundingClientRect().left - nro.getBoundingClientRect().left),
      empresa: { size: cs('#modal .view-empresa').fontSize, weight: cs('#modal .view-empresa').fontWeight },
      nro: { size: cs('#modal .view-exp').fontSize },
      // El cartel "SISTEMA" de las notas automáticas se sacó (2026-10-21).
      sys: document.querySelectorAll('#modal .notas-seccion .sys').length,
      histTexto: document.querySelector('#modal .notas-seccion').textContent,
      subtitulo: { size: cs('#modal .view-section h3').fontSize, weight: cs('#modal .view-section h3').fontWeight },
      rotulo: { size: cs('#modal .view-item label').fontSize, weight: cs('#modal .view-item label').fontWeight },
      respuesta: { size: cs('#modal .view-item .v').fontSize, color: cs('#modal .view-item .v').color },
      nota: { size: cs('#modal .nota-texto').fontSize, lh: cs('#modal .nota-texto').lineHeight, color: cs('#modal .nota-texto').color },
      tamanos: [...tamanos],
      fuera,
    };
  });

  ok(medidas.empresa.size === '16px' && medidas.empresa.weight === '700' && medidas.nro.size === '16px',
    `primer panel: empresa y número de expediente a 16px (${medidas.empresa.size}/${medidas.empresa.weight} y ${medidas.nro.size})`);
  ok(medidas.headIzquierda === 0,
    `primer panel: las dos líneas arrancan en el mismo borde izquierdo (diferencia ${medidas.headIzquierda}px)`);
  ok(medidas.headExtra.length === 0,
    `primer panel: solo el nombre de la empresa y el número, nada más (sobra: ${medidas.headExtra.join(' | ') || 'nada'})`);
  ok(!/d háb|Archivado|Sin tratamiento|En tratamiento/.test(medidas.headTexto),
    `primer panel: sin situación, plazo ni fecha de archivado (dice: "${medidas.headTexto}")`);
  ok(medidas.subtitulo.size === '14px' && medidas.subtitulo.weight === '700', `subtítulo de sección: 14px en negrita (${medidas.subtitulo.size}/${medidas.subtitulo.weight})`);
  ok(medidas.rotulo.size === '13px' && medidas.rotulo.weight === '700', `rótulo (Parque, Rubro…): 13px en negrita (${medidas.rotulo.size}/${medidas.rotulo.weight})`);
  ok(medidas.respuesta.size === '13px' && medidas.respuesta.color === medidas.grisGlobal,
    `respuesta: 13px en el gris global (${medidas.respuesta.size}, ${medidas.respuesta.color} vs ${medidas.grisGlobal})`);
  ok(medidas.nota.size === '13px' && medidas.nota.lh === '18px' && medidas.nota.color === medidas.grisGlobal,
    `texto de nota: 13px, alto 18px, gris global (${medidas.nota.size}/${medidas.nota.lh})`);
  ok(medidas.fuera.length === 0 && medidas.tamanos.every((t) => ['14px', '13px'].includes(t)),
    `ningún texto del cuerpo de la ficha sale de la escala 14/13 (encontrados: ${medidas.tamanos.join(', ')}; fuera: ${medidas.fuera.join(' | ') || 'ninguno'})`);
  ok(medidas.sys === 0 && !/SISTEMA/i.test(medidas.histTexto),
    `las notas no llevan el cartel "SISTEMA" (${medidas.sys} encontrados)`);

  ok(problemas.length === 0, 'sin errores de JS (' + problemas.join(' | ') + ')');
  await browser.close();
  server.close();
}

/* La misma escala (design-system.css, --ds-text-*) en las otras tres fichas.
   Cada chequeo mide un elemento real de la pantalla; si el selector no
   existe, el test falla: no hay forma de "pasar" una ficha que no se abrió. */
const ESCALA_NIVELES = {
  titulo:    { size: '18px', weight: '700', color: 'text' },
  // Nombre de la empresa en Parques: más grande que el resto de la escala (ver view-title-empresa).
  'titulo-empresa': { size: '21px', weight: '700', color: 'text' },
  subtitulo: { size: '14px', weight: '700', color: 'text' },
  rotulo:    { size: '13px', weight: '700', color: 'text' },
  respuesta: { size: '13px', weight: '400', color: 'muted' },
  info:      { size: '13px', weight: '400', color: 'muted' },
};

async function verificarEscala(page, pantalla, chequeos, zonas) {
  const medidas = await page.evaluate(({ chequeos, zonas }) => {
    const color = (v) => { const p = document.createElement('i'); p.style.color = `var(--${v})`; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    const colores = { text: color('text'), muted: color('muted') };
    const elementos = chequeos.map((c) => {
      const el = document.querySelector(c.sel);
      if (!el) return { nombre: c.nombre, ausente: true };
      const st = getComputedStyle(el);
      return { nombre: c.nombre, nivel: c.nivel, size: st.fontSize, weight: st.fontWeight, color: st.color };
    });
    // Ningún texto propio de la zona sale de la escala. Botones, badges y
    // avisos de urgencia tienen sus propios componentes: quedan afuera.
    const tamanos = new Set();
    const fuera = [];
    for (const z of zonas) {
      document.querySelectorAll(z + ' *, ' + z).forEach((el) => {
        // El avatar (iniciales) es un componente con su propio tamaño, como los badges.
        if (el.closest('.btn, .badge, .urg, .view-actions, .expediente-actions, .modal-head, .avatar, .view-title-empresa')) return;
        if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return;
        const fs = getComputedStyle(el).fontSize;
        tamanos.add(fs);
        if (!['18px', '14px', '13px'].includes(fs)) fuera.push((el.className || el.tagName) + ' ' + fs);
      });
    }
    return { colores, elementos, tamanos: [...tamanos], fuera };
  }, { chequeos, zonas });

  for (const e of medidas.elementos) {
    if (e.ausente) { ok(false, `${pantalla}: ${e.nombre} existe en la ficha`); continue; }
    const esperado = ESCALA_NIVELES[e.nivel];
    const colorOk = e.color === medidas.colores[esperado.color];
    ok(e.size === esperado.size && e.weight === esperado.weight && colorOk,
      `${pantalla}: ${e.nombre} es ${esperado.size}/${esperado.weight} en ${esperado.color === 'muted' ? 'gris' : 'texto'} (${e.size}/${e.weight}, ${e.color})`);
  }
  ok(medidas.fuera.length === 0,
    `${pantalla}: ningún texto de la ficha sale de la escala 18/14/13 (encontrados: ${medidas.tamanos.join(', ')}; fuera: ${medidas.fuera.join(' | ') || 'ninguno'})`);
}

async function testEscalaOtrasFichas() {
  console.log('\n=== ESCALA TIPOGRÁFICA: RESOLUCIONES, PARQUES Y SEGUIMIENTO ===');
  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // Resoluciones: ficha de una resolución.
  {
    const html = fs.readFileSync(path.join(RAIZ, 'public/resoluciones.html'), 'utf8');
    const datos = JSON.parse(fs.readFileSync(path.join(RAIZ, 'resoluciones.json'), 'utf8'));
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(datos)); }
      if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise((r) => server.listen(8782, r));
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on('pageerror', (e) => problemas.push('resoluciones: ' + e.message));
    await page.goto('http://localhost:8782/', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('.res-card').length > 0); await verTodas(page);
    await page.locator('.res-card').first().click();
    await page.waitForSelector('#modal .view-texto');
    await verificarEscala(page, 'Resoluciones', [
      { nombre: 'título (N° de resolución)', sel: '#modal .view-title', nivel: 'titulo' },
      { nombre: 'subtítulo (Datos)', sel: '#modal .view-section h3', nivel: 'subtitulo' },
      { nombre: 'rótulo (Tema)', sel: '#modal .view-item label', nivel: 'rotulo' },
      { nombre: 'respuesta (valor del dato)', sel: '#modal .view-item .v', nivel: 'respuesta' },
      { nombre: 'texto resolutivo', sel: '#modal .view-texto', nivel: 'info' },
    ], ['#modal .view-head', '#modal .view-section']);
    await page.close();
    server.close();
  }

  // Parques: ficha de empresa (Empresa) y ficha de lote.
  {
    const html = fs.readFileSync(path.join(RAIZ, 'public/parques.html'), 'utf8');
    const datos = JSON.parse(fs.readFileSync(path.join(RAIZ, 'parques.json'), 'utf8'));
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/api/')) {
        if (req.method === 'POST') { req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); }); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(datos));
      }
      if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise((r) => server.listen(8783, r));
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on('pageerror', (e) => problemas.push('parques: ' + e.message));
    await page.goto('http://localhost:8783/', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);

    await page.locator('#empresasList .emp-tile', { hasText: 'AGSOF S.A' }).first().click();
    await page.waitForSelector('#btnEditEmp');
    await verificarEscala(page, 'Parques (empresa)', [
      { nombre: 'título (nombre de la empresa)', sel: '#modal .view-title-empresa', nivel: 'titulo-empresa' },
      { nombre: 'rótulo (Representante)', sel: '#modal .info-row dt', nivel: 'rotulo' },
      { nombre: 'respuesta (dato de la empresa)', sel: '#modal .info-row dd', nivel: 'respuesta' },
    ], ['#modal .view-head', '#modal .info-list']);
    // La ficha de empresa no lleva logo ni avatar: el nombre ocupa todo el encabezado.
    // Y el nombre no ocupa más de 3 líneas en el celular (21px / 26px de alto).
    {
      const m = await page.evaluate(() => ({
        logos: document.querySelectorAll('#modal img.logo-empresa').length,
        avatares: document.querySelectorAll('#modal .view-head .avatar').length,
        alto: document.querySelector('#modal .view-title-empresa').getBoundingClientRect().height,
      }));
      ok(m.logos === 0, `Parques (empresa): la ficha no muestra el logo (${m.logos} encontrados)`);
      ok(m.avatares === 0, `Parques (empresa): la ficha no muestra el avatar de iniciales (${m.avatares} encontrados)`);
      ok(m.alto <= 3 * 26 + 1, `Parques (empresa): el nombre no pasa de 3 líneas en 390px (alto ${m.alto}px)`);
    }
    await page.click('#xCloseViewEmp');
    await page.waitForTimeout(200);

    await page.click('#tabComercial');
    await page.waitForSelector('[data-open-lote]');
    await page.locator('[data-open-lote]').first().click();
    await page.waitForSelector('#modal .view-section h3');
    await verificarEscala(page, 'Parques (lote)', [
      { nombre: 'título (N° de lote)', sel: '#modal .view-title', nivel: 'titulo' },
      { nombre: 'subtítulo (Ubicación)', sel: '#modal .view-section h3', nivel: 'subtitulo' },
      { nombre: 'rótulo (Manzana)', sel: '#modal .view-item label', nivel: 'rotulo' },
      { nombre: 'respuesta (valor del lote)', sel: '#modal .view-item .v', nivel: 'respuesta' },
    ], ['#modal .view-head', '#modal .view-section']);
    await page.close();
    server.close();
  }

  // Seguimiento: tarjeta expandida, con notas.
  {
    const ctx = levantarServer(8781);
    await new Promise((r) => ctx.server.listen(8781, r));
    ctx.ctl.datos = { expedientes: [{ id: 'esc', numero: '363-9/2026-01', tema: 'Tema de prueba de escala', area: 'Jurídica', responsable: 'Ana', estado: 'activo', intervenciones: [{ hora: '20/10/2026 13:44', texto: 'Nota de prueba para medir la escala de la tarjeta.', tipo: 'nota' }, { hora: '21/10/2026 09:00', texto: 'La última va aparte, más grande.', tipo: 'nota' }], fechaInicio: '2099-01-05', diasPlazo: 30 }], areas: ['Jurídica'], responsables: ['Ana'] };
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on('pageerror', (e) => problemas.push('seguimiento: ' + e.message));
    await page.goto('http://localhost:8781/', { waitUntil: 'networkidle' });
    await page.waitForSelector('.expediente-header-urgencia');
    await page.locator('.expediente-header-urgencia').first().click();
    await page.waitForSelector('.nota-texto');
    await verificarEscala(page, 'Seguimiento (tarjeta)', [
      { nombre: 'subtítulo (Notas)', sel: '.notas-header', nivel: 'subtitulo' },
      { nombre: 'rótulo (Inicio:)', sel: '.expediente-expanded-dates .label', nivel: 'rotulo' },
      { nombre: 'respuesta (fecha de inicio)', sel: '.expediente-expanded-dates > div > span:last-child', nivel: 'respuesta' },
      { nombre: 'fecha de la nota', sel: '.nota-hora', nivel: 'info' },
      { nombre: 'texto de la nota', sel: '.nota-texto', nivel: 'info' },
    ], ['.expediente-expanded-dates', '.notas-seccion']);
    await page.close();
    ctx.server.close();
  }

  ok(problemas.length === 0, 'sin errores de JS (' + problemas.join(' | ') + ')');
  await browser.close();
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

async function testParques(viewport, puerto) {
  console.log(`\n=== PARQUES (${viewport.width}x${viewport.height}) ===`);
  const html = fs.readFileSync(path.join(RAIZ, 'public/parques.html'), 'utf8');
  const datos = JSON.parse(fs.readFileSync(path.join(RAIZ, 'parques.json'), 'utf8'));
  let ultimoPost = null;
  let posts = 0;

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          ultimoPost = JSON.parse(body);
          posts++;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(ultimoPost || datos));
      return;
    }
    // Los logos son PNG reales de public/logos/. Antes este servidor devolvía
    // HTML para cualquier ruta: las imágenes no cargaban y los tests de tamaño
    // medían 0 logos.
    if (req.url.startsWith('/logos/')) {
      const archivo = path.join(RAIZ, 'public', decodeURIComponent(req.url.split('?')[0]));
      if (fs.existsSync(archivo) && archivo.startsWith(path.join(RAIZ, 'public', 'logos'))) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(fs.readFileSync(archivo));
      }
      res.writeHead(404);
      return res.end();
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(puerto, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('alert: ' + d.message()); await d.dismiss(); });
  await page.goto(`http://localhost:${puerto}/`, { waitUntil: 'networkidle' });
  // Empresas es la vista por defecto — ya no hay una pestaña "Lotes" suelta.
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);

  // Tamaño de los logos en la grilla: ninguno se ve más grande que el resto.
  // Antes cada logo se estiraba a la casilla completa (object-fit con 100%),
  // así que un cuadrado de 137 px o uno de 129 px se veían enormes al lado de
  // los anchos. Regla: ocupa como máximo ~75% de la casilla y nunca se agranda
  // por encima de su tamaño natural (no se pixela).
  // loading="lazy": un logo fuera de pantalla no carga y mide 0x0. Se lleva
  // cada uno a la vista y se espera su carga antes de medir.
  await page.evaluate(async () => {
    const imgs = Array.from(document.querySelectorAll('#empresasList .emp-tile img.emp-logo'));
    for (const img of imgs) {
      img.scrollIntoView({ block: 'center' });
      const t0 = Date.now();
      while (!img.complete && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 50));
    }
  });
  const medidasLogos = await page.evaluate(() => Array.from(document.querySelectorAll('#empresasList .emp-tile img.emp-logo')).filter((img) => img.complete && img.naturalWidth > 0).map((img) => {
    // Lo que se ve es el dibujo dentro de la caja (object-fit: contain), no la
    // caja: se calcula con la misma regla y descontando el padding.
    const casilla = img.closest('.emp-logo-caja').getBoundingClientRect();
    const r = img.getBoundingClientRect();
    const cs = getComputedStyle(img);
    const cajaW = r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const cajaH = r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const nw = img.naturalWidth, nh = img.naturalHeight;
    const escala = Math.min(cajaW / nw, cajaH / nh);
    return { id: img.getAttribute('src'), w: nw * escala, h: nh * escala, cw: casilla.width, ch: casilla.height, nw, nh, escala };
  }));
  const grandes = medidasLogos.filter((m) => m.w > m.cw + 0.5 || m.h > m.ch + 0.5);
  ok(medidasLogos.length > 0 && grandes.length === 0, `ningún logo se sale de su caja (${grandes.length} de ${medidasLogos.length}: ${grandes.slice(0, 3).map((m) => m.id + ' ' + Math.round(m.w) + 'x' + Math.round(m.h) + ' en ' + Math.round(m.cw)).join(' | ')})`);
  const agrandados = medidasLogos.filter((m) => m.escala > 1.001);
  ok(agrandados.length === 0, `ningún logo se agranda por encima de su tamaño natural (${agrandados.length}: ${agrandados.slice(0, 3).map((m) => m.id).join(' | ')})`);

  const totalLotes = datos.lotes.length;
  const totalEmpresas = datos.empresas.length;
  // Hay dos parques en el mismo archivo y la pantalla muestra uno a la vez
  // (Güemes por default, que es parques[0]). Los conteos de pantalla son del
  // parque activo; los del POST, de todo el archivo. Confundirlos es el bug
  // que buscan estas aserciones: los totales mezclados quedan plausibles.
  const delParque = (x, p) => (x.id_parque || 'guemes') === p;
  const lotesGuemes = datos.lotes.filter((l) => delParque(l, 'guemes'));
  const empresasGuemes = datos.empresas.filter((e) => delParque(e, 'guemes'));
  const lotesSalta = datos.lotes.filter((l) => delParque(l, 'salta'));
  const empresasSalta = datos.empresas.filter((e) => delParque(e, 'salta'));
  // Criterio del contador (2026-11-14, opción A): «Empresas» = las que tienen
  // un vínculo con un lote, titular u ocupante vigente. Lo demás sigue en el
  // archivo pero no se cuenta ni se lista.
  const vinculadas = (lista) => lista.filter((e) =>
    datos.lotes.some((l) => l.id_empresa === e.id_empresa) ||
    datos.ocupaciones.some((o) => o.vigente && o.id_empresa_ocupante === e.id_empresa));
  const vinculadasGuemes = vinculadas(empresasGuemes);
  const vinculadasSalta = vinculadas(empresasSalta);
  const sinEmpresa = lotesGuemes.filter((l) => !l.id_empresa);
  // 139 desde el 2026-10-19: guemes_normalizado trajo un lote que no estaba
  // (en el origen «L40», sin el relleno de ceros, y por eso no chocaba con
  // L040, que es otro lote: CERÁMICA SALTEÑA contra CRAYÓN S.R.L).
  ok(lotesGuemes.length === 139, `el archivo trae los ${lotesGuemes.length} lotes reales de Güemes`);
  // Piso, no cifra: las bajas hechas desde la app cambian el número a
  // propósito. EGPAIS salió el 2026-10-19 en un sync de la propia app (53
  // hoy). El conteo que pinta la pantalla se compara contra este archivo más
  // abajo (#empresasCount), así que no hace falta fijarlo acá.
  ok(empresasGuemes.length >= 50, `el archivo trae las ${empresasGuemes.length} empresas reales de Güemes`);
  const posta = datos.empresas.find((e) => /AGROCONSTRUCCIONES LA POSTA/i.test(e.nombre_empresa || ''));
  ok(!!posta && posta.id_parque === 'guemes', 'AGROCONSTRUCCIONES LA POSTA está cargada en Güemes');
  ok(['L115', 'L116'].every((id) =>
       (datos.lotes.find((l) => l.id_lote === id) || {}).id_empresa === posta.id_empresa),
     'L115 y L116 vuelven a estar a nombre de LA POSTA, no libres');
  ok(lotesSalta.length === 135, `el archivo trae los ${lotesSalta.length} lotes reales del Parque Industrial Salta`);
  ok(datos.parques.map((p) => p.nombre).join('|') === 'Güemes|Salta',
     'los dos parques se llaman por su nombre corto en el archivo');
  // 150 desde el 2026-10-19: 136 del origen + 15 ocupantes de la columna
  // «Alquilada» - ADMINISTRACION PARQUE INDUSTRIAL SALTA (A.P.I.S), que el
  // usuario borró desde la app y la fusión de los exports había conservado
  // (no figuraba en el export, así que se tomó como "dato que el export no
  // trae" en vez de como una baja hecha a mano; no era titular de ningún
  // lote ni parte de ninguna ocupación).
  ok(empresasSalta.length === 150,
     `el archivo trae las ${empresasSalta.length} empresas de Salta (136 del origen + 15 ocupantes de la columna «Alquilada», menos la baja de A.P.I.S)`);
  ok(!datos.empresas.some((e) => /ADMINISTRACION PARQUE INDUSTRIAL SALTA/i.test(e.nombre_empresa || '')),
     'la empresa que el usuario borró no volvió a aparecer en los datos');
  ok(totalLotes === lotesGuemes.length + lotesSalta.length && totalEmpresas === empresasGuemes.length + empresasSalta.length,
     'todos los lotes y empresas están atribuidos a uno de los dos parques (ninguno quedó sin id_parque)');
  ok((await page.locator('#empresasCount').textContent()).includes(String(vinculadasGuemes.length)),
     'el contador de empresas muestra el total del parque activo, no la suma de los dos');
  // Opción A: Güemes 52 (52 titulares; sin DJM MONTAJES ni el MIKUY duplicado),
  // Salta 147 (132 titulares + 15 ocupantes sin registro).
  ok(vinculadasGuemes.length === 52 && vinculadasSalta.length === 147,
     `Empresas = las que tienen lote o alquilan: Güemes ${vinculadasGuemes.length} (52), Salta ${vinculadasSalta.length} (147)`);
  ok(datos.empresas.filter((e) => /^MIKUY S\.R\.L$/i.test(e.nombre_empresa || '')).length === 1,
     'MIKUY S.R.L figura una sola vez en los datos (el registro duplicado E042 se borró)');
  ok(datos.eliminados.empresas.includes('E042') && !datos.empresas.some((e) => e.id_empresa === 'E042'),
     'E042 quedó como baja (lápida) y no vuelve a subir en una fusión');
  // Tag «Filtros» (pedido 2026-11-29): el selector de parque y "Todos los
  // estados" van dentro del panel que abre el tag, cerrado por defecto.
  ok(!(await page.locator('#panelFiltros').isVisible()), 'Filtros: el panel arranca cerrado');
  ok((await page.locator('#btnFiltros').textContent()).trim().startsWith('Filtros'), 'Filtros: el tag dice "Filtros"');
  ok(await page.locator('.sticky-top [data-parque-switch]:visible .parque-chip').count() === 2,
     'el selector de Güemes y Salta está a la vista sin abrir Filtros');
  await page.click('#btnFiltros');
  ok(await page.locator('#panelFiltros #filterEstadoEmpresas').isVisible(),
     'Filtros: "Todos los estados" está dentro del panel');
  ok(!(await page.locator('#conteoFiltros').isVisible()), 'Filtros: sin filtros puestos el contador no se ve');
  await elegirSituacion(page, 'Activa');
  ok((await page.locator('#conteoFiltros').textContent()) === '1' && (await page.locator('#conteoFiltros').isVisible()),
     'Filtros: con un estado elegido el contador marca 1');
  await elegirSituacion(page, '');
  await page.click('#btnFiltros');
  ok(!(await page.locator('#panelFiltros').isVisible()), 'Filtros: el tag cierra el panel');
  await abrirFiltros(page, 'Empresas');
  await abrirFiltros(page, 'Empresas');
  ok((await page.locator('[data-parque-switch]:visible .parque-chip').count()) === 2,
     'el selector de parque ofrece los dos parques');
  await abrirFiltros(page, 'Empresas');
  ok((await page.locator('[data-parque-switch]:visible .parque-chip.active').textContent()).includes('Güemes'),
     'arranca en Güemes, con el chip activo marcado');
  await abrirFiltros(page, 'Empresas');
  ok(await page.locator('#filterEstadoEmpresas [data-valor=""]', { hasText: 'Todos los estados' }).count() === 1,
     'el listado de Empresas tiene el chip "Todos los estados"');

  // Diseño de Filtros (pedido 2026-11-30): el tag va en la misma fila que las
  // vistas, entre Comercial y Análisis; el panel es plano (sin tarjeta ni
  // borde) y los chips de parque y de estado son chicos.
  {
    // 2026-12-23: el parque va arriba de todo, siempre a la vista, y Filtros sobre la lista.
    const orden = await page.evaluate(() => ({
      parqueFijo: !!document.querySelector('.sticky-top [data-parque-switch] .parque-chip'),
      debajo: document.getElementById('btnFiltros').getBoundingClientRect().top >= document.getElementById('tabComercial').getBoundingClientRect().bottom,
    }));
    ok(orden.parqueFijo && orden.debajo, 'el selector de parque está en el bloque fijo y Filtros debajo de las vistas');
    const plano = await page.evaluate(() => {
      const cs = getComputedStyle(document.getElementById('panelFiltros'));
      return { borde: cs.borderTopWidth, fondo: cs.backgroundColor };
    });
    ok(plano.borde === '0px' && /rgba\(0, 0, 0, 0\)|transparent/.test(plano.fondo),
       `el panel de Filtros es plano, sin borde ni fondo (${JSON.stringify(plano)})`);
    const alturas = await page.evaluate(() => [...document.querySelectorAll('#filterEstadoEmpresas .app-chip, .parque-chip')]
      .filter((c) => c.offsetParent !== null).map((c) => Math.round(c.getBoundingClientRect().height)));
    ok(alturas.length > 0 && alturas.every((h) => h === 38), `los chips de parque y de estado miden 38px (${alturas.join(', ')})`);
    await page.evaluate(() => document.getElementById('tabDash').click());
    ok(!(await page.locator('#btnFiltros').isVisible()), 'en Análisis el tag Filtros se oculta: no hay nada que filtrar');
    await page.click('#tabEmpresas');
    ok(await page.locator('#btnFiltros').isVisible(), 'al volver a Empresas el tag Filtros vuelve');
  }

  // ======================================================================
  // El filtro de situación tiene que FILTRAR, en los dos parques
  // ======================================================================
  // Hasta el 2026-10-19 esto solo verificaba que la opción "Todos los
  // estados" existiera, y por eso pasó en verde un desplegable que en
  // Güemes estaba deshabilitado (sus 53 empresas tenían `situacion: null`,
  // el dato había quedado en el estado de los lotes). La cuenta esperada se
  // calcula acá contra el archivo, con la misma regla pero escrita aparte.
  // Regla del 2026-11-30: una empresa que ALQUILA un lote (ocupación vigente)
  // está en actividad. Si no declara situación, se deduce como Activa; si
  // declara una, la declarada gana (igual que con la deducción por lotes).
  const situacionEsperada = (e) => {
    if (e.situacion) return e.situacion;
    if (datos.ocupaciones.some((o) => o.vigente && o.id_empresa_ocupante === e.id_empresa)) return 'Activa';
    const estados = datos.lotes.filter((l) => l.id_empresa === e.id_empresa).map((l) => l.estado);
    // "Alquilada" describe al LOTE, no dice si su titular sigue operando.
    return ['Activa', 'En construcción', 'Sin actividad'].find((x) => estados.includes(x)) || null;
  };
  // «Alquilada» no es una situación de la empresa (describe al lote), pero
  // el filtro la ofrece: empresas titulares de al menos un lote alquilado
  // (estado Alquilada u ocupación vigente). Es un criterio aparte, no
  // entra en situacionEsperada ni en SITUACIONES.
  const alquilada = (e) => datos.lotes.some((l) => l.id_empresa === e.id_empresa &&
    (l.estado === 'Alquilada' || datos.ocupaciones.some((o) => o.vigente && o.id_lote === l.id_lote)));
  const loteEscrituradoAEmpresa = (l) => {
    if (l.matriculas && l.matriculas.length > 1)
      return l.matriculas.some((m) => m.titulares && m.titulares.some((t) => t && !/^Egpais$/i.test(t.trim())));
    return !!l.propietario_matricula && !/^Egpais$/i.test(l.propietario_matricula.trim());
  };
  const cuenta = (empresasDel, valor) => valor === 'Alquilada'
    ? empresasDel.filter(alquilada).length
    : valor === 'Escrituradas'
    ? empresasDel.filter((e) => datos.lotes.some((l) => l.id_empresa === e.id_empresa && loteEscrituradoAEmpresa(l))).length
    : empresasDel.filter((e) => situacionEsperada(e) === valor).length;
  for (const [parque, empresasDel] of [['guemes', vinculadasGuemes], ['salta', vinculadasSalta]]) {
    await abrirFiltros(page, 'Empresas');
    await page.locator(`[data-parque-switch]:visible [data-parque="${parque}"]`).click();
    await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
    await abrirFiltros(page, 'Empresas');
    const opciones = await page.locator('#filterEstadoEmpresas [data-valor]').evaluateAll((os) =>
      os.map((o) => o.getAttribute('data-valor')).filter(Boolean));
    // Pedido 2026-11-28: el desplegable ofrece siempre todos los estados, en
    // cualquier parque (un estado sin empresas da un listado vacío).
    const presentes = ['Activa', 'Sin actividad', 'En construcción', 'Alquilada', 'Escrituradas'];
    ok(opciones.join('|') === presentes.join('|'),
       `${parque}: el filtro ofrece todos los estados (${presentes.join(', ')}); se obtuvo ${opciones.join(', ') || 'ninguna'}`);
    await abrirFiltros(page, 'Empresas');
    ok(!(await page.locator('#filterEstadoEmpresas').isDisabled()),
       `${parque}: el filtro de situación está habilitado`);
    for (const valor of presentes) {
      await abrirFiltros(page, 'Empresas');
      await elegirSituacion(page, valor);
      await page.waitForTimeout(120);
      const esperadas = cuenta(empresasDel, valor);
      ok((await page.locator('#empresasList .emp-tile').count()) === esperadas,
         `${parque}: filtrar por "${valor}" deja las ${esperadas} empresas que corresponden`);
    }
    await abrirFiltros(page, 'Empresas');
    await elegirSituacion(page, '');
    await page.waitForTimeout(120);
    ok((await page.locator('#empresasList .emp-tile').count()) === empresasDel.length,
       `${parque}: volver a "Todos los estados" muestra las ${empresasDel.length} empresas otra vez`);
  }

  // ======================================================================
  // Filtro "Escrituradas" en el select de estado de empresa (Güemes)
  // Muestra SOLO las empresas que tienen al menos un lote cuyo
  // propietario_matricula NO es Egpais (ya inscripto a nombre de la empresa).
  // ======================================================================
  await abrirFiltros(page, 'Empresas');
  await page.locator('[data-parque-switch]:visible [data-parque="guemes"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
  const escrituradasEsperadas = vinculadasGuemes.filter((e) =>
    datos.lotes.some((l) => l.id_empresa === e.id_empresa && loteEscrituradoAEmpresa(l))
  );
  await abrirFiltros(page, 'Empresas');
  ok((await page.locator('#filterEstadoEmpresas [data-valor="Escrituradas"]').count()) === 1,
     'el select de estado ofrece la opción "Escrituradas" en Güemes');
  await abrirFiltros(page, 'Empresas');
  await elegirSituacion(page, 'Escrituradas');
  await page.waitForTimeout(150);
  const conFiltroEsc = await page.locator('#empresasList .emp-tile').count();
  ok(conFiltroEsc === escrituradasEsperadas.length,
     `filtro "Escrituradas" muestra ${escrituradasEsperadas.length} empresa(s); se ve ${conFiltroEsc}`);
  const nombresVisibles = await page.locator('#empresasList .emp-tile .emp-nombre').allTextContents();
  const todasCalifican = nombresVisibles.every((n) =>
    escrituradasEsperadas.some((e) => e.nombre_empresa === n)
  );
  ok(todasCalifican, 'todas las tarjetas visibles con el filtro "Escrituradas" tienen al menos un lote no Egpais');
  await abrirFiltros(page, 'Empresas');
  await elegirSituacion(page, '');
  await page.waitForTimeout(150);
  ok((await page.locator('#empresasList .emp-tile').count()) === vinculadasGuemes.length,
     'volver a "Todos los estados" restaura el listado completo de Güemes');

  // Un filtro guardado que no existe en este parque no puede dejar la lista
  // recortada mientras el desplegable dice "Todos los estados": se ve como
  // "el filtro no funciona" y no hay forma de sacarlo desde la pantalla.
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('parques_crm_v1'));
    s.parqueActivo = 'guemes';
    s.filterSituacionEmpresas = 'Una situación que no existe';
    localStorage.setItem('parques_crm_v1', JSON.stringify(s));
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
  ok((await page.locator('#empresasList .emp-tile').count()) === vinculadasGuemes.length,
     'un filtro guardado que este parque no ofrece se descarta en vez de recortar la lista a ciegas');

  // El chip es una etiqueta corta al lado de "Güemes" (pedido del usuario
  // 2026-10-19): el nombre largo ocupaba la fila entera.
  await abrirFiltros(page, 'Empresas');
  ok((await page.locator('[data-parque-switch]:visible [data-parque="salta"]').textContent()).replace(/\d+ lotes?/g, '').trim() === 'Salta',
     'el chip del segundo parque dice "Salta", no el nombre largo');

  // Elegir parque es estado de pantalla. Si marca cambio pendiente, cada
  // toque sube el archivo entero y deja un commit en el repo: seis toques
  // daban seis commits y 1,4 MB subidos sin que nadie hubiera editado nada.
  const postsAntes = posts;
  for (let i = 0; i < 2; i++) {
    await abrirFiltros(page, 'Empresas');
    await page.locator('[data-parque-switch]:visible [data-parque="salta"]').click();
    await page.waitForTimeout(250);
    await abrirFiltros(page, 'Empresas');
    await page.locator('[data-parque-switch]:visible [data-parque="guemes"]').click();
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(400);
  ok(posts === postsAntes, `cambiar de parque no dispara ningún POST (${posts - postsAntes} en 4 cambios)`);

  // Escape cierra la ficha, igual que en Seguimiento y Proyectos: hasta el
  // 2026-10-19 acá la única salida era la × o el clic afuera.
  await page.locator('#empresasList .emp-tile').first().click();
  await page.waitForSelector('#btnEditEmp');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  ok(await page.locator('#veil').isHidden(), 'Escape cierra la ficha abierta');

  // Búsqueda por empresa — AGSOF S.A. ya no debe aparecer duplicada.
  await page.fill('#searchEmpresas', 'AGSOF');
  await page.waitForTimeout(150);
  const esperadoAgsof = datos.empresas.filter((e) => e.nombre_empresa.toUpperCase().includes('AGSOF')).length;
  ok(esperadoAgsof === 1, 'AGSOF S.A. quedó fusionada en un solo registro en los datos');
  ok((await page.locator('#empresasList .emp-tile').count()) === esperadoAgsof,
     `la búsqueda encuentra ${esperadoAgsof} tarjeta de AGSOF (sin duplicado)`);
  await page.fill('#searchEmpresas', '');
  await page.waitForTimeout(150);

  // Ficha de empresa: tab Empresa — Representante, Cargo, Rubro, Situación,
  // en ese orden, con el contacto real de la empresa instalada. Actividad,
  // CUIT y Observación salieron de la tarjeta el 2026-10-19 (pedido del
  // usuario): AGSOF sirve de caso porque SÍ tiene `observacion` cargada
  // (la nota de la fusión con E004), así que si el bloque volviera, este
  // test lo ve.
  await page.locator('#empresasList .emp-tile', { hasText: 'AGSOF S.A' }).first().click();
  await page.waitForSelector('#btnEditEmp');
  const fichaEmpresa = await page.locator('#modal').textContent();
  ok(fichaEmpresa.includes('Guillermo Frisch'), 'la ficha de la empresa muestra su contacto (Representante)');
  ok(fichaEmpresa.includes('Encargado'), 'la ficha de la empresa muestra el Cargo');
  const ordenCampos = ['Representante', 'Cargo', 'Rubro', 'Situación']
    .map((campo) => fichaEmpresa.indexOf(campo));
  ok(ordenCampos.every((i, idx) => idx === 0 || i > ordenCampos[idx - 1]),
     'el tab Empresa respeta el orden Representante/Cargo/Rubro/Situación');
  ok(!/Actividad|CUIT|Observación/.test(fichaEmpresa),
     'la tarjeta de empresa ya no muestra Actividad, CUIT ni Observación');
  ok(!fichaEmpresa.includes('Fusionada el 2026-10-13'),
     'el texto de la observación no se filtra por otra vía a la tarjeta');
  ok(fichaEmpresa.includes('Lotes (3)'), 'la ficha fusionada de AGSOF lista sus 3 lotes (L005+L006+L007)');
  ok(fichaEmpresa.includes('20.394'), 'el total de superficie suma los m² de los 3 lotes fusionados');

  // Tab Contacto: Web, Instagram y LinkedIn deben ser links reales (con
  // esquema), no el valor crudo como texto — si no navegan, no cumplen "no
  // debe perder la funcionalidad". Título en negrita, valor en gris.
  await page.click('[data-subtab="contacto"]');
  const hrefWeb = await page.locator('#empSubpanel a', { hasText: 'agsofsa.com.ar' }).getAttribute('href');
  ok(/^https?:\/\//.test(hrefWeb || ''), 'el link de Web navega a una URL real');
  const hrefIg = await page.locator('#empSubpanel a', { hasText: 'instagram.com/agsof' }).getAttribute('href');
  ok(/^https?:\/\/.*instagram\.com/.test(hrefIg || ''), 'el link de Instagram navega a una URL real');
  const hrefMail = await page.locator('#empSubpanel a', { hasText: 'guillermo@grupomm.com.ar' }).getAttribute('href');
  ok((hrefMail || '').startsWith('mailto:'), 'el email abre el cliente de mail (mailto:)');
  const hrefLinkedin = await page.locator('#empSubpanel a', { hasText: 'linkedin.com/in/elianacabrera88' }).getAttribute('href');
  ok(/^https?:\/\/.*linkedin\.com/.test(hrefLinkedin || ''), 'LinkedIn se renderiza y navega a una URL real (antes no aparecía)');
  // Un campo con dos o tres valores pegados daba un link roto: "mailto:" +
  // las tres direcciones juntas no abre nada, y tel: concatenaba los dígitos
  // de los dos teléfonos en un número de 20 que marcaba cualquier cosa — el
  // peor de los dos, porque parecía funcionar. Se verifica contra una
  // empresa real del archivo, no contra un caso inventado.
  const conDosMails = datos.empresas.find((e) => delParque(e, 'guemes') && (e.mail || '').split('@').length > 2);
  const conDosTels = datos.empresas.find((e) => delParque(e, 'guemes') && /[|;/\n]/.test(e.telefono || ''));
  ok(!!conDosMails && !!conDosTels, 'el archivo sigue teniendo los casos de dos mails y dos teléfonos en un campo');
  for (const [emp, campo, etiqueta] of [[conDosMails, 'mail', 'Email'], [conDosTels, 'telefono', 'Teléfono']]) {
    await page.click('#xCloseViewEmp');
    await page.fill('#searchEmpresas', emp.nombre_empresa);
    await page.waitForTimeout(200);
    await page.locator('#empresasList .emp-tile').first().click();
    await page.waitForSelector('#btnEditEmp');
    await page.click('[data-subtab="contacto"]');
    const fila = page.locator('#empSubpanel .contact-row', { hasText: emp[campo].slice(0, 18) }).first();
    ok((await fila.textContent()).includes(emp[campo]),
       `${etiqueta}: se siguen mostrando los dos valores, el dato no se toca`);
    const href = await fila.getAttribute('href');
    if (campo === 'mail') {
      const primero = emp.mail.match(/[^\s|;,/<>()]+@[^\s|;,/<>()]+/)[0];
      ok(href === `mailto:${primero}`,
         `el mail enlaza a una sola dirección (${href}), no a las ${emp.mail.split('@').length - 1} pegadas`);
    } else {
      const digitos = (href || '').replace(/\D/g, '');
      ok(digitos.length > 0 && digitos.length <= 13,
         `el teléfono enlaza a un número solo (${href}), no a los dos concatenados`);
      ok(emp.telefono.replace(/\D/g, '').startsWith(digitos),
         'el número enlazado es el primero del campo, no un invento');
    }
  }
  // Un valor que existe pero del que no sale un link ("no", "5000") queda
  // como texto, nunca como <a href="">.
  const mailFalso = datos.empresas.find((e) => delParque(e, 'guemes') && e.mail && !e.mail.includes('@'));
  if (mailFalso) {
    await page.click('#xCloseViewEmp');
    await page.fill('#searchEmpresas', mailFalso.nombre_empresa);
    await page.waitForTimeout(200);
    await page.locator('#empresasList .emp-tile').first().click();
    await page.waitForSelector('#btnEditEmp');
    await page.click('[data-subtab="contacto"]');
    ok((await page.locator('#empSubpanel a[href=""]').count()) === 0,
       `un "mail" que no es un mail (${mailFalso.mail}) no deja un link vacío`);
  }
  await page.click('#xCloseViewEmp');
  await page.fill('#searchEmpresas', 'AGSOF S.A');
  await page.waitForTimeout(200);
  await page.locator('#empresasList .emp-tile').first().click();
  await page.waitForSelector('#btnEditEmp');
  await page.click('[data-subtab="contacto"]');
  const contactoHTML = await page.locator('#empSubpanel').innerHTML();
  ok(/class="contact-label"[^>]*>Email/.test(contactoHTML) || contactoHTML.includes('contact-label">Email'),
     'en Contacto el título va con la clase que lo pone en negrita');

  // Tab Lotes de la ficha: solo Mza/Superficie/Parcela/Matrícula/Propiedad/
  // Escritura — nada de "Titular" (viejo nombre) ni badge de estado/color,
  // con la etiqueta en negrita y el dato en gris.
  await page.click('[data-subtab="lote"]');
  const panelLotes = await page.locator('#empSubpanel').innerHTML();
  ok(panelLotes.includes('Propiedad: '), 'el tab Lotes usa la etiqueta "Propiedad" (no "Titular")');
  ok(!panelLotes.includes('Titular:'), 'el tab Lotes ya no muestra "Titular"');
  ok(!/class="lot-si"|class="lot-no"/.test(panelLotes), 'el tab Lotes no colorea Escritura (sobrio, sin color)');
  ok(panelLotes.includes('lot-field-label'), 'el tab Lotes marca Propiedad/Escritura en negrita (lot-field-label)');

  // El formulario de empresa tampoco pide los tres campos. No es cosmética:
  // mientras los inputs existieran, onSaveEmpresa escribía
  // actividad/cuit = "" en cada guardado (los recreaba después de que la
  // fusión de los exports los sacó) y, al sacar solo el textarea, habría
  // pisado con "" la observación que es la procedencia de los 15 ocupantes
  // de alquiler. Se guarda y se mira el POST, no el formulario.
  await page.click('#btnEditEmp');
  await page.waitForSelector('#f_nombre_empresa');
  ok((await page.locator('#f_actividad').count()) === 0
     && (await page.locator('#f_cuit').count()) === 0
     && (await page.locator('#f_observacion').count()) === 0,
     'el formulario de empresa no pide Actividad, CUIT ni Observación');
  await page.click('#empresaForm button[type=submit]');
  await page.waitForTimeout(300);
  const agsofPost = ultimoPost?.empresas?.find((e) => e.id_empresa === 'E003');
  ok(agsofPost && !('actividad' in agsofPost) && !('cuit' in agsofPost),
     'guardar una empresa no vuelve a crear actividad ni cuit');
  ok(agsofPost && /Fusionada el 2026-10-13/.test(agsofPost.observacion || ''),
     'guardar una empresa no borra la observación que ya tenía cargada');
  // onSaveEmpresa ya cerró la ficha al guardar.

  // Sublocación: L038 tiene una ocupación vigente (titular E008/ALISAN,
  // ocupante E028) — se revisa entrando por la ficha de la empresa titular,
  // ya que el lote en sí no tiene una pestaña propia fuera de "Comercial".
  const alisan = datos.empresas.find((e) => e.id_empresa === 'E008');
  await page.fill('#searchEmpresas', alisan.nombre_empresa);
  await page.waitForTimeout(150);
  await page.locator('#empresasList .emp-tile', { hasText: alisan.nombre_empresa }).first().click();
  await page.waitForSelector('#btnEditEmp');
  await page.click('[data-subtab="lote"]');
  await page.click('[data-goto-lote="L038"]');
  await page.waitForSelector('#btnEditLote');
  ok((await page.locator('#modal').textContent()).includes('Ocupación por alquiler'),
     'la ficha de un lote alquilado muestra la sección Ocupación por alquiler');

  // Editar lote (desde la ficha de empresa): el cambio llega al servidor
  // con tildes, ñ y emoji intactos.
  await page.click('#btnEditLote');
  await page.waitForSelector('#f_matricula');
  await page.fill('#f_matricula', 'Editado — ñandú ☕');
  await page.click('#loteForm button[type=submit]');
  await page.waitForTimeout(300);
  ok(ultimoPost?.lotes?.length === totalLotes, `el POST sube los ${totalLotes} lotes`);
  ok(ultimoPost.lotes.some((l) => l.matricula === 'Editado — ñandú ☕'),
     'la matrícula editada llega al servidor con tildes, ñ y emoji intactos');
  // Lo que se publica en el repo son datos, no el estado de la pantalla: el
  // POST mandaba `state` entero y dejó commiteado en parques.json hasta lo que
  // había tipeado alguien en el buscador (searchEmpresas: "b").
  // _baseSha es protocolo (la versión del servidor sobre la que se editó), no estado de UI.
  const camposPermitidos = ['parques', 'empresas', 'lotes', 'ocupaciones', 'reservas', 'eliminados', '_baseSha'];
  const colados = Object.keys(ultimoPost).filter((k) => !camposPermitidos.includes(k));
  ok(colados.length === 0,
     `el POST manda solo datos, sin estado de UI (filtros, búsqueda, modal abierto)${colados.length ? ': se colaron ' + colados.join(', ') : ''}`);
  // onSaveLote ya cierra el modal al guardar.
  await page.fill('#searchEmpresas', '');
  await page.waitForTimeout(150);

  // Comercial: lotes sin empresa (disponibles para la venta + pendientes de
  // revisión) — ya no hay una pestaña "Lotes" general, esto reemplaza lo
  // que ahí se podía hacer con los lotes libres.
  await page.click('#tabComercial');
  await page.waitForSelector('#comercialList .lote-fila');
  ok((await page.locator('#comercialCount').textContent()).includes(String(sinEmpresa.length)),
     `el contador de Comercial muestra los ${sinEmpresa.length} lotes sin empresa`);
  await abrirFiltros(page, 'Comercial');
  await page.click('#filterDisponibleComercial');
  await page.waitForTimeout(150);
  const esperadoDisponible = sinEmpresa.filter((l) => l.disponible).length;
  ok((await page.locator('#comercialCount').textContent()).startsWith(esperadoDisponible + ' de '),
     `"Solo disponibles para la venta" deja ${esperadoDisponible} lotes`);
  await abrirFiltros(page, 'Comercial');
  await page.click('#filterDisponibleComercial');

  // Abrir un lote comercial también entra a la ficha estándar de lote
  // (view/edit) — no se perdió esa funcionalidad al sacar la pestaña Lotes.
  await page.locator('#comercialList .lote-fila').first().click();
  await page.waitForSelector('#btnEditLote');
  ok((await page.locator('#modal').textContent()).includes('Titularidad'),
     'un lote comercial abre la misma ficha de lote (con su sección Titularidad)');
  await page.click('#xCloseViewLote');

  // Análisis (pedido 2026-11-29): la pestaña está activa. Se verifica contra
  // los datos del archivo: la tabla de situación suma el total de empresas
  // vinculadas, sus porcentajes suman 100, la torta dibuja un trozo por
  // situación presente y la tabla de alquileres coincide con el archivo.
  // El Análisis es del parque activo: se vuelve a Güemes antes de mirarlo.
  await abrirFiltros(page, 'Empresas');
  await page.locator('[data-parque-switch]:visible [data-parque="guemes"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
  ok(await page.locator('#tabDash').isHidden(), 'Análisis no ocupa lugar entre las pestañas: se abre desde el ⋮');
  await page.evaluate(() => document.getElementById('tabDash').click());
  await page.waitForSelector('#viewDash:not([hidden]) #dashSituacion table');
  const nVinc = await page.locator('#empresasCount').textContent();
  const kpisAn = await page.locator('#kpiGrid .kpi-card').count();
  ok(kpisAn >= 8, `Análisis: muestra los KPIs de cabecera (${kpisAn})`);
  const filasSit = await page.locator('#dashSituacion table tbody tr:not(.total)').evaluateAll((trs) =>
    trs.map((tr) => [tr.cells[0].textContent.trim(), Number(tr.cells[1].textContent), parseFloat(tr.cells[2].textContent.replace(',', '.'))]));
  const totalSit = await page.locator('#dashSituacion table tr.total td').allTextContents();
  const sumaEmp = filasSit.reduce((acc, f) => acc + f[1], 0);
  const sumaPct = filasSit.reduce((acc, f) => acc + f[2], 0);
  ok(String(sumaEmp) === totalSit[1] && nVinc.includes(String(sumaEmp)),
     `Análisis: las situaciones suman las empresas vinculadas (${sumaEmp} = ${totalSit[1]} = Empresas ${nVinc})`);
  ok(Math.abs(sumaPct - 100) < 0.5, `Análisis: los porcentajes de situación suman 100 (${sumaPct.toFixed(1)})`);
  ok(filasSit.map((f) => f[0]).join('|') === 'Activa|En construcción|Sin actividad|Sin dato',
     'Análisis: la tabla de situación tiene las cuatro categorías en orden');
  const trozos = await page.locator('#dashSituacion .an-leyenda li').count();
  const presentes = filasSit.filter((f) => f[1] > 0).length;
  ok(trozos === presentes, `Análisis: la leyenda 3D tiene una entrada por situación presente (${trozos} de ${presentes})`);
  // Alquiler contra el archivo: titulares con lote alquilado (estado Alquilada u ocupación vigente).
  const alqEsperados = datos.empresas.filter((e) => datos.lotes.some((l) =>
    l.id_empresa === e.id_empresa && (l.estado === 'Alquilada' || datos.ocupaciones.some((o) => o.vigente && o.id_lote === l.id_lote)))
    && (e.id_parque || 'guemes') === 'guemes').length;
  const filaAlq = await page.locator('#dashAlquiler table tbody tr').first().locator('td').allTextContents();
  ok(Number(filaAlq[1]) === alqEsperados,
     `Análisis: titulares con lote alquilado en Güemes = ${alqEsperados} (se ve ${filaAlq[1]})`);
  // Un #dashboard viejo sigue cayendo en una pantalla con contenido.
  await page.evaluate(() => { location.hash = '#empresas'; });
  await page.waitForSelector('#empresasList .emp-tile');
  await page.evaluate(() => { location.hash = '#dashboard'; });
  await page.waitForSelector('#viewDash:not([hidden])');
  ok(await page.locator('#viewDash').isVisible(), 'un #dashboard abre el Análisis, sin pantalla vacía');
  await page.evaluate(() => { location.hash = '#empresas'; });
  await page.waitForSelector('#empresasList .emp-tile');

  // ======================================================================
  // Columna «Alquilada»: titularidad y ocupación son dos vínculos distintos
  // ======================================================================
  // El caso de referencia es SL010: el lote es de LABORATORIO TECNIMETER
  // (matrícula 100312, escriturada) y lo ocupa TRADELOG. En la planilla de
  // origen los mails de tradelog.com.ar estaban cargados sobre la fila del
  // titular, que es exactamente la confusión que hay que no repetir.
  await abrirFiltros(page, 'Empresas');
  await page.locator('[data-parque-switch]:visible [data-parque="salta"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
  ok((await page.locator('#empresasCount').textContent()).includes(String(vinculadasSalta.length)),
     'al cambiar de parque el listado pasa a las empresas de Salta');

  const ocupSL010 = datos.ocupaciones.find((o) => o.id_lote === 'SL010');
  const titularSL010 = datos.empresas.find((e) => e.id_empresa === ocupSL010.id_empresa_titular);
  const ocupanteSL010 = datos.empresas.find((e) => e.id_empresa === ocupSL010.id_empresa_ocupante);
  ok(ocupanteSL010.nombre_empresa === 'TRADELOG' && /tradelog/.test(ocupanteSL010.mail || ''),
     'los datos institucionales de tradelog.com.ar quedaron en el registro de TRADELOG');
  ok(!/tradelog/.test(titularSL010.mail || '') && !/tradelog/i.test(titularSL010.pagweb || ''),
     'el registro del titular no quedó con los datos institucionales del ocupante');

  await page.fill('#searchEmpresas', titularSL010.nombre_empresa);
  await page.waitForTimeout(150);
  await page.locator('#empresasList .emp-tile', { hasText: titularSL010.nombre_empresa }).first().click();
  await page.waitForSelector('#btnEditEmp');
  await page.click('[data-subtab="lote"]');
  ok((await page.locator('#empSubpanel').textContent()).includes('Alquilado a TRADELOG'),
     'en la ficha del titular, su lote aparece marcado como alquilado y a quién');
  await page.click('[data-goto-lote="SL010"]');
  await page.waitForSelector('#btnEditLote');

  const fichaSL010 = await page.locator('#modal').textContent();
  ok(fichaSL010.includes('100312') && fichaSL010.includes(titularSL010.nombre_empresa),
     'la ficha del lote conserva la matrícula y el titular registral');
  ok(fichaSL010.includes('Ocupación por alquiler') && fichaSL010.includes('TRADELOG'),
     'la ficha identifica por separado a la empresa ocupante');
  ok(fichaSL010.includes('lorena.ralle@tradelog.com.ar'),
     'la ficha muestra los datos institucionales del ocupante, leídos de SU registro');
  const bloqueOcupacion = await page.locator('#modal .view-section.ocupacion').innerHTML();
  ok(!bloqueOcupacion.includes('100312') && !bloqueOcupacion.includes(titularSL010.nombre_empresa),
     'lo registral del lote no se repite dentro del bloque del ocupante (no se confunde titularidad con ocupación)');

  // Una empresa que solo ocupa por alquiler no es un registro vacío. Se mira
  // antes de cambiar el ocupante: después, TRADELOG ya no ocupa nada.
  await page.click('#xCloseViewLote');
  await page.fill('#searchEmpresas', 'TRADELOG');
  await page.waitForTimeout(150);
  // La grilla de Empresas muestra solo logo o nombre (pedido 2026-12-23): ya no lleva
  // m² ni "Ocupa N lote(s)". Ese dato se verifica en la ficha, abajo (Lotes (1)).
  const baldosaTradelog = (await page.locator('#empresasList .emp-tile', { hasText: 'TRADELOG' }).first().textContent()).trim();
  ok(baldosaTradelog.includes('TRADELOG') && !/m²|Ocupa/.test(baldosaTradelog),
     `la baldosa de una empresa sin lotes propios muestra solo su nombre (dice "${baldosaTradelog}")`);
  await page.locator('#empresasList .emp-tile', { hasText: 'TRADELOG' }).first().click();
  await page.waitForSelector('#btnEditEmp');
  ok((await page.locator('#modal .subtabs').textContent()).includes('Lotes (1)'),
     'el contador de la pestaña Lotes cuenta también el lote que ocupa por alquiler');
  await page.click('[data-subtab="lote"]');
  const panelTradelog = await page.locator('#empSubpanel').textContent();
  ok(panelTradelog.includes('Ocupa por alquiler') && panelTradelog.includes('Titular:'),
     'la ficha del ocupante separa "a su nombre" de "ocupa por alquiler", nombrando al titular');
  ok(panelTradelog.includes('A su nombre (0)'),
     'el bloque de lotes propios se rotula, no queda como si la empresa no tuviera nada');
  ok(!panelTradelog.includes('LABORATORIO TECNIMETER SOCIEDAD ANONIMA  ') ||
     panelTradelog.includes('Titular: LABORATORIO TECNIMETER'),
     'en la ficha del ocupante la propiedad del lote sigue siendo del titular');

  // Criterio de aceptación: cambiar el ocupante no toca nada registral.
  const antesLote = datos.lotes.find((l) => l.id_lote === 'SL010');
  const nuevoOcupante = datos.empresas.find(
    (e) => delParque(e, 'salta') && e.id_empresa !== titularSL010.id_empresa && e.id_empresa !== ocupanteSL010.id_empresa
  );
  await page.click('[data-goto-lote="SL010"]');
  await page.waitForSelector('#btnEditLote');
  await page.click('#btnEditLote');
  await page.waitForSelector('#f_ocupante');
  ok((await page.locator('#f_ocupante option', { hasText: titularSL010.nombre_empresa }).count()) === 0,
     'el titular no se ofrece como ocupante de su propio lote');
  await page.selectOption('#f_ocupante', nuevoOcupante.id_empresa);
  await page.click('#loteForm button[type=submit]');
  await page.waitForTimeout(300);

  const loteDespues = ultimoPost.lotes.find((l) => l.id_lote === 'SL010');
  ok(ultimoPost.lotes.filter((l) => l.id_lote === 'SL010').length === 1,
     'cambiar de ocupante no duplica el lote');
  ok(loteDespues.id_empresa === antesLote.id_empresa &&
     loteDespues.matricula === antesLote.matricula &&
     loteDespues.superficie_m2 === antesLote.superficie_m2 &&
     loteDespues.escritura === antesLote.escritura &&
     loteDespues.propietario_matricula === antesLote.propietario_matricula,
     'los datos registrales del lote y su titularidad quedan idénticos');
  const vigentes = ultimoPost.ocupaciones.filter((o) => o.id_lote === 'SL010' && o.vigente);
  ok(vigentes.length === 1 && vigentes[0].id_empresa_ocupante === nuevoOcupante.id_empresa,
     'queda una sola ocupación vigente, con el ocupante nuevo');
  const cerrada = ultimoPost.ocupaciones.find((o) => o.id_lote === 'SL010' && !o.vigente);
  ok(cerrada && cerrada.id_empresa_ocupante === ocupanteSL010.id_empresa && !!cerrada.fecha_hasta,
     'la ocupación anterior queda cerrada con fecha, no borrada');
  const tradelogDespues = ultimoPost.empresas.find((e) => e.id_empresa === ocupanteSL010.id_empresa);
  const titularDespues = ultimoPost.empresas.find((e) => e.id_empresa === titularSL010.id_empresa);
  ok(JSON.stringify(tradelogDespues) === JSON.stringify(ocupanteSL010) &&
     JSON.stringify(titularDespues) === JSON.stringify(titularSL010),
     'los registros institucionales de las dos empresas quedan intactos');
  ok(tradelogDespues.situacion === 'Activa' && (titularDespues.situacion || null) !== 'Sin actividad',
     'las dos empresas pueden quedar activas a la vez (el estado es de cada una)');

  await page.fill('#searchEmpresas', '');
  await page.waitForTimeout(150);

  // Un lote puede tener varias matrículas y la ficha mostraba UNA. No es un
  // detalle de presentación: en SL009 las dos matrículas tienen distinto
  // titular y distinta escritura, así que la ficha afirmaba "Escritura: Sí,
  // propietario Sanabria Salmón" sobre un lote cuya otra mitad es del Ente y
  // no está escriturada. Se prueban los tres casos que existen en los datos.
  const abrirLoteDeSalta = async (idLote) => {
    const emp = datos.lotes.find((l) => l.id_lote === idLote).id_empresa;
    const nombre = datos.empresas.find((e) => e.id_empresa === emp).nombre_empresa;
    await page.fill('#searchEmpresas', nombre);
    await page.waitForTimeout(200);
    await page.locator('#empresasList .emp-tile').first().click();
    await page.waitForSelector('#btnEditEmp');
    await page.click('[data-subtab="lote"]');
    await page.click(`[data-goto-lote="${idLote}"]`);
    await page.waitForSelector('#btnEditLote');
  };
  const cerrarLote = async () => {
    await page.click('#xCloseViewLote');
    await page.fill('#searchEmpresas', '');
    await page.waitForTimeout(150);
  };

  // (a) Dos matrículas que NO coinciden entre sí.
  const sl009 = datos.lotes.find((l) => l.id_lote === 'SL009');
  ok(sl009.matriculas.length === 2, 'SL009 sigue siendo el caso de dos matrículas en conflicto');
  await abrirLoteDeSalta('SL009');
  const fichaSL009 = (await page.locator('#modal').textContent()).replace(/\s+/g, ' ');
  for (const m of sl009.matriculas) {
    ok(fichaSL009.includes(String(m.matricula)), `la ficha muestra la matrícula ${m.matricula}, no solo la primera`);
    ok(fichaSL009.includes(m.titulares[0]), `la ficha muestra el titular de ${m.matricula} (${m.titulares[0]})`);
  }
  ok(/Escritura:? Sí/.test(fichaSL009) && /Escritura:? No/.test(fichaSL009),
     'cada matrícula lleva su propio estado de escritura (una Sí y otra No en el mismo lote)');
  ok(fichaSL009.includes('Según matrícula'),
     'el resumen del lote no afirma una escritura ni un propietario únicos cuando las matrículas difieren');
  ok(/no coinciden entre sí en titular y escritura/.test(fichaSL009),
     'la ficha avisa que el lote no es de una sola propiedad');
  ok(fichaSL009.includes('2 matrículas'), 'el encabezado dice cuántas matrículas tiene, en vez de nombrar una');
  await cerrarLote();

  // (b) Cuatro matrículas que SÍ coinciden: se listan igual, pero sin aviso
  //     ni "Según matrícula" — si no, el aviso perdería significado.
  await abrirLoteDeSalta('SL005');
  const fichaSL005 = (await page.locator('#modal').textContent()).replace(/\s+/g, ' ');
  ok(fichaSL005.includes('4 matrículas') &&
     datos.lotes.find((l) => l.id_lote === 'SL005').matriculas.every((m) => fichaSL005.includes(String(m.matricula))),
     'SL005 lista sus 4 matrículas');
  ok(!fichaSL005.includes('Según matrícula') && !/no coinciden entre sí/.test(fichaSL005),
     'con todas las matrículas coincidentes no se avisa nada y el resumen da el valor');
  await cerrarLote();

  // (c) Una sola matrícula: la ficha queda exactamente como estaba, sin una
  //     sección "Matrículas (1)" repitiendo el dato de arriba.
  await abrirLoteDeSalta('SL001');
  const fichaSL001 = (await page.locator('#modal').textContent()).replace(/\s+/g, ' ');
  ok(fichaSL001.includes('Matrícula 172586') && !/MATRÍCULAS \(/i.test(fichaSL001),
     'un lote de una sola matrícula no gana una sección nueva');
  await cerrarLote();

  // (d) El domicilio del lote: 123 de los 135 de Salta lo traen y la ficha
  //     no lo mostraba, con la sección llamándose "Ubicación".
  const conDomicilio = datos.lotes.find((l) => delParque(l, 'salta') && l.ubicacion && l.id_empresa);
  ok(!!conDomicilio, 'el archivo sigue trayendo lotes de Salta con domicilio');
  await abrirLoteDeSalta(conDomicilio.id_lote);
  const fichaDom = (await page.locator('#modal').textContent()).replace(/\s+/g, ' ');
  ok(fichaDom.includes('Domicilio') && fichaDom.includes(conDomicilio.ubicacion),
     `la ficha del lote muestra su domicilio (${conDomicilio.ubicacion})`);
  await cerrarLote();

  // (e) Un lote sin matrícula ni superficie se dibujaba como una fila de
  //     guiones, sin distinguir "falta el dato" de "no corresponde".
  const sinRegistral = datos.lotes.find((l) => delParque(l, 'salta') && l.superficie_m2 == null && !l.matricula);
  ok(!!sinRegistral, 'el archivo sigue trayendo lotes sin datos registrales');
  await abrirLoteDeSalta(sinRegistral.id_lote);
  const fichaSin = (await page.locator('#modal').textContent()).replace(/\s+/g, ' ');
  ok(/no tiene matrícula ni superficie en el archivo/.test(fichaSin),
     'la ficha avisa que faltan los datos registrales, en vez de dejar solo guiones');
  await cerrarLote();

  // Y el aviso NO sale donde los datos están: si apareciera siempre, dejaría
  // de significar algo.
  const completo = datos.lotes.find((l) => delParque(l, 'salta') && l.superficie_m2 != null && l.matricula);
  await abrirLoteDeSalta(completo.id_lote);
  ok(!/en el archivo\. Los guiones de arriba/.test((await page.locator('#modal').textContent())),
     'un lote con sus datos registrales no muestra el aviso');
  await cerrarLote();

  // La superficie del lote es la suma de sus matrículas: si alguna vez deja
  // de serlo, el total de la app y el detalle de la ficha se contradicen.
  const sumasMal = datos.lotes.filter((l) => (l.matriculas || []).length > 1).filter((l) => {
    const suma = l.matriculas.reduce((t, m) => t + (Number(m.superficie_m2) || 0), 0);
    return Math.abs(suma - (Number(l.superficie_m2) || 0)) > 1;
  });
  ok(sumasMal.length === 0,
     `la superficie de cada lote es la suma de sus matrículas${sumasMal.length ? ': falla en ' + sumasMal.map((l) => l.id_lote).join(', ') : ''}`);

  // Vuelta a Güemes: el cambio de parque no deja estado del otro colgado.
  await abrirFiltros(page, 'Empresas');
  await page.locator('[data-parque-switch]:visible [data-parque="guemes"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
  ok((await page.locator('#empresasCount').textContent()).includes(String(vinculadasGuemes.length)),
     'al volver a Güemes el listado vuelve a sus empresas');

  // Bajas permanentes: una empresa borrada en pantalla se declara como baja
  // en el POST, y una copia vieja del dispositivo que todavía la tiene no la
  // vuelve a mostrar. EGPAIS es la que se restauró el 2026-10-20.
  await page.locator('#empresasList .emp-tile', { hasText: 'EGPAIS' }).first().click();
  await page.locator('#btnDeleteViewEmp').click();
  // La baja espera a que venza el toast «Deshacer» (6 s) antes de salir: por eso
  // la espera es de 8 s y no de 5 s.
  const bajaDeclarada = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      if (ultimoPost?.eliminados?.empresas?.includes('E014-2')) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  })();
  ok(bajaDeclarada, 'borrar EGPAIS en pantalla la declara como baja en el POST (eliminados.empresas)');
  ok(!ultimoPost?.empresas?.some((e) => e.id_empresa === 'E014-2'), 'y el POST ya no la trae');

  // Copia vieja: el dispositivo todavía tiene EGPAIS en su localStorage.
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('parques_crm_v1'));
    s.empresas.push({ id_empresa: 'E014-2', id_empresa_original: 'E014', nombre_empresa: 'EGPAIS', id_parque: 'guemes' });
    s.eliminados = s.eliminados || { empresas: [], lotes: [] };
    s.eliminados.empresas = s.eliminados.empresas.filter((id) => id !== 'E014-2');
    localStorage.setItem('parques_crm_v1', JSON.stringify(s));
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
  ok((await page.locator('#empresasList .emp-tile', { hasText: 'EGPAIS' }).count()) === 0,
     'una copia vieja con EGPAIS no la vuelve a mostrar');
  ok(problemas.length === 0, 'sin errores de JS ni diálogos nativos' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  server.close();
}

// Las 4 apps comparten un mismo lenguaje de chips de filtro. Esta prueba es
// transversal a propósito: los tests de cada app miran su propia pantalla y no
// detectan que una quedó con chips de otro tamaño (fue exactamente lo que pasó
// con los 44px de @media(pointer:coarse) en Seguimiento contra los 38px del
// resto). También cubre la barra de navegación inferior, que vive duplicada en
// las 5 páginas y por eso es fácil que se desincronice.
async function testUniformidad(puerto) {
  console.log('\n=== UNIFORMIDAD ENTRE PANTALLAS (390x844, táctil) ===');
  // index entra por la barra inferior: es la quinta copia y se desincroniza igual.
  const paginas = ['seguimiento', 'proyectos', 'resoluciones', 'parques', 'index'];
  const htmls = {};
  for (const p of paginas) htmls[p] = fs.readFileSync(path.join(RAIZ, `public/${p}.html`), 'utf8');

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    const cual = paginas.find((p) => req.url.startsWith('/' + p)) || 'seguimiento';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmls[cual]);
  });
  await new Promise((r) => server.listen(puerto, r));

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();

  // Resoluciones no tiene chips de sección (es una sola vista con filtros por
  // desplegable), así que solo entra en la comparación de la barra inferior.
  const chipDe = { seguimiento: '.pestana-btn', proyectos: '.tab', parques: '.tab' };
  const medidas = {};
  const barras = {};
  const botones = {};
  const buscadores = {};

  for (const p of paginas) {
    await page.goto(`http://localhost:${puerto}/${p}.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(150);

    barras[p] = await page.evaluate(() => {
      const item = document.querySelector('.bottom-nav .nav-item');
      const nav = document.querySelector('.bottom-nav');
      return {
        items: document.querySelectorAll('.bottom-nav .nav-item').length,
        altoBarra: Math.round(nav.getBoundingClientRect().height),
        altoItem: Math.round(item.getBoundingClientRect().height),
        activos: document.querySelectorAll('.bottom-nav .nav-item.active').length,
      };
    });

    // El + es fijo y lo pone header.js; el overlay del modal lo define cada
    // app en su propio CSS. Con el + por encima quedaba flotando sobre la
    // ficha abierta y además clickeable. Se prueba por comportamiento (quién
    // recibe el toque), no comparando z-index entre archivos.
    // La barra de búsqueda: misma pastilla en las cuatro apps, con lupa SVG
    // (en Seguimiento la "lupa" era un emoji dentro del placeholder, que se
    // dibuja distinto en cada sistema operativo).
    buscadores[p] = await page.evaluate(() => {
      const barra = document.querySelector('.search-bar');
      if (!barra) return null;
      const input = barra.querySelector('input');
      const cs = getComputedStyle(barra);
      return {
        alto: Math.round(barra.getBoundingClientRect().height),
        radio: cs.borderTopLeftRadius,
        fuente: Math.round(parseFloat(getComputedStyle(input).fontSize)),
        familia: getComputedStyle(input).fontFamily,
        lupa: !!barra.querySelector('svg.search-icon'),
        limpiar: !!barra.querySelector('.search-clear'),
        emoji: /[\u{1F300}-\u{1FAFF}\u{2190}-\u{2BFF}]/u.test(input.placeholder || '')
      };
    });

    if (await page.locator('#fabNuevo').count()) {
      await page.locator('#fabNuevo').click();
      await page.waitForTimeout(250);
      const tapado = await page.evaluate(() => {
        const f = document.getElementById('fabNuevo');
        const r = f.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return el === f || f.contains(el);
      });
      ok(!tapado, `en ${p} el botón + no queda por encima del modal abierto`);

      // Con el formulario abierto están a la vista Guardar / Cancelar: es el
      // momento de comparar el componente de botón entre pantallas.
      botones[p] = await page.evaluate(() => {
        const visibles = [...document.querySelectorAll('.btn')].filter((b) => b.offsetParent !== null);
        if (!visibles.length) return null;
        const cs = getComputedStyle(visibles[0]);
        // Ancho: se compara DENTRO de cada fila, no entre filas — dos filas
        // distintas pueden tener dos y tres botones, y ahí el ancho correcto
        // es distinto. Lo que el usuario pidió es que en una misma fila
        // Guardar, Cancelar y Eliminar midan lo mismo.
        const filas = [...new Set(visibles.map((b) => b.parentElement))].map((fila) => {
          const anchos = [...fila.querySelectorAll(':scope > .btn')]
            .filter((b) => b.offsetParent !== null)
            .map((b) => Math.round(b.getBoundingClientRect().width));
          return { clase: fila.className, anchos: [...new Set(anchos)], cuantos: anchos.length };
        }).filter((f) => f.cuantos > 1);
        return {
          cuantos: visibles.length,
          filas,
          alto: Math.round(visibles[0].getBoundingClientRect().height),
          altos: [...new Set(visibles.map((b) => Math.round(b.getBoundingClientRect().height)))],
          radio: cs.borderTopLeftRadius,
          fuente: Math.round(parseFloat(cs.fontSize)) + '/' + cs.fontWeight,
          alineado: cs.alignItems + '/' + cs.justifyContent,
          iconos: visibles.filter((b) => b.querySelector('svg.btn-icon')).length,
          tamIcono: (() => {
            const i = document.querySelector('.btn svg.btn-icon');
            return i ? Math.round(i.getBoundingClientRect().width) : 0;
          })()
        };
      });

      await page.goto(`http://localhost:${puerto}/${p}.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(150);
    }

    if (!chipDe[p]) continue;
    medidas[p] = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const cs = getComputedStyle(el);
      const b = el.getBoundingClientRect();
      const x = b.left + b.width / 2;
      const centro = b.top + b.height / 2;
      return {
        alto: Math.round(b.height),
        fuente: cs.fontSize,
        peso: cs.fontWeight,
        padL: cs.paddingLeft,
        gap: getComputedStyle(el.parentElement).gap,
        tactil: el.contains(document.elementFromPoint(x, centro - 21)) &&
                el.contains(document.elementFromPoint(x, centro + 21)),
      };
    }, chipDe[p]);
  }

  const refs = Object.entries(medidas);
  const [nombreRef, ref] = refs[0];
  for (const [p, m] of refs.slice(1)) {
    ok(m.alto === ref.alto, `los chips de ${p} miden igual que los de ${nombreRef} (${m.alto}px vs ${ref.alto}px)`);
    ok(m.fuente === ref.fuente && m.peso === ref.peso, `la tipografía del chip de ${p} coincide (${m.fuente}/${m.peso} vs ${ref.fuente}/${ref.peso})`);
    ok(m.padL === ref.padL && m.gap === ref.gap, `padding y separación del chip de ${p} coinciden (${m.padL}/${m.gap} vs ${ref.padL}/${ref.gap})`);
  }
  ok(ref.alto >= 44, `la pestaña con número cubre el área táctil mínima (${ref.alto}px)`);
  for (const [p, m] of refs) {
    ok(m.tactil, `en ${p} el chip responde al toque en los 44px completos, aunque mida ${m.alto}px`);
  }

  // --- Header global: mismo componente en las 4 apps ---
  // El criterio de aceptación que pidió el usuario es literal: al cambiar de
  // pantalla el título cambia, pero el ⋮ conserva exactamente la misma
  // alineación horizontal y vertical.
  const encabezados = {};
  for (const p of paginas) {
    if (p === 'index') continue;
    await page.goto(`http://localhost:${puerto}/${p}.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(250);
    encabezados[p] = await page.evaluate(() => {
      const h = document.querySelector('.app-header');
      const t = document.querySelector('.app-header__titulo');
      const b = document.querySelector('.app-header__menu');
      const rb = b.getBoundingClientRect();
      const rt = t.getBoundingClientRect();
      const cs = getComputedStyle(t);
      return {
        titulo: t.textContent.trim(),
        altoHeader: Math.round(h.getBoundingClientRect().height),
        menuTop: Math.round(rb.top),
        menuDerecha: Math.round(window.innerWidth - rb.right),
        menuAncho: Math.round(rb.width),
        menuAlto: Math.round(rb.height),
        tituloIzquierda: Math.round(rt.left),
        tituloFuente: cs.fontSize,
        // Un título largo no debe empujar ni tapar el botón.
        seSolapan: rt.right > rb.left,
        viejos: document.querySelectorAll('.volver, #btnTheme, #btnNew, .sync-status, .sync-indicator, .header-title').length,
      };
    });
  }
  const esperados = { seguimiento: 'Seguimiento', proyectos: 'Proyectos', resoluciones: 'Resoluciones', parques: 'Parques' };
  const apps = Object.keys(encabezados);
  const refHdr = encabezados[apps[0]];
  for (const p of apps) {
    const e = encabezados[p];
    ok(e.titulo === esperados[p], `el header de ${p} se titula "${esperados[p]}" (dice "${e.titulo}")`);
    ok(e.menuAncho >= 48 && e.menuAlto >= 48, `el ⋮ de ${p} tiene área táctil de al menos 48x48 (${e.menuAncho}x${e.menuAlto})`);
    ok(!e.seSolapan, `en ${p} el título no se superpone con el ⋮`);
    ok(e.viejos === 0, `en ${p} no quedó nada del header viejo (Inicio, tema, botón nuevo, cartel de sync)`);
  }
  for (const p of apps.slice(1)) {
    const e = encabezados[p];
    ok(e.menuTop === refHdr.menuTop && e.menuDerecha === refHdr.menuDerecha,
       `el ⋮ de ${p} está en la misma posición que en ${apps[0]} (y=${e.menuTop}/${refHdr.menuTop}, der=${e.menuDerecha}/${refHdr.menuDerecha})`);
    ok(e.altoHeader === refHdr.altoHeader && e.tituloIzquierda === refHdr.tituloIzquierda && e.tituloFuente === refHdr.tituloFuente,
       `el header de ${p} tiene mismo alto, margen y tipografía que el de ${apps[0]}`);
  }

  // El menú abre, es navegable y cierra con Escape.
  await page.goto(`http://localhost:${puerto}/seguimiento.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  await page.click('#btnMenu');
  await page.waitForTimeout(150);
  ok(await page.locator('.app-menu').isVisible(), 'el ⋮ abre el menú contextual');
  ok((await page.locator('.app-menu__item').count()) > 0, 'el menú trae opciones de la sección');
  const dentro = await page.evaluate(() => {
    const m = document.querySelector('.app-menu').getBoundingClientRect();
    return m.right <= window.innerWidth && m.left >= 0 && m.bottom <= window.innerHeight;
  });
  ok(dentro, 'el menú queda dentro de la pantalla, sin cortarse por el borde');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  ok(await page.locator('.app-menu').isHidden(), 'Escape cierra el menú');
  ok(await page.evaluate(() => document.activeElement.id === 'btnMenu'), 'al cerrar, el foco vuelve al ⋮');

  const barraRef = barras[paginas[0]];
  for (const p of paginas.slice(1)) {
    ok(barras[p].altoBarra === barraRef.altoBarra,
       `la barra inferior de ${p} tiene el mismo alto que la de ${paginas[0]} (${barras[p].altoBarra}px vs ${barraRef.altoBarra}px)`);
  }
  for (const p of paginas) {
    ok(barras[p].items === 5, `la barra inferior de ${p} tiene Hoy y las 4 apps`);
    // Desde 2026-12-23 la portada es Hoy y se marca a sí misma.
    const esperado = 1;
    ok(barras[p].activos === esperado,
       `en ${p} hay ${esperado} app${esperado === 1 ? '' : 's'} marcada${esperado === 1 ? '' : 's'} como activa en la barra inferior`);
  }

  // ---- Un solo componente de botón para las cuatro apps ----
  // Antes de ui-kit.css convivían tres alturas (38/41/44px), Eliminar venía
  // en 13px contra 14px del resto, y en Seguimiento era además un botón
  // "small": la mitad de peso visual que Guardar para una acción más grave.
  const conBotones = Object.keys(botones).filter((p) => botones[p]);
  ok(conBotones.length === 4, `las 4 apps exponen botones del sistema compartido (${conBotones.join(', ')})`);
  const btnRef = botones[conBotones[0]];
  for (const p of conBotones) {
    const b = botones[p];
    ok(b.altos.length === 1 && b.altos[0] === 40,
       `en ${p} todos los botones a la vista miden los 40px de la especificación (${b.altos.join('/')}px)`);
    ok(b.radio === btnRef.radio && b.fuente === btnRef.fuente && b.alineado === btnRef.alineado,
       `el botón de ${p} comparte radio, tipografía y alineación con el de ${conBotones[0]} (${b.radio}, ${b.fuente})`);
    ok(b.iconos > 0 && b.tamIcono === 18,
       `en ${p} los botones llevan icono del juego compartido, a 18px (${b.iconos} con icono, ${b.tamIcono}px)`);
    // Pastilla, como la pestaña "Análisis" de Proyectos: el usuario lo pidió
    // explícitamente (2026-10-19) y es lo que hace que los cinco botones se
    // lean como un solo componente.
    ok(b.radio === '999px' || parseFloat(b.radio) >= 20,
       `el botón de ${p} tiene el radio de pastilla de la pestaña Análisis (${b.radio})`);
    // Mismo ancho dentro de cada fila de acciones.
    for (const fila of b.filas) {
      ok(fila.anchos.length === 1,
         `en ${p} los ${fila.cuantos} botones de .${fila.clase.trim().split(/\s+/).join('.')} miden todos lo mismo de ancho (${fila.anchos.join('/')}px)`);
    }
  }

  // ---- Una sola barra de búsqueda ----
  const conBusqueda = Object.keys(buscadores).filter((p) => buscadores[p]);
  ok(conBusqueda.length === 4, `las 4 apps usan la barra de búsqueda compartida (${conBusqueda.join(', ')})`);
  const busRef = buscadores[conBusqueda[0]];
  for (const p of conBusqueda) {
    const s = buscadores[p];
    ok(s.alto === busRef.alto && s.radio === busRef.radio && s.fuente === busRef.fuente,
       `la búsqueda de ${p} mide y se ve igual que la de ${conBusqueda[0]} (${s.alto}px, radio ${s.radio}, ${s.fuente}px)`);
    // 14px y Roboto en las cuatro, por pedido del usuario (2026-10-20).
    ok(s.fuente === 14, `la búsqueda de ${p} usa fuente de 14px (${s.fuente}px)`);
    ok(s.familia.startsWith('Roboto'), `la búsqueda de ${p} usa Roboto, Helvetica, sans-serif (${s.familia})`);
    ok(s.lupa && !s.emoji, `la búsqueda de ${p} tiene lupa SVG y ningún emoji en el placeholder`);
    ok(s.limpiar, `la búsqueda de ${p} tiene botón para limpiar`);
  }

  // ---- El sistema de diseño es una sola fuente de verdad ----
  // Es LA prueba del pedido del usuario (2026-10-19): "si modificás el radio
  // de los botones o el color principal, el cambio se aplica en todas las
  // pantallas sin editar cada una por separado".
  //
  // No se verifica leyendo el CSS —eso solo diría que el token existe— sino
  // pisando el token en caliente y preguntándole al navegador qué pinta. Si
  // alguien vuelve a clavar un color o un radio en el <style> de una página,
  // esa página deja de moverse y este test la nombra.
  const PRUEBAS = [
    { token: '--ds-accent', valor: 'rgb(255, 0, 0)', sel: '.btn-primary',
      prop: 'backgroundColor', espera: 'rgb(255, 0, 0)', que: 'el color principal del botón' },
    { token: '--ds-radius-button', valor: '3px', sel: '.btn-primary',
      prop: 'borderTopLeftRadius', espera: '3px', que: 'el radio del botón' },
    { token: '--ds-control-height', valor: '57px', sel: '.btn-primary',
      prop: 'minHeight', espera: '57px', que: 'el alto de los controles' },
    { token: '--ds-bg', valor: 'rgb(0, 128, 0)', sel: 'body',
      prop: 'backgroundColor', espera: 'rgb(0, 128, 0)', que: 'el fondo de la pantalla' },
    { token: '--ds-fg', valor: 'rgb(0, 0, 255)', sel: 'body',
      prop: 'color', espera: 'rgb(0, 0, 255)', que: 'el color del texto' }
  ];
  for (const p of paginas) {
    await page.goto(`http://localhost:${puerto}/${p}.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(150);
    for (const prueba of PRUEBAS) {
      const leido = await page.evaluate(({ token, valor, sel, prop }) => {
        // Un botón de muestra: no todas las pantallas tienen uno a la vista
        // al cargar, y lo que se prueba es la clase, no que esté en pantalla.
        let temp = null;
        if (!document.querySelector(sel)) {
          temp = document.createElement('button');
          temp.className = 'btn btn-primary';
          document.body.appendChild(temp);
        }
        document.documentElement.style.setProperty(token, valor);
        // Sin transición: un botón que ya estaba en pantalla (Hoy) tarda 160ms en cambiar.
        document.querySelector(sel).style.transition = 'none';
        const v = getComputedStyle(document.querySelector(sel))[prop];
        document.documentElement.style.removeProperty(token);
        if (temp) temp.remove();
        return v;
      }, prueba);
      ok(leido === prueba.espera,
         `en ${p}, cambiar ${prueba.token} cambia ${prueba.que} sin tocar la página ` +
         `(esperaba ${prueba.espera}, dio ${leido})`);
    }
  }

  await browser.close();
  server.close();
}

// ---------------------------------------------------------------------------
// Transición entre pantallas
// ---------------------------------------------------------------------------
// El usuario pidió (2026-10-19) que el cambio de pantalla no fuera brusco.
// Como es un MPA, lo resuelve la API de View Transitions entre documentos.
//
// Se mide por comportamiento y no mirando el CSS, porque el modo de fallar de
// esto NO es "la regla no está": es que la regla esté y el navegador la
// ignore por llegar tarde al primer render. Con el opt-in en design-system.css
// la transición salía en 5 de 8 navegaciones; inline en el <head>, en 8 de 8.
// Un test que leyera el CSS habría dado verde en los dos casos.
//
// OJO si tocás esto: no se puede sacar screenshots durante la navegación —
// hacerlo interfiere con la transición y da falsos negativos. Se escucha el
// evento `pagereveal`, que es el que dice si el documento nuevo entró con
// transición o sin ella.
// ---------------------------------------------------------------------------
// El reintento de sync no se desboca
// ---------------------------------------------------------------------------
// Regresión del bug más grave que encontró la auditoría del 2026-10-19. En
// Resoluciones y Parques el `catch` de subirCambios() terminaba llamándose a
// sí mismo de inmediato, porque al fallar no se borra la marca de pendiente:
//
//     }catch(e){ setSyncStatus("offline"); }
//     syncEnProgreso = false;
//     if(haySyncPendiente()) subirCambios();   // ← otra vez, ya
//
// Medido con los datos reales y el server devolviendo 500: 62 POST por
// segundo, 170 MB en 10 segundos, y las llamadas que eso dispara contra la
// API de GitHub agotaban el presupuesto de 5.000/hora en 40 segundos. Como el
// token es uno solo para las cuatro apps, un teléfono con mala señal dejaba
// sin sincronizar a las otras tres.
//
// Se mide por comportamiento —cuántos POST llegan y con qué separación—
// porque leer el código solo diría que hay un setTimeout, no que la espera
// crezca ni que exista un techo.
async function testReintentoSyncNoSeDesboca() {
  console.log('\n=== REINTENTO DE SYNC (no se desboca) ===');

  const paginas = {
    resoluciones: { endpoint: '/api/sync-resoluciones', vacio: { resoluciones: [] } },
    parques: { endpoint: '/api/sync-parques', vacio: { parques: [], empresas: [], lotes: [], ocupaciones: [], reservas: [] } }
  };

  for (const [app, cfg] of Object.entries(paginas)) {
    const html = fs.readFileSync(path.join(RAIZ, `public/${app}.html`), 'utf8');
    const posts = [];
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/api/')) {
        if (req.method === 'POST') {
          posts.push(Date.now());
          // 500: el fallo transitorio clásico (incluido el que devuelve el
          // propio Worker cuando le falta el GITHUB_TOKEN). Tiene que
          // reintentar, pero espaciado.
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end('{"error":"simulado"}');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(cfg.vacio));
      }
      if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise((r) => server.listen(8779, r));

    const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto('http://localhost:8779/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    // Alta por la UI, como una persona: el FAB y el formulario.
    await page.click('#fabNuevo');
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      document.querySelectorAll('form input[type=text], form input:not([type]), form input[type=number]')
        .forEach((i, n) => { if (!i.value) { i.value = i.type === 'number' ? '1' : ('P' + n); i.dispatchEvent(new Event('input', { bubbles: true })); } });
      document.querySelectorAll('form select').forEach((sel) => {
        if (sel.options.length > 1 && !sel.value) { sel.selectedIndex = 1; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      });
    });
    posts.length = 0;
    await page.evaluate(() => { const f = document.querySelector('form'); if (f) f.requestSubmit(); });
    await page.waitForTimeout(9000);

    const huecos = posts.slice(1).map((t, i) => t - posts[i]);
    // En 9 segundos, con esperas de 2s, 4s y 8s, entran 3 intentos. La
    // cota se verifica POR LOS DOS LADOS a propósito:
    //  - techo 10: el bucle desbocado daba más de 3.000;
    //  - piso 2: si alguien "arregla" el bucle dejando de reintentar, los
    //    cambios se quedan en el teléfono sin subir nunca y la pantalla
    //    dice "guardado". Eso es peor que el bucle, porque no se nota.
    // Esta segunda mitad no estaba en la primera versión del test, y por eso
    // una recreación parcial del bug pasaba en verde.
    ok(posts.length >= 2 && posts.length <= 10,
       `${app}: ${posts.length} POST en 9s con el server caído — reintenta pero no se desboca (el bucle daba >3000, rendirse daría 1)`);
    // Solo los primeros huecos en el mensaje: con el bug puesto son miles y
    // el fallo se vuelve ilegible justo cuando hay que leerlo.
    const muestra = huecos.slice(0, 5).map((h) => h + 'ms').join(', ') +
      (huecos.length > 5 ? ` … y ${huecos.length - 5} más` : '');
    ok(huecos.length === 0 || huecos.every((h) => h >= 1500),
       `${app}: entre reintentos pasan al menos 1,5s (${muestra || 'un solo intento'})`);
    ok(huecos.length < 2 || huecos[1] > huecos[0],
       `${app}: la espera crece entre un intento y el siguiente (${huecos.slice(0, 3).map((h) => h + 'ms').join(' -> ')})`);
    // Con la espera creciente el reintento se calma solo; sin ella no.
    // Este es el número que importaba: 62 POST/s contra 0,3 POST/s.
    console.log(`         (ritmo: ${(posts.length / 9).toFixed(1)} POST por segundo; el bucle daba 62)`);

    await browser.close();
    server.close();
  }
}

// ---------------------------------------------------------------------------
// Clave compartida: el flujo del lado del navegador
// ---------------------------------------------------------------------------
// El Worker con APP_CLAVE cargada responde 401. Este test verifica lo que
// pasa DESPUÉS, que es lo que decide si la app queda usable o no:
// aparece el diálogo, la clave se guarda, el pedido se reintenta y en la
// próxima pantalla ya no vuelve a preguntar.
//
// Es el camino más riesgoso del cambio: si esto falla, cargar el secret en
// Cloudflare deja la app en blanco y sin forma de entrar.
async function testClaveCompartidaEnElNavegador() {
  console.log('\n=== CLAVE COMPARTIDA (navegador) ===');
  const CLAVE = 'la-clave-buena';
  const paginas = ['seguimiento', 'proyectos', 'resoluciones', 'parques'];
  const htmls = {};
  for (const p of paginas) htmls[p] = fs.readFileSync(path.join(RAIZ, `public/${p}.html`), 'utf8');

  let sinClave = 0, conClave = 0;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      if (req.headers['x-clave'] !== CLAVE) {
        sinClave++;
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end('{"error":"clave_invalida"}');
      }
      conClave++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        expedientes: [], areas: [], responsables: [], resoluciones: [],
        parques: [], empresas: [], lotes: [], ocupaciones: [], reservas: [],
        _meta: { sha: 'x' }
      }));
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    const cual = paginas.find((p) => req.url.startsWith('/' + p)) || 'seguimiento';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmls[cual]);
  });
  await new Promise((r) => server.listen(8778, r));

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();

  await page.goto('http://localhost:8778/resoluciones.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);

  const dialogo = page.locator('.app-clave');
  ok(await dialogo.isVisible(), 'con el Worker pidiendo clave, aparece el diálogo');
  ok(await page.locator('.app-clave__input').isVisible(), 'el diálogo tiene un campo para escribirla');
  // 16px o iOS hace zoom al enfocar; y type=password para que no quede a la vista.
  const campo = await page.evaluate(() => {
    const i = document.querySelector('.app-clave__input');
    return { fuente: parseFloat(getComputedStyle(i).fontSize), tipo: i.type, enfocado: document.activeElement === i };
  });
  ok(campo.fuente >= 16, `el campo usa fuente ≥16px, para que iOS no haga zoom (${campo.fuente}px)`);
  ok(campo.tipo === 'password', 'la clave no queda a la vista mientras se escribe');
  ok(campo.enfocado, 'el campo arranca enfocado: se puede escribir sin tocarlo');

  // Clave equivocada: vuelve a preguntar, no deja la app colgada.
  conClave = 0;
  await page.fill('.app-clave__input', 'equivocada');
  await page.click('.app-clave [data-aceptar]');
  await page.waitForTimeout(700);
  ok(await page.locator('.app-clave').isVisible(), 'con la clave equivocada vuelve a preguntar');
  ok(conClave === 0, 'con la clave equivocada no pasó ningún pedido');

  // Clave correcta: entra y la guarda.
  await page.fill('.app-clave__input', CLAVE);
  await page.click('.app-clave [data-aceptar]');
  await page.waitForTimeout(900);
  ok(!(await page.locator('.app-clave').count()) || !(await page.locator('.app-clave').isVisible()),
     'con la clave correcta el diálogo se cierra');
  ok(conClave > 0, `el pedido se reintentó solo con la clave puesta (${conClave} pedidos autorizados)`);

  // Y no vuelve a preguntar: ni al recargar, ni en las otras apps. La clave
  // es por dispositivo, no por pantalla — las cinco comparten origen.
  for (const otra of ['resoluciones', 'parques', 'proyectos', 'seguimiento']) {
    await page.goto(`http://localhost:8778/${otra}.html`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    const pide = await page.locator('.app-clave').count();
    ok(pide === 0, `${otra} no vuelve a pedir la clave: se guardó para todo el dispositivo`);
  }

  // Cancelar no deja un diálogo colgado ni un bucle de pedidos.
  await page.evaluate(() => HeaderGlobal.olvidarClave());
  await page.goto('http://localhost:8778/resoluciones.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  ok(await page.locator('.app-clave').isVisible(), 'tras olvidar la clave, vuelve a pedirla');
  sinClave = 0;
  await page.click('.app-clave [data-cancelar]');
  await page.waitForTimeout(1500);
  ok((await page.locator('.app-clave').count()) === 0, 'cancelar cierra el diálogo');
  ok(sinClave <= 4, `cancelar no dispara un bucle de pedidos (${sinClave} en 1,5s)`);

  await browser.close();
  server.close();
}

async function testTransiciones() {
  console.log('\n=== TRANSICIÓN ENTRE PANTALLAS ===');
  const paginas = ['index', 'seguimiento', 'proyectos', 'resoluciones', 'parques'];
  const htmls = {};
  for (const p of paginas) htmls[p] = fs.readFileSync(path.join(RAIZ, `public/${p}.html`), 'utf8');

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{}');
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    const cual = paginas.find((p) => req.url.startsWith('/' + p)) || 'index';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmls[cual]);
  });
  await new Promise((r) => server.listen(8780, r));

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  // Recorrido por las cuatro apps y vuelta: así entra y sale de cada pantalla,
  // que es como se usa la barra de abajo. La landing queda afuera del
  // recorrido porque la barra no enlaza a ella (se llega por el icono de la
  // app), pero sí entra en el chequeo de la barra quieta, más abajo.
  const RECORRIDO = ['parques', 'resoluciones', 'seguimiento', 'proyectos', 'parques'];

  for (const reducido of [false, true]) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: reducido ? 'reduce' : 'no-preference'
    });
    const page = await ctx.newPage();
    const vistos = [];
    page.on('console', (m) => { if (m.text().startsWith('VT|')) vistos.push(m.text().slice(3) === '1'); });
    await page.addInitScript(() => {
      addEventListener('pagereveal', (e) => console.log('VT|' + (e.viewTransition ? '1' : '0')));
    });
    await page.goto('http://localhost:8780/proyectos.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(250);
    vistos.length = 0;
    for (const destino of RECORRIDO) {
      await page.click(`a[href="/${destino}.html"]`);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(300);
    }
    const conTransicion = vistos.filter(Boolean).length;
    if (reducido) {
      ok(conTransicion === 0,
         `con "menos movimiento" activado no se anima ninguna de las ${vistos.length} navegaciones (${conTransicion} animadas)`);
    } else {
      ok(vistos.length === RECORRIDO.length && conTransicion === RECORRIDO.length,
         `las ${RECORRIDO.length} navegaciones entre pantallas entran con transición (${conTransicion}/${vistos.length})`);
    }
    await ctx.close();
  }

  // La barra de abajo no se desvanece con el contenido: tiene nombre propio,
  // así que el navegador la trata como el mismo elemento en las dos pantallas.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  for (const p of paginas) {
    await page.goto(`http://localhost:8780/${p}.html`, { waitUntil: 'domcontentloaded' });
    const r = await page.evaluate(() => {
      const barras = document.querySelectorAll('.bottom-nav');
      return {
        cuantas: barras.length,
        nombre: barras[0] ? getComputedStyle(barras[0]).viewTransitionName : null
      };
    });
    // Dos elementos con el mismo view-transition-name hacen que el navegador
    // descarte la transición ENTERA, sin avisar.
    ok(r.cuantas === 1 && r.nombre === 'ds-barra-apps',
       `en ${p} la barra de abajo se queda quieta durante el cambio (${r.cuantas} barra/s, nombre "${r.nombre}")`);
  }
  await ctx.close();

  await browser.close();
  server.close();
}

// Archivar con motivo, devolución a Proyectos y rescate retomando los días usados.
// (2026-10-27; Resolver se quitó el 2026-10-28: Archivar es la única salida.)
async function testResolverArchivar() {
  console.log('\n=== SEGUIMIENTO ↔ PROYECTOS: ARCHIVAR Y RESCATAR ===');
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const diasHabilesAtras = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); let k = 0; while (k < n) { d.setDate(d.getDate() - 1); if (d.getDay() !== 0 && d.getDay() !== 6) k++; } return iso(d); };
  // Días hábiles en (desde, hasta], sin feriados (la ventana de la prueba es de pocos días).
  const habilesEntre = (desde, hasta) => { let n = 0; const d = new Date(desde + 'T00:00:00'); const h = new Date(hasta + 'T00:00:00'); while (d < h) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) n++; } return n; };
  const hace4 = diasHabilesAtras(4);
  const PUERTO = 8780;
  const HTML_PROY = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
  const NRO_CARTA = '363-166383/2026-0';
  const base = { area: 'Jurídica', responsable: 'Ana', estado: 'activo', intervenciones: [{ hora: '01/10/2026 09:00', texto: 'Nota previa' }], fechaInicio: '2099-01-05', diasPlazo: 30 };
  const servidor = {
    sha: 1, posts: [], fuerza409: false,
    datos: { expedientes: [
      { ...base, id: 'carta', numero: NRO_CARTA, tema: 'SYRES S.R.L - Comercial', fechaInicio: hace4 },
      { ...base, id: 'otra', numero: '363-9/2026-0', tema: 'Camioneta' },
      { ...base, id: 'otra2', numero: '363-10/2026-0', tema: 'Obra red' }
    ], areas: ['Jurídica', 'Operación'], responsables: ['Ana', 'Leiva'], parques: ['Salta'] }
  };
  const hoyTxt = '01/01/2099 00:00';
  const carta = { id: 'c1', nro_expediente: NRO_CARTA, nombre_empresa: 'SYRES S.R.L', fecha_inicio: '05/01/2026',
    parque_industrial: 'Salta', rubro: 'Manufactura', situacion: 'En_tratamiento', fecha_ultimo_movimiento: hoyTxt, intervenciones: [] };
  const cartaNueva = { id: 'c2', nro_expediente: '363-777/2026-0', nombre_empresa: 'NUEVA S.A.', fecha_inicio: '05/02/2026',
    parque_industrial: 'Salta', rubro: 'Manufactura', situacion: 'En_tratamiento', fecha_ultimo_movimiento: hoyTxt, intervenciones: [] };
  const cartaFria = { id: 'c3', nro_expediente: '363-888/2026-0', nombre_empresa: 'FRIA S.A.', fecha_inicio: '05/02/2026',
    parque_industrial: 'Salta', rubro: 'Manufactura', situacion: 'Sin_tratamiento', fecha_ultimo_movimiento: hoyTxt, intervenciones: [] };
  const json = (res, cod, obj) => { res.writeHead(cod, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const server = http.createServer((req, res) => {
    const ruta = req.url.split('?')[0];
    if (ruta === '/api/sync' && req.method === 'POST') {
      let cuerpo = '';
      req.on('data', (c) => (cuerpo += c));
      req.on('end', () => {
        const d = JSON.parse(cuerpo);
        const baseSha = d._baseSha; delete d._baseSha; delete d._meta;
        if (servidor.fuerza409 || (baseSha && baseSha !== String(servidor.sha))) {
          servidor.fuerza409 = false;
          servidor.sha++;
          return json(res, 409, { error: 'conflicto', actual: { ...servidor.datos, _meta: { existe: true, sha: String(servidor.sha) } } });
        }
        servidor.datos = d; servidor.sha++; servidor.posts.push(d);
        json(res, 200, { ok: true, sha: String(servidor.sha) });
      });
      return;
    }
    if (ruta === '/api/sync') return json(res, 200, { ...servidor.datos, _meta: { existe: true, sha: String(servidor.sha) } });
    if (ruta === '/api/sync-cartas') return json(res, 200, { expedientes: [carta, cartaNueva, cartaFria], plazoDias: 90, umbrales: {}, eliminados: [], _meta: { existe: true, sha: 'c' } });
    if (ruta === '/api/version-cartas') return json(res, 200, { version: 'c' });
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(ruta === '/proyectos' ? HTML_PROY : HTML);
  });
  await new Promise((r) => server.listen(PUERTO, r));
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } }); // mismo origen: comparten localStorage, como en producción
  const seg = await ctx.newPage();
  const problemas = [];
  seg.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  seg.on('dialog', async (d) => { problemas.push('dialog nativo: ' + d.message()); await d.dismiss(); });
  await seg.goto(`http://localhost:${PUERTO}/seguimiento`, { waitUntil: 'networkidle' });
  const tarjetas = () => seg.evaluate(() => [...document.querySelectorAll('.expediente-card-new')].map((c) => c.dataset.id));
  const estado = (id) => seg.evaluate((i) => expedientes.find((e) => e.id === i), id);
  const abrirAccion = async (id, boton) => {
    await seg.evaluate((i) => { expandidos.add(i); renderizar(); }, id);
    await seg.locator(`.expediente-card-new[data-id="${id}"] button`, { hasText: boton }).click();
  };
  const contadores = () => seg.evaluate(() => [...document.querySelectorAll('.pestana-btn .count')].map((c) => c.textContent));

  ok(JSON.stringify(await contadores()) === '["3","0","0"]', 'T9: arranca con 3 para mover (última nota del 01/10/2026) y 0 archivados');
  ok(await seg.locator('.expediente-card-new button', { hasText: 'Resolver' }).count() === 0, 'ya no hay botón Resolver en ninguna tarjeta');

  // T1 — sin motivo no pasa nada
  await abrirAccion('otra', 'Archivar');
  ok(await seg.locator('#finalOverlay').isVisible(), 'Archivar abre el diálogo del motivo');
  await seg.click('#finalConfirmar');
  ok(await seg.locator('#finalError').isVisible(), 'T1: sin motivo muestra «El motivo es obligatorio»');
  ok((await estado('otra')).estado === 'activo' && !(await estado('otra')).final, 'T1: sin motivo el expediente sigue activo');
  ok(await seg.locator('#finalOverlay').isVisible(), 'T1: el diálogo sigue abierto');
  await seg.fill('#finalMotivo', '   ');
  await seg.click('#finalConfirmar');
  ok((await estado('otra')).estado === 'activo', 'T1: un motivo de solo espacios tampoco vale');

  // T2 — con motivo: sale de la lista y queda en Archivados con su motivo
  await seg.fill('#finalMotivo', 'Se respondió la nota');
  await seg.click('#finalConfirmar');
  let o = await estado('otra');
  ok(o.final === 'archivada' && o.motivoFinal === 'Se respondió la nota' && o.estado === 'archivado' && /^\d{4}-\d{2}-\d{2}$/.test(o.fechaResolucion), 'T2: archivada con motivo y fecha');
  ok(!(await tarjetas()).includes('otra'), 'T2: salió de la lista de Seguimiento');
  ok(JSON.stringify(await contadores()) === '["2","0","1"]', 'T9: los contadores pasan a 2 y 1');

  // T3 — archivar
  await abrirAccion('otra2', 'Archivar');
  await seg.fill('#finalMotivo', 'Sin novedades');
  await seg.click('#finalConfirmar');
  o = await estado('otra2');
  ok(o.final === 'archivada' && o.motivoFinal === 'Sin novedades' && o.estado === 'archivado', 'T3: archivada con motivo');
  await seg.evaluate(() => cambiarPestana('archivados'));
  const textoArch = await seg.locator('.expediente-card-new[data-id="otra2"]').textContent();
  ok(/Archivado el/.test(textoArch) && /Sin novedades/.test(textoArch), 'T3: Archivados muestra «Archivado el…» y el motivo');

  // T4 / T5 — reabrir conserva el historial
  await seg.evaluate(() => expandidos.add('otra'));
  await seg.evaluate(() => renderizar());
  await seg.locator('.expediente-card-new[data-id="otra"] button', { hasText: 'Reabrir' }).click();
  o = await estado('otra');
  ok(o.estado === 'activo' && o.final === undefined && o.motivoFinal === undefined && o.fechaResolucion === undefined, 'T4: reabrir limpia final, motivo y fecha');
  ok(o.intervenciones.length === 3 && o.intervenciones[0].texto === 'Nota previa' && /Motivo: Se respondió/.test(o.intervenciones[1].texto) && o.intervenciones[2].texto === 'Reabierto.',
     'T5: el historial no se borra (nota previa + resolución + reabierto)');
  await seg.evaluate(() => cambiarPestana(null));

  // Una carta de Proyectos vuelve a Proyectos, no a Archivados
  await abrirAccion('carta', 'Archivar');
  await seg.waitForFunction(() => /Vuelve a Proyectos/.test(document.getElementById('finalAyuda').textContent));
  ok(true, 'el diálogo avisa «Vuelve a Proyectos» para una carta');
  await seg.fill('#finalMotivo', 'Adjudicada');
  await seg.click('#finalConfirmar');
  const c = await estado('carta');
  ok(c.estado === 'devuelto' && c.final === 'archivada' && c.motivoFinal === 'Adjudicada', 'la carta archivada queda «devuelto» con su motivo');
  ok(!(await tarjetas()).includes('carta'), 'la carta sale de Activos');
  await seg.evaluate(() => cambiarPestana('archivados'));
  ok(!(await tarjetas()).includes('carta'), 'y no aparece en Archivados');
  ok(JSON.stringify(await contadores()) === '["0","1","1"]', 'T9: ni los activos ni Archivados cuentan la devuelta (1 y 1)');
  await seg.waitForTimeout(400);
  ok(servidor.datos.expedientes.find((e) => e.id === 'carta').estado === 'devuelto', 'la devolución llega al servidor');

  // Proyectos: se ve en la ficha de la carta y se rescata (con un 409 en el medio)
  const pro = await ctx.newPage();
  pro.on('pageerror', (e) => problemas.push('pageerror proyectos: ' + e.message));
  await pro.goto(`http://localhost:${PUERTO}/proyectos`, { waitUntil: 'networkidle' });
  await pro.waitForFunction(() => /Archivado en Seguimiento/.test(document.body.textContent));
  await verTodas(pro);
  ok(true, 'Proyectos marca la carta devuelta en su tarjeta');
  await pro.locator('.exp-card', { hasText: 'SYRES' }).click();
  ok(/Adjudicada/.test(await pro.locator('#secDevuelto').textContent()), 'la ficha muestra el motivo');
  servidor.fuerza409 = true;
  await pro.click('#btnRescatarSeg');
  await pro.waitForFunction(() => /Vuelve a Seguimiento/.test(document.getElementById('toast').textContent));
  ok(await pro.locator('#veil').isHidden(), 'la ficha se cierra al rescatar');
  const r = servidor.datos.expedientes.find((e) => e.id === 'carta');
  const hoy = new Date();
  const hoyISO = iso(hoy);
  ok(r.estado === 'activo' && r.final === undefined && r.motivoFinal === undefined && r.fechaResolucion === undefined, 'rescatar deja la carta activa, sin final ni motivo (tras reintentar el 409)');
  // Los días usados son los de la fixture (hace4 → hoy). Hoy puede ser fin de
  // semana: en sábado hay 3 hábiles, no 4. El rescate tiene que conservar esa cuenta.
  const usadosFixture = habilesEntre(hace4, hoyISO);
  ok(habilesEntre(r.fechaInicio, hoyISO) === usadosFixture, `el rescate retoma los ${usadosFixture} días hábiles usados, no arranca de cero (fechaInicio=${r.fechaInicio})`);
  ok(r.fechaInicio !== hoyISO, 'el plazo no arranca de hoy');
  ok(r.intervenciones.length === 3 && r.intervenciones[0].texto === 'Nota previa' && /Rescatado desde Proyectos/.test(r.intervenciones[2].texto), 'el historial se conserva y suma la nota de rescate');
  ok(servidor.datos.expedientes.length === 3, 'T6: el rescate no duplica ni pierde expedientes');

  // T6 — el otro dispositivo (Seguimiento) recibe el rescate sin duplicar ni perder
  await seg.evaluate(() => cambiarPestana(null));
  await seg.evaluate(() => bajarCambios && bajarCambios()).catch(() => {});
  await seg.reload({ waitUntil: 'networkidle' });
  const lista = await seg.evaluate(() => expedientes.map((e) => e.id + ':' + e.estado));
  ok(lista.filter((x) => x.startsWith('carta:')).length === 1 && lista.includes('carta:activo'), `T6: Seguimiento ve la carta una sola vez y activa (${lista.join(', ')})`);

  // Proyectos → Seguimiento: «Pasar a Seguimiento» desde la ficha de una carta en tratamiento
  await pro.locator('.exp-card', { hasText: 'FRIA' }).click();
  ok(await pro.locator('#btnPasarSeg').count() === 0, 'pasar: una carta sin tratamiento no ofrece «Pasar a Seguimiento»');
  await pro.click('#xCloseView');
  await pro.locator('.exp-card', { hasText: 'SYRES' }).click();
  ok(await pro.locator('#btnPasarSeg').count() === 0, 'pasar: una carta que ya está en Seguimiento no lo ofrece');
  await pro.click('#xCloseView');
  await pro.locator('.exp-card', { hasText: 'NUEVA' }).click();
  await pro.click('#btnPasarSeg');
  const antes = servidor.datos.expedientes.length;
  await pro.click('#pasarConfirmar');
  ok(await pro.locator('#pasarError').isVisible() && servidor.datos.expedientes.length === antes, 'pasar: sin plazo, área y agente no se guarda nada');
  const opcAreas = await pro.locator('#pasarArea option').allTextContents();
  ok(opcAreas.includes('Operación') && (await pro.locator('#pasarResp option').allTextContents()).includes('Leiva'), 'pasar: área y agente salen de las listas de Seguimiento');
  await pro.fill('#pasarPlazo', '45');
  await pro.selectOption('#pasarArea', 'Operación');
  await pro.selectOption('#pasarResp', 'Leiva');
  servidor.fuerza409 = true;
  await pro.click('#pasarConfirmar');
  await pro.waitForFunction(() => /Pasó a Seguimiento/.test(document.getElementById('toast').textContent));
  ok(await pro.locator('#veil').isHidden(), 'pasar: la ficha se cierra');
  const n = servidor.datos.expedientes.find((e) => e.numero === '363-777/2026-0');
  ok(!!n && n.tema === 'NUEVA S.A.' && n.estado === 'activo' && n.diasPlazo === 45 && n.area === 'Operación' && n.responsable === 'Leiva' && n.parque === 'Salta' && n.fechaInicio === hoyISO, 'pasar: crea el expediente con el mismo número, plazo, área, agente y parque (tras reintentar el 409)');
  ok(n.intervenciones.length === 1 && /Pasado desde Proyectos/.test(n.intervenciones[0].texto), 'pasar: deja una nota de origen');
  ok(servidor.datos.expedientes.length === antes + 1 && servidor.datos.expedientes.filter((e) => e.numero === '363-777/2026-0').length === 1, 'pasar: no duplica ni pierde expedientes');
  await pro.locator('.exp-card', { hasText: 'NUEVA' }).click();
  ok(await pro.locator('#btnPasarSeg').count() === 0, 'pasar: ya pasada, el botón desaparece');
  await pro.click('#xCloseView');
  await seg.reload({ waitUntil: 'networkidle' });
  ok((await seg.evaluate(() => expedientes.map((e) => e.numero))).includes('363-777/2026-0'), 'pasar: Seguimiento la ve en su lista');

  ok(problemas.length === 0, 'sin errores de página ni diálogos nativos' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  await browser.close();
  server.close();
}

await recorrido('DESKTOP', { width: 1440, height: 900 }, 8799);
await recorrido('MOBILE', { width: 390, height: 844 }, 8798);
await testFechas();
await testFeriadosYPlazoMaximo();
await testMenoresSeguimiento();
await testImprimir();
await testSyncYEscape();
await testPendienteAlAbrir();
await testCampoNumero();
await testPlazosYTarjetas();
await testMovilTactil();
await testTecladoYFoco();
await testFlujo();
await testResolverArchivar();
await testParquesEnSeguimiento();
await testResoluciones({ width: 1440, height: 900 }, 8797);
await testResoluciones({ width: 390, height: 844 }, 8796);
await testProyectos({ width: 1440, height: 900 }, 8795);
await testProyectos({ width: 390, height: 844 }, 8794);
await testProyectosCargaSolapada();
await testProyectosArranqueYArchivo();
await testProyectosValidacionYOrden();
await testProyectosSalidasYDeshacer();
await testProyectosGrillaTarjetas({ width: 390, height: 844 }, 8801);
await testProyectosGrillaTarjetas({ width: 1440, height: 900 }, 8802);
await testProyectosLayoutYFiltros();
await testProyectosEscalaFicha({ nombre: 'mobile', ancho: 390, alto: 844 });
await testProyectosEscalaFicha({ nombre: 'desktop', ancho: 1280, alto: 800 });
await testEscalaOtrasFichas();
await testParques({ width: 1440, height: 900 }, 8793);
await testParques({ width: 390, height: 844 }, 8792);
/*
 * Formularios iguales en las cuatro apps. Pedido del usuario (2026-10-21):
 * "tienen que ser idénticos… en el color de la letra, en el tamaño, en el
 * background, en el calendario, en todo eso". Se abre el alta de cada app con
 * su + y se compara, por comportamiento, cada tipo de control: etiqueta, campo
 * de texto, fecha, selector y área de texto. Si una app difiere, se nombra.
 */
// Espaciado y ancho iguales en las cuatro apps (2026-10-21). Las filas de
// chips o pestañas quedan a 8px de lo que sigue, y en escritorio el contenido
// se limita al mismo ancho y se centra. Seguimiento es la referencia: todo lo
// demás se mide contra ella, no contra su propio CSS.
async function testEspaciadoYAncho(puerto) {
  console.log('\n=== ESPACIADO Y ANCHO UNIFORMES (chips a 8px, escritorio con el mismo límite) ===');
  const paginas = ['seguimiento', 'proyectos', 'resoluciones', 'parques'];
  const htmls = {};
  for (const p of paginas) htmls[p] = fs.readFileSync(path.join(RAIZ, `public/${p}.html`), 'utf8');
  const datos = {
    '/api/sync': fs.readFileSync(path.join(RAIZ, 'expedientes.json'), 'utf8'),
    '/api/sync-cartas': fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'),
    '/api/sync-resoluciones': fs.readFileSync(path.join(RAIZ, 'resoluciones.json'), 'utf8'),
    '/api/sync-parques': fs.readFileSync(path.join(RAIZ, 'parques.json'), 'utf8'),
    '/api/version-cartas': JSON.stringify({ sha: 'x' }),
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(datos[u.pathname] || '{}');
      return;
    }
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    const cual = paginas.find((p) => u.pathname.startsWith('/' + p)) || 'seguimiento';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmls[cual]);
  });
  await new Promise((r) => server.listen(puerto, r));

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // 1) Móvil: cada fila de chips o pestañas que tiene contenido debajo queda a 8px.
  const contextoMovil = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const movil = await contextoMovil.newPage();
  const espacios = {
    seguimiento: { ref: '.area-btn', sig: '#expedientesList' },
    proyectos: { ref: '.app-tabs', sig: null },
    parques: { ref: '.parque-switch', sig: null },
    // Resoluciones no tiene fila de chips: la búsqueda con «Filtros» es lo que va sobre el listado.
    resoluciones: { ref: '.app-tabs', sig: null },
  };
  for (const p of Object.keys(espacios)) {
    await movil.goto(`http://localhost:${puerto}/${p}.html`, { waitUntil: 'networkidle' });
    await movil.waitForTimeout(200);
    // Parques: el selector vive dentro del panel del tag «Filtros», cerrado por defecto.
    if (p === 'parques') await movil.click('#btnFiltros');
    const medidas = await movil.evaluate((cfg) => {
      const visible = (el) => el && el.offsetParent !== null && el.getBoundingClientRect().height > 0;
      // Las filas de pestañas y chips viven dentro del bloque fijo (.sticky-top):
      // se mide desde el borde de lo que se ve (la píldora), no desde el de la
      // caja, que incluye el relleno de abajo.
      const filas = [...document.querySelectorAll(cfg.ref)].filter(visible);
      return filas.map((f) => {
        let s = cfg.sig ? document.querySelector(cfg.sig) : f.nextElementSibling;
        while (s && !visible(s)) s = s.nextElementSibling;
        // Lo que sigue al bloque fijo, si la fila es lo último que tiene antes.
        if (!s && f.closest('.sticky-top')) {
          s = f.closest('.sticky-top').nextElementSibling;
          while (s && !visible(s)) s = s.nextElementSibling;
        }
        if (!s) return null;
        // Seguimiento: la fila de chips termina en el último chip, no en su contenedor.
        // Las demás: en el último hijo visible de la fila.
        const hijos = cfg.ref === '.area-btn'
          ? [...document.querySelectorAll('.area-btn')]
          : [...f.children].filter(visible);
        const bajaFila = hijos.length
          ? Math.max(...hijos.map((h) => h.getBoundingClientRect().bottom))
          : f.getBoundingClientRect().bottom;
        return Math.round((s.getBoundingClientRect().top - bajaFila) * 10) / 10;
      }).filter((g) => g !== null);
    }, espacios[p]);
    // Todas las filas del bloque fijo van a 8px hasta lo que sigue. Parques
    // mide contra la columna de su panel (10px).
    // Parques: el selector de parque es la primera fila del panel de Filtros;
    // lo que sigue es el grupo de estado, a la distancia de la columna del panel (10px).
    // Seguimiento suma la línea de guía (22px) entre los chips y la lista; en Parques el
    // selector tiene 3px de relleno propio.
    const esperado = { parques: 11, seguimiento: 30 }[p] || 8;
    for (const gap of medidas) {
      ok(Math.abs(gap - esperado) < 0.6, `${p} (390px): la fila de chips queda a ${esperado}px de lo que sigue (${gap}px)`);
    }
    if (medidas.length === 0) ok(false, `${p} (390px): no se encontró la fila de chips para medir`);
  }
  await contextoMovil.close();

  // 2) Escritorio: el contenido se limita a 960px y se centra, igual en las cuatro.
  const contextoEscritorio = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const escritorio = await contextoEscritorio.newPage();
  for (const p of paginas) {
    await escritorio.goto(`http://localhost:${puerto}/${p}.html`, { waitUntil: 'networkidle' });
    await escritorio.waitForTimeout(200);
    const ancho = await escritorio.evaluate(() => {
      const b = document.body.getBoundingClientRect();
      return { ancho: Math.round(b.width), centrado: Math.abs(b.left - (window.innerWidth - b.width) / 2) < 1 };
    });
    ok(ancho.ancho <= 961 && ancho.centrado,
       `${p} (1440px): el contenido ocupa como máximo 960px y va centrado (${ancho.ancho}px)`);
  }
  await contextoEscritorio.close();
  await browser.close();
  server.close();
}

// Notas y etiquetas compartidas (2026-10-21). Las notas de Proyectos (ficha) se
// ven como las de Seguimiento (tarjeta): mismo encabezado, mismo fondo, mismo
// relleno y mismo tamaño. Y la tarjeta de Seguimiento muestra Área responsable
// (el área) y Agente (el responsable) con su rótulo, igual que las fechas de
// abajo. Ni el número ni el título se repiten adentro: ya están en el encabezado.
async function testNotasYEtiquetas(puerto) {
  console.log('\n=== NOTAS COMPARTIDAS Y ETIQUETAS DE LA TARJETA ===');
  const htmls = {
    seguimiento: fs.readFileSync(path.join(RAIZ, 'public/seguimiento.html'), 'utf8'),
    proyectos: fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8'),
  };
  const sha = 'sha-notas-1';
  const notas = [
    { hora: '28/09 21:37', texto: 'Reunion con Leiva el 04/09/2026' },
    { hora: '05/10 08:56', texto: 'Solicita 7.413,93 m² (120.854.547,120)' },
  ];
  const seguimiento = {
    expedientes: [{
      id: 'nota1', numero: '363-9/2026-01', tema: 'Tema con notas', area: 'Operación', responsable: 'Alejandro Leiva',
      estado: 'activo', fechaInicio: '2099-01-05', diasPlazo: 30, intervenciones: notas,
    }],
    areas: ['Operación'], responsables: ['Alejandro Leiva'],
  };
  // Proyectos: a cada carta se le pone la misma nota, así el primer click abre
  // una ficha con notas sin importar si esa carta está archivada o no.
  const cartas = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cartas-intencion.json'), 'utf8'));
  cartas.expedientes.forEach((e) => { e.intervenciones = notas; });
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/api/sync') return json(seguimiento);
    if (u.pathname === '/api/sync-cartas') return json(Object.assign({}, cartas, { _meta: { existe: true, sha } }));
    if (u.pathname === '/api/version-cartas') return json({ version: sha });
    if (u.pathname.startsWith('/api/')) return json({});
    if (servirHeaderJs(req, res)) return;
    if (servirJsPublico(req, res)) return;
    const cual = u.pathname.startsWith('/proyectos') ? 'proyectos' : 'seguimiento';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmls[cual]);
  });
  await new Promise((r) => server.listen(puerto, r));

  const problemas = [];
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const contexto = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // Mismas propiedades para cualquier bloque de notas: si una lee distinto, se nombra.
  // Se pasa a page.evaluate como función: corre dentro de la página, no acá.
  const medirNota = (sel) => {
    const raiz = document.querySelector(sel);
    const item = raiz.querySelector('.nota-item');
    if (!item) return null;
    const cs = getComputedStyle(item);
    const hdr = raiz.querySelector('.notas-header');
    return {
      fondo: cs.backgroundColor,
      radio: cs.borderRadius,
      relleno: cs.padding,
      tamano: cs.fontSize,
      encabezado: hdr ? getComputedStyle(hdr).textTransform : null,
      encabezadoTexto: hdr ? hdr.textContent.trim() : null,
    };
  };

  const seg = await contexto.newPage();
  seg.on('pageerror', (e) => problemas.push('seguimiento: ' + e.message));
  await seg.goto(`http://localhost:${puerto}/seguimiento.html`, { waitUntil: 'networkidle' });
  await seg.locator('.expediente-header-urgencia').first().click();
  await seg.waitForSelector('.expediente-expanded-content.expanded .nota-item');
  const notasSeg = {
    ...(await seg.evaluate(medirNota, '.expediente-expanded-content')),
    // Las etiquetas viven en la misma lista de filas que las fechas.
    meta: await seg.evaluate(() => document.querySelector('.expediente-expanded-dates').textContent.replace(/\s+/g, ' ').trim()),
    // Todo lo expandido, notas incluidas: el título del expediente no debe volver a aparecer.
    expandido: await seg.evaluate(() => document.querySelector('.expediente-expanded-content').textContent),
  };
  ok(notasSeg.encabezado === 'uppercase' && notasSeg.encabezadoTexto === 'Antes (1)',
     `Seguimiento: la última nota va arriba y las anteriores bajo "ANTES (1)" en mayúsculas (${notasSeg.encabezadoTexto}, ${notasSeg.encabezado})`);
  ok(/Área responsable:/.test(notasSeg.meta) && /Agente:/.test(notasSeg.meta) && !/Coordinación/.test(notasSeg.meta),
     `la tarjeta de Seguimiento rotula el área como Área responsable y el responsable como Agente ("${notasSeg.meta}")`);
  // El formulario y el popup de configuración usan el mismo vocabulario que la tarjeta.
  const seguimientoHtml = htmls.seguimiento;
  ok(/for="area">Área responsable</.test(seguimientoHtml) && /for="responsable">Agente</.test(seguimientoHtml),
     'el formulario rotula el área como Área responsable y el responsable como Agente');
  ok(/<h3>📍 Áreas responsables<\/h3>/.test(seguimientoHtml) && /<h3>👤 Agentes<\/h3>/.test(seguimientoHtml),
     'el popup de configuración titula Áreas responsables y Agentes');
  ok(!/Área Responsable|Responsable<\/label>/.test(seguimientoHtml),
     'no quedan rótulos "Área Responsable" ni "Responsable" en el formulario');
  ok(!/Número/.test(notasSeg.meta) && !/Tema con notas/.test(notasSeg.expandido),
     `la tarjeta no repite el número ni el título (ya están en el encabezado) ("${notasSeg.meta}")`);

  const proy = await contexto.newPage();
  proy.on('pageerror', (e) => problemas.push('proyectos: ' + e.message));
  await proy.goto(`http://localhost:${puerto}/proyectos.html`, { waitUntil: 'networkidle' });
  await proy.waitForFunction(() => document.querySelectorAll('.exp-card').length > 0); await verTodas(proy);
  await proy.locator('.exp-card').first().click();
  await proy.waitForSelector('#modal .notas-seccion .nota-item');
  const notasProy = await proy.evaluate(medirNota, '#modal .notas-seccion');
  for (const k of ['fondo', 'radio', 'relleno', 'tamano', 'encabezado']) {
    ok(notasProy[k] === notasSeg[k],
       `las notas de Proyectos igualan a Seguimiento en ${k} (${notasProy[k]} vs ${notasSeg[k]})`);
  }
  ok(notasProy.encabezadoTexto === 'Notas (2)', `Proyectos: el encabezado cuenta las notas ("${notasProy.encabezadoTexto}")`);

  ok(problemas.length === 0, `sin errores de página en las notas y etiquetas (${problemas.join(' | ') || 'ninguno'})`);
  await contexto.close();
  await browser.close();
  server.close();
}

async function testFormulariosUniformes(puerto) {
  console.log('\n=== FORMULARIOS UNIFORMES ENTRE PANTALLAS (390x844, táctil) ===');
  const paginas = ['seguimiento', 'proyectos', 'resoluciones', 'parques'];
  const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/javascript' };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    const f = path.join(RAIZ, 'public', u.pathname === '/' ? 'seguimiento.html' : u.pathname);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    res.end(fs.readFileSync(f));
  });
  await new Promise((r) => server.listen(puerto, r));

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();

  const CONTROLES = {
    etiqueta: '.form-label, .field label',
    texto: '.form-input[type=text], .field input[type=text]',
    fecha: 'input[type=date]',
    selector: '.form-select, .field select',
    area: '.form-textarea, .field textarea',
  };
  const medidas = {};
  for (const p of paginas) {
    await page.goto(`http://localhost:${puerto}/${p}.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.app-fab');
    await page.click('.app-fab');
    await page.waitForTimeout(250);
    medidas[p] = await page.evaluate((controles) => {
      const out = {};
      for (const [nombre, sel] of Object.entries(controles)) {
        const el = document.querySelector(sel);
        if (!el) { out[nombre] = null; continue; }
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        out[nombre] = {
          fuente: cs.fontSize,
          peso: cs.fontWeight,
          color: cs.color,
          fondo: cs.backgroundColor,
          borde: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
          radio: cs.borderRadius,
          relleno: cs.paddingTop + ' ' + cs.paddingRight + ' ' + cs.paddingBottom + ' ' + cs.paddingLeft,
          tipografia: cs.fontFamily,
          alto: Math.round(r.height),
        };
      }
      return out;
    }, CONTROLES);
  }
  await browser.close();
  server.close();

  // Se compara cada control contra la primera app que lo tiene. Una propiedad
  // distinta se nombra con sus dos valores, para que el arreglo sea directo.
  const ref = {};
  for (const control of Object.keys(CONTROLES)) {
    const conEsta = paginas.filter((p) => medidas[p][control]);
    ok(conEsta.length >= 2, `${control}: al menos dos pantallas tienen este control (${conEsta.join(', ') || 'ninguna'})`);
    const base = conEsta[0];
    ref[control] = base;
    for (const p of conEsta.slice(1)) {
      const a = medidas[base][control];
      const b = medidas[p][control];
      const difs = Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => `${k} ${a[k]} vs ${b[k]}`);
      ok(difs.length === 0, `${control}: ${p} igual que ${base}` + (difs.length ? ` — difiere en ${difs.join('; ')}` : ''));
    }
  }
}

await testUniformidad(8791);
await testFormulariosUniformes(8792);
await testEspaciadoYAncho(8793);
await testNotasYEtiquetas(8798);
await testTransiciones();
await testReintentoSyncNoSeDesboca();
await testClaveCompartidaEnElNavegador();

console.log(fallas === 0 ? '\nUI OK en desktop y mobile' : `\n${fallas} fallas`);
process.exit(fallas === 0 ? 0 : 1);
