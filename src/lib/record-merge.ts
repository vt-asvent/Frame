// ============================================================
// Juntar dos versiones de una ficha que cambiaron a la vez.
//
// Sin saber de qué versión partían las dos, solo se puede elegir una y perder
// la otra. Sabiéndolo, casi nunca chocan: uno puso la fecha y el otro escribió
// la descripción. Se decide campo por campo, y en un texto, párrafo por párrafo;
// donde las dos tocaron lo mismo manda la más reciente, menos en los textos y
// las listas, que se quedan con lo de las dos. Si no se sabe de dónde partían,
// lo mismo sin quitar nada: puede volver algo borrado, y no se pierde lo escrito.
// ============================================================

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Campos que solo tienen sentido juntos: si las dos versiones tocaron alguno, van todos los de la que manda. */
const TOGETHER: readonly (readonly string[])[] = [
  ['startTime', 'endTime', 'duration', 'durationSec'],
  ['date', 'endDate', 'time'],
  ['reminderEnabled', 'reminderTime', 'reminderDays', 'reminderRepeatMinutes', 'remindBefore'],
  ['courseId', 'courseName'],
  ['kind', 'kindLabel'],
  ['perception', 'mode'],
];
/** Lo que se escribe largo. */
const TEXTS = new Set(['content', 'description', 'notes', 'text']);
/** Cuentas: cada versión suma lo suyo. */
const COUNTS = new Set(['completedTasks', 'completedTasksByCourse']);

/** Qué línea de `b` es cada línea de `a` (−1: ya no está). La parte común más larga; en textos enormes, solo las puntas. */
function matching(a: string[], b: string[]): number[] {
  const to = new Array<number>(a.length).fill(-1);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) to[head] = head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) to[a.length - 1 - tail] = b.length - 1 - tail++;
  const [n, m] = [a.length - head - tail, b.length - head - tail];
  if (n * m === 0 || n * m > 4_000_000) return to;
  const best = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i][j] = a[head + i] === b[head + j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[head + i] === b[head + j]) to[head + i++] = head + j++;
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  return to;
}

/** Las dos seguidas, y lo que tienen en común una sola vez. */
function both(win: string[], lose: string[]): string[] {
  const to = matching(win, lose);
  const out: string[] = [];
  let from = 0;
  win.forEach((line, i) => {
    if (to[i] >= 0) {
      out.push(...lose.slice(from, to[i]));
      from = to[i] + 1;
    }
    out.push(line);
  });
  return [...out, ...lose.slice(from)];
}

/**
 * Párrafo por párrafo. De los que había quedan los que nadie quitó ni reescribió; de lo nuevo, lo de las dos, en su sitio.
 * Donde las dos cambiaron lo mismo quedan los dos textos.
 */
export function joinText(base: string | undefined, win: string, lose: string): string {
  if (win === lose || lose === base) return win;
  if (win === base) return lose;
  const [w, l] = [win.split('\n'), lose.split('\n')];
  if (base === undefined) return both(w, l).join('\n');
  const b = base.split('\n');
  /** Lo que puso una delante de cada párrafo de la base (y detrás del último), y cuáles le quedan. */
  const side = (lines: string[]) => {
    const kept = matching(b, lines);
    const added: string[][] = Array.from({ length: b.length + 1 }, () => []);
    let [from, gap] = [0, 0];
    kept.forEach((at, i) => {
      if (at < 0) return;
      added[gap].push(...lines.slice(from, at));
      [from, gap] = [at + 1, i + 1];
    });
    added[gap].push(...lines.slice(from));
    return { kept, added };
  };
  const [ours, theirs] = [side(w), side(l)];
  return b
    .flatMap((line, i) => [...both(ours.added[i], theirs.added[i]), ...(ours.kept[i] >= 0 && theirs.kept[i] >= 0 ? [line] : [])])
    .concat(both(ours.added[b.length], theirs.added[b.length]))
    .join('\n');
}

const idOf = (item: unknown): string | null => {
  if (!isFields(item)) return null;
  const id = item.id ?? item.month ?? item.from;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
};

/** Una lista: lo que añadió cada una, menos lo que quitó cualquiera (salvo que la otra lo estuviera cambiando). */
function joinList(base: unknown[], win: unknown[], lose: unknown[]): unknown[] | null {
  const all = [...base, ...win, ...lose];
  const plain = all.every((item) => typeof item === 'string');
  const keyOf = (item: unknown) => (plain ? String(item) : idOf(item)); // unos números juntos (la caja y el día de una tarjeta) no son una lista de cosas
  if (!plain && all.some((item) => idOf(item) === null)) return null;
  const index = (list: unknown[]) => new Map(list.map((item) => [keyOf(item)!, item]));
  const [b, w, l] = [index(base), index(win), index(lose)];
  if (w.size < win.length || l.size < lose.length) return null; // repetidos: no se sabe cuál es cuál
  const out: unknown[] = [];
  for (const [key, item] of w) {
    const other = l.get(key);
    if (other !== undefined) out.push(plain ? item : join(b.get(key), item, other));
    else if (!b.has(key) || (!plain && !same(item, b.get(key)))) out.push(item);
  }
  // Lo que solo tiene la otra entra detrás de lo que allí llevaba delante.
  let after = -1;
  const placed = () => out.map(keyOf);
  for (const [key, item] of l) {
    const here = placed().indexOf(key);
    if (here >= 0) after = here;
    else if (!w.has(key) && (!b.has(key) || (!plain && !same(item, b.get(key))))) out.splice(++after, 0, item);
  }
  return out;
}

function joinFields(base: Fields, win: Fields, lose: Fields): Fields {
  const out: Fields = {};
  const fixed = new Set<string>();
  for (const group of TOGETHER) {
    const touched = (side: Fields) => group.some((field) => !same(side[field], base[field]));
    if (!touched(win) || !touched(lose)) continue;
    group.forEach((field) => fixed.add(field));
  }
  for (const field of new Set([...Object.keys(win), ...Object.keys(lose)])) {
    const value = fixed.has(field) ? win[field] : join(base[field], win[field], lose[field], field);
    if (value !== undefined) out[field] = value;
  }
  return out;
}

/** Cada una sumó lo suyo. Sin saber desde cuánto, la que lleva más. */
const count = (base: unknown, win: unknown, lose: unknown): number =>
  base === undefined ? Math.max(Number(win) || 0, Number(lose) || 0) : Math.max(0, (Number(win) || 0) + (Number(lose) || 0) - (Number(base) || 0));

/** `base`: de lo que partían las dos (undefined si no se sabe o no estaba). `win`: la más reciente. `field`: su nombre, que dice qué es. */
export function join(base: unknown, win: unknown, lose: unknown, field = ''): unknown {
  if (same(lose, base)) return win;
  if (same(win, base)) return lose;
  if (COUNTS.has(field)) {
    if (!isFields(win) || !isFields(lose)) return count(base, win, lose);
    const from = (key: string) => (isFields(base) ? base[key] ?? 0 : undefined);
    return Object.fromEntries([...new Set([...Object.keys(win), ...Object.keys(lose)])].map((key) => [key, count(from(key), win[key], lose[key])]));
  }
  if (same(win, lose)) return win;
  if (Array.isArray(win) && Array.isArray(lose)) return joinList(Array.isArray(base) ? base : [], win, lose) ?? win;
  if (isFields(win) && isFields(lose)) return joinFields(isFields(base) ? base : {}, win, lose);
  if (TEXTS.has(field) && typeof win === 'string' && typeof lose === 'string') return joinText(typeof base === 'string' ? base : undefined, win, lose);
  return win;
}
