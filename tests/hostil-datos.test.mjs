/*
 * Ataque hostil con datos malformados (Chromium real).
 *
 * Los datos son compartidos: un registro roto guardado en el servidor llega a
 * todos los dispositivos. Este test mete en las listas principales de cada app
 * valores que no son registros válidos (null, números, texto, objetos vacíos) y
 * comprueba que la pantalla siga viva: que el encabezado se vea y que no
 * queden errores de JavaScript que dejen la pantalla en blanco.
 *
 * Si una app se cae con un dato roto, es una falla: un solo registro malo no
 * debería tirar la app entera para todos.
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
  try { ({ chromium } = await import('playwright')); }
  catch { console.log('SKIP: Playwright no está disponible.'); process.exit(0); }
}

const BASURA = [null, 42, 'texto suelto', {}, { id: null }];
const APPS = [
  { pagina: '/seguimiento.html', archivo: 'expedientes.json', ruta: '/api/sync', listas: ['expedientes'] },
  { pagina: '/proyectos.html', archivo: 'cartas-intencion.json', ruta: '/api/sync-cartas', listas: ['expedientes'] },
  { pagina: '/resoluciones.html', archivo: 'resoluciones.json', ruta: '/api/sync-resoluciones', listas: ['resoluciones'] },
  { pagina: '/parques.html', archivo: 'parques.json', ruta: '/api/sync-parques', listas: ['lotes', 'empresas'] }
];
const ESTATICOS = {
  '/header.js': ['application/javascript; charset=utf-8', 'public/header.js'],
  '/confirmar-cambios.js': ['application/javascript; charset=utf-8', 'public/confirmar-cambios.js'],
  '/calendario.js': ['application/javascript; charset=utf-8', 'public/calendario.js'],
  '/plazos.js': ['application/javascript; charset=utf-8', 'public/plazos.js'],
  '/modal-foco.js': ['application/javascript; charset=utf-8', 'public/modal-foco.js'],
  '/design-system.css': ['text/css; charset=utf-8', 'public/design-system.css'],
  '/ui-kit.css': ['text/css; charset=utf-8', 'public/ui-kit.css']
};

function servidor(app) {
  return http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === app.pagina) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(RAIZ, 'public', app.pagina.slice(1)))); }
    if (url === app.ruta) {
      if (req.method === 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true,"sha":"s2"}'); }
      const datos = JSON.parse(fs.readFileSync(path.join(RAIZ, app.archivo), 'utf8'));
      // Se mezcla basura al principio de cada lista principal (sin borrar los registros reales).
      for (const lista of app.listas) if (Array.isArray(datos[lista])) datos[lista] = BASURA.concat(datos[lista]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(Object.assign(datos, { _meta: { existe: true, sha: 's1' } })));
    }
    const e = ESTATICOS[url];
    if (e) { res.writeHead(200, { 'Content-Type': e[0] }); return res.end(fs.readFileSync(path.join(RAIZ, e[1]))); }
    res.writeHead(404); res.end();
  });
}

let fallas = 0;
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const PUERTO = 8882;
try {
  for (const app of APPS) {
    const srv = servidor(app);
    await new Promise((r) => srv.listen(PUERTO, r));
    try {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage();
      const errores = [];
      page.on('pageerror', (e) => errores.push(e.message));
      await page.goto(`http://localhost:${PUERTO}${app.pagina}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(800);
      const encabezado = await page.evaluate(() => !!document.querySelector('.app-header, header, .hg-header, #hgHeader, [data-hg]') || document.body.innerText.trim().length > 0);
      const texto = await page.evaluate(() => document.body.innerText.trim().length);
      const viva = encabezado && texto > 20;
      if (errores.length === 0 && viva) {
        console.log(`  OK   : ${app.pagina}: con datos basura en ${app.listas.join('/')} la pantalla sigue viva`);
      } else {
        fallas++;
        console.log(`  FALLA: ${app.pagina}: con datos basura la pantalla ${viva ? '' : 'queda vacía, '}${errores.length ? 'errores: ' + errores.slice(0, 2).join(' | ') : ''}`);
      }
      await ctx.close();
    } finally {
      srv.close();
    }
  }
} finally {
  await browser.close();
}
console.log(fallas === 0 ? '\nTodas las apps sobreviven a datos basura compartidos.' : `\n${fallas} app(s) se caen con datos basura compartidos.`);
process.exit(fallas === 0 ? 0 : 1);
