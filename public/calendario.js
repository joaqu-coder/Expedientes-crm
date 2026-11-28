// Feriados nacionales y el calendario de días hábiles que usan las apps de plazos
// (Seguimiento y Proyectos). Es UN solo archivo: si cambia, cambia en las dos.
//
// Viernes Santo y Carnaval salen de Pascua; los trasladables (17/6, 17/8, 12/10,
// 20/11) siguen la Ley 27.399: martes o miércoles pasan al lunes anterior, jueves
// o viernes al lunes siguiente. Los decretos que agregan puentes turísticos NO
// están: hay que sumarlos a mano cuando salen. tests/ui.test.mjs recalcula Pascua
// y las reglas; tests/calendario.test.mjs verifica este archivo y que las dos
// apps lo usen.
//
// Para extender: agregar el año al arreglo. Proyectos avisa "estimado" fuera de
// este rango, así que un año sin cargar nunca se toma como "sin feriados".
(function (global) {
  "use strict";
  var FERIADOS = [
      "2024-01-01", "2024-02-12", "2024-02-13", "2024-03-24", "2024-03-29",
      "2024-04-02", "2024-05-01", "2024-05-25", "2024-06-17", "2024-06-20",
      "2024-07-09", "2024-07-25", "2024-08-17", "2024-10-12", "2024-11-18",
      "2024-12-08", "2024-12-25",
      "2025-01-01", "2025-03-03", "2025-03-04", "2025-03-24", "2025-04-02",
      "2025-04-18", "2025-05-01", "2025-05-25", "2025-06-16", "2025-06-20",
      "2025-07-09", "2025-07-25", "2025-08-17", "2025-10-12", "2025-11-24",
      "2025-12-08", "2025-12-25",
      "2026-01-01", "2026-02-16", "2026-02-17", "2026-03-24", "2026-04-02",
      "2026-04-03", "2026-05-01", "2026-05-25", "2026-06-15", "2026-06-20",
      "2026-07-09", "2026-07-25", "2026-08-17", "2026-10-12", "2026-11-23",
      "2026-12-08", "2026-12-25",
      "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-24", "2027-03-26",
      "2027-04-02", "2027-05-01", "2027-05-25", "2027-06-20", "2027-06-21",
      "2027-07-09", "2027-07-25", "2027-08-16", "2027-10-11", "2027-11-20",
      "2027-12-08", "2027-12-25",
      "2028-01-01", "2028-02-28", "2028-02-29", "2028-03-24", "2028-04-02",
      "2028-04-14", "2028-05-01", "2028-05-25", "2028-06-17", "2028-06-20",
      "2028-07-09", "2028-07-25", "2028-08-21", "2028-10-16", "2028-11-20",
      "2028-12-08", "2028-12-25"
  ];
  global.CALENDARIO = Object.freeze({ FERIADOS: Object.freeze(FERIADOS.slice()) });
})(typeof window !== "undefined" ? window : globalThis);
