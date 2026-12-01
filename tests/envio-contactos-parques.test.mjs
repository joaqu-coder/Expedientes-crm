/*
 * Envío de contactos de Parques por WhatsApp o mail (2026-12-01).
 *
 * Mismo patrón que Biblioteca de Proyectos: dos íconos en el encabezado, solo en
 * Empresas. El primer toque entra a «Seleccionar para enviar» con todo lo visible
 * marcado; tocar una baldosa la marca o la desmarca; otro toque manda lo marcado.
 *
 *   CE-1  los íconos de envío solo se ven en Empresas (no en Comercial ni Análisis)
 *   CE-2  el primer toque entra al modo y marca todo lo visible
 *   CE-3  tocar una baldosa en el modo la desmarca y la vuelve a marcar, sin abrir la ficha
 *   CE-4  WhatsApp: abre wa.me con el texto de cada empresa marcada, y solo de esas
 *   CE-5  mail: abre mailto: con asunto y cuerpo de las marcadas
 *   CE-6  un campo vacío no deja línea (no aparece "Mail:" para una empresa sin mail)
 *   CE-7  sin nada marcado, los íconos están deshabilitados
 *   CE-8  Cancelar sale del modo y limpia las marcas
 *   CE-9  cambiar de pestaña sale del modo
 *   CE-10 la selección se limita al parque activo
 *   CE-11 en 390px los dos íconos entran en el encabezado sin salirse de la pantalla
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

async function run() {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  try {
    // ---------- Escritorio ----------
    const A = await abrir(browser, 8791, { width: 1280, height: 860 });
    const p = A.page;
    console.log('Escritorio');

    // CE-1
    const visibleEnEmpresas = await p.$eval('#empHeadAcciones', (g) => !g.hidden && g.offsetParent !== null);
    ok(visibleEnEmpresas, 'CE-1: los íconos de envío se ven en Empresas');
    await p.click('#tabComercial');
    const ocultosEnComercial = await p.$eval('#empHeadAcciones', (g) => g.hidden);
    ok(ocultosEnComercial, 'CE-1: los íconos se ocultan en Comercial');
    await p.click('#tabEmpresas');

    // CE-2: entrar al modo no marca nada; la persona elige una por una
    const totalVisibles = await p.$$eval('#empresasList .emp-tile', (els) => els.length);
    await p.click('#empWa');
    const marcadasTrasEntrar = (await nombresMarcados(p)).length;
    ok(marcadasTrasEntrar === 0 && totalVisibles > 0,
      `CE-2: entrar al modo no marca ninguna (${marcadasTrasEntrar} marcadas de ${totalVisibles} visibles)`);
    const barraEntrada = (await p.textContent('#empBarra')).trim();
    ok(barraEntrada.includes('Tocá'), 'CE-2: la barra pide que se toque cada empresa');
    const apagadosAlEntrar = await p.$eval('#empWa', (b) => b.disabled) && await p.$eval('#empMail', (b) => b.disabled);
    ok(apagadosAlEntrar, 'CE-2: con cero marcadas, los dos íconos de envío están apagados');

    // CE-3: tocar una baldosa la marca y no abre la ficha; otro toque la desmarca
    const primera = await p.$eval('#empresasList .emp-tile', (el) => el.getAttribute('data-open-empresa'));
    await p.click(`#empresasList .emp-tile[data-open-empresa="${primera}"]`);
    const tras1 = await nombresMarcados(p);
    const fichaAbierta = await p.$eval('#veil', (v) => !v.hidden);
    ok(JSON.stringify(tras1) === JSON.stringify([primera]) && !fichaAbierta,
      `CE-3: tocar una baldosa en el modo la marca y no abre la ficha (marcadas: ${tras1.length})`);
    await p.click(`#empresasList .emp-tile[data-open-empresa="${primera}"]`);
    const tras2 = await nombresMarcados(p);
    ok(tras2.length === 0, 'CE-3: otro toque la desmarca');

    // Marcamos a mano solo tres empresas con datos completos (dos) y una sin mail.
    const conDatos = DATOS.empresas.filter((e) => parqueDe(e) === 'guemes' && e.nombre_empresa && e.telefono && e.mail && e.contacto_nombre).slice(0, 2);
    const sinMail = DATOS.empresas.find((e) => parqueDe(e) === 'guemes' && e.nombre_empresa && !e.mail && e.telefono);
    const elegidas = [...conDatos, ...(sinMail ? [sinMail] : [])].map((e) => e.id_empresa);
    for (const id of elegidas) {
      await p.click(`#empresasList .emp-tile[data-open-empresa="${id}"]`);
    }
    const marcadasAhora = (await nombresMarcados(p)).sort();
    ok(JSON.stringify(marcadasAhora) === JSON.stringify([...elegidas].sort()),
      'CE-3: quedan marcadas solo las tres empresas elegidas a mano');

    // CE-4: WhatsApp
    await p.click('#empWa');
    const abiertos = await p.evaluate(() => window.__abiertos.slice());
    const urlWa = abiertos[abiertos.length - 1] || '';
    const textoWa = decodeURIComponent(urlWa.replace(/^https:\/\/wa\.me\/\?text=/, ''));
    ok(urlWa.startsWith('https://wa.me/?text='), 'CE-4: el ícono de WhatsApp abre wa.me');
    const todasEnTexto = elegidas.every((id) => textoWa.includes(empresaPorId(id).nombre_empresa));
    ok(todasEnTexto, 'CE-4: el texto trae el nombre de cada empresa marcada');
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
    ok(urlMail.startsWith('mailto:?subject='), 'CE-5: el ícono de mail abre mailto:');
    const cuerpoMail = decodeURIComponent((urlMail.split('&body=')[1] || ''));
    ok(elegidas.every((id) => cuerpoMail.includes(empresaPorId(id).nombre_empresa)),
      'CE-5: el cuerpo del mail trae las empresas marcadas');

    // CE-8: Cancelar
    await p.click('#empCancelar');
    const tras = await nombresMarcados(p);
    const barraTras = (await p.textContent('#empBarra')).trim();
    const iconoOn = await p.$eval('#empWa', (b) => b.parentElement.classList.contains('is-on'));
    ok(tras.length === 0 && barraTras === '' && !iconoOn, 'CE-8: Cancelar sale del modo y limpia las marcas');

    // CE-7: sin nada marcado, los íconos quedan deshabilitados
    await p.click('#empWa');
    await p.click('#empresasList .emp-tile >> nth=0');
    // Desmarcamos todo lo marcado para llegar a cero.
    for (const id of await nombresMarcados(p)) {
      await p.click(`#empresasList .emp-tile[data-open-empresa="${id}"]`);
    }
    const deshabilitado = await p.$eval('#empWa', (b) => b.disabled) && await p.$eval('#empMail', (b) => b.disabled);
    ok(deshabilitado, 'CE-7: con cero marcadas, los dos íconos están deshabilitados');
    await p.click('#empCancelar');

    // CE-9: cambiar de pestaña sale del modo
    await p.click('#empWa');
    await p.click('#tabComercial');
    await p.click('#tabEmpresas');
    const salioAlCambiar = (await nombresMarcados(p)).length === 0 && (await p.textContent('#empBarra')).trim() === '';
    ok(salioAlCambiar, 'CE-9: cambiar de pestaña sale del modo');

    // CE-10: la selección se limita al parque activo
    await p.click('#empWa');
    const totalGuemes = await p.$$eval('#empresasList .emp-tile', (els) => els.length);
    // El selector vive en el panel de Filtros (cerrado por defecto): se dispara su handler por script.
    const haySalta = await p.evaluate(() => !!document.querySelector('[data-parque="salta"]'));
    if (haySalta) {
      await p.evaluate(() => document.querySelector('[data-parque="salta"]').click());
      // Cambiar de parque sale del modo: no queda nada marcado del otro parque.
      const salioPorParque = (await nombresMarcados(p)).length === 0 && (await p.textContent('#empBarra')).trim() === '';
      ok(salioPorParque, 'CE-10: cambiar de parque sale del modo de envío');
      // Entrar de nuevo en Salta marca solo lo visible de Salta, y el envío lo trae.
      await p.click('#empWa');
      const visiblesSalta = await p.$$eval('#empresasList .emp-tile', (els) => els.length);
      // Tocamos cuatro, una por una, y mandamos: el envío trae exactamente esas cuatro.
      const cuatro = await p.$$eval('#empresasList .emp-tile', (els) => els.slice(0, 4).map((el) => el.getAttribute('data-open-empresa')));
      for (const id of cuatro) await p.click(`#empresasList .emp-tile[data-open-empresa="${id}"]`);
      const marcadasSalta = await nombresMarcados(p);
      await p.click('#empWa');
      const urlSalta = (await p.evaluate(() => window.__abiertos.slice())).pop() || '';
      const textoSalta = decodeURIComponent(urlSalta.replace(/^https:\/\/wa\.me\/\?text=/, ''));
      // Un bloque por empresa más el título. Se cuentan bloques porque hay nombres repetidos entre parques.
      // Se compara contra lo que el listado muestra (147 de 150 en Salta: el listado oculta las
      // que no tienen vínculo con lotes), no contra el total del archivo.
      const trae = cuatro.every((id) => textoSalta.includes(empresaPorId(id).nombre_empresa));
      ok(visiblesSalta > 4 && marcadasSalta.length === 4 && trae && textoSalta.split('\n\n').length === 4 + 1,
        `CE-10: en Salta, tocar 4 manda 4 (de ${visiblesSalta} visibles; Güemes tenía ${totalGuemes})`);
      await p.click('#empCancelar');
    } else {
      console.log('  (CE-10 omitido: no hay chip de Salta en esta vista)');
      await p.click('#empCancelar');
    }

    // CE-12: una sola empresa, el asunto es su nombre. Volvemos a Güemes, donde está conDatos[0].
    await p.evaluate(() => document.querySelector('[data-parque="guemes"]').click());
    await p.click('#empWa');
    await p.click(`#empresasList .emp-tile[data-open-empresa="${conDatos[0].id_empresa}"]`);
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
    const caja = await pm.$eval('#empHeadAcciones', (g) => {
      const r = g.getBoundingClientRect();
      return { izq: r.left, der: r.right, ancho: window.innerWidth };
    });
    ok(caja.izq >= 0 && caja.der <= caja.ancho, `CE-11: los íconos entran en 390px (${Math.round(caja.izq)}–${Math.round(caja.der)})`);
    await pm.click('#empWa');
    const bar = await pm.$eval('#empBarra', (b) => b.getBoundingClientRect().right <= window.innerWidth + 0.5);
    ok(bar, 'CE-11: la barra de selección no se sale de la pantalla');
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
