/*
 * Sondeo de versión de Proyectos con ETag (Chromium real, reloj controlado).
 *
 * El sondeo cada 25 s reenvía el ETag de su última respuesta como
 * If-None-Match. Un 304 significa "el listado no cambió": no se baja nada.
 * Un 200 con versión nueva sí dispara la descarga.
 *
 * Escenarios:
 *  1. Primer sondeo: sin If-None-Match; el servidor responde 200 con ETag.
 *  2. Segundo sondeo sin cambios: va con If-None-Match, responde 304 y no
 *     descarga /api/sync-cartas.
 *  3. Tercer sondeo con un cambio en el servidor: 200 con ETag nuevo y la
 *     descarga sí ocurre.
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
  '/proyectos.html': ['text/html; charset=utf-8', 'public/proyectos.html'],
  '/header.js': ['application/javascript; charset=utf-8', 'public/header.js'],
  '/confirmar-cambios.js': ['application/javascript; charset=utf-8', 'public/confirmar-cambios.js'],
  '/calendario.js': ['application/javascript; charset=utf-8', 'public/calendario.js'],
  '/plazos.js': ['application/javascript; charset=utf-8', 'public/plazos.js'],
  '/design-system.css': ['text/css; charset=utf-8', 'public/design-system.css'],
  '/ui-kit.css': ['text/css; charset=utf-8', 'public/ui-kit.css']
};

let fallas = 0;
const ok = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? '  OK   ' : '  FALLA') + ': ' + msg);
};
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = {
  version: 1,
  registro: [],    // cabeceras If-None-Match de cada sondeo
  descargas: 0     // GET /api/sync-cartas
};
const exp = (id) => ({
  id, nro_expediente: '363-' + id.slice(1) + '/2025-01', nombre_empresa: 'EMPRESA ' + id,
  parque_industrial: 'Güemes', estado: 'Sin_tratamiento',
  fecha_ingreso: '2026-01-05', fecha_ultimo_movimiento: '2026-01-05',
  intervenciones: [], actualizado_en: '2026-01-05T10:00:00.000Z'
});
const datos = () => ({ expedientes: [exp('c1')], eliminados: [], plazoDias: 90, _meta: { existe: true, sha: 'blob-' + srv.version } });

const servidor = http.createServer((req, res) => {
  const json = (code, obj, headers = {}) => {
    res.writeHead(code, Object.assign({ 'Content-Type': 'application/json' }, headers));
    res.end(obj === null ? '' : JSON.stringify(obj));
  };
  if (req.url.startsWith('/api/version-cartas')) {
    const inm = req.headers['if-none-match'] || null;
    srv.registro.push(inm);
    const etag = '"v' + srv.version + '"';
    if (inm === etag) return json(304, null, { ETag: etag });
    return json(200, { version: 'blob-' + srv.version }, { ETag: etag });
  }
  if (req.url.startsWith('/api/sync-cartas')) {
    if (req.method === 'GET') srv.descargas++;
    return json(200, datos(), { ETag: '"v' + srv.version + '"' });
  }
  const entrada = ESTATICOS[req.url.split('?')[0]];
  if (entrada) {
    res.writeHead(200, { 'Content-Type': entrada[0] });
    return res.end(fs.readFileSync(path.join(RAIZ, entrada[1])));
  }
  res.writeHead(404);
  res.end();
});

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
await new Promise((r) => servidor.listen(8874, r));
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(e.message));
  // Reloj controlado: el sondeo corre con fastForward, sin esperar 25 s reales.
  await page.clock.install();
  await page.goto('http://localhost:8874/proyectos.html', { waitUntil: 'networkidle' });
  await esperar(300);
  const descargasInicio = srv.descargas;

  console.log('\n=== Sondeo con ETag ===');
  await page.clock.fastForward(26000);
  await esperar(400);
  ok(srv.registro.length === 1 && srv.registro[0] === null, 'primer sondeo: sin If-None-Match');
  ok(srv.descargas === descargasInicio, 'primer sondeo: sin cambios de versión, no descarga');

  await page.clock.fastForward(26000);
  await esperar(400);
  ok(srv.registro[1] === '"v1"', 'segundo sondeo: manda el ETag de la última respuesta (' + srv.registro[1] + ')');
  ok(srv.descargas === descargasInicio, 'segundo sondeo: 304, no se descarga nada');

  console.log('\n=== Cambio en el servidor ===');
  srv.version = 2;
  await page.clock.fastForward(26000);
  await esperar(600);
  ok(srv.registro[2] === '"v1"', 'tercer sondeo: sigue mandando el ETag viejo');
  ok(srv.descargas === descargasInicio + 1, 'el 200 con versión nueva sí baja el archivo (' + (srv.descargas - descargasInicio) + ')');
  ok(errores.length === 0, 'sin errores de página' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
} finally {
  servidor.close();
  await browser.close();
}
console.log(fallas === 0 ? '\nTodos los tests del sondeo con ETag pasaron.' : `\n${fallas} falla(s) en el sondeo con ETag.`);
process.exit(fallas === 0 ? 0 : 1);
