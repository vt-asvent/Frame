import { dropFile, fileOf, finishPartial, growingFile, partialFiles } from '@/data/files';
import { stored } from '@/data/stored';
import { safeReadArray, safeWrite } from '@/lib/safe-storage';

// ============================================================
// La grabación en curso, a salvo mientras dura.
//
// Su audio va llegando a su propio archivo: el primer segundo en el acto (lleva
// la cabecera, sin él no se oye nada) y después cada 10 s. Si Frame se cierra
// antes de guardarla —la X, un apagón, Android—, ahí está lo grabado, y al
// volver se ofrece en el mismo formulario. Aquí, lo que hace falta para eso.
// ============================================================

const EVERY_MS = 10_000;

interface Draft {
  /** El mismo que tendrán su audio y su ficha. */
  id: string;
  mime: string;
  recordedAt: string;
  durationMs: number;
}

const keyOf = (uid: string) => `recordingDrafts_${uid}`;
const draftsOf = (uid: string): Draft[] => safeReadArray<Draft>(keyOf(uid));
const note = (uid: string, draft: Draft) => safeWrite(keyOf(uid), [...draftsOf(uid).filter((d) => d.id !== draft.id), draft]);
const forget = (uid: string, id: string) => safeWrite(keyOf(uid), draftsOf(uid).filter((d) => d.id !== id));

/** Descartada: ni audio ni rastro. */
export async function dropDraft(uid: string, id: string): Promise<void> {
  await dropFile('grabacion', id, uid);
  forget(uid, id);
}
/** Guardada con su ficha: ya no es un borrador. */
export const draftSaved = (uid: string, id: string): void => void forget(uid, id);

export interface DraftWriter {
  add: (chunk: Blob, durationMs: number) => void;
  /** Se acabó de grabar. Al terminar, el audio entero está guardado; si no cupo, falla. */
  finish: (durationMs: number) => Promise<void>;
}

/** Va guardando una grabación mientras se hace. Si algo no se puede escribir, la de la memoria sigue siendo la buena. */
export function draftWriter(uid: string, base: Pick<Draft, 'id' | 'mime' | 'recordedAt'>): DraftWriter {
  const audio = growingFile('grabacion', base.id, base.mime, uid);
  let waiting: Blob[] = [];
  let last = -Infinity;
  const send = (durationMs: number): Promise<void> => {
    last = performance.now();
    const pieces = new Blob(waiting);
    waiting = [];
    note(uid, { ...base, durationMs });
    return audio.add(pieces);
  };
  return {
    add(chunk, durationMs) {
      waiting.push(chunk);
      if (performance.now() - last >= EVERY_MS) send(durationMs).catch((error) => console.error('Grabación en curso sin guardar', error));
    },
    async finish(durationMs) {
      await send(durationMs);
      await audio.finish();
    },
  };
}

/** La primera grabación de este perfil que se quedó sin guardar, con su audio ya entero. */
export async function takeRescue(uid: string): Promise<Draft | null> {
  const saved = new Set(stored(uid, 'recordings').map((card) => card.id));
  const cut = new Map(partialFiles('grabacion', uid));
  const drafts = draftsOf(uid);
  // Lo cortado que no dejó anotado de cuándo es, también.
  for (const [id, file] of cut) if (!drafts.some((d) => d.id === id)) drafts.push({ id, mime: file.type, recordedAt: new Date(file.at).toISOString(), durationMs: 0 });
  for (const draft of drafts.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))) {
    if (saved.has(draft.id)) {
      forget(uid, draft.id); // se guardó y Frame murió antes de quitar el borrador
      continue;
    }
    const partial = cut.get(draft.id);
    if (partial && partial.size > 0 && !fileOf('grabacion', draft.id, uid)) await finishPartial(uid, draft.id, partial);
    if (fileOf('grabacion', draft.id, uid)) return draft;
    await dropDraft(uid, draft.id); // no llegó a grabar nada
  }
  return null;
}
