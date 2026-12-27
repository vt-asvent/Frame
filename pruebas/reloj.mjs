// El reloj de las pruebas, FUTURO días por delante. Ninguna puede caducar: publicar exige que pasen, y el día que haya que arreglar algo
// con prisa no puede impedirlo una fecha escrita hace meses.
//   FUTURO=400 node pruebas/todas.mjs
const DIAS = Number(process.env.FUTURO ?? 0);
/** Lo mismo para la página que se abre. */
export const adelantado = DIAS
  ? `(() => { const Real = Date, n = ${DIAS} * 864e5; globalThis.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + n); } static now() { return Real.now() + n; } }; })();`
  : '';
(0, eval)(adelantado);
