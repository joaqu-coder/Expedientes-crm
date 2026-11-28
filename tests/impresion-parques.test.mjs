/*
 * Impresión de Parques: listado y ficha de empresa, con diálogo previo.
 * Especificación aprobada (2026-11-28), criterios CA-1 a CA-23.
 *
 * Estos tests se escribieron ANTES de la implementación: con el código actual
 * tienen que fallar. Son el contrato de los ids que la implementación debe
 * usar. Ninguno de estos ids existe hoy:
 *
 *   #btnImprimirListado         botón "Imprimir listado (N)" en Empresas
 *   #btnImprimirEmpresa         botón "Imprimir" dentro de la ficha abierta
 *   #dialogImprimir             diálogo (role="dialog")
 *   #imprimirParque             nombre del parque activo (solo lectura)
 *   input[name=imprimirAlcance] radios: value="listado" | value="empresa"
 *   .imp-chip[data-valor]       chips de estado con conteo
 *                               valores: Activa, Sin actividad, En construcción,
 *                               Sin situación, Alquilada, Libre
 *   #imprimirResumen            vista previa en texto
 *   #btnImprimirConfirmar       "Imprimir"
 *   #btnImprimirCancelar        "Cancelar"
 *   #imprimirVacio              mensaje cuando no hay nada para imprimir
 *   #hojaImpresion              el papel. Oculto en pantalla, visible en impresión.
 *                               data-tipo="listado" | "empresa"
 *                               data-orientacion="apaisada" | "vertical"
 *
 * Se corre con: node tests/impresion-parques.test.mjs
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
const CONFIRMAR_JS = fs.readFileSync(path.join(RAIZ, 'public/confirmar-cambios.js'), 'utf8');

let fallas = 0;
const ok = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? '  OK   ' : '  FALLA') + ': ' + msg);
};

// ---- Datos de referencia, calculados desde parques.json ----
const delParque = (x, p) => (x.id_parque || 'guemes') === p;
const lotesDe = (p) => DATOS.lotes.filter((l) => delParque(l, p));
const empresasDe = (p) => DATOS.empresas.filter((e) => delParque(e, p));
const libresDe = (p) => lotesDe(p).filter((l) => !l.id_empresa);
const ocupacionVigente = (idLote) => DATOS.ocupaciones.find((o) => o.id_lote === idLote && o.vigente);
const nombreEmp = (id) => (DATOS.empresas.find((e) => e.id_empresa === id) || {}).nombre_empresa;

function servidor(puerto) {
  const server = http.createServer((req, res) => {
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
      '/ui-kit.css': ['text/css', UI_KIT],
      '/design-system.css': ['text/css', DESIGN_SYSTEM],
      '/confirmar-cambios.js': ['application/javascript', CONFIRMAR_JS],
    };
    if (estaticos[url]) {
      res.writeHead(200, { 'Content-Type': estaticos[url][0] });
      return res.end(estaticos[url][1]);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
  });
  return server;
}

async function abrirParques(browser, puerto, viewport) {
  const server = servidor(puerto);
  await new Promise((r) => server.listen(puerto, r));
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  // Un elemento que todavía no existe no tiene que colgar la corrida 30 s:
  // el test lo reporta como FALLA y sigue.
  page.setDefaultTimeout(2000);
  const problemas = [];
  page.on('pageerror', (e) => problemas.push('pageerror: ' + e.message));
  page.on('dialog', async (d) => { problemas.push('alert: ' + d.message()); await d.dismiss(); });
  await page.goto(`http://localhost:${puerto}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('#empresasList .emp-tile').length > 0);
  // Contador de impresiones: lo que importa es si la app manda algo al papel.
  await page.evaluate(() => { window.__impresiones = 0; window.print = () => { window.__impresiones++; }; });
  return { server, context, page, problemas };
}

async function cambiarParque(page, nombre) {
  await page.locator('#parqueSwitch [data-parque]', { hasText: nombre }).click();
  await page.waitForTimeout(200);
}

// Lee la hoja impresa como texto por filas, con la hoja en modo impresión.
async function hojaComoTexto(page) {
  await page.emulateMedia({ media: 'print' });
  const datos = await page.evaluate(() => {
    const h = document.getElementById('hojaImpresion');
    if (!h) return null;
    const visible = getComputedStyle(h).display !== 'none';
    return { visible, texto: h.innerText, filas: Array.from(h.querySelectorAll('tbody tr')).map((tr) => Array.from(tr.children).map((td) => td.innerText.trim())), html: h.outerHTML };
  });
  await page.emulateMedia({ media: 'screen' });
  return datos;
}

async function correrTodo(viewport, puerto) {
  const etiqueta = viewport.width >= 1000 ? 'DESKTOP' : 'MOBILE';
  console.log(`\n=== IMPRESIÓN PARQUES (${etiqueta} ${viewport.width}x${viewport.height}) ===`);
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const { server, context, page, problemas } = await abrirParques(browser, puerto, viewport);

  try {
    // ---------- Entradas ----------
    const btnListado = page.locator('#btnImprimirListado');
    ok(await btnListado.count() === 1, 'CA-1: existe el botón "Imprimir listado" en Empresas');
    if (await btnListado.count() === 1) {
      const visibles = await page.locator('#empresasList .emp-tile').count();
      const texto = await btnListado.innerText();
      ok(texto.includes(String(visibles)), `CA-1: el botón muestra el conteo visible (${visibles}); dice "${texto}"`);
    }

    await page.locator('#empresasList .emp-tile').first().click();
    await page.waitForTimeout(250);
    ok(await page.locator('#btnImprimirEmpresa').count() === 1, 'CA-2: con una ficha abierta aparece "Imprimir empresa"');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // ---------- Diálogo ----------
    await btnListado.click().catch(() => {});
    await page.waitForTimeout(200);
    const dialogo = page.locator('#dialogImprimir');
    ok(await dialogo.isVisible().catch(() => false), 'CA-1: "Imprimir listado" abre #dialogImprimir');

    const parqueTexto = await page.locator('#imprimirParque').innerText().catch(() => '');
    const parqueActivo = await page.evaluate(() => (document.querySelector('#parqueSwitch .active') || {}).textContent || '').catch(() => '');
    ok(parqueTexto.trim() !== '' && parqueActivo.replace(/\d+$/, '').trim() !== '' && parqueTexto.includes(parqueActivo.replace(/\d+$/, '').trim()),
      `CA-3: el diálogo nombra el parque activo ("${parqueTexto}")`);
    ok(await dialogo.isVisible().catch(() => false) && await page.locator('#dialogImprimir select, #imprimirParque input').count() === 0, 'CA-3: el parque no es editable (sin selector ni input)');

    const radioListado = page.locator('input[name=imprimirAlcance][value=listado]');
    ok(await radioListado.isChecked().catch(() => false), 'CA-1: alcance "Listado" preseleccionado desde Empresas');

    // CA-4: la vista previa y la hoja tienen que dar lo mismo.
    const resumen = await page.locator('#imprimirResumen').innerText().catch(() => '');
    const hoja0 = await hojaComoTexto(page);
    const empresasEnHoja = hoja0 && hoja0.filas.length;
    ok(resumen.includes(String(empresasEnHoja)) && empresasEnHoja > 0,
      `CA-4: la vista previa coincide con la hoja (${empresasEnHoja} filas; resumen "${resumen}")`);

    // CA-5: desmarcar un estado saca esas empresas del papel.
    const chipActiva = page.locator('.imp-chip[data-valor="Activa"]');
    if (await chipActiva.count() === 1) {
      await chipActiva.click().catch(() => {});
      await page.waitForTimeout(150);
      const hojaSin = await hojaComoTexto(page);
      const sinActivas = hojaSin && hojaSin.filas.length < empresasEnHoja;
      ok(sinActivas, `CA-5: desmarcar "Activa" saca empresas del papel (${empresasEnHoja} → ${hojaSin && hojaSin.filas.length})`);
      await chipActiva.click().catch(() => {});
      await page.waitForTimeout(100);
    } else {
      ok(false, 'CA-5: existe el chip de estado "Activa"');
    }

    // CA-6: sin estados marcados, no se puede imprimir.
    const chips = page.locator('.imp-chip');
    const cantChips = await chips.count();
    ok(cantChips === 6, `CA-6: hay 6 chips de estado (hay ${cantChips})`);
    for (let i = 0; i < cantChips; i++) {
      const c = chips.nth(i);
      if (await c.getAttribute('aria-pressed') === 'true' || await c.evaluate((el) => el.classList.contains('is-on'))) await c.click().catch(() => {});
    }
    await page.waitForTimeout(100);
    const confirmar = page.locator('#btnImprimirConfirmar');
    ok(await confirmar.isDisabled().catch(() => false), 'CA-6: sin estados marcados, "Imprimir" queda deshabilitado');
    ok((await page.locator('body').innerText()).includes('Marcá al menos un estado'), 'CA-6: aparece el aviso "Marcá al menos un estado"');
    await page.locator('#btnImprimirCancelar').click().catch(() => {});
    await page.waitForTimeout(150);

    // CA-22: cancelar no cambia los filtros de la pantalla.
    const filtroAntes = await page.locator('#filterEstadoEmpresas').inputValue();
    const visiblesAntes = await page.locator('#empresasList .emp-tile').count();
    await btnListado.click().catch(() => {});
    await page.waitForTimeout(150);
    // Sin el diálogo abierto, "Cancelar" no existe y el test no probaría nada.
    const abrioParaCancelar = await dialogo.isVisible().catch(() => false);
    await page.locator('.imp-chip[data-valor="Activa"]').click().catch(() => {});
    await page.locator('#btnImprimirCancelar').click().catch(() => {});
    await page.waitForTimeout(150);
    const filtroDespues = await page.locator('#filterEstadoEmpresas').inputValue();
    const visiblesDespues = await page.locator('#empresasList .emp-tile').count();
    ok(abrioParaCancelar && filtroAntes === filtroDespues && visiblesAntes === visiblesDespues,
      'CA-22: Cancelar no cambia el filtro ni la cantidad de empresas visibles (el diálogo tiene que abrirse para probarlo)');

    // CA-7: sin empresas con los filtros, mensaje y nada que imprimir.
    await page.fill('#searchEmpresas', 'zzzz-sin-resultados-zzzz');
    await page.waitForTimeout(250);
    await btnListado.click().catch(() => {});
    await page.waitForTimeout(150);
    const vacio = page.locator('#imprimirVacio');
    ok(await vacio.count() === 1 && (await vacio.innerText()).includes('No hay empresas con estos filtros'),
      'CA-7: sin empresas, el diálogo dice "No hay empresas con estos filtros"');
    ok(await page.locator('#btnImprimirConfirmar').isDisabled().catch(() => false), 'CA-7: sin empresas, "Imprimir" está deshabilitado');
    await page.locator('#btnImprimirCancelar').click().catch(() => {});
    await page.fill('#searchEmpresas', '');
    await page.waitForTimeout(150);

    // ---------- Listado (papel) ----------
    await btnListado.click().catch(() => {});
    await page.waitForTimeout(150);
    await page.locator('#btnImprimirConfirmar').click().catch(() => {});
    await page.waitForTimeout(150);
    const hoja = await hojaComoTexto(page);
    ok(hoja && hoja.filas.length > 0, 'hoja: se generó #hojaImpresion con filas');

    if (hoja && hoja.filas.length) {
      // CA-8: una fila por empresa, orden alfabético.
      const nombres = hoja.filas.map((f) => f[0]);
      const orden = [...nombres].sort((a, b) => a.localeCompare(b));
      ok(JSON.stringify(nombres) === JSON.stringify(orden), 'CA-8: las filas están en orden alfabético');
      const enPantalla = await page.locator('#empresasList .emp-tile-nombre').count();
      ok(nombres.length === enPantalla, `CA-8: una fila por empresa (${nombres.length} filas, ${enPantalla} visibles)`);

      // CA-9: "N lotes" o matrícula, nunca vacío.
      const lotesDeFila = (nombre) => {
        const f = hoja.filas.find((x) => x[0] === nombre);
        return f ? f[1] : null;
      };
      const empConVarios = empresasDe('guemes').find((e) => lotesDe('guemes').filter((l) => l.id_empresa === e.id_empresa).length > 1);
      if (empConVarios) {
        const n = lotesDe('guemes').filter((l) => l.id_empresa === empConVarios.id_empresa).length;
        ok(String(lotesDeFila(empConVarios.nombre_empresa) || '').includes(`${n} lotes`),
          `CA-9: "${empConVarios.nombre_empresa}" dice "${n} lotes" (dice "${lotesDeFila(empConVarios.nombre_empresa)}")`);
      } else {
        ok(false, 'CA-9: hay una empresa de Güemes con varios lotes para verificar');
      }

      // CA-10: quien alquila un lote de otro y el titular del lote alquilado.
      const ocup = DATOS.ocupaciones.find((o) => o.vigente && delParque(lotesDe('guemes').find((l) => l.id_lote === o.id_lote) || {}, 'guemes'));
      if (ocup) {
        const nomOcupante = nombreEmp(ocup.id_empresa_ocupante);
        const nomTitular = nombreEmp(ocup.id_empresa_titular);
        const filaOcup = hoja.filas.find((f) => f[0] === nomOcupante);
        ok(filaOcup && filaOcup[1].includes(nomTitular),
          `CA-10: "${nomOcupante}" dice que alquila lote de "${nomTitular}" (dice "${filaOcup && filaOcup[1]}")`);
        const filaTit = hoja.filas.find((f) => f[0] === nomTitular);
        ok(filaTit && filaTit[1].includes('Alquilado a') && filaTit[1].includes(nomOcupante),
          `CA-10: "${nomTitular}" muestra "Alquilado a ${nomOcupante}"`);
      } else {
        ok(false, 'CA-10: hay un lote alquilado de Güemes para verificar');
      }

      // CA-11: ningún campo de contacto vacío.
      const vacias = hoja.filas.flatMap((f) => f).filter((c) => c === '');
      ok(vacias.length === 0, `CA-11: ninguna celda vacía (${vacias.length} vacías)`);

      // CA-12: situación deducida con "*" y nota al pie.
      const deducidas = empresasDe('guemes').filter((e) => !e.situacion && lotesDe('guemes').some((l) => l.id_empresa === e.id_empresa && ['Activa', 'Sin actividad', 'En construcción'].includes(l.estado)));
      if (deducidas.length) {
        const fila = hoja.filas.find((f) => f[0].includes(deducidas[0].nombre_empresa));
        ok(fila && fila.join(' ').includes('*'), `CA-12: "${deducidas[0].nombre_empresa}" lleva "*" (situación deducida)`);
        ok(hoja.texto.includes('Situación deducida del estado de sus lotes'), 'CA-12: aparece la nota al pie de situación deducida');
      } else {
        ok(false, 'CA-12: hay empresas con situación deducida de Güemes para verificar');
      }
    } else {
      for (const c of ['CA-8: orden alfabético', 'CA-8: una fila por empresa', 'CA-9: "N lotes"', 'CA-10: alquiler', 'CA-11: sin celdas vacías', 'CA-12: situación deducida']) {
        ok(false, c + ' (no se verifica: no hay hoja impresa)');
      }
    }

    // CA-13 / CA-14: lotes libres en sección aparte.
    const libres = libresDe('guemes');
    const seccion = page.locator('#hojaImpresion .hoja-lotes-libres');
    ok(await seccion.count() === 1, 'CA-13: existe la sección de lotes libres en el papel');
    if (await seccion.count() === 1) {
      const t = await seccion.innerText();
      ok(t.includes(`Lotes libres (${libres.length})`), `CA-13: título "Lotes libres (${libres.length})" (dice "${t.split('\n')[0]}")`);
      const sinSuperficie = libres.filter((l) => l.superficie_m2 == null);
      if (sinSuperficie.length) {
        ok(t.includes('A revisar'), 'CA-14: lote libre sin superficie dice "A revisar"');
      } else {
        ok(false, 'CA-14: hay lotes libres sin superficie en Güemes para verificar (o ajustar el caso)');
      }
    } else {
      ok(false, 'CA-14: no se verifica "A revisar" (no hay sección de lotes libres)');
    }

    // CA-15: encabezado de tabla repetido en cada hoja.
    const repite = await page.evaluate(() => {
      const thead = document.querySelector('#hojaImpresion table thead');
      return !!thead && getComputedStyle(thead).display === 'table-header-group';
    });
    ok(repite, 'CA-15: el encabezado de la tabla es table-header-group (se repite en cada hoja)');
    const filaPartida = await page.evaluate(() => {
      const trs = Array.from(document.querySelectorAll('#hojaImpresion tbody tr'));
      return trs.some((tr) => getComputedStyle(tr).breakInside !== 'avoid');
    });
    const cantFilas = await page.evaluate(() => document.querySelectorAll('#hojaImpresion tbody tr').length);
    ok(cantFilas > 0 && !filaPartida, `CA-15: ninguna fila tiene permitido cortarse entre hojas (${cantFilas} filas)`);

    // CA-20: listado apaisado.
    const orient = await page.evaluate(() => (document.getElementById('hojaImpresion') || {}).dataset || {});
    ok(orient.tipo === 'listado' && orient.orientacion === 'apaisada', 'CA-20: el listado sale apaisado (data-orientacion="apaisada")');

    // CA-19 / CA-21: en impresión, solo el papel; blanco y negro.
    await page.emulateMedia({ media: 'print' });
    const limpio = await page.evaluate(() => {
      const visible = (sel) => { const el = document.querySelector(sel); return !!el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden'; };
      return {
        diálogo: visible('#dialogImprimir'),
        barra: visible('.app-header, .header-global'),
        botones: visible('#btnImprimirListado'),
        papel: visible('#hojaImpresion'),
      };
    });
    ok(!limpio.diálogo && !limpio.barra && !limpio.botones && limpio.papel, 'CA-19: en impresión solo sale el papel (sin diálogo, barra ni botones)');
    const color = await page.evaluate(() => {
      const malos = [];
      document.querySelectorAll('#hojaImpresion, #hojaImpresion *').forEach((el) => {
        const c = getComputedStyle(el).color.match(/\d+/g);
        if (c && !(c[0] === c[1] && c[1] === c[2])) malos.push(el.tagName + ':' + getComputedStyle(el).color);
      });
      return malos;
    });
    const papelExiste = await page.evaluate(() => !!document.querySelector('#hojaImpresion tbody tr'));
    ok(papelExiste && color.length === 0, `CA-21: texto en escala de grises (${color.length} con color: ${color.slice(0, 2).join(', ')}; papel ${papelExiste ? 'existe' : 'no existe'})`);
    await page.emulateMedia({ media: 'screen' });

    // CA-23: el menú y Ctrl+P abren el diálogo, no imprimen directo.
    await page.click('#btnMenu');
    await page.waitForTimeout(150);
    await page.locator('.app-menu__item', { hasText: 'Imprimir' }).click().catch(() => {});
    await page.waitForTimeout(200);
    ok(await page.locator('#dialogImprimir').isVisible().catch(() => false) && await page.evaluate(() => window.__impresiones) === 0,
      'CA-23: "Imprimir..." del menú abre el diálogo y no manda nada al papel');
    await page.locator('#btnImprimirCancelar').click().catch(() => {});
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await page.keyboard.press('Control+p');
    await page.waitForTimeout(200);
    ok(await page.locator('#dialogImprimir').isVisible().catch(() => false) && await page.evaluate(() => window.__impresiones) === 0,
      'CA-23: Ctrl+P abre el diálogo y no imprime directo');
    await page.locator('#btnImprimirCancelar').click().catch(() => {});
    await page.waitForTimeout(150);

    // ---------- Ficha (papel) ----------
    // Abrimos la primera empresa de Güemes con varios lotes.
    const empresaFicha = empresasDe('guemes').find((e) => lotesDe('guemes').filter((l) => l.id_empresa === e.id_empresa).length > 1) || empresasDe('guemes')[0];
    await page.locator('#empresasList .emp-tile', { hasText: empresaFicha.nombre_empresa }).first().click();
    await page.waitForTimeout(250);
    await page.locator('#btnImprimirEmpresa').click().catch(() => {});
    await page.waitForTimeout(150);
    const radioEmpresa = page.locator('input[name=imprimirAlcance][value=empresa]');
    ok(await radioEmpresa.isChecked().catch(() => false), 'CA-2: alcance "Solo esta empresa" preseleccionado desde la ficha');
    await page.locator('#btnImprimirConfirmar').click().catch(() => {});
    await page.waitForTimeout(150);
    const ficha = await hojaComoTexto(page);
    ok(ficha && ficha.html.includes('data-tipo="empresa"') && ficha.html.includes('data-orientacion="vertical"'),
      'CA-20: la ficha sale vertical (data-tipo="empresa", data-orientacion="vertical")');
    if (ficha) {
      // CA-16: una fila por matrícula cuando hay varias.
      const conVarias = lotesDe('guemes').find((l) => l.id_empresa === empresaFicha.id_empresa && Array.isArray(l.matriculas) && l.matriculas.length > 1);
      if (conVarias) {
        const n = conVarias.matriculas.length;
        const filas = (ficha.html.match(new RegExp(conVarias.matriculas[0].matricula, 'g')) || []).length;
        ok(filas >= 1 && ficha.texto.includes(String(conVarias.matriculas[1].matricula)),
          `CA-16: el lote con ${n} matrículas las muestra todas en la ficha`);
      } else {
        ok(false, 'CA-16: hay un lote con varias matrículas en Güemes para verificar');
      }

      // CA-17: contacto incompleto, texto explícito.
      const sinTel = !empresaFicha.telefono;
      const sinMail = !empresaFicha.mail;
      if (sinTel || sinMail) {
        ok(ficha.texto.includes(sinTel ? 'Sin teléfono cargado' : 'Sin mail cargado'), 'CA-17: el campo vacío dice "Sin [campo] cargado"');
      } else {
        ok(false, 'CA-17: la empresa de ficha no tiene contacto vacío (elegir otra para verificar)');
      }

      // CA-18: tres bloques.
      const bloques = ['Empresa', 'Lotes', 'Contacto'].every((t) => ficha.texto.includes(t));
      ok(bloques, 'CA-18: la ficha tiene los bloques Empresa, Lotes y Contacto');
    } else {
      for (const c of ['CA-16: lote con varias matrículas', 'CA-17: contacto con "Sin [campo] cargado"', 'CA-18: bloques Empresa, Lotes, Contacto']) {
        ok(false, c + ' (no se verifica: no hay ficha impresa)');
      }
    }
    await page.emulateMedia({ media: 'screen' });

    // ---------- Parque separado (regla de la especificación) ----------
    // Cambiar de parque no deja restos de Güemes en el papel de Salta.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const hayElSalta = await page.locator('#parqueSwitch [data-parque]', { hasText: 'Salta' }).count();
    if (hayElSalta) {
      await cambiarParque(page, 'Salta');
      await page.locator('#btnImprimirListado').click().catch(() => {});
      await page.waitForTimeout(150);
      await page.locator('#btnImprimirConfirmar').click().catch(() => {});
      await page.waitForTimeout(150);
      const hojaSalta = await hojaComoTexto(page);
      const nombresSalta = empresasDe('salta').map((e) => e.nombre_empresa);
      const soloSalta = hojaSalta && hojaSalta.filas.every((f) => nombresSalta.includes(f[0]));
      ok(soloSalta && hojaSalta.filas.length > 0, 'parque: el listado de Salta tiene filas y ninguna es de Güemes');
      ok(hojaSalta && hojaSalta.texto.includes('Salta'), 'parque: el encabezado del papel de Salta dice "Salta"');
    } else {
      ok(false, 'parque: existe el selector de parque con "Salta"');
    }

    // ---------- Borde: el papel de Salta tiene que poder con ~150 filas ----------
    if (hayElSalta) {
      const cant = (await page.evaluate(() => document.querySelectorAll('#hojaImpresion tbody tr').length));
      ok(cant === empresasDe('salta').filter((e) => DATOS.lotes.some((l) => l.id_empresa === e.id_empresa) || DATOS.ocupaciones.some((o) => o.vigente && o.id_empresa_ocupante === e.id_empresa)).length || cant > 100,
        `borde: el listado de Salta tiene todas sus empresas en el papel (${cant} filas)`);
    }

    ok(problemas.length === 0, 'sin errores de página ni diálogos nativos' + (problemas.length ? ': ' + problemas.join(' | ') : ''));
  } catch (e) {
    ok(false, 'excepción durante el recorrido: ' + e.message);
  } finally {
    await browser.close();
    server.close();
  }
}

await correrTodo({ width: 1440, height: 900 }, 8780);
await correrTodo({ width: 390, height: 844 }, 8781);

console.log(fallas === 0 ? '\nImpresión Parques: todos los criterios OK' : `\nImpresión Parques: ${fallas} fallas`);
process.exit(fallas === 0 ? 0 : 1);
