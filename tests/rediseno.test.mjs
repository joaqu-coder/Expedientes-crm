// Rediseño del 2026-12-23: Hoy, días sin movimiento, registrar un movimiento desde
// la ficha y todos los logos de Parques a la vista. Corre contra los datos reales con
// el reloj fijo, y contra datos sembrados donde hace falta un caso puntual.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = path.join(RAIZ, 'public');
let chromium;
try { ({ chromium } = await import('/opt/node22/lib/node_modules/playwright/index.mjs')); }
catch { try { ({ chromium } = await import('playwright')); } catch { console.log('SKIP: Playwright no está disponible en este entorno.'); process.exit(0); } }

let fallas = 0;
const ok = (c, m) => { if (!c) fallas++; console.log((c ? '  OK   ' : '  FALLA') + ': ' + m); };
const leer = (f) => JSON.parse(fs.readFileSync(path.join(RAIZ, f), 'utf8'));
const TIPOS = { '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html; charset=utf-8', '.png': 'image/png' };
const REALES = { '/api/sync': leer('expedientes.json'), '/api/sync-cartas': leer('cartas-intencion.json'),
  '/api/sync-parques': leer('parques.json'), '/api/sync-resoluciones': leer('resoluciones.json') };

const srv = { datos: {}, posts: [], caido: false };
const reset = (cambios = {}) => { srv.datos = { ...structuredClone(REALES), ...cambios }; srv.posts = []; srv.caido = false; };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url.startsWith('/api/')) {
    if (srv.caido) { res.writeHead(500); return res.end('{}'); }
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST') {
      let b = ''; req.on('data', (c) => (b += c));
      return req.on('end', () => { const d = JSON.parse(b); srv.posts.push({ url, d }); srv.datos[url] = d; res.end('{"ok":true,"sha":"' + srv.posts.length + '"}'); });
    }
    return res.end(JSON.stringify(srv.datos[url] ? { ...srv.datos[url], _meta: { existe: true, sha: String(srv.posts.length) } } : { version: 'x' }));
  }
  const f = path.join(PUB, url === '/' ? 'index.html' : url);
  if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TIPOS[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(8811, r));
const BASE = 'http://localhost:8811';
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const errores = [];
async function abrir(ruta, { ancho = 390, ctx } = {}) {
  const c = ctx || await browser.newContext({ viewport: { width: ancho, height: 844 }, serviceWorkers: 'block' });
  const p = await c.newPage();
  await p.clock.setFixedTime(new Date(2026, 11, 23, 10, 0));
  p.on('pageerror', (e) => errores.push(ruta + ': ' + e.message));
  await p.goto(BASE + ruta, { waitUntil: 'networkidle' });
  return p;
}

try {
  console.log('\n=== Días sin movimiento ===');
  reset();
  let p = await abrir('/seguimiento.html');
  const d = await p.evaluate(() => {
    const hoy = new Date(2026, 11, 23);
    const n = (...h) => ({ fechaInicio: '2026-01-05', intervenciones: h.map((hora) => ({ hora, texto: 'x' })) });
    return {
      conAnio: diasSinMovimiento(n('22/12/2026 11:00'), hoy),
      sinAnio: diasSinMovimiento(n('29/09 09:13'), hoy),
      sinAnioFuturo: diasSinMovimiento(n('30/12 09:00'), hoy),
      desordenadas: diasSinMovimiento(n('20/12/2026 10:00', '01/02/2026 10:00'), hoy),
      sinNotas: diasSinMovimiento({ fechaInicio: '2026-12-03', intervenciones: [] }, hoy),
      ilegible: diasSinMovimiento({ fechaInicio: '2026-12-13', intervenciones: [{ hora: '31/02/2026' }, { hora: null }, null] }, hoy),
      futuro: diasSinMovimiento({ fechaInicio: '2099-01-01' }, hoy),
      borde30: estaParaMover(n('23/11/2026 08:00'), hoy), borde31: estaParaMover(n('22/11/2026 08:00'), hoy),
    };
  });
  ok(d.conAnio === 1, `la última nota manda (${d.conAnio})`);
  ok(d.sinAnio === 85, `una nota vieja sin año se lee en el año en curso (${d.sinAnio})`);
  ok(d.sinAnioFuturo === 358, `sin año y con fecha futura, es la del año anterior (${d.sinAnioFuturo})`);
  ok(d.desordenadas === 3, `con notas desordenadas cuenta la más nueva (${d.desordenadas})`);
  ok(d.sinNotas === 20 && d.ilegible === 10, `sin notas legibles cuenta desde el inicio (${d.sinNotas}, ${d.ilegible})`);
  ok(d.futuro === 0, 'un inicio futuro no da días negativos');
  ok(!d.borde30 && d.borde31, 'a los 30 días todavía está en movimiento; a los 31, para mover');

  console.log('\n=== Hoy ===');
  const activos = REALES['/api/sync'].expedientes.filter((e) => (e.estado || 'activo') === 'activo');
  const cuenta = await p.evaluate(() => [...document.querySelectorAll('.pestana-btn .count')].map((c) => +c.textContent));
  ok(cuenta[0] + cuenta[1] === activos.length, `Para mover + En movimiento = activos (${cuenta[0]} + ${cuenta[1]} = ${activos.length})`);
  await p.context().close();

  p = await abrir('/');
  const cartas = REALES['/api/sync-cartas'].expedientes.filter((e) => e.situacion === 'En_tratamiento' && !e.archivado).length;
  const libres = REALES['/api/sync-parques'].lotes.filter((l) => l.disponible).length;
  const hoy = await p.evaluate(() => ({ t: hoyTitular.textContent, m: hoyMover.textContent, c: hoyCartas.textContent, l: hoyLotes.textContent, r: hoyResolucion.textContent, aviso: hoyAviso.hidden, ls: Object.keys(localStorage) }));
  ok(cuenta[0] === 0 || hoy.t.startsWith(`${cuenta[0]} de ${activos.length} `), `Hoy cuenta lo mismo que Seguimiento («${hoy.t}»)`);
  ok(+hoy.c === cartas && +hoy.l === libres, `cartas en tratamiento (${hoy.c}) y lotes disponibles (${hoy.l}) salen de los datos`);
  ok(/^\d{3}\/\d{4}$/.test(hoy.r), `la última resolución se lee completa (${hoy.r})`);
  ok(hoy.aviso, 'con todo al día no hay aviso');
  ok(hoy.ls.length === 0, `Hoy no escribe en el almacenamiento de las otras apps (${hoy.ls.join(', ') || 'nada'})`);
  if (await p.locator('#hoyPrimerosLista .hoy-fila').count()) {
    const tema = (await p.locator('#hoyPrimerosLista .hoy-fila-tema').first().textContent()).trim();
    await p.locator('#hoyPrimerosLista .hoy-fila').first().click();
    await p.waitForSelector('.expediente-card-new.abierta');
    ok((await p.locator('.abierta .expediente-urgencia-tema').textContent()).trim() === tema, `tocar un expediente abre su ficha («${tema}»)`);
    ok(new URL(p.url()).hash === '', 'y recargar no la vuelve a abrir (el hash se borra)');
  }
  await p.goto(BASE + '/', { waitUntil: 'networkidle' });
  await p.click('text=Nuevo');
  await p.waitForSelector('#modalOverlay.active');
  ok(true, 'Nuevo abre el alta de expediente');
  await p.context().close();

  // Vence pronto, dato hostil, cambios sin subir y caída del servidor.
  const base = { area: 'Jurídica', responsable: 'Ana', estado: 'activo', numero: '', parque: 'Salta' };
  const chicos = { expedientes: [
    { ...base, id: 'a"><i>', tema: '<img src=x onerror="window.__xss=1">', fechaInicio: '2026-12-22', diasPlazo: 1, intervenciones: [] },
    { ...base, id: 'b', tema: 'Quieto', fechaInicio: '2026-01-05', diasPlazo: 5, intervenciones: [] },
  ], areas: ['Jurídica'], responsables: ['Ana'], parques: ['Salta'] };
  reset({ '/api/sync': chicos });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  p = await abrir('/', { ctx });
  ok((await p.locator('#hoyVencenLista').textContent()).includes('Vence hoy'), 'lo que vence hoy sale aparte aunque se haya cargado ayer');
  ok(!(await p.evaluate(() => window.__xss)) && await p.locator('#hoyVencenLista img').count() === 0, 'un tema con HTML se muestra como texto');
  await p.locator('#hoyVencenLista .hoy-fila').click();
  await p.waitForSelector('.expediente-card-new.abierta');
  ok(true, 'un id con comillas también abre su ficha');
  await p.evaluate(() => { expedientes.push({ ...expedientes[1], id: 'c', tema: 'Sin subir' }); guardarEnLS(false); localStorage.setItem('expedientes_crm_pendiente', '1'); });
  await p.goto(BASE + '/', { waitUntil: 'networkidle' });
  ok((await p.textContent('#hoyTitular')).startsWith('2 de 3 '), 'con cambios sin subir, Hoy muestra los de este dispositivo');
  srv.caido = true;
  await p.reload({ waitUntil: 'networkidle' });
  ok(await p.locator('#hoyAviso').isVisible() && (await p.textContent('#hoyTitular')).startsWith('2 de 3 '), 'sin servidor avisa y muestra lo guardado');
  await ctx.close();
  p = await abrir('/');
  ok(/No se pudieron traer/.test(await p.textContent('#hoyAviso')) && !/Cargando|\d/.test(await p.textContent('#hoyTitular')), 'sin servidor y sin nada guardado lo dice, sin inventar números');
  await p.context().close();

  console.log('\n=== Registrar un movimiento desde la ficha ===');
  reset({ '/api/sync': { ...chicos, expedientes: [chicos.expedientes[1], { ...base, id: 'z', tema: 'Otro', fechaInicio: '2026-01-05', diasPlazo: 5, intervenciones: [{ hora: '10/01/2026 09:00', texto: 'vieja' }] }] } });
  p = await abrir('/seguimiento.html');
  const conteo = () => p.evaluate(() => [...document.querySelectorAll('.pestana-btn .count')].map((c) => +c.textContent).join());
  ok(await conteo() === '2,0,0', `arrancan los dos para mover (${await conteo()})`);
  await p.locator('.expediente-card-new[data-id="z"] .expediente-header-urgencia').click();
  await p.click('.abierta [type=submit]');
  ok(srv.posts.length === 0 && await p.evaluate(() => expedientes.find((e) => e.id === 'z').intervenciones.length) === 1, 'vacío no guarda nada');
  await p.locator('.abierta textarea').pressSequentially('Llamé a la empresa');
  await p.evaluate(() => renderizar()); // llegan datos de otro dispositivo mientras se escribe
  ok(await p.inputValue('.abierta textarea') === 'Llamé a la empresa' && await p.evaluate(() => document.activeElement.dataset.mov === 'z'), 'lo escrito y el cursor sobreviven a una actualización');
  await p.click('.abierta [type=submit]');
  await p.waitForTimeout(400);
  const z = () => srv.datos['/api/sync'].expedientes.find((e) => e.id === 'z').intervenciones;
  ok(z().length === 2 && z()[1].texto === 'Llamé a la empresa' && z()[1].hora === '23/12/2026 10:00', `la nota llega al servidor (${JSON.stringify(z()[1])})`);
  ok(await conteo() === '1,1,0' && await p.locator('.abierta').isVisible(), 'pasa a En movimiento y la ficha sigue abierta');
  ok((await p.textContent('.abierta .ficha-ultimo-texto')) === 'Llamé a la empresa', 'es el último movimiento de la ficha');
  await p.click('#toastAccion');
  await p.waitForTimeout(400);
  ok(z().length === 1 && z()[0].texto === 'vieja' && await conteo() === '2,0,0', 'Deshacer la saca, también del servidor');
  ok(await p.inputValue('.abierta textarea') === 'Llamé a la empresa', 'y devuelve el texto al campo');
  await p.context().close();

  console.log('\n=== Pestañas que siguen al dato y menú ===');
  reset();
  p = await abrir('/proyectos.html');
  for (const [item, vista] of [['Análisis', '#viewDash'], ['Biblioteca', '#viewBiblio'], ['Archivo', '#viewArchivo']]) {
    await p.click('#btnMenu');
    await p.locator('.app-menu__item', { hasText: item }).click();
    ok(await p.locator(vista).isVisible() && await p.locator('#filaVistas').isVisible(), `${item} se abre desde el ⋮ y muestra cómo volver`);
  }
  await p.click('#tabList');
  ok(await p.locator('#sitTabs').isVisible() && await p.locator('#filaVistas').isHidden(), 'Listado vuelve a las situaciones');
  const antes = await p.evaluate(() => document.querySelector('#sitTabs .active').dataset.sit);
  const otra = REALES['/api/sync-cartas'].expedientes.find((e) => e.situacion === 'Adjudicada' && !e.archivado && e.nombre_empresa);
  await p.fill('#search', otra.nombre_empresa);
  ok(await p.locator('#expList .exp-card').count() > 0, `buscar encuentra una adjudicada estando en En tratamiento («${otra.nombre_empresa}»)`);
  await p.fill('#search', '');
  ok(await p.evaluate(() => document.querySelector('#sitTabs .active').dataset.sit) === antes, 'al borrar la búsqueda vuelve la situación de antes');
  await p.context().close();
  p = await abrir('/resoluciones.html');
  const ultimo = REALES['/api/sync-resoluciones'].resoluciones.map((r) => r.anio).filter(Boolean).sort().pop();
  ok(await p.evaluate(() => document.querySelector('#anioTabs .active').dataset.anio) === ultimo, `Resoluciones abre en ${ultimo}`);
  const suma = await p.evaluate(() => { const n = [...document.querySelectorAll('#anioTabs .count')].map((c) => +c.textContent); return n.slice(0, -1).reduce((a, b) => a + b, 0) === n[n.length - 1]; });
  ok(suma, 'las pestañas de año suman el total: ninguna resolución queda afuera');
  await p.context().close();

  console.log('\n=== Parques: Análisis en 3D ===');
  reset();
  p = await abrir('/parques.html#dashboard');
  const PQ = REALES['/api/sync-parques'];
  for (const parque of ['guemes', 'salta']) {
    await p.click(`[data-parque="${parque}"]:visible`);
    const ls = PQ.lotes.filter((l) => (l.id_parque || 'guemes') === parque);
    const total = ls.reduce((a, l) => a + (Number(l.superficie_m2) || 0), 0);
    const nH = Math.round(total / 10000);
    ok(Number((await p.textContent('#anHeroNum')).replace(/\./g, '')) === nH, `${parque}: el número grande son las hectáreas del archivo (${nH})`);
    const suma = await p.$$eval('#anHectareasLey b', (bs) => bs.reduce((a, b) => a + parseFloat(b.textContent.replace(/\./g, '').replace(',', '.')), 0));
    ok(Math.abs(suma - total / 10000) < 0.5, `${parque}: las hectáreas por color suman el total (${suma})`);
    const vacios = await p.evaluate(async () => {
      const r = [];
      for (const c of document.querySelectorAll('#viewDash canvas')) {
        c.scrollIntoView({ block: 'center' });
        await new Promise((k) => setTimeout(k, 1700));
        const d = c.width ? c.getContext('2d').getImageData(0, 0, c.width, c.height).data : [];
        let pintados = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 200) pintados++;
        if (pintados < 500) r.push(c.id);
      }
      return r;
    });
    ok(!vacios.length, `${parque}: todas las escenas 3D pintan (${vacios.join(', ') || 'ninguna vacía'})`);
  }
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Análisis no desborda a 390px');
  await p.locator('#anActuar .an-fila').first().click();
  ok(await p.locator('#modal').isVisible(), 'una fila de «Dónde actuar» abre la ficha');
  await p.context().close();

  console.log('\n=== Logos: todos a la vista ===');
  // Se cuenta contra el mapa LOGOS del código y contra los datos, no contra lo que pinta
  // la pantalla: un logo que falte, no cargue o quede sin tamaño se nombra.
  const parquesHtml = fs.readFileSync(path.join(PUB, 'parques.html'), 'utf8');
  const bloque = parquesHtml.slice(parquesHtml.indexOf('var LOGOS = {'));
  const LOGOS = Object.fromEntries([...bloque.slice(0, bloque.indexOf('};')).matchAll(/"(\w+)":\s*"(logos\/[^"]+)"/g)].map((m) => [m[1], m[2]]));
  const { lotes, ocupaciones, empresas } = REALES['/api/sync-parques'];
  const vinculada = (id) => lotes.some((l) => l.id_empresa === id) || ocupaciones.some((o) => o.vigente && o.id_empresa_ocupante === id);
  const enLista = Object.keys(LOGOS).filter(vinculada);
  const sinLote = Object.keys(LOGOS).filter((id) => !vinculada(id)).map((id) => (empresas.find((e) => e.id_empresa === id) || {}).nombre_empresa || id);
  for (const ancho of [390, 1280]) {
    p = await abrir('/parques.html', { ancho });
    const vistos = {};
    for (const parque of ['guemes', 'salta']) {
      await p.click(`[data-parque="${parque}"]`);
      Object.assign(vistos, await p.evaluate(async () => {
        const r = {};
        for (const img of document.querySelectorAll('#empresasList img.emp-logo')) {
          img.loading = 'eager';
          img.scrollIntoView({ block: 'center' });
          for (let i = 0; i < 100 && !(img.complete && img.naturalWidth); i++) await new Promise((k) => setTimeout(k, 20));
          const c = img.getBoundingClientRect();
          r[img.closest('.emp-tile').dataset.openEmpresa] = { src: img.getAttribute('src'), bien: img.naturalWidth > 0 && c.width > 12 && c.height > 8 && c.right <= innerWidth };
        }
        return r;
      }));
    }
    const faltan = enLista.filter((id) => !vistos[id] || vistos[id].src !== LOGOS[id] || !vistos[id].bien);
    ok(faltan.length === 0, `${ancho}px: se ven los ${enLista.length} logos de empresas con lote${faltan.length ? ' — FALTAN: ' + faltan.join(', ') : ''}`);
    await p.context().close();
  }
  const usados = new Set(Object.values(LOGOS).map((f) => path.basename(f)));
  const sueltos = fs.readdirSync(path.join(PUB, 'logos')).filter((f) => !usados.has(f));
  ok(sueltos.length === 0, `ningún archivo de logos/ quedó sin empresa${sueltos.length ? ': ' + sueltos.join(', ') : ''}`);
  console.log(`  (con logo pero sin lote, y por eso fuera del listado: ${sinLote.join(', ') || 'ninguna'})`);

  console.log('\n=== Parques: grilla en 3D ===');
  const giros = (pg) => pg.evaluate(() => [...document.querySelectorAll('#empresasList .emp-tile')].map((b) => {
    const m = new DOMMatrixReadOnly(getComputedStyle(b).transform);
    return { en3d: !m.is2D, rx: parseFloat(b.style.getPropertyValue('--rx') || '0'), canto: getComputedStyle(b).boxShadow.split('rgb').length - 1 };
  }));
  const cuadro = (pg) => pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  for (const ancho of [390, 1280]) {
    reset();
    p = await abrir('/parques.html', { ancho });
    await cuadro(p);
    let g = await giros(p);
    ok(g.length > 0 && g.every((b) => b.canto >= 3), `${ancho}px: cada baldosa tiene canto`);
    ok(g.some((b) => b.en3d), `${ancho}px: las baldosas están inclinadas en 3D`);
    const antes = g.map((b) => b.rx).join();
    await p.evaluate(() => window.scrollTo(0, 600));
    await cuadro(p);
    ok((await giros(p)).map((b) => b.rx).join() !== antes, `${ancho}px: al desplazar cambia la inclinación`);
    await p.locator('#empresasList .emp-tile').nth(20).click();
    ok(await p.locator('#veil').isVisible(), `${ancho}px: tocar una baldosa abre la ficha`);
    await p.context().close();
  }
  const quieto = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  p = await abrir('/parques.html', { ctx: quieto });
  await cuadro(p);
  ok((await giros(p)).every((b) => !b.en3d), 'con «reducir movimiento» la grilla queda plana');
  await quieto.close();

  console.log('\n=== Nada se sale de la pantalla ===');
  for (const ancho of [360, 390, 768, 1280]) for (const r of ['/', '/seguimiento.html', '/proyectos.html', '/resoluciones.html', '/parques.html']) {
    p = await abrir(r, { ancho });
    const sobra = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (sobra > 0) ok(false, `${r} a ${ancho}px desborda ${sobra}px`);
    await p.context().close();
  }
  ok(true, 'revisadas las cinco pantallas a 360, 390, 768 y 1280px');
  ok(errores.length === 0, 'sin errores de JS' + (errores.length ? ': ' + errores.join(' | ') : ''));
} finally {
  await browser.close();
  server.close();
}
console.log(fallas ? `\n${fallas} fallas` : '\nRediseño OK');
process.exit(fallas ? 1 : 0);
