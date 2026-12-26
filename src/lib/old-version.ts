import { guestLinkedTo } from '@/lib/guest-link';
import { nativeStore, safeRead, safeRemove, safeWrite, together } from '@/lib/safe-storage';
import { recordId, recordPrint, syncedPrintsIn } from '@/lib/sync-merge';

// ============================================================
// Alguien reinstaló una versión de antes de la 2.0.4 y trabajó con ella. Lo que
// hizo está en el almacén del motor web, que ya nadie mira: aquí se recoge al
// volver a la de ahora.
//
// Para saber qué hizo allí, al mudarse se apunta la huella de cada cosa que había.
// Lo que allí tiene otra huella (o no estaba) es trabajo de esos días; lo que está
// igual y aquí falta, se borró aquí, y no vuelve. Si algo cambió en los dos sitios,
// queda lo de aquí. De una cuenta, lo que aquella versión ya había subido baja de la
// nube. Lo de un invitado que entretanto pasó a una cuenta, va a su cuenta.
//
// Lo que pesa (música, grabaciones, documentos) se busca otra vez en sus bases, y
// durante un mes se sigue buscando: su ficha puede llegar de la nube más tarde.
// ============================================================

type Rows = Record<string, unknown>[];
type Prints = Record<string, Record<string, string>>;

const SCOPED = /^(.+)_(\d{12}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
/** Lo que es de este equipo y no de la persona. */
const OF_DEVICE = /^(filesMoved|filesLate|movedRows|listeningMoved|songsAgain|telemetry|sync|lastSynced|guest)/i;
const DONE_KEY = 'movedRowsNoted';

const listOf = (raw: string | null): Rows | null => {
  try {
    const value: unknown = JSON.parse(raw ?? 'null');
    return Array.isArray(value) && value.every((row) => row && typeof row === 'object' && recordId(row as Record<string, unknown>)) ? (value as Rows) : null;
  } catch {
    return null; // un texto suelto o una lista rota
  }
};
const printsOf = (rows: Rows): Record<string, string> => Object.fromEntries(rows.map((row) => [recordId(row), recordPrint(row)]));

/** Recién mudados: qué había de cada persona. Mientras se conserve lo de antes; después ya no hace falta. */
export function noteMovedRows(): void {
  const native = nativeStore();
  if (!native || native.deAntes) return;
  const noted = localStorage.getItem(DONE_KEY) !== null;
  if (!native.viejo) {
    if (noted) for (const key of Object.keys(localStorage)) if (key === DONE_KEY || /^movedRows_/.test(key)) safeRemove(key);
    return;
  }
  if (noted) return;
  const all: Record<string, Prints> = {};
  for (const key of Object.keys(native.viejo)) {
    const [, name, who] = SCOPED.exec(key) ?? [];
    const rows = who && !OF_DEVICE.test(name) ? listOf(native.viejo.getItem(key)) : null;
    if (rows) (all[who] ??= {})[name] = printsOf(rows);
  }
  if (Object.entries(all).every(([who, prints]) => safeWrite(`movedRows_${who}`, prints))) safeWrite(DONE_KEY, 1);
}

export function recoverOldVersionWork(): void {
  const native = nativeStore();
  const old = native?.deAntes;
  if (!native || !old) return;
  const saved = together(() => {
    for (const key of Object.keys(old)) {
      const [, name, who] = SCOPED.exec(key) ?? [];
      if (!who || OF_DEVICE.test(name)) continue;
      const uid = guestLinkedTo(who) ?? who;
      for (const person of new Set([who, uid])) {
        safeRemove(`filesMoved_${person}`);
        safeWrite(`songsAgain_${person}`, 1);
        safeWrite(`filesLate_${person}`, Date.now());
      }
      const theirs = listOf(old.getItem(key));
      const here = `${name}_${uid}`;
      if (!theirs) {
        // Un ajuste: solo si aquí no hay ninguno.
        if (old.getItem(key) !== null && localStorage.getItem(here) === null) localStorage.setItem(here, old.getItem(key)!);
        continue;
      }
      const then = safeRead<Prints>(`movedRows_${who}`, {})[name];
      const uploaded = syncedPrintsIn(old.getItem(`lastSyncedSnapshot_${who}`))?.collections[name] ?? {};
      const mine = safeRead<unknown>(here, null) === null ? [] : listOf(localStorage.getItem(here));
      if (!mine) continue;
      const at = new Map(mine.map((row, i) => [recordId(row), i]));
      const next = [...mine];
      for (const row of theirs) {
        const id = recordId(row)!;
        const print = recordPrint(row);
        if (uploaded[id] === print || (then ? then[id] === print : at.has(id))) continue; // ya estaba al mudarse, o ya lo tiene la nube
        const i = at.get(id);
        if (i === undefined) next.push(row);
        else if (then?.[id] && recordPrint(mine[i]) === then[id]) next[i] = row;
      }
      if (next.length !== mine.length || next.some((row, i) => row !== mine[i])) safeWrite(here, next);
    }
  });
  if (saved) native.yaEsta();
}
