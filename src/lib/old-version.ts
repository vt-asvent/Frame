import { nativeStore, safeRead, safeRemove, safeWrite, together } from '@/lib/safe-storage';

// ============================================================
// Alguien reinstaló una versión de antes de la 2.0.4 y trabajó con ella. Lo que
// hizo está en el almacén del motor web, que ya nadie mira: aquí se recoge, una
// vez, al volver a la de ahora.
//
// Se suma lo que falte, por id, y nunca se pisa lo que ya hay: no se sabe cuál de
// las dos versiones de una misma tarea es la buena. Lo de una cuenta no hace falta
// traerlo: aquella versión lo subió a la nube y de ahí baja. Lo que pesa (música,
// grabaciones, documentos) se vuelve a buscar en sus bases (data/move-files.ts).
// ============================================================

/** Lo que es de este equipo y no de la persona. */
const OF_DEVICE = /^(filesMoved|listeningMoved|songsAgain|telemetry|sync|guestAdoption)/i;

const isRecordList = (value: unknown): value is { id: string }[] =>
  Array.isArray(value) && value.every((row) => typeof (row as { id?: unknown } | null)?.id === 'string');

export function recoverOldVersionWork(): void {
  const native = nativeStore();
  const old = native?.deAntes;
  if (!native || !old) return;
  const saved = together(() => {
    for (const key of Object.keys(old)) {
      const [, name, who] = /^(.+)_(\d{12}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(key) ?? [];
      if (!who || OF_DEVICE.test(name)) continue;
      safeRemove(`filesMoved_${who}`);
      safeWrite(`songsAgain_${who}`, 1);
      if (who.length !== 12) continue;
      let theirs: unknown;
      try {
        theirs = JSON.parse(old.getItem(key) ?? 'null');
      } catch {
        continue; // un texto suelto o una lista rota
      }
      const mine = safeRead<unknown>(key, null);
      if (theirs === null) continue;
      if (mine === null) safeWrite(key, theirs);
      else if (isRecordList(mine) && isRecordList(theirs)) {
        const known = new Set(mine.map((row) => row.id));
        const fresh = theirs.filter((row) => !known.has(row.id));
        if (fresh.length > 0) safeWrite(key, [...mine, ...fresh]);
      }
    }
  });
  if (saved) native.yaEsta();
}
