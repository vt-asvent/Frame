import { isCollection, recordId, recordPrint, type SyncBase, type SyncMeta, type SyncState } from '@/lib/sync-merge';

// ============================================================
// Subir solo lo que cambia (2.0.5).
//
// La cuenta es una fila, y cada cambio la mandaba entera: marcar un hábito eran
// 280 KB en la cuenta con más uso, y con tres años de colegio serían megas por
// cada toque, a menudo de datos móviles. Ahora viaja el cambio y lo pone en su
// sitio `backup_patch` (supabase/migrations/0027), con la misma condición de
// siempre: que la fila siga siendo la que este equipo vio.
//
// La fila no cambia de forma: una versión anterior la lee y la escribe igual.
// ============================================================

/** De una colección: `u` las cambiadas, `f` y `l` las nuevas (delante, detrás), `g` las que ya no están, `m` y `x` sus marcas nuevas y las que sobran. */
interface ListPatch {
  u?: Record<string, unknown>;
  f?: unknown[];
  l?: unknown[];
  g?: string[];
  m?: Record<string, unknown>;
  x?: string[];
}

export interface RowPatch {
  c: Record<string, ListPatch>;
  /** Valores sueltos y sus marcas. */
  d: Record<string, unknown>;
  s: Record<string, string>;
  /** Claves que la fila ya no lleva. */
  r?: string[];
  /** Cuántas fichas quedan en cada lista: si no cuadra, se sube entera. */
  n: Record<string, number>;
}

/**
 * Lo que hay que cambiar en la fila para que quede como `now`, sabiendo cómo está: las huellas de sus fichas y sus marcas.
 * `null`: hay fichas sin identidad, y no se pueden señalar.
 */
export function patchBetween(was: SyncBase, marks: SyncMeta, now: SyncState): RowPatch | null {
  const patch: RowPatch = { c: {}, d: {}, s: {}, n: {} };
  const on = (key: string): ListPatch => (patch.c[key] ??= {});
  for (const [key, value] of Object.entries(now.data)) {
    if (!isCollection(key) || !Array.isArray(value)) {
      if (was.scalars[key] !== recordPrint(value)) patch.d[key] = value;
      continue;
    }
    const prints = was.collections[key] ?? {};
    const seen = new Set<string>();
    let among = false;
    for (const record of value as Record<string, unknown>[]) {
      const id = recordId(record);
      if (!id || seen.has(id)) return null;
      seen.add(id);
      if (prints[id] === undefined) (among ? (on(key).l ??= []) : (on(key).f ??= [])).push(record);
      else {
        among = true;
        if (prints[id] !== recordPrint(record)) (on(key).u ??= {})[id] = record;
      }
    }
    const gone = Object.keys(prints).filter((id) => !seen.has(id));
    if (gone.length > 0) on(key).g = gone;
    if (!was.collections[key]) on(key); // la lista, aunque esté vacía
    patch.n[key] = seen.size;
  }
  for (const [key, list] of Object.entries(now.meta.collections)) {
    const before = marks.collections[key] ?? {};
    for (const [id, mark] of Object.entries(list)) if (before[id]?.u !== mark.u || before[id]?.d !== mark.d) (on(key).m ??= {})[id] = mark;
    const spent = Object.keys(before).filter((id) => !(id in list));
    if (spent.length > 0) on(key).x = spent;
  }
  for (const [key, at] of Object.entries(now.meta.scalars)) if (marks.scalars[key] !== at) patch.s[key] = at;
  return patch;
}
