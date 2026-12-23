/* plazos.js — plazos en días hábiles y días sin movimiento de un expediente.
 *
 * Lo usan Seguimiento (el listado) y Hoy (la portada). Salió de seguimiento.html
 * el 2026-12-23 para que las dos pantallas cuenten igual: con dos copias, un
 * expediente podía figurar «para mover» en una y no en la otra.
 * Necesita calendario.js cargado antes.
 */
const FERIADOS = window.CALENDARIO.FERIADOS;
const PLAZO_MAX_DIAS = 999;

// ===== FUNCIONES DE CÁLCULO =====
// Las fechas 'YYYY-MM-DD' se manejan SIEMPRE como fecha local. new Date('2026-10-02')
// se interpreta como UTC y en Argentina (UTC-3) cae el día anterior, lo que corría
// el fin de semana un día y daba plazos mal calculados.
function parsearFecha(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(str);
}

function fechaISO(fecha) {
  const y = fecha.getFullYear();
  const m = String(fecha.getMonth() + 1).padStart(2, '0');
  const d = String(fecha.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function esFinDeSemana(fecha) {
  const day = fecha.getDay();
  return day === 0 || day === 6;
}

// Set, no includes(): esFeriado corre una vez por día del plazo, y el
// cambio de pestaña recalcula todos los expedientes.
const FERIADOS_SET = new Set(FERIADOS);
function esFeriado(fecha) {
  return FERIADOS_SET.has(fechaISO(fecha));
}

function esHabil(fecha) {
  return !esFinDeSemana(fecha) && !esFeriado(fecha);
}

function calcularFechaFin(fechaInicio, diasPlazo) {
  let fecha = parsearFecha(fechaInicio);
  let diasContados = 0;
  diasPlazo = Math.min(diasPlazo, PLAZO_MAX_DIAS); // un dato viejo o ajeno sin tope no cuelga el render

  while (diasContados < diasPlazo) {
    fecha.setDate(fecha.getDate() + 1);
    if (esHabil(fecha)) diasContados++;
  }

  return fecha;
}

function hoyLocal() {
  const h = new Date();
  h.setHours(0, 0, 0, 0);
  return h;
}

// Días hábiles en el intervalo (desde, hasta].
function diasHabilesEntre(desde, hasta) {
  let n = 0;
  const f = new Date(desde);
  while (f < hasta) {
    f.setDate(f.getDate() + 1);
    if (esHabil(f)) n++;
  }
  return n;
}

// Estado del plazo de un expediente. Distingue "vence hoy" de "vencido", que antes
// se confundían (ambos daban 0 días).
// Cada cambio de pestaña, búsqueda o filtro vuelve a calcular el plazo de
// TODOS los expedientes, y el cálculo camina día por día. El resultado solo
// depende de (fecha de inicio, días, hoy), así que se guarda por esa clave:
// cambiar de pestaña pasa de ~300 ms a casi nada con 400 expedientes.
// Cambia solo al cambiar de día (la clave incluye hoy).
const CACHE_PLAZO = new Map();
function calcularPlazo(fechaInicio, diasPlazo, hoy = hoyLocal()) {
  const clave = fechaInicio + '|' + diasPlazo + '|' + fechaISO(hoy);
  const previo = CACHE_PLAZO.get(clave);
  if (previo) return previo;
  const fechaFin = calcularFechaFin(fechaInicio, diasPlazo);
  const vencido = fechaFin < hoy;
  const plazo = {
    fechaFin,
    vencido,
    venceHoy: fechaFin.getTime() === hoy.getTime(),
    diasRestantes: vencido ? 0 : diasHabilesEntre(hoy, fechaFin),
    diasVencido: vencido ? diasHabilesEntre(fechaFin, hoy) : 0
  };
  if (CACHE_PLAZO.size > 5000) CACHE_PLAZO.clear(); // acota la memoria
  CACHE_PLAZO.set(clave, plazo);
  return plazo;
}

function obtenerSemaforo(plazo) {
  if (plazo.vencido || plazo.venceHoy) return { color: "rojo", orden: 0 };
  if (plazo.diasRestantes <= 5) return { color: "naranja", orden: 1 };
  if (plazo.diasRestantes <= 15) return { color: "amarillo", orden: 2 };
  return { color: "verde", orden: 3 };
}

function textoPlazo(plazo) {
  if (plazo.vencido) {
    return plazo.diasVencido > 0 ? `Vencido hace ${plazo.diasVencido} d háb.` : 'Vencido';
  }
  if (plazo.venceHoy) return 'Vence hoy';
  return `${plazo.diasRestantes} d háb.`;
}

// ===== DÍAS SIN MOVIMIENTO =====
// Días corridos desde la última nota. Pasado este tope el expediente está
// «para mover», esté vencido o no.
const DIAS_PARA_MOVER = 30;

// La hora de una nota es 'DD/MM/AAAA HH:MM' y, en las más viejas, 'DD/MM HH:MM'.
// Sin año se toma el más reciente que no caiga en el futuro.
function fechaDeNota(hora, hoy = hoyLocal()) {
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?!\d)/.exec(String(hora || '').trim());
  if (!m) return null;
  let anio = m[3] ? +m[3] : hoy.getFullYear();
  let f = new Date(anio, +m[2] - 1, +m[1]);
  if (!m[3] && f > hoy) f = new Date(--anio, +m[2] - 1, +m[1]);
  // 31/02 no es el 3 de marzo: una fecha imposible no cuenta.
  return f.getMonth() === +m[2] - 1 && f.getDate() === +m[1] ? f : null;
}

// Última nota con fecha legible o, si no hay ninguna, el inicio del expediente.
function ultimoMovimiento(exp, hoy = hoyLocal()) {
  const fechas = (Array.isArray(exp.intervenciones) ? exp.intervenciones : [])
    .map((n) => fechaDeNota(n && n.hora, hoy)).filter((f) => f && f <= hoy);
  if (fechas.length) return new Date(Math.max(...fechas));
  const inicio = parsearFecha(exp.fechaInicio);
  return isNaN(inicio) ? null : inicio;
}

function diasSinMovimiento(exp, hoy = hoyLocal()) {
  const f = ultimoMovimiento(exp, hoy);
  return f ? Math.max(0, Math.round((hoy - f) / 86400000)) : 0;
}

function estaParaMover(exp, hoy = hoyLocal()) {
  return diasSinMovimiento(exp, hoy) > DIAS_PARA_MOVER;
}
