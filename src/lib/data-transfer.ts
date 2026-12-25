import { IS_ANDROID } from '@/lib/platform';
import { hasFile, readFile, saveFile } from '@/data/files';
import { imageData, saveImage } from '@/data/images';
import { blobToDataUrl, dataUrlToBlob } from '@/lib/data-url';
import { applyLocalData, collectLocalData, type LocalSnapshot } from '@/lib/storage-snapshot';
import { scheduleImageKey } from '@/lib/profile-scope';
import { nativeStore } from '@/lib/safe-storage';
import { APP_VERSION } from '@/lib/version';
import type { Recording, UserProfile } from '@/types';
import { tr } from '@/lib/i18n';

// ============================================================
// Traslado de datos entre perfiles y cuentas.
//
// Los datos de Frame cuelgan del id del perfil (`courses_<id>`, `tasks_<id>`…).
// Quien empezó como invitado y luego creó su cuenta estrena un id nuevo, y sus
// asignaturas, tareas y playlists se quedan en el id antiguo: la cuenta nace
// vacía. Esto lo resuelve a mano y a la vista:
//
//   1. «Exportar mis datos» en el perfil de origen → un archivo .json;
//   2. «Importar datos» en la cuenta de destino → ese archivo.
//
// El archivo lleva el estado (asignaturas, tareas, sesiones, hábitos, playlists,
// horario…), las portadas e imágenes, los adjuntos de los recursos y las fichas
// de las grabaciones. La música NO va en el archivo
// (pesa demasiado): es de cada perfil (1.6.7) y, al vincular un invitado, pasa
// a la cuenta (guest-link.ts).
// ============================================================

const TRANSFER_FORMAT = 1;

interface TransferFile {
  app: 'Frame';
  format: number;
  exportedAt: string;
  appVersion: string;
  profile: { username: string; isGuest: boolean };
  data: LocalSnapshot;
  recordings: Recording[];
  images: Record<string, string>;
}

type ImportMode = 'merge' | 'replace';

const AVATAR_SLOT = '__profileAvatar__';

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** Ids de todo lo que puede tener una imagen o un archivo asociado. */
function imageKeysFor(data: LocalSnapshot): string[] {
  const ids = (key: string): string[] =>
    Array.isArray(data[key]) ? (data[key] as { id?: string }[]).map((row) => String(row?.id ?? '')).filter(Boolean) : [];
  const notes = [...(Array.isArray(data.notes) ? (data.notes as { id: string; kind?: string }[]) : []),
    ...(Array.isArray(data.archivedNotes) ? (data.archivedNotes as { id: string; kind?: string }[]) : [])];
  return [
    ...ids('courses').map((id) => `courseImage_${id}`),
    ...ids('spaces').map((id) => `spaceImage_${id}`),
    ...ids('playlists').map((id) => `playlistImage_${id}`),
    ...ids('timetables').map((id) => `timetableImage_${id}`),
    ...notes.filter((note) => note.kind === 'file').map((note) => `noteFile_${note.id}`),
    'scheduleImage',
  ];
}

export async function buildTransferFile(profile: UserProfile): Promise<TransferFile> {
  const uid = profile.id;
  const data = collectLocalData(uid);
  // La clave del canal en vivo es de la cuenta, no de sus datos: no va al archivo.
  delete data.syncKey;

  const images: Record<string, string> = {};
  for (const key of imageKeysFor(data)) {
    const note = /^noteFile_(.+)$/.exec(key)?.[1];
    const file = note ? await readFile('documento', note, uid).catch(() => null) : null;
    // En el equipo, el horario lleva el id del perfil; en el archivo, su nombre lógico.
    const value = note ? file && (await blobToDataUrl(file)) : await imageData(key === 'scheduleImage' ? scheduleImageKey(uid) : key, uid).catch(() => null);
    if (value) images[key] = value;
  }
  const avatar = await imageData(`profileAvatar_${uid}`, uid).catch(() => null);
  if (avatar) images[AVATAR_SLOT] = avatar;

  return {
    app: 'Frame',
    format: TRANSFER_FORMAT,
    exportedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    profile: { username: profile.username, isGuest: profile.isGuest },
    data,
    recordings: readJson<Recording[]>(`recordings_${uid}`, []),
    images,
  };
}

const isRecordList = (value: unknown): value is { id: string }[] =>
  Array.isArray(value) && value.every((row) => row && typeof row === 'object' && typeof (row as { id?: unknown }).id === 'string');

/** Los registros heredan el id del perfil que los creó: se re-sellan al de destino. */
function restamp(value: unknown, uid: string): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((row) => (row && typeof row === 'object' && 'uid' in row ? { ...(row as object), uid } : row));
}

export interface ImportResult {
  /** Registros añadidos o reemplazados, en total. */
  records: number;
  images: number;
  recordings: number;
}

/**
 * Vuelca el archivo en el perfil `uid`.
 *   · 'merge'   → suma lo que falta y conserva lo que la cuenta ya tiene;
 *   · 'replace' → lo del archivo manda.
 * Devuelve qué se trajo. Quien llama debe recargar el estado vivo después.
 */
export async function importTransferFile(file: TransferFile, uid: string, mode: ImportMode): Promise<ImportResult> {
  const current = collectLocalData(uid);
  const next: LocalSnapshot = {};
  let records = 0;

  for (const [key, incomingRaw] of Object.entries(file.data)) {
    if (key === 'syncKey') continue;
    const incoming = restamp(incomingRaw, uid);
    const existing = current[key];

    if (mode === 'replace' || existing === undefined) {
      next[key] = incoming;
      if (Array.isArray(incoming)) records += incoming.length;
      continue;
    }
    if (isRecordList(incoming) && isRecordList(existing)) {
      const known = new Set(existing.map((row) => row.id));
      const fresh = incoming.filter((row) => !known.has(row.id));
      if (fresh.length > 0) {
        next[key] = [...existing, ...fresh];
        records += fresh.length;
      }
      continue;
    }
    // Valores sueltos (metas, preferencias…): en «combinar» gana lo que ya hay.
  }

  const applied = applyLocalData(uid, next);
  if (!applied.ok) {
    throw new Error(tr(IS_ANDROID ? 'No hay espacio suficiente en el almacenamiento del dispositivo para traer todos los datos.' : 'No hay espacio suficiente en el almacenamiento del equipo para traer todos los datos.'));
  }

  // Imágenes y adjuntos: nunca se pisa una imagen que el destino ya tenga, salvo al reemplazar.
  let images = 0;
  const notes = [next.notes, next.archivedNotes].flatMap((list) => (Array.isArray(list) ? (list as { id: string; fileName?: string }[]) : []));
  for (const [key, dataUrl] of Object.entries(file.images)) {
    const note = /^noteFile_(.+)$/.exec(key)?.[1];
    const target = key === AVATAR_SLOT ? `profileAvatar_${uid}` : key === 'scheduleImage' ? scheduleImageKey(uid) : key;
    if (mode === 'merge' && (await (note ? hasFile('documento', note, uid) : hasFile('imagen', target, uid)).catch(() => false))) continue;
    try {
      const document = note ? dataUrlToBlob(dataUrl) : null;
      if (note && document) await saveFile('documento', note, document, { who: uid, name: notes.find((n) => n.id === note)?.fileName });
      else await saveImage(target, dataUrl, { who: uid });
      images += 1;
    } catch {
      /* una imagen que no entra no debe frenar el resto */
    }
  }

  // Grabaciones: solo las fichas cuyo audio está en ESTE equipo (si no, serían tarjetas mudas). Puede ser el del perfil del
  // que salió el archivo.
  let recordings = 0;
  if (file.recordings.length > 0) {
    const key = `recordings_${uid}`;
    const mine = readJson<Recording[]>(key, []);
    const known = new Set(mine.map((row) => row.id));
    const audible: Recording[] = [];
    for (const recording of file.recordings) {
      if (known.has(recording.id)) continue;
      if (await hasFile('grabacion', recording.id, uid)) {
        audible.push(recording);
        continue;
      }
      for (const other of Object.keys(nativeStore()?.archivos ?? {})) {
        const audio = other === uid ? null : await readFile('grabacion', recording.id, other).catch(() => null);
        if (!audio) continue;
        await saveFile('grabacion', recording.id, audio, { who: uid });
        audible.push(recording);
        break;
      }
    }
    if (audible.length > 0) {
      localStorage.setItem(key, JSON.stringify([...mine, ...audible]));
      recordings = audible.length;
    }
  }

  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  return { records, images, recordings };
}
