/*
 * Ataque hostil al Worker (sin red: GitHub simulado).
 *
 * Qué intenta:
 *  1. Saltarse la clave (X-Clave) con variantes de ruta, método y cabecera.
 *  2. Sacar información por /api/health sin clave.
 *  3. Mandar un cuerpo gigante para agotar el Worker.
 *  4. Mandar JSON malicioso (__proto__, tipos cruzados, _baseSha raro).
 *
 * Cada caso dice qué esperamos. Si el Worker lo deja pasar, es una falla.
 */
import worker from '../worker.js';

let fallas = 0;
const ok = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? 'OK:   ' : 'FALLA: ') + msg);
};

const originalFetch = global.fetch;
let github = [];
function mockGitHub() {
  github = [];
  global.fetch = async (url, opts = {}) => {
    github.push({ url: String(url), method: opts.method || 'GET' });
    if (String(url).includes('/contents?ref')) return new Response('[]', { status: 200 });
    if (String(url).includes('/git/')) return new Response('{}', { status: 200 });
    return new Response(JSON.stringify({ sha: 's1', content: Buffer.from('{"expedientes":[],"resoluciones":[],"empresas":[],"lotes":[],"ocupaciones":[],"reservas":[]}').toString('base64') }), { status: 200 });
  };
}
const CLAVE = 'clave-larga-de-prueba-123456';
const ENV_CON_CLAVE = { GITHUB_TOKEN: 'fake', APP_CLAVE: CLAVE, ASSETS: { fetch: async () => new Response('estatico') } };
const RUTAS_PROTEGIDAS = ['/api/sync', '/api/sync-resoluciones', '/api/sync-parques', '/api/sync-cartas', '/api/version-cartas'];

async function main() {
  // 1. Bypass de la clave con variantes de ruta, método y cabecera.
  mockGitHub();
  const variantes = [
    ...RUTAS_PROTEGIDAS.map((r) => r + '/'),
    ...RUTAS_PROTEGIDAS.map((r) => r.toUpperCase()),
    ...RUTAS_PROTEGIDAS.map((r) => r + '?clave=' + CLAVE),
    ...RUTAS_PROTEGIDAS.map((r) => '/api/%73ync' + r.slice(4)),
    ...RUTAS_PROTEGIDAS.map((r) => '//' + r.slice(1)),
    '/api/sync-resoluciones/../sync'
  ];
  let bypass = [];
  for (const ruta of variantes) {
    github = [];
    const r = await worker.fetch(new Request('https://x.workers.dev' + ruta, { method: 'GET' }), ENV_CON_CLAVE);
    // Si la respuesta toca GitHub sin clave, es un bypass. Un 404 o estático sin GitHub es aceptable.
    if (github.length > 0 && r.status !== 401) bypass.push(ruta + ' → ' + r.status);
  }
  ok(bypass.length === 0, 'sin clave, ninguna variante de ruta llega a GitHub' + (bypass.length ? ': ' + bypass.join(' | ') : ''));

  // Métodos inusuales sobre rutas protegidas: sin clave, 401, nunca llegan al cuerpo.
  for (const metodo of ['HEAD', 'OPTIONS', 'PUT', 'DELETE', 'PATCH']) {
    github = [];
    const r = await worker.fetch(new Request('https://x.workers.dev/api/sync', { method: metodo, body: metodo === 'PUT' ? '{}' : undefined }), ENV_CON_CLAVE);
    ok(r.status === 401 && github.length === 0, `${metodo} sin clave en /api/sync: 401 y sin GitHub (dio ${r.status})`);
  }

  // Cabeceras de clave malas: vacía, con espacios, con el prefijo de la clave.
  for (const valor of ['', ' ', CLAVE.slice(0, 5), CLAVE + 'x', CLAVE.toUpperCase()]) {
    github = [];
    const r = await worker.fetch(new Request('https://x.workers.dev/api/sync', { headers: { 'X-Clave': valor } }), ENV_CON_CLAVE);
    ok(r.status === 401 && github.length === 0, `clave "${valor.slice(0, 8)}…" rechazada sin tocar GitHub (dio ${r.status})`);
  }

  // 2. Información por /api/health sin clave.
  // `largo_token` revela el largo exacto del secreto y `claves_env` los nombres de
  // las variables: son datos de configuración que no deberían salir sin clave.
  mockGitHub();
  const h = await worker.fetch(new Request('https://x.workers.dev/api/health'), {
    GITHUB_TOKEN: 'ghp_ejemplo_de_token_largo', APP_CLAVE: CLAVE, ASSETS: { fetch: async () => new Response('x') }
  });
  const dh = await h.json();
  ok(!('largo_token' in dh), '/api/health no revela el largo del token (largo_token)');
  ok(!('claves_env' in dh), '/api/health no lista los nombres de las variables de entorno (claves_env)');

  // 3. Cuerpo gigante: el Worker tiene que cortar antes de leerlo entero.
  mockGitHub();
  const gigante = JSON.stringify({ resoluciones: [{ id: 'x', contenido: 'a'.repeat(6 * 1024 * 1024) }] });
  const rg = await worker.fetch(new Request('https://x.workers.dev/api/sync-resoluciones', {
    method: 'POST', headers: { 'Content-Length': String(gigante.length) }, body: gigante
  }), { GITHUB_TOKEN: 'fake', ASSETS: { fetch: async () => new Response('x') } });
  ok(rg.status === 413 && github.length === 0, `cuerpo de 6 MB se rechaza con 413 y no llega a GitHub (dio ${rg.status})`);

  // 4. JSON malicioso.
  mockGitHub();
  const env = { GITHUB_TOKEN: 'fake', ASSETS: { fetch: async () => new Response('x') } };
  const post = (cuerpo) => worker.fetch(new Request('https://x.workers.dev/api/sync-resoluciones', { method: 'POST', body: cuerpo }), env);

  const proto = await post('{"resoluciones":[],"__proto__":{"polucion":true}}');
  ok(({}).polucion === undefined, 'un __proto__ en el cuerpo no contamina objetos del Worker');
  ok(proto.status === 200 || proto.status === 422, `__proto__ no rompe el POST (dio ${proto.status})`);

  const cruzado = await post('{"resoluciones":"no-es-array"}');
  ok(cruzado.status === 422, 'resoluciones como texto se rechaza con 422');

  const base = await post('{"resoluciones":[],"_baseSha":{"x":1}}');
  ok(base.status === 409 || base.status === 200, `_baseSha como objeto no se acepta como sha válido (dio ${base.status})`);

  const basura = await post('no es json {{{');
  ok(basura.status === 400, 'cuerpo que no es JSON se rechaza con 400');

  // 5. Clickjacking: una página ajena no puede meter las pantallas en un iframe.
  const html = await worker.fetch(new Request('https://x.workers.dev/seguimiento.html'), {
    ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }) }
  });
  ok(html.headers.get('X-Frame-Options') === 'DENY' && html.headers.get('Content-Security-Policy') === "frame-ancestors 'none'",
    'el HTML sale con X-Frame-Options DENY y frame-ancestors none (anti-clickjacking)');
  ok(html.headers.get('X-Content-Type-Options') === 'nosniff', 'todo sale con X-Content-Type-Options nosniff');

  global.fetch = originalFetch;
  console.log(fallas === 0 ? '\nEl Worker resistió el ataque hostil.' : `\n${fallas} falla(s) en el ataque hostil al Worker.`);
  process.exit(fallas === 0 ? 0 : 1);
}
main().catch((e) => { global.fetch = originalFetch; console.error(e); process.exit(1); });
