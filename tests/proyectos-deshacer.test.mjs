/*
 * Test de Proyectos (Chromium real): deshacer una baja ya sincronizada cuando
 * hay conflicto.
 *
 * El caso: el dispositivo A da de baja un expediente y la baja ya sale a
 * GitHub (la lápida queda en el servidor). Después otro dispositivo B guarda
 * algo, así que el próximo POST de A recibe 409. Al fusionar, la lápida
 * remota volvía a borrar el expediente que A había restaurado con "Deshacer".
 *
 * Ahora al deshacer el expediente queda marcado como editado DESPUÉS de la
 * lápida, que es el criterio de reaparición deliberada de la fusión.
 *
 * Escenarios:
 *  1. Deshacer después de sincronizada la baja, con un 409 de por medio: el
 *     expediente sobrevive y el cambio de B también.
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

const PUERTO = 8872;
const exp = (id, nombre) => ({
  id, nro_expediente: '363-' + id.slice(1) + '/2025-01', nombre_empresa: nombre,
  parque_industrial: 'Güemes', estado: 'Sin_tratamiento',
  fecha_ingreso: '2026-01-05', fecha_ultimo_movimiento: '2026-01-05',
  intervenciones: [], actualizado_en: '2026-01-05T10:00:00.000Z'
});

// Mock del Worker para /api/sync-cartas: concurrencia optimista real (409).
function levantarServidor() {
  const srv = {
    sha: 's1', n: 1,
    datos: { expedientes: [exp('c1', 'EMPRESA UNO'), exp('c2', 'EMPRESA DOS')], eliminados: [], plazoDias: 90 },
    conflictos: 0
  };
  const servidor = http.createServer((req, res) => {
    const json = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.url.startsWith('/api/version-cartas')) {
      return json(200, { version: srv.sha });
    }
    if (req.url.startsWith('/api/sync-cartas')) {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const datos = JSON.parse(body);
          const base = datos._baseSha;
          delete datos._baseSha;
          if (base && base !== srv.sha) {
            srv.conflictos++;
            return json(409, { error: 'conflicto', actual: Object.assign({}, srv.datos, { _meta: { existe: true, sha: srv.sha } }) });
          }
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

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const { servidor, srv } = levantarServidor();
await new Promise((r) => servidor.listen(PUERTO, r));

try {
  console.log('\n=== Baja sincronizada, otro dispositivo guarda, Deshacer en A ===');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(e.message));
  await page.goto(`http://localhost:${PUERTO}/proyectos.html`, { waitUntil: 'networkidle' });
  await esperar(600);

  // A da de baja c1 y espera a que la baja salga al servidor.
  await page.click('[data-sit=""]'); // la lista abre en «En tratamiento»; c1 está sin tratamiento
  await page.click('[data-open="c1"]');
  await page.click('#btnDeleteView');
  await esperar(2800);
  ok(srv.datos.eliminados.some((t) => t.id === 'c1'), 'la baja de c1 ya salió: el servidor tiene la lápida');
  ok(!srv.datos.expedientes.some((e) => e.id === 'c1'), 'c1 ya no está en el servidor');

  // B guarda algo mientras tanto (el servidor cambia de versión).
  srv.n++; srv.sha = 's' + srv.n;
  srv.datos = Object.assign({}, srv.datos, {
    expedientes: srv.datos.expedientes.map((e) => e.id === 'c2' ? Object.assign({}, e, { nombre_empresa: 'EDITADO POR B', actualizado_en: new Date().toISOString() }) : e)
  });

  // A deshace: su POST lleva la base vieja y recibe 409.
  const conflictosAntes = srv.conflictos;
  await page.click('#toastAccion');
  await esperar(3000);
  ok(srv.conflictos > conflictosAntes, 'el POST de A recibió 409 (' + (srv.conflictos - conflictosAntes) + ')');
  ok(srv.datos.expedientes.some((e) => e.id === 'c1'), 'el expediente restaurado por Deshacer sobrevive a la lápida remota');
  ok(srv.datos.expedientes.some((e) => e.nombre_empresa === 'EDITADO POR B'), 'el cambio de B no se pierde en la fusión');
  ok(errores.length === 0, 'sin errores de página' + (errores.length ? ': ' + errores.join(' | ') : ''));
  await ctx.close();
} finally {
  servidor.close();
  await browser.close();
}

console.log(fallas === 0 ? '\nTodos los tests de Deshacer en Proyectos pasaron.' : `\n${fallas} falla(s) en Deshacer de Proyectos.`);
process.exit(fallas === 0 ? 0 : 1);
