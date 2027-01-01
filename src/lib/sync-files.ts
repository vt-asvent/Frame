import { useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { libraryMoved } from '@/data/move-files';
import { edit, stored } from '@/data/stored';
import { toast } from '@/hooks/use-toast';
import { forgetExtData } from '@/lib/extensions/ext-data';
import { extensionsLeftBehind } from '@/lib/extensions/left-behind';
import { authorizeDrive, driveKey, type GoogleAuthProgress } from '@/lib/google/auth';
import { tr } from '@/lib/i18n';
import { freeName, songOrder } from '@/lib/library-rules';
import { together } from '@/lib/safe-storage';
import { songKeyIn } from '@/lib/song-keys';
import { onPeerMessage, sendPeerMessage } from '@/lib/sync-peers';
import { SYNC_NOW_EVENT } from '@/lib/sync-status';
import type { StoredSong } from '@/types';

// ============================================================
// «Sincronizar datos»: la música, las fotos, los documentos y las grabaciones
// de la persona, iguales en todos sus dispositivos (2.0.9).
//
// Los lleva y los trae el programa (src-tauri/comun/src/reparto), directamente
// con el Google Drive de la persona, también con Frame en segundo plano o
// cerrada. La página hace solo lo que es suyo: pedirle permiso a Google, cuidar
// la lista de canciones (añadir la que llegó, quitar la que se borró en otro
// dispositivo) y contar cómo va.
// ============================================================

type State =
  | 'starting' // la biblioteca aún se abre
  | 'working'
  | 'ok'
  | 'offline'
  | 'slow' // Google pide ir más despacio
  | 'permission' // la persona retiró el permiso
  | 'full' // no cabe en su Drive
  | 'nospace'; // no cabe en este dispositivo

export interface SyncFiles {
  on: boolean;
  email: string;
  state: State;
  /** Lo que falta aquí: lo que ya viene, y lo que aún no ha subido quien lo tiene. */
  down: number;
  wait: number;
  /** Lo que les falta a los demás y sube este. */
  up: number;
  /** De todo eso, lo que espera al wifi. */
  wifi: number;
  devices: { name: string; missing: number; /** Hace cuántos minutos dio señales. */ ago: number }[];
  /** Cuánto tiene que hacer la página. */
  jobs: number;
}

/** null: aún no se sabe, o no hay cuenta. */
let now: SyncFiles | null = null;
const listeners = new Set<() => void>();
function publish(next: SyncFiles | null): void {
  now = next;
  listeners.forEach((listener) => listener());
}
/** Avisa cuando cambia cómo va. */
export const onSyncFiles = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const syncFiles = (): SyncFiles | null => now;
export const useSyncFiles = (): SyncFiles | null => useSyncExternalStore(onSyncFiles, syncFiles);
export const useSyncFilesOn = (): boolean => useSyncExternalStore(onSyncFiles, () => !!now?.on);

// ------------------------------------------------------------
// La lista de canciones
// ------------------------------------------------------------

interface Job {
  n: number;
  /** Una canción que llegó, o a la que le cambiaron el título; una borrada en otro dispositivo; una que pasa a llamarse como en
   *  los demás; un documento que cambió en dos a la vez (`data`: dónde quedó el de aquí). */
  what: 'add' | 'remove' | 'rename' | 'copy';
  id: string;
  data: unknown;
}

/** La canción que suena no cambia de nombre hasta que acabe: se cortaría. */
let playing: string | null = null;
export const setPlaying = (id: string | null): void => void (playing = id);

/** Hace en la lista lo que toca, de una vez. Devuelve lo hecho; lo demás, otro rato. */
function attend(uid: string, jobs: Job[]): number[] {
  const mine = jobs.filter((job) => job.what !== 'rename' || job.id !== playing);
  const songs = new Map(stored(uid, 'songs').map((song) => [song.id, song]));
  const names = new Set([...songs.values()].map((song) => song.fileName));
  /** En las playlists, qué pasa a ser cada una: otro id, o la clave con que la conocen todos (song-keys.ts). */
  const becomes = new Map<string, string>();
  for (const { what, id, data } of mine) {
    const card = songs.get(id);
    if (what === 'add') {
      const { title = '', artist = '', album = '', fileName = '', duration, seq } = data as { [K in keyof StoredSong]?: StoredSong[K] | null };
      const name = card?.fileName ?? freeName(fileName || `${title}.mp3`, names);
      names.add(name);
      songs.set(id, { ...card, id, owner: uid, title: title ?? '', artist: artist ?? '', album: album ?? '', fileName: name, seq: card?.seq ?? seq ?? undefined, duration: duration ?? card?.duration });
    } else if (what === 'remove' && card) {
      becomes.set(id, songKeyIn(uid, card));
      songs.delete(id);
    } else if (what === 'rename' && card) {
      becomes.set(id, data as string);
      songs.delete(id);
      songs.set(data as string, { ...card, id: data as string });
    }
  }
  const saved = together(() => {
    if (mine.some((job) => job.what !== 'copy')) edit(uid, 'songs', () => [...songs.values()].sort(songOrder));
    if (becomes.size > 0)
      edit(uid, 'playlists', (list) => list.map((p) => (p.songIds.some((id) => becomes.has(id)) ? { ...p, songIds: [...new Set(p.songIds.map((id) => becomes.get(id) ?? id))] } : p)));
  }, false);
  if (!saved) return [];
  for (const { what, data } of mine)
    if (what === 'copy')
      toast({
        title: tr('Un documento cambió en dos dispositivos'),
        description: tr('Se quedó la versión más nueva. La de este dispositivo está en {path}.', { path: String(data) }),
        duration: 20_000,
      });
  return mine.map((job) => job.n);
}

let attending = false;
async function attendJobs(uid: string): Promise<void> {
  if (attending || !libraryMoved(uid)) return;
  attending = true;
  try {
    const done = attend(uid, await invoke<Job[]>('sync_files_jobs'));
    if (done.length > 0) await invoke('sync_files_done', { jobs: done });
  } catch (error) {
    console.error('Quedaron canciones por poner en la lista', error);
  } finally {
    attending = false;
  }
}

// ------------------------------------------------------------
// Encendido
// ------------------------------------------------------------

/** La persona está mirando, o `data`: lo pide ahora, aunque la conexión se pague. */
const wake = (data = false): void => void invoke('sync_files_now', { seen: document.visibilityState === 'visible', data }).catch(() => undefined);
export const syncFilesNow = (): void => wake(true);

/** Quién está en Frame. En orden: salir y entrar son dos órdenes, y el programa las atiende a la vez. */
let turn: Promise<unknown> = Promise.resolve();
const tellUser = (user: string | null): Promise<SyncFiles> => {
  const next = turn.then(() => invoke<SyncFiles>('sync_files_user', { user }));
  turn = next.catch(() => undefined);
  return next;
};

/** Hasta la 2.0.8 la conexión con Drive era de una extensión. Si era la de esta cuenta, al activar esto se sigue con ella. */
let before: string | null = null;
export const hadDrive = (): boolean => before !== null;

/** El de esta cuenta. */
async function open(uid: string, email: string): Promise<SyncFiles> {
  const status = await tellUser(uid);
  before = null;
  for (const { id, connection } of extensionsLeftBehind()) {
    if (connection?.owner && connection.owner !== uid) continue; // es de otra persona de este equipo: cuando entre
    if (!status.on && connection?.owner && connection.email?.toLowerCase() === email.toLowerCase()) before = id;
    else await inherit(uid, id, null);
  }
  return status;
}

/** Sigue con el permiso de aquella extensión, si hay `key`. Y lo que dejó en este equipo se va. */
async function inherit(uid: string, from: string, key: ReturnType<typeof driveKey> | null): Promise<SyncFiles | null> {
  const status = await invoke<SyncFiles | null>('sync_files_inherit', { user: uid, from, key });
  await forgetExtData(from);
  return status;
}

/** Para la cuenta que está en Frame. */
export function startSyncFiles(uid: string, email: string): () => void {
  if (!isTauri()) return () => undefined;
  let stopped = false;
  const take = (status: SyncFiles): void => {
    if (stopped) return;
    publish(status);
    if (status.jobs > 0) void attendJobs(uid);
  };
  const stops = [
    listen<SyncFiles>('sync-files', ({ payload }) => take(payload)),
    // Este dispositivo subió algo, o confirmó que ya lo tiene: que los demás miren.
    listen('sync-files-told', () => sendPeerMessage({ t: 'files' })),
  ];
  void open(uid, email).then(take, (error) => console.error('Sin sincronizar archivos', error));
  const look = () => wake();
  const stopPeers = onPeerMessage((message) => message.t === 'files' && wake());
  // Lo que espera a que acabe la canción que suena, o a que se abra la biblioteca.
  const timer = window.setInterval(() => now?.jobs && void attendJobs(uid), 20_000);
  document.addEventListener('visibilitychange', look);
  window.addEventListener('online', look);
  window.addEventListener(SYNC_NOW_EVENT, look);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    stopPeers();
    document.removeEventListener('visibilitychange', look);
    window.removeEventListener('online', look);
    window.removeEventListener(SYNC_NOW_EVENT, look);
    for (const stop of stops) void stop.then((off) => off());
    void tellUser(null).catch(() => undefined);
    publish(null);
  };
}

/** Un correo de Google: su Drive es el de la cuenta, y el mismo en todos sus dispositivos. */
export const isGmail = (email: string): boolean => /@(gmail|googlemail)\.com$/i.test(email);

/** La persona ya dijo que sí: Google le pide el permiso, y empieza. */
export async function turnOnSyncFiles(uid: string, email: string, onProgress?: GoogleAuthProgress): Promise<void> {
  const own = isGmail(email);
  const [from] = [before, (before = null)];
  const already = from && (await inherit(uid, from, driveKey(email)));
  if (already) return publish(already);
  const key = await authorizeDrive(own ? email : null, onProgress);
  if (own && key.correo.toLowerCase() !== email.toLowerCase()) throw new Error(tr('Elige la cuenta {email}: así tus archivos llegan a todos tus dispositivos.', { email }));
  publish(await invoke<SyncFiles>('sync_files_on', { user: uid, key }));
  sendPeerMessage({ t: 'files' });
}

/** En este dispositivo. `all`: se elimina la cuenta, y con ella lo que haya en su Drive. Los archivos de aquí se quedan. */
export async function turnOffSyncFiles(uid: string, all = false): Promise<void> {
  if (now) publish({ ...now, on: false }); // se ve ya; decírselo a Drive puede tardar unos segundos
  await invoke('sync_files_off', { user: uid, all });
  sendPeerMessage({ t: 'files' });
}
