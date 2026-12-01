/*
 * Cabecera fija en las cuatro apps (2026-12-01).
 *
 * Al desplazar la lista, el título (⋮ incluido), la barra de búsqueda y las
 * pestañas quedan arriba, como la barra de WhatsApp. Se mide en un celular
 * (390 px) con datos reales del repo, para que haya contenido que desplazar.
 *
 *   CF-1  la página tiene con qué desplazarse (si no, la prueba no dice nada)
 *   CF-2  después de desplazar, el título y el ⋮ siguen arriba
 *   CF-3  la barra de búsqueda sigue visible
 *   CF-4  las pestañas siguen visibles
 *   CF-5  el bloque fijo ocupa como mucho 260 px (no tapa la pantalla)
 *
 * Se corre con: node tests/cabecera-fija.test.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = path.join(RAIZ, 'public');

let chromium;
try {
  ({ chromium } = await import('/opt/node22/lib/node_modules/playwright/index.mjs'));
} catch {
  try { ({ chromium } = await import('playwright')); }
  catch { console.log('SKIP: Playwright no está disponible en este entorno.'); process.exit(0); }
}

const leer = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8');
const APIS = {
  '/api/sync': leer('expedientes.json'),
  '/api/sync-cartas': leer('cartas-intencion.json'),
  '/api/sync-resoluciones': leer('resoluciones.json'),
  '/api/sync-parques': leer('parques.json'),
  '/api/version-cartas': JSON.stringify({ sha: 'x' }),
};
const TIPOS = { '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };

function servidor() {
  return http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url.startsWith('/api/')) {
      if (req.method === 'POST') { req.resume(); return req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); }); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(APIS[url] || '{}');
    }
    const archivo = path.join(PUB, url === '/' ? 'seguimiento.html' : url);
    if (!archivo.startsWith(PUB) || !fs.existsSync(archivo) || fs.statSync(archivo).isDirectory()) {
      res.writeHead(404); return res.end();
    }
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(archivo)] || 'application/octet-stream' });
    res.end(fs.readFileSync(archivo));
  });
}

const APPS = [
  { nombre: 'Seguimiento', pagina: '/seguimiento.html', buscador: '.search-bar input', tabs: '.app-tabs' },
  { nombre: 'Proyectos', pagina: '/proyectos.html', buscador: '#search', tabs: '.app-tabs' },
  { nombre: 'Resoluciones', pagina: '/resoluciones.html', buscador: '#search', tabs: '.app-tabs' },
  { nombre: 'Parques', pagina: '/parques.html', buscador: '#searchEmpresas', tabs: '.app-tabs' },
];

let fallas = 0;
const ok = (cond, msg) => { if (!cond) fallas++; console.log((cond ? '  OK   ' : '  FALLA') + ': ' + msg); };

async function run() {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const server = servidor();
  await new Promise((r) => server.listen(8801, r));
  try {
    for (const app of APPS) {
      console.log(app.nombre + ' (390 px)');
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p = await ctx.newPage();
      p.setDefaultTimeout(3000);
      const errores = [];
      p.on('pageerror', (e) => errores.push(e.message));
      await p.goto('http://localhost:8801' + app.pagina, { waitUntil: 'networkidle' });
      await p.waitForTimeout(400);
      const desplazable = await p.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      ok(desplazable > 400, `CF-1: hay contenido para desplazar (${Math.round(desplazable)} px)`);
      await p.evaluate(() => window.scrollTo(0, 600));
      await p.waitForTimeout(200);
      const medidas = await p.evaluate((sel) => {
        const titulo = document.querySelector('.app-header__titulo');
        const menu = document.querySelector('.app-header__menu');
        const buscador = document.querySelector(sel.buscador);
        const tabs = document.querySelector(sel.tabs);
        const caja = (el) => (el ? el.getBoundingClientRect() : null);
        const t = caja(titulo), m = caja(menu), b = caja(buscador), tb = caja(tabs);
        const bloque = caja(document.querySelector('.app-header')) && caja(tabs)
          ? Math.max(caja(tabs).bottom, caja(buscador).bottom) : null;
        return {
          scrollY: window.scrollY,
          alto: window.innerHeight,
          titulo: t && { top: t.top, bottom: t.bottom },
          menu: m && { top: m.top, bottom: m.bottom },
          buscador: b && { top: b.top, bottom: b.bottom },
          tabs: tb && { top: tb.top, bottom: tb.bottom },
          bloqueBottom: bloque,
        };
      }, { buscador: app.buscador, tabs: app.tabs });
      const dentro = (r) => r && r.bottom > 0 && r.top < medidas.alto;
      ok(medidas.scrollY >= 300, `CF-1: la página se desplazó (${Math.round(medidas.scrollY)} px)`);
      ok(medidas.titulo && medidas.titulo.top >= -1 && medidas.titulo.bottom > 0 && medidas.titulo.top < 60,
        `CF-2: el título sigue arriba (top ${medidas.titulo && Math.round(medidas.titulo.top)} px)`);
      ok(medidas.menu && medidas.menu.top >= -1 && medidas.menu.top < 60, 'CF-2: el ⋮ sigue arriba');
      ok(dentro(medidas.buscador), `CF-3: la barra de búsqueda sigue visible (top ${medidas.buscador && Math.round(medidas.buscador.top)} px)`);
      ok(dentro(medidas.tabs), `CF-4: las pestañas siguen visibles (top ${medidas.tabs && Math.round(medidas.tabs.top)} px)`);
      ok(medidas.bloqueBottom !== null && medidas.bloqueBottom <= 260, `CF-5: el bloque fijo llega hasta ${medidas.bloqueBottom && Math.round(medidas.bloqueBottom)} px (máximo 260)`);
      ok(errores.length === 0, 'sin errores de página' + (errores.length ? ': ' + errores.join(' | ') : ''));
      await ctx.close();
    }
  } finally {
    server.close();
    await browser.close();
  }
  console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo OK');
  process.exit(fallas ? 1 : 0);
}

run().catch((e) => { console.error(e); process.exit(1); });
