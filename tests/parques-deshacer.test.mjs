/*
 * Test de Parques (Chromium real): dar de baja una empresa o un lote se puede
 * deshacer.
 *
 * Hasta el 2026-11-28 la baja se subía a GitHub a los 100 ms y no había
 * forma de volver atrás: la lápida del servidor no se deshace sola. Ahora la
 * baja queda en pantalla con un toast "Deshacer" y la subida espera a que el
 * toast venza.
 *
 * Escenarios:
 *  1. Durante la ventana no sale nada a GitHub.
 *  2. Deshacer restaura la empresa, sus lotes y sus ocupaciones; no queda lápida.
 *  3. Vencida la ventana, la baja sale completa (lápida + referencias limpias).
 *  4. Una segunda baja reemplaza el toast: la primera queda confirmada y la
 *     ventana sigue reteniendo hasta que venza la segunda.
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
  '/header.js': ['application/javascript; charset=utf-8', 'public/header.js'],
  '/calendario.js': ['application/javascript; charset=utf-8', 'public/calendario.js'],
  '/plazos.js': ['application/javascript; charset=utf-8', 'public/plazos.js'],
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

const datosIniciales = () => ({
  parques: [{ id: 'guemes', nombre: 'Güemes' }],
  empresas: [
    { id_empresa: 'E001', nombre: 'ACME SA', id_parque: 'guemes', situacion: 'Activa' },
    { id_empresa: 'E002', nombre: 'INQUILINO SRL', id_parque: 'guemes', situacion: 'Activa' },
    { id_empresa: 'E003', nombre: 'DUEÑO SA', id_parque: 'guemes', situacion: 'Activa' }
  ],
  lotes: [
    { id_lote: 'L001', id_empresa: 'E001', id_parque: 'guemes', manzana: '1', parcela: '1', matricula: '100', superficie_m2: 1000, estado: 'Activa', disponible: 0 },
    { id_lote: 'L002', id_empresa: 'E003', id_parque: 'guemes', manzana: '1', parcela: '2', matricula: '101', superficie_m2: 900, estado: 'Alquilada', disponible: 0 }
  ],
  ocupaciones: [
    { id_lote: 'L002', id_empresa_titular: 'E003', id_empresa_ocupante: 'E001', vigente: true, fecha_desde: '2024-01-01', fecha_hasta: null }
  ],
  reservas: [],
  eliminados: { empresas: [], lotes: [] }
});

// Mock del Worker para /api/sync-parques: cuenta los POST y guarda lo último subido.
function levantarServidor() {
  const srv = { sha: 's1', n: 1, datos: datosIniciales(), posts: [] };
  const servidor = http.createServer((req, res) => {
    const json = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.url.startsWith('/api/sync-parques')) {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const datos = JSON.parse(body);
          delete datos._baseSha;
          srv.posts.push(datos);
          srv.n++;
          srv.sha = 's' + srv.n;
          srv.datos = datos;
          json(200, { ok: true, sha: srv.sha });
        });
        return;
      }
      return json(200, Object.assign({}, srv.datos, { _meta: { existe: true, sha: srv.sha } }));
    }
    const entrada = ESTATICOS[req.url.split('?')[0]];
    if (entrada) {
      res.writeHead(200, { 'Content-Type': entrada[0] });
      return res.end(fs.readFileSync(path.join(RAIZ, entrada[1])));
    }
    res.writeHead(404);
    res.end();
  });
  return { servidor, srv };
}

const PUERTO = 8871;

async function abrirPagina(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(e.message));
  await page.goto(`http://localhost:${PUERTO}/parques.html`, { waitUntil: 'networkidle' });
  await esperar(500);
  return { ctx, page, errores };
}

// Abre la ficha de una empresa desde el listado y la da de baja con Eliminar.
async function eliminarEmpresa(page, id) {
  await page.evaluate(() => { location.hash = '#empresas'; });
  await page.click(`[data-open-empresa="${id}"]`);
  await page.click('#btnDeleteViewEmp');
  await esperar(200);
}

async function estadoLocal(page) {
  return page.evaluate(() => {
    const raw = localStorage.getItem('parques_crm_v1') || localStorage.getItem('parques_crm');
    return raw ? JSON.parse(raw) : null;
  });
}

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const { servidor, srv } = levantarServidor();
await new Promise((r) => servidor.listen(PUERTO, r));

try {
  console.log('\n=== Baja de empresa: nada sale durante la ventana, Deshacer la restaura ===');
  {
    const P = await abrirPagina(browser);
    const postsAntes = srv.posts.length;
    await eliminarEmpresa(P.page, 'E001');
    const toastVisible = await P.page.locator('.hg-toast').isVisible();
    ok(toastVisible && /eliminada/.test(await P.page.locator('.hg-toast-mensaje').textContent()),
      'eliminar muestra el toast con el mensaje de baja');
    ok(await P.page.locator('.hg-toast-accion').isVisible(), 'el toast ofrece Deshacer');
    await esperar(1500);
    ok(srv.posts.length === postsAntes, 'durante la ventana de Deshacer no sale nada a GitHub (' + (srv.posts.length - postsAntes) + ' POST)');
    await P.page.click('.hg-toast-accion');
    await esperar(1500);
    const local = await estadoLocal(P.page);
    ok(local && local.empresas.some((e) => e.id_empresa === 'E001'), 'Deshacer vuelve a poner la empresa en pantalla y en el almacenamiento');
    ok(local && local.lotes.find((l) => l.id_lote === 'L001').id_empresa === 'E001', 'Deshacer devuelve el titular del lote L001');
    ok(local && local.ocupaciones.some((o) => o.id_lote === 'L002' && o.id_empresa_ocupante === 'E001'), 'Deshacer devuelve la ocupación de E001');
    ok(local && !local.eliminados.empresas.includes('E001'), 'Deshacer no deja lápida de E001');
    ok(!(await P.page.locator('.hg-toast').isVisible()), 'el toast se cierra al deshacer');
    await esperar(6500); // la ventana venció: lo que quedó es lo que se sube
    const subidos = srv.posts.slice(postsAntes);
    ok(subidos.length >= 1 && subidos.every((d) => !d.eliminados.empresas.includes('E001')),
      'después de Deshacer, lo que se sube no lleva lápida de E001 (' + subidos.length + ' POST)');
    ok(P.errores.length === 0, 'sin errores de página' + (P.errores.length ? ': ' + P.errores.join(' | ') : ''));
    await P.ctx.close();
  }

  // Reinicio del servidor para el siguiente escenario.
  srv.datos = datosIniciales(); srv.posts = []; srv.n = 1; srv.sha = 's1';

  console.log('\n=== Baja vencida: sale completa, con lápida y referencias limpias ===');
  {
    const P = await abrirPagina(browser);
    await P.page.evaluate(() => localStorage.clear());
    await P.page.reload({ waitUntil: 'networkidle' });
    await esperar(400);
    await eliminarEmpresa(P.page, 'E001');
    await esperar(6800);
    const subido = srv.posts[srv.posts.length - 1];
    ok(subido && subido.eliminados.empresas.includes('E001'), 'al vencer el toast sale la lápida de E001');
    ok(subido && !subido.empresas.some((e) => e.id_empresa === 'E001'), 'E001 ya no está en la empresas subidas');
    ok(subido && subido.lotes.find((l) => l.id_lote === 'L001').id_empresa === null, 'el lote L001 queda libre, sin titular colgado');
    ok(subido && !subido.ocupaciones.some((o) => o.id_empresa_ocupante === 'E001'), 'la ocupación de E001 se borra del servidor');
    await P.ctx.close();
  }

  srv.datos = datosIniciales(); srv.posts = []; srv.n = 1; srv.sha = 's1';

  console.log('\n=== Dos bajas seguidas: la segunda reemplaza el toast; la ventana sigue reteniendo ===');
  {
    const P = await abrirPagina(browser);
    await P.page.evaluate(() => localStorage.clear());
    await P.page.reload({ waitUntil: 'networkidle' });
    await esperar(400);
    await eliminarEmpresa(P.page, 'E001');
    await esperar(3000);
    await eliminarEmpresa(P.page, 'E003');
    await esperar(3500); // la primera ventana ya habría vencido: la segunda sigue viva
    ok(srv.posts.length === 0, 'mientras dure la segunda ventana no sale nada (' + srv.posts.length + ' POST)');
    await esperar(3000);
    const subido = srv.posts[srv.posts.length - 1];
    ok(subido && subido.eliminados.empresas.includes('E001') && subido.eliminados.empresas.includes('E003'),
      'al vencer la segunda ventana salen las dos bajas');
    await P.ctx.close();
  }
} finally {
  servidor.close();
  await browser.close();
}

console.log(fallas === 0 ? '\nTodos los tests de bajas con Deshacer en Parques pasaron.' : `\n${fallas} falla(s) en bajas con Deshacer.`);
process.exit(fallas === 0 ? 0 : 1);
