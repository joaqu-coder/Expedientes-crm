// Calendario de feriados compartido (public/calendario.js). Sin navegador:
// verifica la tabla contra las reglas y que Seguimiento y Proyectos la usen.
//
// Reglas:
//  - Viernes Santo (Pascua − 2) y Carnaval (Pascua − 47 y − 48) salen de Pascua.
//  - Trasladables (17/6, 17/8, 12/10, 20/11), Ley 27.399: martes y miércoles
//    pasan al lunes anterior; jueves y viernes, al lunes siguiente; fin de
//    semana no se mueve.
//  - Fijos (1/1, 24/3, 2/4, 1/5, 25/5, 9/7, 8/12, 25/12) caen siempre igual.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fallas = 0;
const ok = (cond, msg) => {
  if (!cond) fallas++;
  console.log((cond ? 'OK:   ' : 'FALLA: ') + msg);
};

// Carga el archivo como lo hace el navegador (window global).
const ventana = {};
vm.runInNewContext(fs.readFileSync(path.join(RAIZ, 'public/calendario.js'), 'utf8'), { window: ventana });
const FERIADOS = ventana.CALENDARIO.FERIADOS;
const set = new Set(FERIADOS);

// Pascua (Meeus/Jones/Butcher) en UTC, para no depender de la zona horaria.
function pascua(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, mes - 1, dia));
}
const iso = (d) => d.toISOString().slice(0, 10);
const dia = (ms) => new Date(ms);
const sumar = (d, n) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n));

const ANIOS = [2024, 2025, 2026, 2027, 2028];

// 1. Forma: ordenada, sin repetidos, formato ISO válido, y cubre todos los años.
ok(FERIADOS.length > 0 && FERIADOS.every((f) => /^\d{4}-\d{2}-\d{2}$/.test(f)), 'todas las fechas tienen formato AAAA-MM-DD');
ok(new Set(FERIADOS).size === FERIADOS.length, 'sin fechas repetidas');
ok(FERIADOS.every((f, i) => i === 0 || FERIADOS[i - 1] < f), 'la lista está ordenada');
ok(ANIOS.every((y) => FERIADOS.some((f) => f.startsWith(String(y)))), 'la tabla cubre 2024 a 2028');
ok(Object.isFrozen(ventana.CALENDARIO) && Object.isFrozen(ventana.CALENDARIO.FERIADOS), 'la tabla no se puede modificar desde afuera');

// 2. Pascua: Viernes Santo y Carnaval.
for (const y of ANIOS) {
  const p = pascua(y);
  const vs = iso(sumar(p, -2)), car1 = iso(sumar(p, -47)), car2 = iso(sumar(p, -48));
  ok(set.has(vs), `${y}: Viernes Santo ${vs} está en la tabla`);
  ok(set.has(car1) && set.has(car2), `${y}: Carnaval ${car1} y ${car2} están en la tabla`);
}
ok(set.has('2026-04-03') && !set.has('2026-04-17'), '2026: Viernes Santo es el 3/4 (no el 17/4 que tenía Proyectos)');

// 3. Fijos y trasladables por la Ley 27.399.
const FIJOS = ['01-01', '03-24', '04-02', '05-01', '05-25', '07-09', '12-08', '12-25'];
const TRASLADABLES = ['06-17', '08-17', '10-12', '11-20'];
for (const y of ANIOS) {
  for (const f of FIJOS) ok(set.has(`${y}-${f}`), `${y}: feriado fijo ${f}`);
  for (const f of TRASLADABLES) {
    const original = new Date(`${y}-${f}T00:00:00Z`);
    const dsem = original.getUTCDay(); // 0 domingo … 6 sábado
    let esperado;
    if (dsem === 2 || dsem === 3) esperado = sumar(original, -(dsem - 1));      // mar/mié → lunes anterior
    else if (dsem === 4 || dsem === 5) esperado = sumar(original, 8 - dsem);     // jue/vie → lunes siguiente
    else esperado = original;                                                     // lunes, sáb o dom: no se mueve (sábado/domingo no restan)
    const esperadoIso = iso(esperado);
    const esFinde = dsem === 0 || dsem === 6;
    ok(set.has(esperadoIso), `${y}: trasladable ${f} cae en ${esperadoIso}`);
    if (!esFinde && esperadoIso !== iso(original)) {
      ok(!set.has(`${y}-${f}`), `${y}: el ${f} original (movido) no quedó en la tabla`);
    }
  }
}

// 4. Las dos apps leen el mismo archivo y no tienen una tabla propia.
const seg = fs.readFileSync(path.join(RAIZ, 'public/seguimiento.html'), 'utf8');
const pro = fs.readFileSync(path.join(RAIZ, 'public/proyectos.html'), 'utf8');
const sw = fs.readFileSync(path.join(RAIZ, 'public/sw.js'), 'utf8');
ok(seg.includes('src="/calendario.js"') && seg.includes('src="/plazos.js"') && fs.readFileSync(path.join(RAIZ, 'public/plazos.js'), 'utf8').includes('window.CALENDARIO.FERIADOS'), 'Seguimiento carga calendario.js y usa su tabla');
ok(pro.includes('src="/calendario.js"') && pro.includes('window.CALENDARIO.FERIADOS'), 'Proyectos carga calendario.js y usa su tabla');
ok(!/const FERIADOS = \[\s*"\d{4}-/.test(seg) && !/var FERIADOS = \[\s*"\d{4}-/.test(pro), 'ninguna página mantiene una lista de feriados propia');
ok(sw.includes("'/calendario.js'"), 'sw.js sirve calendario.js network-first (un cambio de fecha no puede quedar en caché)');

console.log(fallas === 0 ? '\nCalendario compartido: todos los tests pasaron.' : `\n${fallas} falla(s) en el calendario.`);
process.exit(fallas === 0 ? 0 : 1);
