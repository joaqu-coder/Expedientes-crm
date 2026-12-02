/*
 * Envío de contactos de Parques por WhatsApp o mail (2026-12-01, rehecho 2026-12-02).
 *
 * Mismo figura que la impresión de Resoluciones: la barra de Empresas tiene el botón
 * «Seleccionar para enviar». Al entrar al modo no hay nada marcado (antes se marcaba
 * todo lo visible y había que desmarcar uno por uno). Tocar una baldosa la marca o la
 * desmarca; WhatsApp y Mail quedan en la barra, apagados hasta que haya una marcada.
 *
 *   CE-1  el botón de envío está en la barra de Empresas y no en el encabezado; en Comercial no se ve
 *   CE-2  entrar al modo no marca nada: la barra pide elegir y los dos envíos están apagados
 *   CE-3  tocar una baldosa la marca, otro toque la desmarca, sin abrir la ficha; la barra cuenta
 *   CE-4  WhatsApp: abre wa.me con el texto de cada empresa marcada, y solo de esas
 *   CE-5  mail: abre mailto: con asunto y cuerpo de las marcadas
 *   CE-6  un campo vacío no deja línea (no aparece "Mail:" para una empresa sin mail)
 *   CE-7  con cero marcadas los envíos quedan apagados; con una, se encienden
 *   CE-8  Cancelar sale del modo y limpia las marcas
 *   CE-9  cambiar de pestaña sale del modo
 *   CE-10 la selección se limita al parque activo; cambiar de parque sale del modo
 *   CE-11 en 390px la barra de selección no se sale de la pantalla
 *   CE-12 una sola empresa: el asunto es su nombre
 *
 * Se corre con: node tests/envio-contactos-parques.test.mjs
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

const HTML = fs.readFileSync(path.join(RAIZ, 'public/parques.html'), 'utf8');
const DATOS = JSON.parse(fs.readFileSync(path.join(RAIZ, 'parques.json'), 'utf8'));
const HEADER_JS = fs.readFileSync(path.join(RAIZ, 'public/header.js'), 'utf8');
const UI_KIT = fs.readFileSync(path.join(RAIZ, 'public/ui-kit.css'), 'utf8');
const DESIGN_SYSTEM = fs.readFileSync(path.join(RAIZ, 'public/design-system.css'), 'utf8');
const MODAL_FOCO = fs.readFileSync(path.join(RAIZ, 'public/modal-foco.js'), 'utf8');
const CALENDARIO = fs.readFileSync(path.join(RAIZ, 'public/calendario.js'), 'utf8');
const CONFIRMAR = fs.readFileSync(path.join(RAIZ, 'public/confirmar-cambios.js'), 'utf8');

let fallas = 0;
const ok = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? '  OK   ' : '  FALLA') + ': ' + msg);
};

function servidor() {
  return http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url.startsWith('/api/')) {
      if (req.method === 'POST') {
        req.resume();
        req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(DATOS));
    }
    const estaticos = {
      '/header.js': ['application/javascript', HEADER_JS],
      '/modal-foco.js': ['application/javascript', MODAL_FOCO],
      '/calendario.js': ['application/javascript', CALENDARIO],
      '/ui-kit.css': ['text/css', UI_KIT],
      '/design-system.css': ['text/css', DESIGN_SYSTEM],
      '/confirmar-cambios.js': ['application/javascript', CONFIRMAR],
    };
    if (estaticos[url]) {
      res.writeHead(200, { 'Content-Type': estaticos[url][0] });
      return res.end(estaticos[url][1]);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
  });
}

// Empresas visibles de cada parque, según el propio archivo (no según la página).
const parqueDe = (x) => x.id_parque || 'guemes';
const empresaPorId = (id) => DATOS.empresas.find((e) => e.id_empresa === id);

async function abrir(browser, puerto, viewport) {
  const server = servidor();
  await new Promise((r) => server.listen(puerto, r));
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('alert: ' + d.message()); await d.dismiss(); });
  await page.goto(`http://localhost:${puerto}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
  // Guardamos las URL que la página intenta abrir en lugar de abrirlas.
  await page.evaluate(() => {
    window.__abiertos = [];
    window.open = (url) => { window.__abiertos.push(String(url)); return null; };
  });
  const cerrar = () => server.close();
  return { page, context, problemas, cerrar };
}

async function nombresMarcados(page) {
  return page.$$eval('#empresasList .emp-tile.is-sel', (els) => els.map((el) => el.getAttribute('data-open-empresa')));
}
async function idsVisibles(page) {
  return page.$$eval('#empresasList .emp-tile', (els) => els.map((el) => el.getAttribute('data-open-empresa')));
}
async function alternar(page, id) {
  await page.click(`#empresasList .emp-tile[data-open-empresa="${id}"]`);
}
async function textoBarra(page) {
  return (await page.textContent('#empBarra')).trim();
}
async function enviosApagados(page) {
  const wa = await page.$('#empWa');
  if (!wa) return null; // fuera del modo no hay botones de envío
  return (await page.$eval('#empWa', (b) => b.disabled)) && (await page.$eval('#empMail', (b) => b.disabled));
}

async function run() {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  try {
    // ---------- Escritorio ----------
    const A = await abrir(browser, 8791, { width: 1280, height: 860 });
    const p = A.page;
    console.log('Escritorio');

    // CE-1
    const enBarra = await p.$eval('#empBarra', (b) => !!b.querySelector('#empSeleccionar') && b.offsetParent !== null);
    const sinEncabezado = (await p.$('#empHeadAcciones')) === null;
    ok(enBarra && sinEncabezado, 'CE-1: «Seleccionar para enviar» está en la barra de Empresas, no en el encabezado');
    await p.click('#tabComercial');
    const ocultoEnComercial = !(await p.$eval('#empBarra', (b) => b.offsetParent !== null));
    ok(ocultoEnComercial, 'CE-1: la barra de envío no se ve en Comercial');
    await p.click('#tabEmpresas');

    // CE-2: entrar no marca nada
    const totalVisibles = (await idsVisibles(p)).length;
    await p.click('#empSeleccionar');
    const marcadasTrasEntrar = (await nombresMarcados(p)).length;
    ok(marcadasTrasEntrar === 0 && totalVisibles > 0,
      `CE-2: entrar al modo no marca nada (${marcadasTrasEntrar} de ${totalVisibles})`);
    ok((await textoBarra(p)).includes('Tocá las empresas') && (await enviosApagados(p)) === true,
      'CE-2: la barra pide elegir y WhatsApp/Mail quedan apagados');

    // CE-3: tocar marca, otro toque desmarca, sin abrir la ficha
    const primera = (await idsVisibles(p))[0];
    await alternar(p, primera);
    const tras1 = await nombresMarcados(p);
    const fichaAbierta = await p.$eval('#veil', (v) => !v.hidden);
    ok(tras1.length === 1 && tras1[0] === primera && !fichaAbierta,
      'CE-3: tocar una baldosa la marca y no abre la ficha');
    ok((await textoBarra(p)).includes('1 seleccionada'), 'CE-3: la barra dice 1 seleccionada');
    await alternar(p, primera);
    ok((await nombresMarcados(p)).length === 0, 'CE-3: otro toque la desmarca');

    // Marcamos solo tres empresas con datos completos para verificar el texto.
    const conDatos = DATOS.empresas.filter((e) => parqueDe(e) === 'guemes' && e.nombre_empresa && e.telefono && e.mail && e.contacto_nombre).slice(0, 2);
    const sinMail = DATOS.empresas.find((e) => parqueDe(e) === 'guemes' && e.nombre_empresa && !e.mail && e.telefono);
    const elegidas = [...conDatos, ...(sinMail ? [sinMail] : [])].map((e) => e.id_empresa);
    for (const id of elegidas) await alternar(p, id);
    const marcadasAhora = (await nombresMarcados(p)).sort();
    ok(JSON.stringify(marcadasAhora) === JSON.stringify([...elegidas].sort()),
      'CE-3: quedan marcadas solo las empresas elegidas');
    ok((await textoBarra(p)).includes(`${elegidas.length} seleccionadas`), `CE-3: la barra dice ${elegidas.length} seleccionadas`);

    // CE-4: WhatsApp
    await p.click('#empWa');
    const abiertos = await p.evaluate(() => window.__abiertos.slice());
    const urlWa = abiertos[abiertos.length - 1] || '';
    const textoWa = decodeURIComponent(urlWa.replace(/^https:\/\/wa\.me\/\?text=/, ''));
    ok(urlWa.startsWith('https://wa.me/?text='), 'CE-4: WhatsApp abre wa.me');
    ok(elegidas.every((id) => textoWa.includes(empresaPorId(id).nombre_empresa)),
      'CE-4: el texto trae el nombre de cada empresa marcada');
    ok(textoWa.split('\n\n').length === elegidas.length + 1, 'CE-4: trae un bloque por empresa marcada (más el título), y ninguno de más');
    const primeraElegida = empresaPorId(conDatos[0].id_empresa);
    ok(textoWa.includes(`Teléfono: ${primeraElegida.telefono}`) && textoWa.includes(`Mail: ${primeraElegida.mail}`),
      'CE-4: incluye teléfono y mail de la empresa');

    // CE-6
    const bloqueSinMail = textoWa.split('\n\n').find((b) => b.startsWith(sinMail.nombre_empresa));
    ok(bloqueSinMail !== undefined && !bloqueSinMail.includes('Mail:') && !bloqueSinMail.includes('undefined') && !bloqueSinMail.includes('null'),
      'CE-6: la empresa sin mail no tiene línea de mail ni «undefined»');

    // CE-5: mail
    await p.click('#empMail');
    const urlMail = (await p.evaluate(() => window.__abiertos.slice()))
      .filter((u) => u.startsWith('mailto:')).pop() || '';
    ok(urlMail.startsWith('mailto:?subject='), 'CE-5: Mail abre mailto:');
    const cuerpoMail = decodeURIComponent((urlMail.split('&body=')[1] || ''));
    ok(elegidas.every((id) => cuerpoMail.includes(empresaPorId(id).nombre_empresa)),
      'CE-5: el cuerpo del mail trae las empresas marcadas');

    // CE-8: Cancelar
    await p.click('#empCancelar');
    const tras = await nombresMarcados(p);
    const barraTras = await textoBarra(p);
    ok(tras.length === 0 && barraTras.includes('Seleccionar para enviar') && (await p.$('#empWa')) === null,
      'CE-8: Cancelar sale del modo, limpia las marcas y vuelve al botón');

    // CE-7: con cero marcadas los envíos están apagados; con una, encendidos
    await p.click('#empSeleccionar');
    const apagadosSinMarcar = await enviosApagados(p);
    await alternar(p, (await idsVisibles(p))[0]);
    const encendidos = (await enviosApagados(p)) === false;
    ok(apagadosSinMarcar === true && encendidos, 'CE-7: con cero marcadas los envíos están apagados; con una, se encienden');
    await p.click('#empCancelar');

    // CE-9: cambiar de pestaña sale del modo
    await p.click('#empSeleccionar');
    await alternar(p, (await idsVisibles(p))[0]);
    await p.click('#tabComercial');
    await p.click('#tabEmpresas');
    const salioAlCambiar = (await nombresMarcados(p)).length === 0 && (await textoBarra(p)).includes('Seleccionar para enviar');
    ok(salioAlCambiar, 'CE-9: cambiar de pestaña sale del modo');

    // CE-10: la selección se limita al parque activo
    await p.click('#empSeleccionar');
    await alternar(p, (await idsVisibles(p))[0]);
    const haySalta = await p.evaluate(() => !!document.querySelector('[data-parque="salta"]'));
    if (haySalta) {
      // El selector vive en el panel de Filtros (cerrado por defecto): se dispara su handler por script.
      await p.evaluate(() => document.querySelector('[data-parque="salta"]').click());
      const salioPorParque = (await nombresMarcados(p)).length === 0 && (await textoBarra(p)).includes('Seleccionar para enviar');
      ok(salioPorParque, 'CE-10: cambiar de parque sale del modo de envío');
      // En Salta, entrar no marca nada; marcar todo lo visible y enviar trae solo esas.
      await p.click('#empSeleccionar');
      const visiblesSalta = await idsVisibles(p);
      ok((await nombresMarcados(p)).length === 0, 'CE-10: entrar en Salta no arrastra marcas de Güemes');
      for (const id of visiblesSalta) await alternar(p, id);
      await p.click('#empWa');
      const urlSalta = (await p.evaluate(() => window.__abiertos.slice())).pop() || '';
      const textoSalta = decodeURIComponent(urlSalta.replace(/^https:\/\/wa\.me\/\?text=/, ''));
      // Un bloque por empresa más el título. Se compara contra lo que el listado muestra
      // (no contra el total del archivo: el listado oculta las que no tienen vínculo con lotes).
      ok(visiblesSalta.length > 0 && textoSalta.split('\n\n').length === visiblesSalta.length + 1,
        `CE-10: en Salta se envían solo las ${visiblesSalta.length} empresas que muestra el listado`);
      await p.click('#empCancelar');
    } else {
      console.log('  (CE-10 parte Salta omitida: no hay chip de Salta en esta vista)');
      await p.click('#empCancelar');
    }

    // CE-12: una sola empresa, el asunto es su nombre. Volvemos a Güemes.
    await p.evaluate(() => document.querySelector('[data-parque="guemes"]').click());
    await p.click('#empSeleccionar');
    await alternar(p, conDatos[0].id_empresa);
    await p.click('#empMail');
    const asunto = decodeURIComponent(((await p.evaluate(() => window.__abiertos.slice())).pop() || '').match(/subject=([^&]*)/)?.[1] || '');
    ok(asunto === conDatos[0].nombre_empresa, 'CE-12: con una sola empresa, el asunto es su nombre');
    await p.click('#empCancelar');

    ok(A.problemas.length === 0, 'sin errores de página en escritorio' + (A.problemas.length ? ': ' + A.problemas.join(' | ') : ''));
    await A.context.close();
    A.cerrar();

    // ---------- Celular ----------
    const M = await abrir(browser, 8792, { width: 390, height: 844 });
    const pm = M.page;
    await pm.click('#empSeleccionar');
    await alternar(pm, (await idsVisibles(pm))[0]);
    const barra = await pm.$eval('#empBarra', (b) => {
      const r = b.getBoundingClientRect();
      return r.left >= 0 && r.right <= window.innerWidth + 0.5;
    });
    ok(barra, 'CE-11: la barra de selección (con WhatsApp y Mail) no se sale de los 390px');
    ok(M.problemas.length === 0, 'sin errores de página en celular' + (M.problemas.length ? ': ' + M.problemas.join(' | ') : ''));
    await M.context.close();
    M.cerrar();
  } finally {
    await browser.close();
  }
  console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo OK');
  process.exit(fallas ? 1 : 0);
}

run().catch((e) => { console.error(e); process.exit(1); });
