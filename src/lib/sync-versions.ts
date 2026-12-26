// ============================================================
// De qué versiones sale cada ficha (2.0.5).
//
// Que dos versiones de una ficha sean distintas no dice qué hacer con ellas. Si
// una salió de la otra, vale la nueva, y juntarlas repetiría párrafos o
// devolvería lo borrado. Si nacieron a la vez en dos equipos, hay que juntarlas,
// y para eso hay que saber de dónde salieron las dos. La hora no lo distingue.
//
// Lo distingue esto: de cada ficha, el último cambio de cada equipo que lleva
// dentro. Una versión que lleva todo lo de otra salió de ella. Viaja en la
// cuenta en una lista aparte (`versions`), que las versiones anteriores de Frame
// guardan sin entenderla. Una ficha que cambió una de ellas no lo dice: ahí
// decide la hora, como siempre.
// ============================================================

const DEVICE_KEY = 'frameDeviceId';
let device: string | null = null;

/** Este equipo, para los demás de la cuenta. */
export function deviceId(): string {
  if (device) return device;
  try {
    device = localStorage.getItem(DEVICE_KEY);
    if (!device) {
      device = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, device);
    }
  } catch {
    device ??= crypto.randomUUID();
  }
  return device;
}

/** Lo mismo en cuatro letras: solo tiene que ser distinto dentro de una cuenta. */
export const shortId = (): string => parseInt(deviceId().replace(/-/g, '').slice(0, 5), 16).toString(36).padStart(4, '0').slice(-4);

export interface Version {
  /** Su marca (ms). */
  at: number;
  /** El último cambio de cada equipo que lleva dentro (ms). Con `''`, uno que no dijo quién era. */
  by: Record<string, number>;
  /** ¿Se sabe de verdad, o la cambió después quien no lo apunta? */
  sure: boolean;
}

/** «marca equipo-marca equipo-…», en base 36; el equipo cuya marca es la de la ficha va sin ella. */
export const encodeVersion = ({ at, by }: Pick<Version, 'at' | 'by'>): string =>
  [at.toString(36), ...Object.entries(by).map(([who, when]) => `${who}-${when === at ? '' : when.toString(36)}`)].join(' ');

/** La versión de una ficha con esa marca, según lo apuntado de ella. */
export function versionOf(stamp: string | undefined, code: string | undefined): Version {
  const at = stamp ? Date.parse(stamp) || 0 : 0;
  const [first, ...rest] = (code ?? '').split(' ');
  const noted = first ? parseInt(first, 36) : NaN;
  const by = Object.fromEntries(rest.map((part) => [part.slice(0, part.indexOf('-')), parseInt(part.slice(part.indexOf('-') + 1) || first, 36)]));
  if (noted === at) return { at, by, sure: true };
  // Lo apuntado es de antes: la cambió después alguien que no lo dice.
  return { at, by: { ...(noted < at ? by : {}), ...(at ? { '': at } : {}) }, sure: false };
}

/** ¿Lleva dentro ese cambio? */
const has = (version: Version, who: string, when: number): boolean =>
  who ? (version.by[who] ?? 0) >= when || version.by[''] === when : version.at === when || (version.by[''] ?? 0) >= when || Object.values(version.by).includes(when);

/** ¿`version` salió de `other`, o es ella? */
export const descends = (version: Version, other: Version): boolean => Object.entries(other.by).every(([who, when]) => has(version, who, when));

/** ¿Lleva justo ese cambio de este equipo? */
export const carries = (version: Version, when: number, me = shortId()): boolean => version.by[me] === when || version.by[''] === when;

/** Lo que llevan las dos. */
export function together(a: Version, b: Version, at: number): Version {
  const by = { ...a.by };
  for (const [who, when] of Object.entries(b.by)) by[who] = Math.max(by[who] ?? 0, when);
  return { at, by, sure: true };
}
