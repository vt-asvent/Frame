// Lo que el relevo de Wire llama de otras partes de Frame, simulado para
// scripts/probar-relevo.mjs. Todo lee del objeto `__equipo` que la prueba pone
// en el contexto de cada equipo: su biblioteca, su audio, sus adjuntos, sus
// imágenes, su llave y su red. El relevo (relay.ts), el cliente de Drive
// (drive.ts), las reglas (plan.ts), los borrados (removed.ts) y las claves de
// las canciones (song-keys.ts) son los de verdad.

declare global {
  // eslint-disable-next-line no-var
  var __abrir: (dataUrl: string) => Promise<Blob>;
}
globalThis.__abrir = async (dataUrl) => {
  const [, type, payload] = /^data:([^;,]*)[^,]*,(.*)$/s.exec(dataUrl) ?? [];
  return new Blob([Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))], { type });
};

interface Equipo {
  nombre: string;
  /** Las portadas, como `data:`. */
  portadas?: Map<string, string>;
  audio: Map<string, Blob>;
  audioLegible: boolean;
  letras: Map<string, unknown>;
  adjuntos: Map<string, File>;
  imagenes: Map<string, { dataUrl: string; at: number }>;
  refs: { id: string; kind: 'native' | 'own' | 'none'; h?: string; at: number }[];
  llaves: Map<string, string>;
  llaveLegible: boolean;
  google: { renovar: (token: string) => Promise<{ accessToken: string; expiresAt: number }>; retirar: (token: string) => void };
  enviar: (mensaje: Record<string, unknown>) => void;
  fallaGuardar: boolean;
  /** Lo que cabe todavía en su disco. */
  sitio: number;
  /** La red de ahora se paga por lo que se gasta. */
  datos: boolean;
  /** Adjuntos que son el archivo de la persona: cuándo lo cambió, o null si no se deja leer. */
  enlaces: Map<string, number | null>;
}

const equipo = (): Equipo => (globalThis as unknown as { __equipo: Equipo }).__equipo;

// --- react ---
export const useSyncExternalStore = <T>(_subscribe: unknown, getSnapshot: () => T): T => getSnapshot();

// --- @/lib/i18n ---
export const tr = (text: string, params?: Record<string, unknown>): string => text.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? ''));
export const trc = tr;

// --- @/lib/enum-labels ---
export const UNKNOWN_ARTIST = 'Desconocido';

// --- @/lib/capped-fetch ---
export const cappedFetchWith = () => (url: string, init?: RequestInit) => fetch(url, init);

// --- @/lib/extensions/store ---
export const extKey = (id: string, name: string) => `frameExt:${id}:${name}`;
export function extRead<T>(id: string, name: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(extKey(id, name));
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}
export function extWrite(id: string, name: string, value: unknown): void {
  try {
    if (value === undefined || value === null) localStorage.removeItem(extKey(id, name));
    else localStorage.setItem(extKey(id, name), JSON.stringify(value));
  } catch {
    /* lleno o bloqueado */
  }
}
export const onExtensionTeardown = () => undefined;

// --- @/lib/google/auth ---
export async function authorizeDrive(): Promise<{ email: string; accessToken: string; refreshToken: string; expiresAt: number }> {
  throw new Error('la prueba conecta con confirmDriveAccount');
}
export const refreshGoogleAccess = (token: string) => equipo().google.renovar(token);
export const revokeGoogleToken = async (token: string) => equipo().google.retirar(token);

// --- ./platform ---
export const readSongFile = async (song: { id: string }): Promise<Blob | undefined> => equipo().audio.get(song.id);
export async function audioPresent(_uid: string, songs: { id: string }[]): Promise<Set<string>> {
  if (!equipo().audioLegible) throw new Error('almacén sin leer');
  return new Set(songs.filter((song) => equipo().audio.has(song.id)).map((song) => song.id));
}
export async function storeSongFile(song: { id: string }, file: File): Promise<void> {
  if (equipo().fallaGuardar) throw new FileNotSaved('espacio');
  equipo().audio.set(song.id, file);
}
export const dropSongFile = async (id: string): Promise<void> => void equipo().audio.delete(id);
export const onMeteredNetwork = async (): Promise<boolean> => equipo().datos;
export const thisDeviceName = async () => equipo().nombre;
export const setSecret = async (_ext: string, name: string, value: string) => void equipo().llaves.set(name, value);
export const getSecret = async (_ext: string, name: string) => (equipo().llaveLegible ? (equipo().llaves.get(name) ?? null) : null);
export const deleteSecret = async (_ext: string, name: string) => void equipo().llaves.delete(name);

// --- @/data/images ---
export const imageRecord = async (key: string) => equipo().imagenes.get(key) ?? null;
export const saveImage = async (key: string, dataUrl: string, options: { at?: number } = {}) => void equipo().imagenes.set(key, { dataUrl, at: options.at ?? Date.now() });

// --- @/lib/data-url ---
export const blobToDataUrl = async (blob: Blob): Promise<string> => `data:${blob.type || 'application/octet-stream'};base64,${btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())))}`;

// --- @/data/files --- (el dueño de todo es quien está en el equipo)
export const fileIds = async (kind: string): Promise<Set<string>> => new Set(kind === 'grabacion' ? equipo().grabaciones.keys() : equipo().audio.keys());
export async function readFile(kind: string, id: string): Promise<Blob | null> {
  if (kind === 'grabacion') return equipo().grabaciones.get(id) ?? null;
  const dataUrl = kind === 'imagen' ? equipo().imagenes.get(id)?.dataUrl : kind === 'documento' ? equipo().imagenes.get(`noteFile_${id}`)?.dataUrl : equipo().portadas?.get(id);
  return dataUrl ? await (await globalThis.__abrir(dataUrl)) : null;
}
export class FileNotSaved extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}
export const roomFor = (bytes: number): boolean => bytes <= equipo().sitio;
export const hasFile = async (kind: string, id: string) => (await readFile(kind, id)) !== null;
export async function saveFile(kind: string, id: string, blob: Blob): Promise<void> {
  if (kind === 'grabacion') return void equipo().grabaciones.set(id, blob);
  equipo().imagenes.set(`noteFile_${id}`, { dataUrl: await blobToDataUrl(blob), at: Date.now() });
}

// --- @/lib/image-refs ---
export const readImageRefs = () => equipo().refs;
export const isEntityImageKey = (id: string) => /^(courseImage|spaceImage|playlistImage)_/.test(id);
export const entityOfImage = (_uid: string, id: string) => ({ name: id });
export const reconcileImageRefs = async () => undefined;

// --- @/lib/profile-scope ---
/** El perfil abierto en el equipo: el dueño de su contexto. */
export const activeProfileId = () => equipo().uid ?? null;
export const profilesOnDevice = () => new Set([activeProfileId()].filter(Boolean));
export async function fingerprint(dataUrl: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(dataUrl));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

// --- @/lib/lyrics ---
export const storedLyrics = async (songId: string) => equipo().letras.get(songId) ?? null;
export const importLyrics = async (songId: string, lyrics: unknown) => void equipo().letras.set(songId, lyrics);

// --- @/data/attachments ---
export async function attachmentState(id: string): Promise<{ live: boolean; at: number | null } | null> {
  if (equipo().enlaces.has(id)) return { live: true, at: equipo().enlaces.get(id)! };
  const file = equipo().adjuntos.get(id);
  return file ? { live: false, at: file.lastModified } : null;
}
export const readAttachment = async (id: string) => (equipo().enlaces.get(id) === null ? null : (equipo().adjuntos.get(id) ?? null));
export async function storeAttachmentCopy(id: string, file: File, _who?: string, newer = false): Promise<void> {
  const here = await attachmentState(id);
  if (!here || (newer && !here.live)) equipo().adjuntos.set(id, file);
}

// --- @/lib/sync-peers ---
export const sendPeerMessage = (message: Record<string, unknown>) => equipo().enviar(message);

// --- @/lib/sync-status ---
export const SYNC_RECHECK_EVENT = 'frame:sync-recheck';
