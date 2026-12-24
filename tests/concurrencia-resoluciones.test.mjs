/*
 * Test de concurrencia entre dispositivos para resoluciones.html (Chromium real).
 *
 * Hasta el 2026-11-28 Resoluciones era "última escritura gana": el POST
 * reescribía resoluciones.json entero sin mirar si otro dispositivo había
 * guardado antes. Ahora usa el mismo protocolo que Seguimiento y Parques
 * (_baseSha + 409 con el contenido actual) y fusiona por registro contra la
 * base que cada dispositivo guarda (resoluciones_crm_base_v1).
 *
 * Reglas que sostienen los escenarios:
 *  - Cambió de un lado → gana ese lado.
 *  - Cambió en los dos y difiere → gana este dispositivo (el que recibe el 409).
 *  - Baja local de un registro → la baja se impone a una edición remota.
 *  - Edición local de un registro que el otro dispositivo dio de baja → la
 *    edición no se pierde: el registro vuelve.
 *  - Sin base y con pendientes → se conservan las dos copias; nada se pierde.
 *
 * Escenarios:
 *  1. Ediciones en registros distintos: las dos sobreviven.
 *  2. Baja en un dispositivo, edición en otro: la baja no resucita y la
 *     edición no se pierde.
 *  3. Altas en los dos dispositivos: las dos llegan, sin ids repetidos.
 *  4. Misma resolución editada en los dos: queda una sola, sin duplicados.
 *  5. Edición local de un registro que el otro dio de baja: el registro vuelve.
 *  6. Dispositivo sin base y con pendientes: se suma, no se pisa.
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
  '/resoluciones.html': ['text/html; charset=utf-8', 'public/resoluciones.html'],
  '/header.js': ['application/javascript; charset=utf-8', 'public/header.js'],
  '/calendario.js': ['application/javascript; charset=utf-8', 'public/calendario.js'],
  '/plazos.js': ['application/javascript; charset=utf-8', 'public/plazos.js'],
  '/modal-foco.js': ['application/javascript; charset=utf-8', 'public/modal-foco.js'],
  '/escena-3d.js': ['application/javascript; charset=utf-8', 'public/escena-3d.js'],
  '/confirmar-cambios.js': ['application/javascript; charset=utf-8', 'public/confirmar-cambios.js'],
  '/design-system.css': ['text/css; charset=utf-8', 'public/design-system.css'],
  '/ui-kit.css': ['text/css; charset=utf-8', 'public/ui-kit.css']
};
const K = {
  res: 'resoluciones_crm_v1',
  pend: 'resoluciones_crm_sync_pendiente_v1'
};

let fallas = 0;
const ok = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? '  OK   ' : '  FALLA') + ': ' + msg);
};
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

const res = (id, contenido, extra = {}) => ({
  id, nro_resolucion: id.replace('r', '').padStart(3, '0'), anio: '2024', fecha: '01/01/2024',
  tema: 'Adenda', nro_expediente: '', autoridad: '', contenido, observaciones: '', ...extra
});
const inicial = () => ({
  resoluciones: [res('r1', 'Texto uno'), res('r2', 'Texto dos'), res('r3', 'Texto tres')]
});

// Mock del Worker para /api/sync-resoluciones con el protocolo real
// (conflictos: true): si el _baseSha no es el sha actual, 409 con el contenido.
function levantarServidor(datosIniciales) {
  const srv = { sha: 's1', n: 1, datos: datosIniciales, posts: 0, conflictos: 0 };
  const http_ = http.createServer((req, res_) => {
    const json = (code, obj) => {
      res_.writeHead(code, { 'Content-Type': 'application/json' });
      res_.end(JSON.stringify(obj));
    };
    if (req.url.startsWith('/api/sync-resoluciones')) {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const datos = JSON.parse(body);
          const base = datos._baseSha;
          delete datos._baseSha;
          if (base && base !== srv.sha) {
            srv.conflictos++;
            return json(409, {
              error: 'conflicto',
              actual: Object.assign({}, srv.datos, { _meta: { existe: true, sha: srv.sha } })
            });
          }
          srv.posts++;
          srv.datos = datos;
          srv.n++;
          srv.sha = 's' + srv.n;
          json(200, { ok: true, sha: srv.sha });
        });
        return;
      }
      return json(200, Object.assign({}, srv.datos, { _meta: { existe: true, sha: srv.sha } }));
    }
    const entrada = ESTATICOS[req.url.split('?')[0]];
    if (entrada) {
      res_.writeHead(200, { 'Content-Type': entrada[0] });
      return res_.end(fs.readFileSync(path.join(RAIZ, entrada[1])));
    }
    res_.writeHead(404);
    res_.end();
  });
  return { http: http_, srv };
}

async function abrir(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(e.message));
  return { ctx, page, errores };
}

// Este dispositivo no puede leer el servidor (GET 503) pero sí subir: su
// próximo POST lleva la base vieja y recibe el 409.
async function cortarLectura(ctx) {
  await ctx.route('**/api/sync-resoluciones', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ status: 503, body: 'sin red' });
    return route.continue();
  });
}

// Aplica un cambio al estado guardado del dispositivo y lo marca pendiente.
async function escribirEstado(page, cuerpo, arg) {
  await page.evaluate(([k, src, a]) => {
    const r = JSON.parse(localStorage.getItem(k.res) || '[]');
    new Function('r', 'arg', src)(r, a);
    localStorage.setItem(k.res, JSON.stringify(r));
    localStorage.setItem(k.pend, '1');
  }, [K, cuerpo, arg]);
}

async function cargar(page, puerto) {
  await page.goto(`http://localhost:${puerto}/resoluciones.html`, { waitUntil: 'networkidle' });
  await esperar(400);
}

const contenido = (srv, id) => (srv.datos.resoluciones.find((r) => r.id === id) || {}).contenido;

// A y B abren la misma base; B pierde la lectura; A guarda primero; B guarda sobre su base vieja.
async function escenario(browser, puerto, titulo, cambioA, cambioB, verificar) {
  console.log('\n=== ' + titulo + ' ===');
  const { http: h, srv } = levantarServidor(inicial());
  await new Promise((r) => h.listen(puerto, r));
  try {
    const A = await abrir(browser);
    const B = await abrir(browser);
    await cargar(A.page, puerto);
    await cargar(B.page, puerto);
    await cortarLectura(B.ctx);

    await escribirEstado(A.page, cambioA[0], cambioA[1]);
    await A.page.reload({ waitUntil: 'networkidle' });
    await esperar(1500);

    await escribirEstado(B.page, cambioB[0], cambioB[1]);
    await B.page.reload({ waitUntil: 'networkidle' });
    await B.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await esperar(2500);

    verificar(srv);
    const errores = A.errores.concat(B.errores);
    ok(errores.length === 0, 'sin errores de página' + (errores.length ? ': ' + errores.join(' | ') : ''));
    await A.ctx.close();
    await B.ctx.close();
  } finally {
    h.close();
  }
}

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

await escenario(browser, 8861, 'Registros distintos: las dos ediciones sobreviven',
  ['r.find(x => x.id === "r1").contenido = "EDITADO POR A";', null],
  ['r.find(x => x.id === "r2").contenido = "EDITADO POR B";', null],
  (srv) => {
    ok(srv.conflictos >= 1, 'el servidor respondió 409 al dispositivo B (' + srv.conflictos + ')');
    ok(contenido(srv, 'r1') === 'EDITADO POR A', 'la edición de A sobrevive al guardado de B (' + contenido(srv, 'r1') + ')');
    ok(contenido(srv, 'r2') === 'EDITADO POR B', 'la edición de B llega al servidor (' + contenido(srv, 'r2') + ')');
    ok(srv.datos.resoluciones.length === 3, 'siguen los 3 registros (' + srv.datos.resoluciones.length + ')');
  });

await escenario(browser, 8862, 'Baja en un dispositivo, edición en otro',
  ['r.splice(r.findIndex(x => x.id === "r3"), 1);', null],
  ['r.find(x => x.id === "r1").contenido = "EDITADO POR B";', null],
  (srv) => {
    ok(!srv.datos.resoluciones.some((x) => x.id === 'r3'), 'la baja de A no se deshace con el guardado de B');
    ok(contenido(srv, 'r1') === 'EDITADO POR B', 'la edición de B llega al servidor (' + contenido(srv, 'r1') + ')');
  });

await escenario(browser, 8863, 'Altas en los dos dispositivos',
  ['r.push(arg);', res('r4', 'ALTA DE A')],
  ['r.push(arg);', res('r5', 'ALTA DE B')],
  (srv) => {
    const textos = srv.datos.resoluciones.map((x) => x.contenido);
    ok(textos.includes('ALTA DE A'), 'la alta de A está en el servidor');
    ok(textos.includes('ALTA DE B'), 'la alta de B está en el servidor');
    const ids = srv.datos.resoluciones.map((x) => x.id);
    ok(new Set(ids).size === ids.length, 'no quedan ids repetidos');
  });

await escenario(browser, 8864, 'La misma resolución editada en los dos: queda una, sin duplicar',
  ['r.find(x => x.id === "r1").contenido = "EDITADO POR A";', null],
  ['r.find(x => x.id === "r1").contenido = "EDITADO POR B";', null],
  (srv) => {
    const cuenta = srv.datos.resoluciones.filter((x) => x.id === 'r1').length;
    ok(cuenta === 1, 'r1 aparece una sola vez (' + cuenta + ')');
    ok(contenido(srv, 'r1') === 'EDITADO POR B', 'gana este dispositivo, que es el que recibió el 409 (' + contenido(srv, 'r1') + ')');
    ok(srv.datos.resoluciones.length === 3, 'siguen los 3 registros (' + srv.datos.resoluciones.length + ')');
  });

await escenario(browser, 8865, 'Edición local de un registro que el otro dio de baja: el registro vuelve',
  ['r.splice(r.findIndex(x => x.id === "r1"), 1);', null],
  ['r.find(x => x.id === "r1").contenido = "EDITADO POR B";', null],
  (srv) => {
    ok(contenido(srv, 'r1') === 'EDITADO POR B', 'la edición de B no se pierde por la baja de A (' + contenido(srv, 'r1') + ')');
  });

// Un dispositivo que tenía la app ANTES de esta versión: cambios pendientes y
// ningún registro de base. No puede saber qué cambió el otro lado, pero no
// debe pisarlo: lo del servidor se conserva y lo local se suma.
console.log('\n=== Dispositivo viejo sin base y con pendientes: se suma, no se pisa ===');
{
  const { http: h, srv } = levantarServidor(inicial());
  await new Promise((r) => h.listen(8866, r));
  try {
    const A = await abrir(browser);
    const B = await abrir(browser);
    await cargar(A.page, 8866);
    await cargar(B.page, 8866);
    await escribirEstado(A.page, 'r.find(x => x.id === "r1").contenido = "EDITADO POR A";', null);
    await A.page.reload({ waitUntil: 'networkidle' });
    await esperar(1500);
    await B.page.evaluate(() => localStorage.removeItem('resoluciones_crm_base_v1')); // como antes del deploy
    await escribirEstado(B.page, 'r.find(x => x.id === "r2").contenido = "EDITADO POR B"; r.push(arg);', res('r9', 'ALTA DE B'));
    await B.page.reload({ waitUntil: 'networkidle' });
    await esperar(2500);
    const textos = srv.datos.resoluciones.map((x) => x.contenido);
    ok(textos.includes('EDITADO POR A'), 'la edición de A sobrevive');
    ok(textos.includes('EDITADO POR B'), 'la edición de B llega');
    ok(textos.includes('ALTA DE B'), 'la alta de B llega');
    ok(textos.includes('Texto tres'), 'el registro que nadie tocó sigue');
    const ids = srv.datos.resoluciones.map((x) => x.id);
    ok(new Set(ids).size === ids.length, 'sin ids repetidos');
    await A.ctx.close();
    await B.ctx.close();
  } finally {
    h.close();
  }
}

await browser.close();
console.log(fallas === 0 ? '\nTodos los tests de concurrencia de Resoluciones pasaron.' : `\n${fallas} falla(s) en concurrencia de Resoluciones.`);
process.exit(fallas === 0 ? 0 : 1);
