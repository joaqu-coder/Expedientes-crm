/*
 * Foco de los modales de Parques y Resoluciones (Chromium real).
 *
 * Antes de public/modal-foco.js, al abrir una ficha el foco quedaba detrás del
 * modal, Tab salía hacia la página de atrás y, al cerrar, el foco se perdía.
 * Seguimiento ya lo tenía; ahora las tres apps usan el mismo criterio.
 *
 * Por cada app:
 *  1. Al abrir, el foco entra al diálogo.
 *  2. Tab no sale del diálogo (se recorren muchas veces y siempre queda dentro).
 *  3. Escape cierra y el foco vuelve a la tarjeta que abrió la ficha.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const ESTATICOS = {
  '/parques.html': ['text/html; charset=utf-8', 'public/parques.html'],
  '/resoluciones.html': ['text/html; charset=utf-8', 'public/resoluciones.html'],
  '/header.js': ['application/javascript; charset=utf-8', 'public/header.js'],
  '/calendario.js': ['application/javascript; charset=utf-8', 'public/calendario.js'],
  '/plazos.js': ['application/javascript; charset=utf-8', 'public/plazos.js'],
  '/modal-foco.js': ['application/javascript; charset=utf-8', 'public/modal-foco.js'],
  '/modal-foco.js': ['application/javascript; charset=utf-8', 'public/modal-foco.js'],
  '/confirmar-cambios.js': ['application/javascript; charset=utf-8', 'public/confirmar-cambios.js'],
  '/design-system.css': ['text/css; charset=utf-8', 'public/design-system.css'],
  '/ui-kit.css': ['text/css; charset=utf-8', 'public/ui-kit.css']
};

let fallas = 0;
const ok = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? '  OK   ' : '  FALLA') + ': ' + msg);
};
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

const datosParques = () => ({
  parques: [{ id: 'guemes', nombre: 'Güemes' }],
  empresas: [
    { id_empresa: 'E001', nombre: 'ACME SA', id_parque: 'guemes', situacion: 'Activa' },
    { id_empresa: 'E002', nombre: 'BETA SRL', id_parque: 'guemes', situacion: 'Activa' }
  ],
  lotes: [{ id_lote: 'L001', id_empresa: 'E001', id_parque: 'guemes', manzana: '1', parcela: '1', matricula: '100', superficie_m2: 1000, estado: 'Activa', disponible: 0 }],
  ocupaciones: [], reservas: [], eliminados: { empresas: [], lotes: [] }
});
const datosResoluciones = () => ({
  resoluciones: [1, 2, 3].map((n) => ({
    id: 'r' + n, nro_resolucion: '00' + n, anio: '2024', fecha: '01/01/2024', tema: 'Adenda',
    nro_expediente: '', autoridad: '', contenido: 'Texto ' + n, observaciones: ''
  }))
});

function levantarServidor() {
  const servidor = http.createServer((req, res) => {
    const json = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith('/api/sync-parques')) {
      if (req.method === 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true,"sha":"s2"}'); }
      return json(Object.assign(datosParques(), { _meta: { existe: true, sha: 's1' } }));
    }
    if (req.url.startsWith('/api/sync-resoluciones')) {
      if (req.method === 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true,"sha":"s2"}'); }
      return json(Object.assign(datosResoluciones(), { _meta: { existe: true, sha: 's1' } }));
    }
    const entrada = ESTATICOS[req.url.split('?')[0]];
    if (entrada) {
      res.writeHead(200, { 'Content-Type': entrada[0] });
      return res.end(fs.readFileSync(path.join(RAIZ, entrada[1])));
    }
    res.writeHead(404);
    res.end();
  });
  return servidor;
}

// Comprueba el criterio para una app: abrir, Tab repetido y Escape.
async function probar(browser, nombre, url, selectorTarjeta) {
  console.log('\n=== ' + nombre + ' ===');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(e.message));
  await page.goto(url, { waitUntil: 'networkidle' });
  await esperar(500);

  await page.click(selectorTarjeta);
  await esperar(200);
  const dentro = () => page.evaluate(() => {
    const m = document.getElementById('modal');
    return !!(m && document.activeElement && m.contains(document.activeElement));
  });
  ok(await dentro(), 'al abrir la ficha, el foco entra al diálogo');

  let fuga = 0;
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    if (!(await dentro())) fuga++;
  }
  ok(fuga === 0, 'Tab no sale del diálogo (salidas: ' + fuga + ' de 25)');

  // Shift+Tab también debe quedarse adentro.
  let fugaShift = 0;
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('Shift+Tab');
    if (!(await dentro())) fugaShift++;
  }
  ok(fugaShift === 0, 'Shift+Tab tampoco sale del diálogo (salidas: ' + fugaShift + ' de 10)');

  await page.keyboard.press('Escape');
  await esperar(200);
  const cerrado = await page.evaluate(() => document.getElementById('veil').hidden);
  ok(cerrado, 'Escape cierra la ficha');
  const vuelve = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    return !!el && document.activeElement === el;
  }, selectorTarjeta);
  ok(vuelve, 'al cerrar, el foco vuelve a la tarjeta que abrió la ficha');
  ok(errores.length === 0, 'sin errores de página' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
}

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const servidor = levantarServidor();
await new Promise((r) => servidor.listen(8873, r));
try {
  await probar(browser, 'Parques (ficha de empresa)', 'http://localhost:8873/parques.html#empresas',
    '[data-open-empresa="E001"]');
  await probar(browser, 'Resoluciones (ficha de resolución)', 'http://localhost:8873/resoluciones.html',
    '[data-open="r1"]');
} finally {
  servidor.close();
  await browser.close();
}
console.log(fallas === 0 ? '\nTodos los tests de foco de modales pasaron.' : `\n${fallas} falla(s) en foco de modales.`);
process.exit(fallas === 0 ? 0 : 1);
