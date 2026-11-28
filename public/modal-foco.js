/*
 * Foco para los modales de las apps (Parques, Resoluciones): al abrir, el foco
 * entra al diálogo; Tab no sale de él; al cerrar, el foco vuelve al elemento
 * que tenía antes. Es el mismo criterio que abrirOverlay()/cerrarOverlay() de
 * Seguimiento, escrito una sola vez para que no vuelva a divergir.
 *
 * Uso:
 *   var foco = ModalFoco.crear({ veil: veil, dialogo: "#modal" });
 *   // al mostrar el modal (después de render):
 *   foco.abrir();          // idempotente: si ya estaba abierto, no toca el foco previo
 *   // al cerrar:
 *   foco.cerrar();
 *
 * No maneja Escape: cada app ya lo tiene. Solo trabaja mientras `veil.hidden` es false.
 */
(function (global) {
  "use strict";

  var SELECTOR_FOCO = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function crear(opciones) {
    var veil = opciones.veil;
    var dialogoSel = opciones.dialogo || '[role="dialog"]';
    var previo = null;
    var activo = false;

    function dialogo() {
      return veil.querySelector(dialogoSel) || veil;
    }

    function enfocables() {
      return [].slice.call(dialogo().querySelectorAll(SELECTOR_FOCO)).filter(function (el) {
        return el.getClientRects().length > 0;
      });
    }

    function abrir() {
      if (!activo) {
        previo = document.activeElement;
        activo = true;
      }
      var d = dialogo();
      if (!d.hasAttribute("tabindex")) d.setAttribute("tabindex", "-1");
      // En táctiles enfocar un campo abre el teclado de golpe: se enfoca el diálogo.
      var coarse = global.matchMedia && global.matchMedia("(pointer: coarse)").matches;
      var primero = !coarse ? enfocables()[0] : null;
      if (primero && d.contains(document.activeElement)) return;
      (primero || d).focus();
    }

    function cerrar() {
      if (!activo) return;
      activo = false;
      var donde = previo;
      previo = null;
      if (donde && donde.isConnected && typeof donde.focus === "function") donde.focus();
    }

    document.addEventListener("keydown", function (e) {
      if (!activo || veil.hidden || e.key !== "Tab") return;
      var foco = enfocables();
      if (!foco.length) { e.preventDefault(); return; }
      var primero = foco[0], ultimo = foco[foco.length - 1];
      var d = dialogo();
      if (!d.contains(document.activeElement)) {
        e.preventDefault();
        primero.focus();
      } else if (e.shiftKey && (document.activeElement === primero || document.activeElement === d)) {
        e.preventDefault();
        ultimo.focus();
      } else if (!e.shiftKey && document.activeElement === ultimo) {
        e.preventDefault();
        primero.focus();
      }
    });

    return { abrir: abrir, cerrar: cerrar };
  }

  global.ModalFoco = { crear: crear };
})(typeof window !== "undefined" ? window : globalThis);
