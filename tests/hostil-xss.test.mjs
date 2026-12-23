/*
 * Ataque hostil: XSS almacenado en las cuatro apps (Chromium real).
 *
 * Los datos de expedientes, cartas, resoluciones y parques se comparten entre
 * dispositivos. Un texto malicioso guardado en uno de ellos se ve en todos.
 * Este test toma los JSON reales del repo, inyecta payloads XSS al final de
 * cada texto y abre las pantallas. Si algún payload se ejecuta, el contador
 * window.__xss sube.
 *
 * Payloads: cierre de atributo, cierre de etiqueta, img con onerror, svg onload,
 * javascript: en href. Cada uno incrementa window.__xss.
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

const CONTADOR = 'window.__xss=(window.__xss||0)+1';
const PAYLOADS = [
  `<img src=x onerror=${CONTADOR}>`,
  `"><img src=x onerror=${CONTADOR}>`,
  `'><svg onload=${CONTADOR}>`,
  `</script><img src=x onerror=${CONTADOR}>`,
  `" onmouseover=${CONTADOR} x="`,
  `<a href="javascript:${CONTADOR}">x</a>`
];

const PAGINAS = {
  '/seguimiento.html': { archivo: 'expedientes.json', ruta: '/api/sync' },
  '/proyectos.html': { archivo: 'cartas-intencion.json', ruta: '/api/sync-cartas' },
  '/resoluciones.html': { archivo: 'resoluciones.json', ruta: '/api/sync-resoluciones' },
  '/parques.html': { archivo: 'parques.json', ruta: '/api/sync-parques' }
};
const ESTATICOS = {
  '/header.js': ['application/javascript; charset=utf-8', 'public/header.js'],
  '/confirmar-cambios.js': ['application/javascript; charset=utf-8', 'public/confirmar-cambios.js'],
  '/calendario.js': ['application/javascript; charset=utf-8', 'public/calendario.js'],
  '/plazos.js': ['application/javascript; charset=utf-8', 'public/plazos.js'],
  '/modal-foco.js': ['application/javascript; charset=utf-8', 'public/modal-foco.js'],
  '/design-system.css': ['text/css; charset=utf-8', 'public/design-system.css'],
  '/ui-kit.css': ['text/css; charset=utf-8', 'public/ui-kit.css']
};

// Agrega el payload al final de cada texto (no toca claves ni números).
function envenenar(obj, payload) {
  if (typeof obj === 'string') return obj + payload;
  if (Array.isArray(obj)) return obj.map((x) => envenenar(x, payload));
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const k of Object.keys(obj)) out[k] = envenenar(obj[k], payload);
    return out;
  }
  return obj;
}

// Servidor que devuelve el JSON real envenenado por payload.
function servidor(payload) {
  return http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    for (const [pagina, cfg] of Object.entries(PAGINAS)) {
      if (url === pagina) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(RAIZ, 'public', pagina.slice(1)), 'utf8'));
      }
      if (url === cfg.ruta) {
        if (req.method === 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true,"sha":"s2"}'); }
        const base = JSON.parse(fs.readFileSync(path.join(RAIZ, cfg.archivo), 'utf8'));
        const datos = envenenar(base, payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(Object.assign(datos, { _meta: { existe: true, sha: 's1' } })));
      }
    }
    const e = ESTATICOS[url];
    if (e) { res.writeHead(200, { 'Content-Type': e[0] }); return res.end(fs.readFileSync(path.join(RAIZ, e[1]))); }
    res.writeHead(404); res.end();
  });
}

let fallas = 0;
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const PUERTO = 8880;
try {
  for (const payload of PAYLOADS) {
    const srv = servidor(payload);
    await new Promise((r) => srv.listen(PUERTO, r));
    try {
      for (const [pagina] of Object.entries(PAGINAS)) {
        for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
          const ctx = await browser.newContext({ viewport });
          const page = await ctx.newPage();
          let dialogos = 0;
          page.on('dialog', async (d) => { dialogos++; await d.dismiss(); });
          await page.goto(`http://localhost:${PUERTO}${pagina}`, { waitUntil: 'networkidle' });
          await page.waitForTimeout(700);
          // Abre la primera ficha: ahí se pintan los campos que el listado no muestra.
          const tarjeta = { '/seguimiento.html': '.expediente-card-new', '/proyectos.html': '[data-open]',
                            '/resoluciones.html': '[data-open]', '/parques.html': '[data-open-empresa]' }[pagina];
          if (pagina === '/parques.html') await page.evaluate(() => { location.hash = '#empresas'; });
          await page.waitForTimeout(200);
          const primera = page.locator(tarjeta).first();
          if (await primera.count()) { await primera.click({ timeout: 3000 }).catch(() => {}); }
          await page.waitForTimeout(400);
          const n = await page.evaluate(() => window.__xss || 0);
          // Control: el payload tiene que aparecer como texto en pantalla. Si no
          // aparece, la prueba no tocó ningún dato renderizado y no vale nada.
          const visible = await page.evaluate(() => document.body.textContent.includes('__xss') || document.body.innerHTML.includes('__xss'));
          if (!visible) console.log(`  AVISO: ${pagina} ${viewport.width}px [${payload.slice(0, 20)}]: el payload no se ve en pantalla; la prueba no cubre esta vista`);
          const etiqueta = `${pagina} ${viewport.width}px [${payload.slice(0, 24)}…]`;
          if (n > 0 || dialogos > 0) {
            fallas++;
            console.log(`  FALLA: ${etiqueta}: payload ejecutado (${n} vez/veces, dialogs ${dialogos})`);
          } else {
            console.log(`  OK   : ${etiqueta}: sin ejecución`);
          }
          await ctx.close();
        }
      }
    } finally {
      srv.close();
    }
  }
} finally {
  await browser.close();
}
console.log(fallas === 0 ? '\nNingún payload XSS se ejecutó en las cuatro apps.' : `\n${fallas} ejecución(es) de payload XSS.`);
process.exit(fallas === 0 ? 0 : 1);
