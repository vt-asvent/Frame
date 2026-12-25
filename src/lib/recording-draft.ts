import { deleteRecordingAudio, getRecordingAudio, saveRecordingAudio } from '@/lib/music-db';
import { announceNoSpace, isQuotaError, safeReadArray } from '@/lib/safe-storage';

// ============================================================
// La grabación en curso, a salvo mientras dura.
//
// La grabadora junta el audio en memoria y lo guarda al terminar. Aquí queda
// además en el equipo: el primer segundo en el acto (lleva la cabecera, sin él
// no se oye nada) y después cada 10 s. Si Frame se cierra antes de guardarla
// —la X, un apagón, Android—, al volver se ofrece en el mismo formulario.
//
// Base propia y minúscula, como la de los adjuntos (file-handles.ts): subir la
// versión de AetherMusicDB puede quedarse bloqueada, y una Frame anterior ya no
// podría abrir la música.
// ============================================================

const DB_NAME = 'FrameRecordingDraft';
/** Nombre de la base, para que el borrado de cuenta pueda eliminarla. */
export const RECORDING_DRAFT_DB_NAME = DB_NAME;
const EVERY_MS = 10_000;

interface Draft {
  /** El mismo id que tendrán su audio y su ficha. */
  id: string;
  uid: string;
  mime: string;
  recordedAt: string;
  durationMs: number;
  /** Trozos guardados. 0: el audio entero ya está con las demás grabaciones. */
  pieces: number;
}

const openDB = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('drafts', { keyPath: 'id' });
      request.result.createObjectStore('pieces', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

async function run<T>(mode: IDBTransactionMode, work: (drafts: IDBObjectStore, pieces: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDB();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      // `strict`: hasta el disco, no solo hasta Windows. Es por si se va la luz.
      const tx = db.transaction(['drafts', 'pieces'], mode, { durability: 'strict' });
      const request = work(tx.objectStore('drafts'), tx.objectStore('pieces'));
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onabort = () => {
        if (isQuotaError(tx.error)) announceNoSpace('disk');
        reject(tx.error);
      };
    });
  } finally {
    db.close();
  }
}

const pieceKey = (id: string, n: number) => `${id}#${n}`;
const remove = (id: string, count: number) =>
  run('readwrite', (drafts, pieces) => {
    for (let n = 0; n < count; n++) pieces.delete(pieceKey(id, n));
    drafts.delete(id);
  }).catch((error) => console.error('No se pudo quitar el borrador de la grabación', error));

export interface DraftWriter {
  add: (chunk: Blob, durationMs: number) => void;
  /** Lo que falte por escribir, ya. */
  flush: (durationMs: number) => void;
  /** El audio entero quedó guardado: sobran los trozos; la ficha provisional sigue hasta que la persona guarde. */
  complete: (durationMs: number) => Promise<void>;
  /** Guardada o descartada: no queda nada. */
  drop: () => Promise<void>;
}

/** Va guardando una parte mientras se graba. Nunca lanza: la grabación en memoria sigue siendo la buena. */
export function draftWriter(base: Pick<Draft, 'id' | 'uid' | 'mime' | 'recordedAt'>): DraftWriter {
  const waiting: Blob[] = [];
  let count = 0;
  let last = -Infinity;
  let queue: Promise<unknown> = Promise.resolve();
  const then = (work: () => Promise<unknown>) => (queue = queue.then(work).catch((error) => console.error('Borrador de la grabación', error)));
  const flush = (durationMs: number) => {
    last = performance.now();
    void then(async () => {
      const taken = waiting.length;
      if (taken === 0) return;
      await run('readwrite', (drafts, pieces) => {
        pieces.put({ key: pieceKey(base.id, count), blob: new Blob(waiting.slice(0, taken)) });
        drafts.put({ ...base, durationMs, pieces: count + 1 } satisfies Draft);
      });
      // Solo lo escrito sale de la espera: lo que no cupo va con el trozo siguiente.
      waiting.splice(0, taken);
      count++;
    });
  };
  return {
    add(chunk, durationMs) {
      waiting.push(chunk);
      if (performance.now() - last >= EVERY_MS) flush(durationMs);
    },
    flush,
    async complete(durationMs) {
      await then(() =>
        run('readwrite', (drafts, pieces) => {
          for (let n = 0; n < count; n++) pieces.delete(pieceKey(base.id, n));
          drafts.put({ ...base, durationMs, pieces: 0 } satisfies Draft);
        })
      );
    },
    async drop() {
      await then(() => remove(base.id, count));
    },
  };
}

const draftsOf = async (uid: string): Promise<Draft[]> =>
  (((await run('readonly', (store) => store.getAll())) ?? []) as Draft[]).filter((draft) => draft.uid === uid);

export interface RescuedRecording {
  id: string;
  mime: string;
  recordedAt: string;
  durationMs: number;
  blob: Blob;
  drop: () => Promise<void>;
}

/** La primera grabación de este perfil que se quedó sin guardar, con su audio ya entero. */
export async function takeRescue(uid: string): Promise<RescuedRecording | null> {
  const drafts = await draftsOf(uid);
  const saved = new Set(safeReadArray<{ id: string }>(`recordings_${uid}`).map((card) => card.id));
  for (const draft of drafts.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))) {
    const drop = async () => void (await remove(draft.id, draft.pieces));
    if (saved.has(draft.id)) {
      await drop(); // se guardó y Frame murió antes de quitar el borrador
      continue;
    }
    // En orden y hasta el primer hueco: lo que hay detrás de un trozo perdido no se oye.
    const parts: Blob[] = [];
    for (let n = 0; n < draft.pieces; n++) {
      const row = (await run('readonly', (_, pieces) => pieces.get(pieceKey(draft.id, n)))) as { blob: Blob } | undefined;
      if (!row) break;
      parts.push(row.blob);
    }
    const blob = draft.pieces > 0 ? new Blob(parts, { type: draft.mime }) : await getRecordingAudio(draft.id);
    if (!blob || blob.size === 0) {
      await drop();
      continue;
    }
    if (draft.pieces > 0) await saveRecordingAudio(draft.id, blob);
    return { id: draft.id, mime: draft.mime, recordedAt: draft.recordedAt, durationMs: draft.durationMs, blob, drop };
  }
  return null;
}

/** Al vincular un invitado, lo que dejó sin guardar pasa a la cuenta. */
export async function reassignDrafts(fromUid: string, toUid: string): Promise<void> {
  const drafts = await draftsOf(fromUid);
  if (drafts.length > 0) await run('readwrite', (store) => void drafts.forEach((draft) => store.put({ ...draft, uid: toUid })));
}

/** Al eliminar una cuenta en un equipo con más perfiles. */
export async function wipeDrafts(uid: string): Promise<void> {
  for (const draft of await draftsOf(uid)) {
    await deleteRecordingAudio(draft.id).catch(() => undefined); // terminada y sin guardar: su audio ya está con los demás
    await remove(draft.id, draft.pieces);
  }
}
