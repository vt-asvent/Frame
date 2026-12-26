// ============================================================
// La hora de la nube.
//
// Qué cambio es el último lo dicen sus horas, y cada equipo pone la suya: con el
// reloj adelantado un día, lo de esta mañana en un equipo ganaba a lo de esta
// tarde en otro. Cada respuesta de la nube trae la hora de verdad; si la de aquí
// se aparta, se recuerda cuánto y las marcas se corrigen, también sin conexión.
// ============================================================

const KEY = 'clockSkew';
/** Menos que esto lo explica la red, y no cambia quién fue el último. */
const TOLERANCE_MS = 60_000;

let skew: number | null = null;
/** Cuánto adelanta (o atrasa, en negativo) el reloj de este equipo. */
const known = (): number => (skew ??= Number(localStorage.getItem(KEY)) || 0);

/** La hora que puso la nube en una respuesta. */
export function hearCloudTime(header: string | null): void {
  const off = Date.now() - Date.parse(header ?? '');
  if (Number.isNaN(off) || Math.abs(off - known()) <= TOLERANCE_MS) return;
  skew = Math.abs(off) > TOLERANCE_MS ? off : 0;
  try {
    if (skew) localStorage.setItem(KEY, String(skew));
    else localStorage.removeItem(KEY);
  } catch {
    /* vale para esta vez */
  }
}

/** Ahora, con la hora de la nube. */
export const cloudNow = (): number => Date.now() - known();
export const cloudIso = (): string => new Date(cloudNow()).toISOString();
