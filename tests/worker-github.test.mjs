// Tests del Worker sobre la capa de GitHub: 409 de Resoluciones, ETag/304,
// lectura de archivos > 1 MB por blob y escritura grande por Git Data.
// Mock de fetch (sin red). Se corre con `node tests/worker-github.test.mjs`.
import worker from '../worker.js';

let fallas = 0;
const assert = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? 'OK:   ' : 'FALLA: ') + msg);
};

const originalFetch = global.fetch;
const ENV = { GITHUB_TOKEN: 'fake', ASSETS: { fetch: async () => new Response('x') } };
const b64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
const json = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...headers } });

// Registra cada llamada a GitHub (método, url, cuerpo y cabeceras).
let gh = [];
function mockGitHub(handler) {
  gh = [];
  global.fetch = async (url, opts = {}) => {
    const rec = { url: String(url), method: opts.method || 'GET', body: opts.body, headers: opts.headers || {} };
    gh.push(rec);
    return handler(rec);
  };
}

// ---------------------------------------------------------------------------
// Resoluciones: 409 con _baseSha (mismo protocolo que Seguimiento y Parques)
// ---------------------------------------------------------------------------
async function testResolucionesConflicto409() {
  mockGitHub((r) => {
    if (r.method === 'GET') return json({ sha: 'sha-actual', content: b64({ resoluciones: [{ id: 'r1' }] }) });
    if (r.method === 'PUT') return json({ content: { sha: 'nuevo' } });
    throw new Error('metodo inesperado ' + r.method);
  });
  const post = (base) => worker.fetch(new Request('https://x.workers.dev/api/sync-resoluciones', {
    method: 'POST', body: JSON.stringify({ resoluciones: [], _baseSha: base })
  }), ENV);

  const viejo = await post('sha-viejo');
  const dv = await viejo.json();
  assert(viejo.status === 409 && dv.error === 'conflicto', '/api/sync-resoluciones responde 409 si la base quedó vieja');
  assert(dv.actual.resoluciones[0].id === 'r1' && dv.actual._meta.sha === 'sha-actual', 'el 409 trae el contenido actual y su sha para fusionar');
  assert(!gh.some((r) => r.method === 'PUT'), 'con conflicto no se escribe nada');

  gh = [];
  const ok = await post('sha-actual');
  const dok = await ok.json();
  assert(ok.status === 200 && dok.sha === 'nuevo', '/api/sync-resoluciones con la base al día guarda y devuelve el sha nuevo');
}

// ---------------------------------------------------------------------------
// ETag: un GET o un sondeo sin cambios vuelve como 304 y se reenvía el ETag
// ---------------------------------------------------------------------------
async function testEtagSinCambios() {
  // 1. /api/version-cartas: el If-None-Match del cliente llega a GitHub; si
  //    GitHub dice 304, el Worker dice 304 (no consume cuota).
  mockGitHub(() => new Response(null, { status: 304, headers: { ETag: '"listado-1"' } }));
  let resp = await worker.fetch(new Request('https://x.workers.dev/api/version-cartas', {
    headers: { 'If-None-Match': '"listado-1"' }
  }), ENV);
  assert(gh[0].headers['If-None-Match'] === '"listado-1"', 'el sondeo reenvía If-None-Match a GitHub');
  assert(resp.status === 304, 'sondeo sin cambios responde 304');
  assert(resp.headers.get('ETag') === '"listado-1"', 'el 304 devuelve el ETag para la próxima vez');

  // 2. /api/version-cartas con cambios: 200 + la versión + el ETag nuevo.
  mockGitHub(() => json([{ name: 'cartas-intencion.json', sha: 'blob-2' }], 200, { ETag: '"listado-2"' }));
  resp = await worker.fetch(new Request('https://x.workers.dev/api/version-cartas', {
    headers: { 'If-None-Match': '"listado-1"' }
  }), ENV);
  const d = await resp.json();
  assert(resp.status === 200 && d.version === 'blob-2' && resp.headers.get('ETag') === '"listado-2"',
    'sondeo con cambios responde 200, la versión y el ETag nuevo');

  // 3. GET /api/sync-cartas sin cambios: 304.
  mockGitHub(() => new Response(null, { status: 304, headers: { ETag: '"archivo-1"' } }));
  resp = await worker.fetch(new Request('https://x.workers.dev/api/sync-cartas', {
    headers: { 'If-None-Match': '"archivo-1"' }
  }), ENV);
  assert(gh[0].headers['If-None-Match'] === '"archivo-1"', 'GET reenvía If-None-Match a GitHub');
  assert(resp.status === 304, 'GET de Proyectos sin cambios responde 304');

  // 4. Sin If-None-Match no se manda la cabecera a GitHub (GET normal).
  mockGitHub(() => json({ sha: 's', content: b64({ expedientes: [] }) }, 200, { ETag: '"x"' }));
  await worker.fetch(new Request('https://x.workers.dev/api/sync-cartas'), ENV);
  assert(gh[0].headers['If-None-Match'] === undefined, 'sin If-None-Match del cliente, GitHub recibe un GET normal');
}

// ---------------------------------------------------------------------------
// Archivo de más de 1 MB: Contents no devuelve el contenido; se lee el blob
// ---------------------------------------------------------------------------
async function testLecturaPorBlobArchivoGrande() {
  const grande = { resoluciones: [{ id: 'r1', contenido: 'ñandú '.repeat(200000) }] };
  mockGitHub((r) => {
    if (r.url.includes('/git/blobs/blob-grande')) return json({ content: b64(grande), encoding: 'base64' });
    if (r.url.includes('/contents/resoluciones.json')) {
      return json({ encoding: 'none', content: '', sha: 'blob-grande', size: 1500000 });
    }
    throw new Error('url inesperada ' + r.url);
  });
  const resp = await worker.fetch(new Request('https://x.workers.dev/api/sync-resoluciones'), ENV);
  const data = await resp.json();
  assert(resp.status === 200 && data.resoluciones[0].contenido.startsWith('ñandú'),
    'con el archivo arriba de 1 MB, el GET lee el blob y conserva tildes/ñ');
  assert(gh.some((r) => r.url.includes('/git/blobs/blob-grande')), 'el Worker pidió el blob cuando Contents no dio contenido');
}

// ---------------------------------------------------------------------------
// Escritura grande por Git Data: sin PUT de Contents, con re-chequeo del sha
// ---------------------------------------------------------------------------
const GRANDE = () => ({ resoluciones: Array.from({ length: 1100 }, (_, i) => ({ id: 'r' + i, contenido: 'x'.repeat(1000) })) });

async function testEscrituraGrandeGitData() {
  let patches = 0;
  mockGitHub((r) => {
    if (r.url.endsWith('/git/ref/heads/main')) return json({ object: { sha: 'cabeza' } });
    if (r.url.includes('/git/commits/cabeza')) return json({ tree: { sha: 'arbol-base' } });
    if (r.url.includes('/contents/resoluciones.json')) return json({ sha: 'sha-1', encoding: 'base64', content: b64({}) });
    if (r.url.endsWith('/git/blobs') && r.method === 'POST') return json({ sha: 'blob-nuevo' }, 201);
    if (r.url.endsWith('/git/trees') && r.method === 'POST') return json({ sha: 'arbol-nuevo' }, 201);
    if (r.url.endsWith('/git/commits') && r.method === 'POST') return json({ sha: 'commit-nuevo' }, 201);
    if (r.url.includes('/git/refs/heads/main') && r.method === 'PATCH') {
      patches++;
      // La rama se movió una vez mientras escribíamos: el primer PATCH falla y se reintenta.
      return patches === 1 ? json({ message: 'not a fast forward' }, 422) : json({ ref: 'refs/heads/main' }, 200);
    }
    throw new Error('url inesperada ' + r.method + ' ' + r.url);
  });
  const resp = await worker.fetch(new Request('https://x.workers.dev/api/sync-resoluciones', {
    method: 'POST', body: JSON.stringify(Object.assign({ _baseSha: 'sha-1' }, GRANDE()))
  }), ENV);
  const data = await resp.json();
  assert(resp.status === 200 && data.sha === 'blob-nuevo', 'archivo grande: se escribe y devuelve el sha nuevo (' + resp.status + ')');
  assert(!gh.some((r) => r.method === 'PUT'), 'archivo grande: no se usa PUT de Contents');
  assert(patches === 2, 'si la rama se movió, se reintenta el ref (' + patches + ' PATCH)');
  const arbol = gh.find((r) => r.url.endsWith('/git/trees') && r.method === 'POST');
  const cuerpoArbol = JSON.parse(arbol.body);
  assert(cuerpoArbol.base_tree === 'arbol-base' && cuerpoArbol.tree[0].path === 'resoluciones.json',
    'el árbol nuevo parte del árbol actual y solo cambia resoluciones.json');
}

async function testEscrituraGrandeConflictoSinEscribir() {
  // El sha que el cliente esperaba coincide al principio, pero el archivo
  // cambia antes de la escritura: no se escribe nada y se responde 409.
  let lecturas = 0;
  mockGitHub((r) => {
    if (r.url.includes('/contents/resoluciones.json')) {
      lecturas++;
      return json({ sha: lecturas === 1 ? 'sha-1' : 'sha-2', encoding: 'base64', content: b64({ resoluciones: [] }) });
    }
    if (r.url.endsWith('/git/ref/heads/main')) return json({ object: { sha: 'cabeza' } });
    if (r.url.includes('/git/commits/cabeza')) return json({ tree: { sha: 'arbol' } });
    throw new Error('no debería escribir: ' + r.method + ' ' + r.url);
  });
  const resp = await worker.fetch(new Request('https://x.workers.dev/api/sync-resoluciones', {
    method: 'POST', body: JSON.stringify(Object.assign({ _baseSha: 'sha-1' }, GRANDE()))
  }), ENV);
  const data = await resp.json();
  assert(resp.status === 409 && data.actual && data.actual._meta.sha === 'sha-2',
    'si el archivo cambia durante una escritura grande, 409 con el contenido actual');
  assert(!gh.some((r) => r.url.includes('/git/blobs') && r.method === 'POST'), 'en ese caso no se sube ningún blob');
}

try {
  await testResolucionesConflicto409();
  await testEtagSinCambios();
  await testLecturaPorBlobArchivoGrande();
  await testEscrituraGrandeGitData();
  await testEscrituraGrandeConflictoSinEscribir();
} finally {
  global.fetch = originalFetch;
}
console.log(fallas === 0 ? '\nTodos los tests del Worker sobre GitHub pasaron.' : `\n${fallas} falla(s) en el Worker sobre GitHub.`);
process.exit(fallas === 0 ? 0 : 1);
