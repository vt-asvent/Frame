import { useSyncExternalStore } from 'react';
import { authorizeDrive, refreshGoogleAccess, revokeGoogleToken } from '@/lib/google/auth';
import { extKey, extRead, extWrite, onExtensionTeardown } from '@/lib/extensions/store';
import { libraryKeys } from '@/lib/song-keys';
import { fileIds, FileNotSaved, hasFile, readFile, roomFor, saveFile } from '@/data/files';
import { imageRecord, saveImage } from '@/data/images';
import { blobToDataUrl } from '@/lib/data-url';
import { entityOfImage, isEntityImageKey, readImageRefs, reconcileImageRefs, type ImageRef } from '@/lib/image-refs';
import { activeProfileId, fingerprint, profilesOnDevice } from '@/lib/profile-scope';
import { importLyrics, storedLyrics, type SongLyrics } from '@/lib/lyrics';
import { attachmentState, readAttachment, storeAttachmentCopy } from '@/data/attachments';
import { sendPeerMessage } from '@/lib/sync-peers';
import { SYNC_RECHECK_EVENT } from '@/lib/sync-status';
import { tr } from '@/lib/i18n';
import { UNKNOWN_ARTIST } from '@/lib/enum-labels';
import type { ArchivedNote, ArchivedTask, LocalCalendarEvent, Note, Song, Task } from '@/types';
import { Drive, DriveError, FOLDER_MIME, noDriveScope, type DriveFile } from './drive';
import { audioPresent, deleteSecret, dropSongFile, getSecret, onMeteredNetwork, readSongFile, setSecret, storeSongFile, thisDeviceName } from './platform';
import { parseUpdate, planCycle, updateKey, WEEK_MS, type DeviceRecord, type ItemKind, type LocalView, type RelayItem } from './plan';
import { forgetAllRemoved, forgetRemovedSongs, lyricsMarks, noteLyrics, removedSongs } from './removed';

// ============================================================
// Wire: el relevo por Google Drive (1.7.3). Ver plan.ts para las reglas.
//
// En el Drive del usuario, una carpeta «Frame · Wire» por cuenta de Frame
// (marcada con un resumen de su id, no con el id): la ficha de cada equipo
// («Equipo · …json») y lo que está de paso (canciones con su ficha de datos,
// adjuntos de tareas, archivos de recursos, desde la 1.9.2 las imágenes
// propias de asignaturas, colecciones y playlists y, desde la 2.0.0, el audio
// de las grabaciones de voz). Lo que llega a un equipo entra en Frame como si
// se hubiera importado ahí.
//
// 1.9.2: lo que ya está en todos los equipos se borra de Drive del todo (en
// su papelera seguía ocupando espacio un mes); cuando algo viaja, los demás
// equipos abiertos se enteran al momento por el canal de la cuenta en vez de
// en su vuelta del minuto y medio; y una cola larga no espera entre vueltas.
//
// La cuenta de Drive es de ESTE equipo: el token de renovación lo guarda
// cifrado el núcleo nativo; aquí solo vive en memoria el de acceso.
//
// 1.9.6 (Android 1.3.5): este archivo es el mismo en Windows y en Android; lo
// que cambia de una plataforma a otra está en platform.ts. Y se blinda:
//
//  · «Lo tengo» es tener los BYTES, no la ficha. Una canción cuya ficha quedó
//    sin audio se vuelve a traer y se repara en su sitio.
//  · «Lo rechacé» es algo que pasó, no algo que se deduce de que falte: una
//    canción, porque el usuario la borró aquí (removed.ts); un adjunto, un
//    recurso o una imagen, porque su ficha (que viaja con la cuenta) ya no
//    existe. Perder el almacén de música ya no marca la biblioteca entera como
//    «borrada»: vuelve sola desde los otros equipos.
//  · Cada canción conserva la clave con la que el relevo la vio por primera
//    vez (`ids`): cambiarle el título no la duplica en los demás equipos.
//  · Lo que baja se comprueba (tamaño y huella SHA-256 de Drive) antes de
//    entrar; lo que sube, que Drive lo recibió entero.
//  · La carpeta se busca en cada vuelta: si el usuario la borró, se crea otra;
//    si dos equipos crearon una cada uno, todos acaban en la más antigua.
//  · El tiempo es el de Drive, no el del equipo: un reloj mal puesto no hace
//    que se dé por ausente a nadie.
//  · Sin red no se intenta. Si Google pide ir despacio, se espera cada vez
//    más. Si el Drive se llena, se deja de subir (y se sigue bajando). Si
//    Google retiró el permiso, se deja de insistir y se pide volver a conectar.
//  · El Drive del usuario no se llena: lo que espera en la carpeta tiene tope
//    y siempre se deja espacio libre.
//
// 2.0.5: un objeto que falla no detiene a los demás.
//
//  · «No hay red» no es «este archivo no pasa»: el que falla descansa, cada vez
//    más, y la vuelta sigue. Solo dos seguidos son la red.
//  · Lo que no cabe en este equipo no se baja, y se dice. Con datos móviles, las
//    canciones y las grabaciones esperan al wifi (salvo «Sincronizar ahora»).
//  · Los documentos, antes que la música; y la música que espera a un equipo
//    apagado no les cierra el paso.
//  · Un adjunto en el que se sigue escribiendo vuelve a viajar cuando cambia, y
//    la letra que se añade después también (`update`, ver plan.ts).
//  · Cada canción que llega queda en la biblioteca en el acto.
//  · Desconectar un equipo no desconecta a los demás.
//
// Lo prueba scripts/probar-relevo.mjs: este mismo archivo, con un Drive falso,
// tres equipos y fallos provocados (cortes, 401, 429, 5xx, Drive lleno,
// descargas truncadas, carpeta borrada o repetida, almacén perdido, relojes
// mal puestos, vueltas cortadas a la mitad).
// ============================================================

export const WIRE = 'frame.wire';
const ROOT_NAME = 'Frame · Wire';
const SECRET = 'drive-refresh';
/** Por vuelta, como mucho: así una biblioteca enorme no bloquea nada. */
const MAX_TRANSFERS = 8;
const MAX_BYTES = 400 * 1024 * 1024;
const MAX_FILE = 300 * 1024 * 1024;
/** La ficha del equipo se reescribe al cambiar, y si no, cada tanto (latido). */
const HEARTBEAT_MS = 20 * 60 * 1000;
/** Hasta este peso, lo que baja se comprueba también con su huella (calcularla lo carga en memoria). */
const VERIFY_HASH_MAX = 64 * 1024 * 1024;
/** Tras un «ve más despacio» o un fallo de Google: 2, 4, 8… minutos, hasta media hora. */
const PAUSE_STEP_MS = 2 * 60_000;
const PAUSE_MAX_MS = 30 * 60_000;
/** Lo que espera en Drive a que lo bajen (sin contar lo que va para siempre) no pasa de aquí. */
const BACKLOG_MAX = 2 * 1024 * 1024 * 1024;
/** Espacio del Drive del usuario que Wire nunca ocupa. */
const DRIVE_RESERVE = 300 * 1024 * 1024;
/** Un objeto que llega mal tres veces seguidas descansa este rato. */
const STUBBORN_REST_MS = 6 * 60 * 60 * 1000;
/** Un documento en el que se está escribiendo no viaja a cada «Guardar»: espera a llevar este rato quieto. */
const SETTLED_MS = 5 * 60_000;
/** Con datos móviles, lo que pese más que esto espera al wifi, sea lo que sea. */
const LIGHT = 10 * 1024 * 1024;
/** Dos grabaciones con el mismo título y artista cuya duración difiere en más de esto (s) son distintas: la de estudio y la del directo. */
const OTHER_TAKE_S = 10;
/** Una ficha de datos sin canción (o repetida) se quita pasado este rato; antes puede ser una subida en curso. */
const ORPHAN_META_MS = 60 * 60 * 1000;
/** Una canción en Drive sin ficha de datos: pasado este rato, quien la tenga se la repone. */
const META_REPAIR_MS = 10 * 60 * 1000;
/** Cortes de red seguidos a partir de los cuales ya se avisa. */
const NETWORK_FAILS_SHOWN = 5;
const HELLO_EVERY_MS = 10 * 60_000;
/**
 * Versión del relevo que escribe cada equipo en su ficha. 1: hasta Frame 1.9.5. 2: desde la
 * 1.9.6 (Android 1.3.5). 3: desde la 2.0.0. 4: desde la 2.0.5. El de la 1 tenía un fallo al
 * recibir canciones con cola pendiente (las bajaba otra vez, duplicadas): a un equipo así no se
 * le envían canciones hasta que se actualice. Los de la 1 y la 2 no conocen las grabaciones, ni
 * los anteriores a la 4 las versiones nuevas de un adjunto: no se les esperan.
 */
const RELAY_VERSION = 4;
const SONGS_SAFE_FROM = 2;
const RECORDINGS_FROM = 3;
const UPDATES_FROM = 4;

export interface WireConnection {
  email: string;
  connectedAt: string;
  /** Perfil de Frame que conectó este Drive (2.0.3): en este equipo solo releva para esa persona. */
  owner?: string;
  /** El invitado que era al conectarlo: la carpeta de Drive aún lleva su marca. */
  was?: string;
}

export interface WireItemView {
  id: string;
  key: string;
  kind: ItemKind;
  name: string;
  size: number;
  fromName: string;
  permanent: boolean;
  /** Nombres de los equipos que aún lo esperan. */
  waiting: string[];
  pinned: boolean;
}

export interface WireDeviceView {
  id: string;
  name: string;
  lastSeen: number;
  self: boolean;
  active: boolean;
}

export interface WireActivity {
  at: number;
  kind: 'up' | 'down' | 'remove' | 'info' | 'error';
  text: string;
}

export interface WireStatus {
  phase: 'off' | 'idle' | 'syncing' | 'error';
  account: string | null;
  lastSync: number | null;
  error: string | null;
  /** Google retiró el permiso (o la llave no se puede leer aquí): hay que volver a conectar Drive. */
  reauth: boolean;
  /** Otro equipo de la cuenta tiene Wire en una cuenta de Drive distinta: no se pasan nada. */
  otherDrive: boolean;
  /** Equipos con una versión de Frame anterior: hasta que se actualicen no se les envían canciones. */
  outdated: string[];
  shareable: { songs: number; files: number };
  pendingUp: number;
  pendingDown: number;
  items: WireItemView[];
  devices: WireDeviceView[];
  log: WireActivity[];
  transfer: { name: string; direction: 'up' | 'down' } | null;
}

// ------------------------------------------------------------
// Estado para la interfaz
// ------------------------------------------------------------

let status: WireStatus = {
  phase: 'off',
  account: null, // lo pone openWireFor, cuando se sabe quién abrió Frame
  lastSync: null,
  error: null,
  reauth: false,
  otherDrive: false,
  outdated: [],
  shareable: { songs: 0, files: 0 },
  pendingUp: 0,
  pendingDown: 0,
  items: [],
  devices: [],
  log: [],
  transfer: null,
};
const listeners = new Set<() => void>();

function patch(next: Partial<WireStatus>) {
  status = { ...status, ...next };
  listeners.forEach((fn) => fn());
}

function note(kind: WireActivity['kind'], text: string) {
  // El mismo aviso repetido (algo que no sube, vuelta tras vuelta) se anota una vez.
  if (status.log[0]?.kind === kind && status.log[0].text === text) return;
  patch({ log: [{ at: Date.now(), kind, text }, ...status.log].slice(0, 60) });
}

export function useWireStatus(): WireStatus {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => status,
    () => status
  );
}

// ------------------------------------------------------------
// Cuenta de Drive
// ------------------------------------------------------------

const savedConnection = () => extRead<WireConnection | null>(WIRE, 'connection', null);

/** El Drive de quien tiene Frame abierta; null si no conectó ninguno, aunque aquí haya uno de otra persona. */
export const wireConnection = (): WireConnection | null => {
  const saved = savedConnection();
  return saved?.owner && saved.owner === activeProfileId() ? saved : null;
};
/** Aquí hay un Drive conectado, pero no es de quien tiene Frame abierta. */
export const wireOfAnother = (): boolean => !!savedConnection() && !wireConnection();

/** Hasta la 2.0.2 la conexión no decía de quién era. Se atribuye solo con pruebas: por ella relevó una sola persona, y es
 *  una de las que siguen aquí. Si no (nadie, varias, o alguien que ya no está), de nadie: quien la quiera la conecta otra
 *  vez. Nunca «a quien esté abierto». */
async function ownerOfOldConnection(): Promise<string | null> {
  const prefix = extKey(WIRE, stateName(''));
  const used = Object.keys(localStorage).filter((key) => key.startsWith(prefix));
  if (used.length !== 1) return null;
  for (const uid of profilesOnDevice()) if (prefix + (await userTagOf(uid)) === used[0]) return uid;
  return null;
}

/** Frame se abrió con esta persona: de quién es el Drive de aquí, y nada en memoria de la anterior. */
export async function openWireFor(): Promise<void> {
  const saved = savedConnection();
  if (saved && !saved.owner) {
    const owner = await ownerOfOldConnection();
    if (owner) extWrite(WIRE, 'connection', { ...saved, owner } satisfies WireConnection);
  }
  access = null;
  latest = null;
  currentUserTag = null;
  calm();
  mismatched.clear();
  deviceCache.clear();
  recentUploads.clear();
  const own = wireConnection();
  patch({ phase: own ? 'idle' : 'off', account: own?.email ?? null, lastSync: null, items: [], devices: [], log: [], pendingDown: 0, pendingUp: 0, transfer: null, error: null, reauth: false, otherDrive: false, outdated: [] });
}

/** Al eliminar una cuenta: si el Drive de aquí era suyo (o no se sabe de quién), se retira el permiso y se borra su llave. */
export async function forgetWireOf(uids: Set<string>): Promise<void> {
  const saved = savedConnection();
  if (saved && (!saved.owner || uids.has(saved.owner))) await disconnectWire(!!saved.owner);
  for (const uid of uids) extWrite(WIRE, stateName(await userTagOf(uid)), null);
}

/** El relevo está encendido en este equipo (lo dice WireRuntime al montarse y al parar). */
let runtimeOn = false;
export const setWireRuntime = (on: boolean) => {
  runtimeOn = on;
};
/** Este equipo manda y recibe por Wire: encendido, con su Drive conectado y sin que Google haya retirado el permiso. */
export const wireWorking = (): boolean => runtimeOn && !!wireConnection() && !needsReauth;

/** Un objeto falló: descansa cada vez más (la primera vez, nada; después 2, 4, 8… minutos, hasta 6 horas) y los demás siguen. */
function rest(id: string): void {
  const fails = (stubborn.get(id)?.fails ?? 0) + 1;
  stubborn.set(id, { fails, until: fails > 1 ? Date.now() + Math.min(STUBBORN_REST_MS, PAUSE_STEP_MS * 2 ** (fails - 2)) : 0 });
}
const resting = (id: string): boolean => {
  const until = stubborn.get(id)?.until ?? 0;
  return until > Date.now() && until - Date.now() <= STUBBORN_REST_MS; // un reloj que retrocede no lo alarga
};

let access: { token: string; expiresAt: number } | null = null;
/** Google ya no acepta la llave guardada: no se insiste hasta que el usuario vuelva a conectar. */
let needsReauth = false;
/** No se da otra vuelta sola antes de este momento (Google pidió espacio). */
let pausedUntil = 0;
let pauseSteps = 0;
let networkFails = 0;
/** Vueltas seguidas en que algo «ya no estaba» en Drive: dos se reintentan en silencio. */
let vanished = 0;
/** Vueltas seguidas en que Drive no aceptó el acceso: la primera se reintenta en silencio. */
let refused = 0;

const reauthText = () => tr('Google retiró el permiso: vuelve a conectar tu Drive.');
/** Drive contestó que falta su permiso: tampoco se arregla insistiendo. */
let noScope = false;

function calm() {
  needsReauth = false;
  noScope = false;
  pausedUntil = 0;
  pauseSteps = 0;
  networkFails = 0;
  stubborn.clear();
}

async function accessToken(): Promise<string> {
  if (access && access.expiresAt - Date.now() > 60_000) return access.token;
  const refresh = await getSecret(WIRE, SECRET);
  if (!refresh) {
    // No hay llave (o este equipo no puede abrirla): solo se arregla conectando otra vez.
    needsReauth = true;
    throw new DriveError('auth', reauthText());
  }
  try {
    const fresh = await refreshGoogleAccess(refresh);
    access = { token: fresh.accessToken, expiresAt: fresh.expiresAt };
    return fresh.accessToken;
  } catch (error) {
    // invalid_grant: el usuario quitó el permiso en su cuenta de Google (o Google lo caducó).
    if (/invalid_grant|revoked|expired/i.test(String(error instanceof Error ? error.message : error))) {
      needsReauth = true;
      throw new DriveError('auth', reauthText());
    }
    throw new DriveError('network', tr('No se pudo hablar con Google.'));
  }
}

/** Paso 1 al instalar: el usuario elige la cuenta. Aún no se guarda nada. */
export const chooseDriveAccount = (...args: Parameters<typeof authorizeDrive>) => authorizeDrive(...args);

/** Paso 2: el usuario confirmó esa cuenta. También sirve para volver a conectar. */
export async function confirmDriveAccount(grant: Awaited<ReturnType<typeof authorizeDrive>>): Promise<void> {
  // El de otra persona deja de usarse aquí: se retira su permiso, no se hereda.
  if (wireOfAnother()) await disconnectWire();
  const before = wireConnection();
  const sameAccount = !!before && before.email.toLowerCase() === grant.email.toLowerCase();
  // Si aquí no había una llave legible, este equipo es nuevo para el relevo aunque sus datos
  // digan otra cosa (una copia de seguridad restaurada en otro aparato trae la identidad del
  // primero, pero no su llave): identidad nueva, para que dos aparatos nunca compartan una.
  const hadKey = !!(await getSecret(WIRE, SECRET).catch(() => null));
  if (!hadKey) for (const name of ['device', 'deviceFile', 'lastRecord']) extWrite(WIRE, name, null);
  // Otra cuenta de Drive: su carpeta es otra. La de antes no vale aquí.
  if (!sameAccount) for (const name of ['deviceFile', 'root', 'lastRecord']) extWrite(WIRE, name, null);
  // Una conexión nueva empieza de cero: lo borrado antes no es un rechazo. Volver a conectar
  // la misma cuenta (Google retiró el permiso) no lo es: lo borrado mientras tanto sigue borrado.
  if (!(sameAccount && hadKey)) forgetAllRemoved();
  deviceCache.clear();
  recentUploads.clear();
  await setSecret(WIRE, SECRET, grant.refreshToken);
  access = { token: grant.accessToken, expiresAt: grant.expiresAt };
  calm();
  mismatched.clear();
  extWrite(WIRE, 'connection', { email: grant.email, connectedAt: sameAccount && hadKey ? before!.connectedAt : new Date().toISOString(), owner: activeProfileId() ?? undefined } satisfies WireConnection);
  await device();
  patch({ account: grant.email, phase: 'idle', error: null, reauth: false, otherDrive: false });
  note('info', tr('Conectado a Google Drive ({email}).', { email: grant.email }));
  lastHello = 0;
}

/**
 * Sale del relevo: quita la ficha de este equipo y borra la llave. El permiso de Google es el mismo para todos los equipos
 * de la persona: solo se retira si no queda otro usándolo. `all`: se elimina la cuenta, y con ella la carpeta (a la papelera
 * de su Drive) y el permiso.
 */
export async function disconnectWire(all = false): Promise<void> {
  stopped = true;
  let last = all;
  try {
    const own = extRead<string | null>(WIRE, 'deviceFile', null);
    const root = extRead<SavedRoot | null>(WIRE, 'root', null);
    const drive = new Drive(accessToken);
    if (root && !needsReauth) {
      if (all) await drive.trash(root.id);
      else {
        const left = await drive.list(`'${root.id}' in parents and appProperties has { key='frameWire' and value='device' }`);
        last = left.every((f) => f.id === own || f.appProperties.device === selfId);
        if (own) await drive.remove(own);
      }
    }
  } catch {
    /* sin red: los demás dejarán de esperarlo en una semana */
  }
  const refresh = last ? await getSecret(WIRE, SECRET).catch(() => null) : null;
  if (refresh) await revokeGoogleToken(refresh).catch(() => undefined);
  await deleteSecret(WIRE, SECRET).catch(() => undefined);
  access = null;
  calm();
  mismatched.clear();
  // Volver a conectar empieza de cero: también vuelve lo que se borró aquí. Lo fijado sigue fijado.
  if (currentUserTag) extWrite(WIRE, stateName(currentUserTag), { known: [], declined: [], pins: readState(currentUserTag).pins, ids: {} } satisfies SavedState);
  for (const name of ['connection', 'deviceFile', 'root', 'lastRecord']) extWrite(WIRE, name, null);
  deviceCache.clear();
  recentUploads.clear();
  patch({ phase: 'off', account: null, items: [], devices: [], pendingDown: 0, pendingUp: 0, transfer: null, error: null, reauth: false, otherDrive: false, outdated: [] });
  stopped = false;
}

onExtensionTeardown(WIRE, () => disconnectWire());

// ------------------------------------------------------------
// Este equipo
// ------------------------------------------------------------

interface DeviceIdentity {
  id: string;
  name: string;
}

async function device(): Promise<DeviceIdentity> {
  const saved = extRead<DeviceIdentity | null>(WIRE, 'device', null);
  if (saved && typeof saved.id === 'string' && saved.id) return saved;
  const created = { id: crypto.randomUUID(), name: (await thisDeviceName().catch(() => '')) || 'Frame' };
  extWrite(WIRE, 'device', created);
  return created;
}

export function renameDevice(name: string) {
  const current = extRead<DeviceIdentity | null>(WIRE, 'device', null);
  if (current && name.trim()) extWrite(WIRE, 'device', { ...current, name: name.trim().slice(0, 40) });
}

export const deviceName = () => extRead<DeviceIdentity | null>(WIRE, 'device', null)?.name ?? null;

// ------------------------------------------------------------
// El tiempo es el de Drive
// ------------------------------------------------------------

/**
 * Cuánto adelanta Drive al reloj de este equipo. Se mide cada vez que Drive
 * recibe la ficha del equipo (devuelve su hora). null: aún sin medir en esta
 * sesión. No se guarda: el reloj del equipo puede haberse corregido entre medias.
 */
let clockOffset: number | null = null;
const driveNow = () => Date.now() + (clockOffset ?? 0);

/** Si el reloj del equipo dio un salto (lo cambiaron a mano), la medida ya no vale. */
let tick: { wall: number; steady: number } | null = null;
function watchClock() {
  const steady = typeof performance !== 'undefined' ? performance.now() : 0;
  const wall = Date.now();
  if (tick && Math.abs(wall - tick.wall - (steady - tick.steady)) > 60_000) clockOffset = null;
  tick = { wall, steady };
}

// ------------------------------------------------------------
// Lo que hay en este equipo
// ------------------------------------------------------------

export interface WireContext {
  uid: string;
  songs: Song[];
  /** Devuelve cuántas entraron: una que ya estaba no entra. */
  addSongs: (songs: Song[]) => Promise<number>;
  tasks: Task[];
  archivedTasks: ArchivedTask[];
  incompleteTasks: ArchivedTask[];
  notes: Note[];
  archivedNotes: ArchivedNote[];
  localEvents: LocalCalendarEvent[];
}

const hashes = new Map<string, string>();
async function hash(text: string): Promise<string> {
  const known = hashes.get(text);
  if (known) return known;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
  if (hashes.size > 20_000) hashes.clear();
  hashes.set(text, hex);
  return hex;
}

/** La huella SHA-256 de un archivo, como la da Drive. */
async function sha256Of(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Imágenes propias (clave con su huella) que ya se vio que están aquí. */
const imagesHere = new Set<string>();

/** Lo que el relevo necesita de la ficha de una grabación (`recordings_<uid>`, que viaja con la cuenta). */
interface RecordingCard {
  id: string;
  name?: string;
  mimeType?: string;
}
function readRecordings(uid: string): RecordingCard[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(`recordings_${uid}`) ?? '[]');
    return Array.isArray(stored) ? stored.filter((r): r is RecordingCard => !!r && typeof (r as RecordingCard).id === 'string') : [];
  } catch {
    return [];
  }
}

/** «i:<clave de la imagen>:<huella>»: si la imagen cambia, es otra. */
const imageItemKey = (ref: ImageRef) => `i:${ref.id}:${ref.h}`;
const parseImageKey = (key: string) => /^i:(.+):([^:]+)$/.exec(key);

const SONG = 's:';
/** El separador de song-keys.ts: título, artista y, en las copias, su número. */
const PART = '\u001f';
const isSongItem = (key: string) => key.startsWith(SONG);

interface Inventory {
  view: LocalView;
  songsByKey: Map<string, Song>;
  /** Canciones cuya ficha está aquí pero su audio no: si llega, se repara en su sitio. */
  silent: Map<string, Song>;
  /** La clave con la que viaja cada canción de aquí. */
  ids: Record<string, string>;
  attachments: Set<string>;
  noteFiles: Map<string, Note>;
  images: Map<string, ImageRef>;
  /** Grabaciones con ficha aquí, por su clave «r:<id>». */
  recordings: Map<string, RecordingCard>;
  /** De qué versión es lo que hay aquí de cada cosa que puede cambiar (adjuntos y letras): cuándo cambió. */
  versions: Map<string, number>;
  /** Claves de los adjuntos que son el archivo de la persona: lo que llegue no los pisa. */
  live: Set<string>;
  /** Borrados del usuario ya recogidos en `view.declined`. */
  consumed: Set<string>;
  uid: string;
}

async function inventory(ctx: WireContext, deviceId: string, state: RelayState): Promise<Inventory> {
  const have = new Set<string>();
  const keep = new Set<string>(state.pins);
  const uploadable = new Map<string, ItemKind>();
  const songsByKey = new Map<string, Song>();
  const silent = new Map<string, Song>();
  const ids: Record<string, string> = {};
  const natural = libraryKeys(ctx.songs);
  // Qué canciones tienen su audio aquí. Si no se puede saber, se dan todas por completas:
  // antes no pedir nada que pedir la biblioteca entera por un fallo de lectura.
  const present = await audioPresent(ctx.uid, ctx.songs).catch(() => null);

  // La clave de cada canción. 1.º, la que ya tenía: no cambia aunque cambie su título.
  const taken = new Set<string>();
  for (const song of ctx.songs) {
    const sticky = state.ids[song.id];
    if (!sticky || taken.has(sticky)) continue;
    ids[song.id] = sticky;
    taken.add(sticky);
  }
  // 2.º, las nuevas: la de su título y artista (song-keys.ts), si está libre.
  const crowded: Song[] = [];
  for (const song of ctx.songs) {
    if (ids[song.id]) continue;
    const key = `${SONG}${await hash(natural[song.id] ?? song.id)}`;
    if (taken.has(key)) {
      crowded.push(song);
      continue;
    }
    ids[song.id] = key;
    taken.add(key);
  }
  // 3.º, si otra canción de aquí ya lleva esa: la primera copia libre.
  for (const song of crowded) {
    const base = (natural[song.id] ?? song.id).split(PART).slice(0, 2).join(PART);
    for (let n = 1; n <= 40 && !ids[song.id]; n++) {
      const key = `${SONG}${await hash(n === 1 ? base : `${base}${PART}${n}`)}`;
      if (taken.has(key)) continue;
      ids[song.id] = key;
      taken.add(key);
    }
  }
  for (const song of ctx.songs) {
    const key = ids[song.id];
    if (!key) continue;
    if (song.isFavorite) keep.add(key);
    if (present && !present.has(song.id)) {
      silent.set(key, song);
      continue;
    }
    have.add(key);
    uploadable.set(key, 'song');
    songsByKey.set(key, song);
  }

  /** Lo que hay aquí de una versión dicha, para que los demás sepan si la suya es más vieja. `mine`: la puso la persona aquí. */
  const versions = new Map<string, number>();
  const versioned = (base: string, at: number, mine: boolean) => {
    versions.set(base, at);
    have.add(updateKey(base, at));
    if (mine && Math.abs(Date.now() - at) > SETTLED_MS) uploadable.set(updateKey(base, at), 'update');
  };
  const marks = lyricsMarks(ctx.uid);
  for (const [key, song] of songsByKey) if (marks[song.id]) versioned(key, marks[song.id], true);

  const attachments = new Set<string>();
  const live = new Set<string>();
  for (const owner of [...ctx.tasks, ...ctx.archivedTasks, ...ctx.incompleteTasks, ...ctx.localEvents]) {
    for (const a of owner.attachments ?? []) {
      const key = `a:${a.id}`;
      if (a.kind !== 'file' || attachments.has(key)) continue;
      attachments.add(key);
      const here = await attachmentState(a.id, ctx.uid).catch(() => null);
      if (!here) continue;
      have.add(key);
      if (here.live) live.add(key);
      if (here.at === null) continue; // es el de la persona, y ahora no se deja leer: ni se pide otro ni se promete
      uploadable.set(key, 'attachment');
      versioned(key, here.at, here.live);
    }
  }
  const noteFiles = new Map<string, Note>();
  for (const n of [...ctx.notes, ...ctx.archivedNotes]) {
    if (n.kind !== 'file') continue;
    const key = `n:${n.id}`;
    noteFiles.set(key, n);
    if (await hasFile('documento', n.id, ctx.uid).catch(() => false)) {
      have.add(key);
      uploadable.set(key, 'note');
    }
  }
  // Imágenes propias (1.9.2): la referencia viaja con la cuenta; la imagen, por aquí.
  const images = new Map<string, ImageRef>();
  for (const ref of readImageRefs(ctx.uid)) {
    if (ref.kind !== 'own' || !ref.h || !isEntityImageKey(ref.id)) continue;
    const key = imageItemKey(ref);
    images.set(key, ref);
    if (!imagesHere.has(key)) {
      const local = await imageRecord(ref.id, ctx.uid).catch(() => null);
      if (local && (await fingerprint(local.dataUrl)) === ref.h) imagesHere.add(key);
    }
    if (imagesHere.has(key)) {
      have.add(key);
      uploadable.set(key, 'image');
    }
  }

  // Grabaciones de voz (2.0.0): la ficha viaja con la cuenta; el audio, por aquí.
  const recordings = new Map<string, RecordingCard>();
  const cards = readRecordings(ctx.uid);
  const audios = cards.length > 0 ? await fileIds('grabacion', ctx.uid).catch(() => new Set<string>()) : new Set<string>();
  for (const card of cards) {
    const key = `r:${card.id}`;
    recordings.set(key, card);
    if (audios.has(card.id)) {
      have.add(key);
      uploadable.set(key, 'recording');
    }
  }

  // Lo rechazado: solo lo que consta.
  const recordHere = (key: string) =>
    key.startsWith('a:')
      ? attachments.has(key)
      : key.startsWith('n:')
        ? noteFiles.has(key)
        : key.startsWith('i:')
          ? images.has(key)
          : key.startsWith('r:')
            ? recordings.has(key)
            : true;
  const declined = new Set(state.declined);
  // Canciones: las que el usuario borró aquí con Wire conectado (removed.ts).
  const here = new Set(ctx.songs.map((song) => song.id));
  const consumed = new Set<string>();
  for (const entry of removedSongs(ctx.uid)) {
    consumed.add(entry.id);
    if (here.has(entry.id)) continue;
    declined.add(state.ids[entry.id] ?? `${SONG}${await hash(entry.key)}`);
  }
  // Una sola vez, al llegar de una versión que aún deducía los borrados: lo que estaba y ya no está.
  if (state.legacy) for (const key of state.known) if (isSongItem(key) && !taken.has(key)) declined.add(key);
  // Adjuntos, recursos e imágenes: su ficha viaja con la cuenta; si ya no existe, no se esperan.
  for (const key of state.known) if (!isSongItem(key) && !recordHere(key)) declined.add(key);
  // Y lo que vuelve a estar (o vuelve a tener ficha) deja de estar rechazado.
  for (const key of [...declined]) {
    if (isSongItem(key) ? taken.has(key) : have.has(key) || recordHere(key)) declined.delete(key);
  }

  return {
    view: { deviceId, now: driveNow(), have, declined, keep, uploadable },
    songsByKey,
    silent,
    ids,
    attachments,
    noteFiles,
    images,
    recordings,
    versions,
    live,
    consumed,
    uid: ctx.uid,
  };
}

// ------------------------------------------------------------
// Estado del relevo en este equipo (por cuenta de Frame)
// ------------------------------------------------------------

interface SavedState {
  /** De lo que no es canción, lo que había aquí al terminar la vuelta anterior. */
  known: string[];
  declined: string[];
  /** Fijados a mano para que queden en Drive. */
  pins: string[];
  /** Id de canción de aquí → la clave con la que viaja. */
  ids: Record<string, string>;
}

interface RelayState extends SavedState {
  /** El estado lo escribió una versión anterior a la 1.9.6 (deducía los borrados). */
  legacy: boolean;
}

const stateName = (userTag: string) => `state:${userTag}`;
/** La marca de la cuenta de Frame en la carpeta y en el estado (un resumen de su id, no el id). */
const userTagOf = async (uid: string) => (await hash(`frame-user:${uid}`)).slice(0, 16);

function readState(userTag: string): RelayState {
  const raw = extRead<Partial<SavedState> | null>(WIRE, stateName(userTag), null);
  const strings = (value: unknown) => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);
  const ids: Record<string, string> = {};
  const savedIds = raw && typeof raw === 'object' ? raw.ids : undefined;
  if (savedIds && typeof savedIds === 'object') {
    for (const [id, key] of Object.entries(savedIds)) if (typeof key === 'string') ids[id] = key;
  }
  return {
    known: strings(raw?.known),
    declined: strings(raw?.declined),
    pins: strings(raw?.pins),
    ids,
    legacy: !!raw && typeof raw === 'object' && savedIds === undefined,
  };
}

/** Guarda el estado. false si el almacenamiento no lo aceptó (lleno): nada debe darse por anotado. Lo fijado lo decide la
 *  persona, quizá a media vuelta: siempre es lo que haya ahora. */
function writeState(userTag: string, state: Omit<SavedState, 'pins'>): boolean {
  const next: SavedState = { known: state.known, declined: state.declined, pins: readState(userTag).pins, ids: state.ids };
  const text = JSON.stringify(next);
  extWrite(WIRE, stateName(userTag), next);
  return JSON.stringify(extRead<unknown>(WIRE, stateName(userTag), null)) === text;
}

let currentUserTag: string | null = null;

/**
 * De estas canciones (por la clave que dejan en una playlist, song-keys.ts), las que el usuario BORRÓ en este
 * equipo. Para el verificador de sincronización (1.9.9): no le «faltan», las quitó él, y el relevo no se las
 * vuelve a traer. Hasta la 1.9.8 contaban como pendientes para siempre y «Corregir» no podía arreglarlo.
 */
export async function songsDeclinedHere(uid: string, keys: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (keys.length === 0 || !wireConnection()) return out;
  // Lo recién borrado (aún sin recoger por el relevo) y lo que su estado ya tiene por rechazado.
  const fresh = new Set(removedSongs(uid).map((entry) => entry.key));
  const declined = new Set(readState(await userTagOf(uid)).declined);
  for (const key of keys) if (fresh.has(key) || declined.has(`${SONG}${await hash(key)}`)) out.add(key);
  return out;
}

/** Fija (o suelta) un objeto del relevo: fijado, queda en Drive para siempre. */
export function togglePin(key: string) {
  if (!currentUserTag) return;
  const { legacy: _legacy, ...state } = readState(currentUserTag);
  const pins = new Set(state.pins);
  if (pins.has(key)) pins.delete(key);
  else pins.add(key);
  // Un estado antiguo sigue siéndolo hasta su primera vuelta: sin `ids` mientras tanto.
  extWrite(WIRE, stateName(currentUserTag), _legacy ? { known: state.known, declined: state.declined, pins: [...pins] } : { ...state, pins: [...pins] });
  patch({ items: status.items.map((i) => (i.key === key ? { ...i, pinned: pins.has(key) } : i)) });
  requestWireCycle();
}

// ------------------------------------------------------------
// Drive: carpeta, fichas y objetos
// ------------------------------------------------------------

interface SavedRoot {
  id: string;
  user: string;
}

/** Los fallos que no son de un objeto sino de la conexión: cortan la vuelta. */
const breaksCycle = (error: unknown) => error instanceof DriveError && (error.kind === 'auth' || error.kind === 'rate' || error.kind === 'network' || error.kind === 'server');

/**
 * La carpeta del relevo de esta cuenta de Frame en este Drive. Se busca en cada
 * vuelta, no se da por sabida: el usuario pudo borrarla, y dos equipos que
 * conectaron a la vez pudieron crear una cada uno. Manda la más antigua.
 */
async function resolveRoot(drive: Drive, userTag: string, deviceId: string): Promise<string> {
  const saved = extRead<SavedRoot | null>(WIRE, 'root', null);
  const mine = saved && saved.user === userTag && typeof saved.id === 'string' ? saved : null;
  const isRoot = (f: DriveFile) => f.mimeType === FOLDER_MIME && f.appProperties.frameWire === 'root' && f.appProperties.user === userTag;
  const found = (
    await drive.list(`mimeType = '${FOLDER_MIME}' and appProperties has { key='frameWire' and value='root' } and appProperties has { key='user' and value='${userTag}' }`)
  ).filter(isRoot);
  // La que este equipo ya usaba puede no salir aún en la búsqueda (Drive tarda con lo recién
  // creado): se pregunta por ella directamente antes de darla por perdida.
  if (mine && !found.some((f) => f.id === mine.id)) {
    const still = await drive.get(mine.id);
    if (still && isRoot(still)) found.push(still);
  }
  found.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  let root = found[0];
  if (!root) {
    root = await drive.createFolder(ROOT_NAME, { frameWire: 'root', user: userTag });
    if (mine) note('info', tr('La carpeta «Frame · Wire» ya no estaba en tu Drive: se creó de nuevo.'));
  }
  if (mine?.id !== root.id) {
    extWrite(WIRE, 'root', { id: root.id, user: userTag } satisfies SavedRoot);
    extWrite(WIRE, 'lastRecord', null);
    extWrite(WIRE, 'deviceFile', null);
    deviceCache.clear();
    recentUploads.clear();
  }
  // Carpetas de más: de cada una, este equipo retira lo suyo; vacía (o abandonada), se borra.
  for (const stray of found.slice(1)) {
    await leaveStrayRoot(drive, stray.id, deviceId).catch((error) => {
      if (breaksCycle(error)) throw error;
    });
  }
  return root.id;
}

/** Quien conectó este Drive era un invitado y ya es una cuenta: su carpeta y lo que sabía el relevo pasan a la cuenta. */
async function adoptGuestRelay(drive: Drive, userTag: string): Promise<void> {
  const connection = wireConnection();
  if (!connection?.was) return;
  const oldTag = await userTagOf(connection.was);
  const roots = await drive.list(`mimeType = '${FOLDER_MIME}' and appProperties has { key='frameWire' and value='root' } and appProperties has { key='user' and value='${oldTag}' }`);
  for (const root of roots) await drive.setProperties(root.id, { user: userTag });
  const known = extRead<unknown>(WIRE, stateName(oldTag), null);
  if (known && !extRead<unknown>(WIRE, stateName(userTag), null)) extWrite(WIRE, stateName(userTag), known);
  extWrite(WIRE, stateName(oldTag), null);
  if (roots[0]) extWrite(WIRE, 'root', { id: roots[0].id, user: userTag } satisfies SavedRoot);
  const { was: _was, ...rest } = connection;
  extWrite(WIRE, 'connection', rest);
}

async function leaveStrayRoot(drive: Drive, strayId: string, deviceId: string): Promise<void> {
  const children = await drive.list(`'${strayId}' in parents`);
  const latest = children.reduce((max, f) => Math.max(max, f.created, f.modified), 0);
  // Nadie la toca desde hace más de una semana: lo que quede ya no lo espera nadie. A la papelera: Frame solo ve lo que ella
  // misma puso, y la persona pudo guardar algo suyo dentro.
  if (children.length === 0 || (clockOffset !== null && driveNow() - latest > WEEK_MS)) {
    await drive.trash(strayId);
    return;
  }
  const ownItems = children.filter((f) => f.appProperties.frameWire === 'item' && f.appProperties.from === deviceId);
  const usedByOthers = new Set(children.filter((f) => f.appProperties.frameWire === 'item' && f.appProperties.from !== deviceId).map((f) => f.appProperties.key));
  const ownKeys = new Set(ownItems.map((f) => f.appProperties.key));
  // Lo de este equipo, y las fichas de datos que ya no acompañan a ninguna canción de otro: las
  // suyas, y las que dejó una subida cortada (estas, solo si ya son viejas: una reciente puede
  // ser de una canción que otro equipo está subiendo y que la lista aún no enseña).
  const stale = (f: DriveFile) => clockOffset !== null && driveNow() - f.created > ORPHAN_META_MS;
  const doomed = children.filter(
    (f) =>
      ownItems.includes(f) ||
      (f.appProperties.frameWire === 'device' && f.appProperties.device === deviceId) ||
      (f.appProperties.frameWire === 'meta' && !usedByOthers.has(f.appProperties.key) && (ownKeys.has(f.appProperties.key) || stale(f)))
  );
  for (const file of doomed) await drive.remove(file.id);
  if (doomed.length === children.length) await drive.trash(strayId);
}

/** Lo que dice la ficha de otro equipo además de lo que decide el plan: su versión del relevo y cuánto dura cada canción suya. */
interface PeerCard {
  record: DeviceRecord;
  version: number;
  seconds: Map<string, number>;
}
const deviceCache = new Map<string, PeerCard & { modified: number }>();

async function readDevices(drive: Drive, files: DriveFile[]): Promise<{ records: DeviceRecord[]; fileOf: Map<string, string>; peers: Map<string, PeerCard> }> {
  const records: DeviceRecord[] = [];
  const fileOf = new Map<string, string>();
  const peers = new Map<string, PeerCard>();
  const strings = (value: unknown) => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);
  for (const file of files) {
    const cached = deviceCache.get(file.id);
    let card: PeerCard | null = cached && cached.modified === file.modified ? cached : null;
    if (!card) {
      try {
        const parsed = JSON.parse(await (await drive.download(file.id)).text());
        if (parsed && typeof parsed.id === 'string' && Array.isArray(parsed.have)) {
          const have = strings(parsed.have);
          const seconds: unknown[] = Array.isArray(parsed.seconds) ? parsed.seconds : [];
          const record: DeviceRecord = {
            id: parsed.id,
            name: String(parsed.name ?? ''),
            // Cuándo lo dice Drive (su hora), no el reloj de aquel equipo.
            lastSeen: file.modified || Number(parsed.lastSeen) || 0,
            have,
            declined: strings(parsed.declined),
            keep: strings(parsed.keep),
          };
          card = { record, version: Number(parsed.version) || 1, seconds: new Map(have.flatMap((key, i) => (Number(seconds[i]) > 0 ? [[key, Number(seconds[i])] as const] : []))) };
          deviceCache.set(file.id, { modified: file.modified, ...card });
        }
      } catch (error) {
        // Sin conexión no se decide nada con la mitad de las fichas: la vuelta se corta.
        if (breaksCycle(error)) throw error;
        /* ficha ilegible o a medio escribir: se lee en la próxima vuelta */
      }
    }
    if (!card) continue;
    const { record } = card;
    // Dos fichas del mismo equipo (una subida que se repitió): vale la más reciente.
    const twin = records.findIndex((other) => other.id === record.id);
    if (twin >= 0) {
      if (records[twin].lastSeen >= record.lastSeen) continue;
      records.splice(twin, 1);
    }
    // Una copia: lo que la vuelta le suma (lo que ese equipo no conoce) no puede quedarse en la que se guarda.
    records.push({ ...record });
    fileOf.set(record.id, file.id);
    peers.set(record.id, card);
  }
  return { records, fileOf, peers };
}

const toItem = (file: DriveFile): RelayItem | null => {
  const p = file.appProperties;
  if (p.frameWire !== 'item' || !p.key || !p.from) return null;
  const kind = p.kind === 'song' || p.kind === 'attachment' || p.kind === 'note' || p.kind === 'image' || p.kind === 'recording' || p.kind === 'update' ? p.kind : null;
  if (!kind) return null;
  return {
    id: file.id,
    key: p.key,
    kind,
    from: p.from,
    permanent: p.permanent === '1',
    created: file.created,
    name: file.name,
    size: file.size,
    ...(file.sha256 ? { sha256: file.sha256 } : {}),
    ...(p.at ? { at: parseInt(p.at, 36) } : {}),
  };
};

/** Nombre legible para Drive (sin caracteres que Windows no admite). */
const safeName = (text: string) => text.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'archivo';
const extOf = (fileName: string) => (/\.[a-z0-9]{1,5}$/i.exec(fileName)?.[0] ?? '').toLowerCase();

interface SongMeta {
  format: 1;
  title: string;
  artist: string;
  album: string;
  picture: string;
  fileName: string;
  duration?: number;
  isFavorite?: boolean;
  lyrics?: SongLyrics | null;
  /** Cuándo la puso o la ajustó la persona. */
  lyricsAt?: number;
}

/** Cómo se llama en Drive el audio de una canción. */
const songDriveName = (song: Song) => safeName(`${song.artist && song.artist !== UNKNOWN_ARTIST ? `${song.artist} - ` : ''}${song.title}`) + extOf(song.fileName);

/** Sube la ficha de datos de una canción (lo que el audio no dice: portada, letra, nombre de archivo…). */
async function uploadSongMeta(drive: Drive, root: string, userTag: string, key: string, song: Song): Promise<DriveFile> {
  const cover = await readFile('portada', song.id, song.owner).catch(() => null);
  const meta: SongMeta = {
    format: 1,
    title: song.title,
    artist: song.artist,
    album: song.album,
    picture: cover ? await blobToDataUrl(cover) : '',
    fileName: song.fileName,
    ...(song.duration ? { duration: song.duration } : {}),
    ...(song.isFavorite ? { isFavorite: true } : {}),
    lyrics: await storedLyrics(song.id, song.owner).catch(() => null),
    lyricsAt: lyricsMarks(song.owner ?? '')[song.id],
  };
  return drive.upload(
    { name: `${songDriveName(song)}.frame.json`, parents: [root], mimeType: 'application/json', appProperties: { frameWire: 'meta', key, user: userTag } },
    new Blob([JSON.stringify(meta)], { type: 'application/json' })
  );
}

/** Sin ficha de datos y sin nadie que la reponga: lo que se sabe de la canción es el nombre de su archivo en Drive. */
function metaFromName(name: string): Partial<SongMeta> {
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, '');
  const cut = base.indexOf(' - ');
  return cut > 0 ? { artist: base.slice(0, cut), title: base.slice(cut + 3), fileName: name } : { title: base, fileName: name };
}

// ------------------------------------------------------------
// Equipos de la misma cuenta con Drive distinto
// ------------------------------------------------------------

/** Resumen de la cuenta de Drive de este equipo (no dice cuál es). */
let driveTag: string | null = null;
let selfId: string | null = null;
let lastHello = 0;
/** Equipos de la cuenta que dijeron tener Wire en otro Drive. */
const mismatched = new Set<string>();

function hello(now = false) {
  if (!driveTag || !selfId) return;
  if (!now && Math.abs(Date.now() - lastHello) < HELLO_EVERY_MS) return;
  lastHello = Date.now();
  sendPeerMessage({ t: 'wire', d: driveTag, from: selfId });
}

/**
 * Otro equipo de la cuenta dio señales de Wire (WireRuntime lo pasa aquí). Si
 * su Drive es otro, nunca se van a pasar nada, y sin este aviso nadie lo sabría.
 */
export function noteWirePeer(message: Record<string, unknown>) {
  const { d, from } = message;
  if (typeof d !== 'string' || typeof from !== 'string' || !driveTag || from === selfId) return;
  if (d === driveTag) mismatched.delete(from);
  else if (!mismatched.has(from)) {
    mismatched.add(from);
    note('error', tr('Otro de tus equipos tiene Wire en una cuenta de Google Drive distinta: conecta la misma en todos.'));
    // Que el otro también lo sepa.
    hello(true);
  }
  if (status.otherDrive !== mismatched.size > 0) patch({ otherDrive: mismatched.size > 0 });
}

// ------------------------------------------------------------
// La vuelta
// ------------------------------------------------------------

let running = false;
let again = false;
let againForced = false;
let stopped = false;
let latest: WireContext | null = null;
let timer: number | undefined;
let timerForced = false;
/** En esta vuelta, la ficha de este equipo se escribió con otro contenido (no un simple latido). */
let recordChanged = false;
/** Objetos que llegaron mal (por id de Drive): cuántas veces seguidas y hasta cuándo descansan. */
const stubborn = new Map<string, { fails: number; until: number }>();
/**
 * Lo que este equipo acaba de subir (por id de Drive). El buscador de Drive puede tardar en
 * enseñar lo recién creado: durante un rato se da por presente aunque la lista no lo traiga,
 * para no subirlo dos veces.
 */
const recentUploads = new Map<string, { item: RelayItem; at: number }>();
const RECENT_UPLOAD_MS = 60_000;
/** Un reloj que no salta aunque cambien la hora del equipo. */
const steady = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** «Corregir»: la próxima vuelta vuelve a comprobar qué archivos están aquí de verdad y no descansa de nada. */
export function forgetWireChecks(): void {
  imagesHere.clear();
  stubborn.clear();
  tooHeavy.clear();
  pausedUntil = 0;
  pauseSteps = 0;
}

/**
 * Pide una vuelta pronto (al cambiar la biblioteca, al fijar algo…). Con 0 la
 * pidió el usuario («Sincronizar ahora»): se da aunque se estuviera esperando.
 */
export function requestWireCycle(delay = 1500) {
  if (!latest) return;
  timerForced = timerForced || delay === 0;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    const forced = timerForced;
    timerForced = false;
    if (latest) void runWireCycle(latest, forced);
  }, delay);
}

export async function runWireCycle(ctx: WireContext, forced = false): Promise<void> {
  latest = ctx;
  if (!wireConnection() || stopped) {
    patch({ phase: 'off' });
    return;
  }
  if (running) {
    again = true;
    againForced = againForced || forced;
    return;
  }
  // Google ya dijo que no a la llave: insistir no la cambia. Solo el usuario lo arregla.
  if (needsReauth) {
    patch({ phase: 'error', reauth: true, error: noScope ? noDriveScope() : reauthText(), transfer: null });
    return;
  }
  // Sin red no se intenta (ni se cuenta como fallo): la siguiente vuelta llega sola.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  // Un reloj que retrocede no puede alargar la espera.
  if (pausedUntil - Date.now() > PAUSE_MAX_MS) pausedUntil = 0;
  if (forced) {
    pausedUntil = 0;
    stubborn.clear();
  } else if (Date.now() < pausedUntil) return;

  running = true;
  patch({ phase: 'syncing', error: null });
  try {
    watchClock();
    recordChanged = false;
    const { moved, pending, warning } = await cycle(ctx, forced);
    pausedUntil = 0;
    pauseSteps = 0;
    networkFails = 0;
    vanished = 0;
    refused = 0;
    patch({ phase: warning ? 'error' : 'idle', error: warning, lastSync: Date.now(), transfer: null, reauth: false });
    // Algo viajó, o cambió lo que este equipo dice tener o necesitar: que los otros equipos
    // abiertos den su vuelta ya (uno baja lo que este subió, otro sube lo que a este le falta;
    // el que lo subió lo quita de Drive cuando todos lo tienen). Si no, un saludo de vez en cuando.
    hello(moved > 0 || recordChanged);
    // Y si quedó cola (el tope por vuelta), se sigue enseguida.
    if (moved > 0 && pending > 0) requestWireCycle(2000);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const kind = error instanceof DriveError ? error.kind : 'other';
    if (kind === 'auth') access = null; // la de acceso ya no vale: la siguiente vuelta pide otra
    if (kind === 'auth' && message === noDriveScope()) needsReauth = noScope = true;
    if (needsReauth) {
      patch({ phase: 'error', error: message, transfer: null, reauth: true });
      note('error', message);
    } else if (kind === 'network') {
      // Un corte a media vuelta no es un problema que contar: se reintenta sola. Si no pasa, sí.
      networkFails += 1;
      patch(networkFails >= NETWORK_FAILS_SHOWN ? { phase: 'error', error: message, transfer: null } : { phase: 'idle', transfer: null });
    } else if (kind === 'auth' && refused < 1) {
      // Drive no aceptó un acceso que aquí se creía bueno: se pide otro y se repite, sin aviso.
      // Si la llave tampoco vale, esa vuelta lo dirá (`needsReauth`).
      refused += 1;
      patch({ phase: 'idle', transfer: null });
      again = true;
    } else if (kind === 'notFound' && vanished < 2) {
      // Algo desapareció de Drive a media vuelta (la carpeta, una ficha): la siguiente lo rehace.
      vanished += 1;
      patch({ phase: 'idle', transfer: null });
      again = true;
    } else {
      // También lo que Frame no conoce: repetirlo cada minuto y medio no lo arregla.
      if (kind !== 'quota') {
        pauseSteps += 1;
        pausedUntil = Date.now() + Math.min(PAUSE_MAX_MS, PAUSE_STEP_MS * 2 ** (pauseSteps - 1));
      }
      patch({ phase: 'error', error: message, transfer: null });
      note('error', message);
    }
  } finally {
    running = false;
    if (again) {
      const forcedAgain = againForced;
      again = false;
      againForced = false;
      requestWireCycle(forcedAgain ? 0 : 3000);
    }
  }
}

/**
 * Las canciones que acaban de llegar pasan a la biblioteca que conoce el relevo.
 * Hasta la 1.9.5 no: la vuelta que sigue enseguida (cuando queda cola) usaba la
 * lista de antes, no las veía y las bajaba otra vez, duplicadas.
 */
function rememberArrived(arrived: Song[]) {
  if (!latest) return;
  const known = new Set(latest.songs.map((song) => song.id));
  const fresh = arrived.filter((song) => !known.has(song.id));
  if (fresh.length > 0) latest = { ...latest, songs: [...latest.songs, ...fresh] };
}

interface UploadBudget {
  /** Lo que aún cabe en el Drive del usuario dejando su reserva. */
  room: number;
  /** Lo que ya espera en la carpeta sin ser para siempre. */
  backlog: number;
  /** El Drive está (casi) lleno: no se sube más por ahora. */
  full: boolean;
}

/** Una vuelta. Devuelve cuánto viajó, cuánto queda en cola y, si lo hay, un aviso que no la impidió. */
async function cycle(ctx: WireContext, forced: boolean): Promise<{ moved: number; pending: number; warning: string | null }> {
  const drive = new Drive(accessToken);
  /** Ordenar la carpeta es un extra: si algo no se deja quitar, se intenta en otra vuelta y esta sigue. */
  const tidy = (work: Promise<void>) => work.catch((error) => {
    if (breaksCycle(error)) throw error;
    console.warn('Wire: algo no se dejó ordenar en Drive', error);
  });
  const me = await device();
  const userTag = await userTagOf(ctx.uid);
  await adoptGuestRelay(drive, userTag);
  currentUserTag = userTag;
  selfId = me.id;
  driveTag = (await hash(`frame-drive:${ctx.uid}:${(wireConnection()?.email ?? '').toLowerCase()}`)).slice(0, 12);
  const state = readState(userTag);
  const root = await resolveRoot(drive, userTag, me.id);
  const files = await drive.list(`'${root}' in parents`);
  const deviceFiles = files.filter((f) => f.appProperties.frameWire === 'device');
  const items = files.map(toItem).filter((i): i is RelayItem => !!i);
  // Lo que este equipo subió hace un momento y la lista aún no trae: está.
  const listed = new Set(files.map((f) => f.id));
  for (const [id, recent] of recentUploads) {
    if (listed.has(id) || steady() - recent.at > RECENT_UPLOAD_MS || steady() < recent.at) recentUploads.delete(id);
    else items.push(recent.item);
  }

  // Fichas de este equipo: una. Si hay más (una subida que se dio por perdida y llegó), queda la más reciente.
  const ownFiles = deviceFiles.filter((f) => f.appProperties.device === me.id).sort((a, b) => b.modified - a.modified);
  for (const extra of ownFiles.slice(1)) await tidy(drive.remove(extra.id));
  let ownFile: DriveFile | undefined = ownFiles[0];
  if (!ownFile) {
    // La lista no la trae: antes de poner otra, se pregunta por la que este equipo escribió.
    const savedId = extRead<string | null>(WIRE, 'deviceFile', null);
    const still = typeof savedId === 'string' && savedId ? await drive.get(savedId) : null;
    if (still && still.appProperties.frameWire === 'device' && still.appProperties.device === me.id && still.appProperties.user === userTag) ownFile = still;
  }

  const inv = await inventory(ctx, me.id, state);
  // Lo anotado (claves y borrados) se guarda ya: si la vuelta se corta más abajo, no se pierde.
  // Los borrados del usuario solo salen de su lista cuando consta que quedaron guardados.
  const early = { known: state.known, declined: [...inv.view.declined], ids: inv.ids };
  if (writeState(userTag, early)) forgetRemovedSongs(ctx.uid, inv.consumed);

  const ownRecord = (): DeviceRecord => ({
    id: me.id,
    name: me.name,
    lastSeen: driveNow(),
    have: [...inv.view.have].sort(),
    declined: [...inv.view.declined].sort(),
    keep: [...inv.view.keep].sort(),
  });
  // Antes de decidir nada con fechas hay que saber la hora de Drive: se la da al recibir la ficha.
  if (clockOffset === null) ownFile = await writeOwnRecord(drive, root, userTag, ownRecord(), ownFile, true, inv);
  inv.view.now = driveNow();

  // Fichas de datos de canciones: una por clave (la más nueva). Las que se
  // quedaron sin canción (una subida que se cortó) o repetidas, fuera tras una hora.
  const metas = new Map<string, DriveFile>();
  const metaFiles = files.filter((f) => f.appProperties.frameWire === 'meta').sort((a, b) => b.created - a.created);
  for (const meta of metaFiles) {
    const key = meta.appProperties.key;
    const orphan = metas.has(key) || !items.some((i) => i.key === key);
    if (!orphan) metas.set(key, meta);
    else if (driveNow() - meta.created > ORPHAN_META_MS) await tidy(drive.remove(meta.id));
  }
  // Y al revés: una canción en Drive sin su ficha de datos no la puede recibir nadie como es
  // debido. Si este equipo la tiene, se la repone (pasado un rato: recién subida, puede que la
  // lista de Drive aún no enseñe la ficha).
  for (const item of items) {
    if (item.kind !== 'song' || metas.has(item.key) || driveNow() - item.created < META_REPAIR_MS) continue;
    const song = inv.songsByKey.get(item.key);
    if (song) metas.set(item.key, await uploadSongMeta(drive, root, userTag, item.key, song));
  }
  const { records, fileOf, peers } = await readDevices(drive, deviceFiles.filter((f) => f.appProperties.device !== me.id));
  await splitTakes(inv, records, peers);

  for (const item of items) {
    if (inv.view.have.has(item.key)) continue;
    // Una imagen que ya cambió (o se quitó) no se baja: cuenta como «la tengo»
    // para que salga de Drive en cuanto todos digan lo mismo.
    if (item.kind === 'image' && !inv.images.has(item.key)) inv.view.have.add(item.key);
    // Un adjunto o un recurso cuya ficha no está aquí (se borró, o aún no llegó con la
    // cuenta) no se espera. Si la ficha llega, vuelve a pedirse (ver `inventory`).
    else if (item.kind === 'attachment' && !inv.attachments.has(item.key)) inv.view.declined.add(item.key);
    else if (item.kind === 'note' && !inv.noteFiles.has(item.key)) inv.view.declined.add(item.key);
    else if (item.kind === 'recording' && !inv.recordings.has(item.key)) inv.view.declined.add(item.key);
    // Lo que pesa más de lo que este equipo acepta: que los demás no lo guarden en Drive por él.
    else if (item.size > MAX_FILE) inv.view.declined.add(item.key);
  }
  // Un equipo con un relevo anterior no conoce las grabaciones: ni las baja ni las cuenta. Se le da por servido,
  // para que no se queden en Drive esperándole.
  const recordingKeys = [...items.filter((i) => i.kind === 'recording').map((i) => i.key), ...[...inv.view.uploadable].filter(([, kind]) => kind === 'recording').map(([key]) => key)];
  const versionOf = (record: DeviceRecord) => peers.get(record.id)?.version ?? 1;
  if (recordingKeys.length > 0) {
    for (const record of records) if (versionOf(record) < RECORDINGS_FROM) record.declined = [...new Set([...record.declined, ...recordingKeys])];
  }
  settleUpdates(inv, records, versionOf, items);
  const plan = planCycle(inv.view, records, items);
  const names = new Map(records.map((r) => [r.id, r.name]));
  names.set(me.id, me.name);
  // Equipos activos con un relevo anterior (ver RELAY_VERSION): una canción que alguno de ellos
  // aún no tiene no se sube; la bajaría duplicada. Lo demás (adjuntos, imágenes) sí: eso lo recibía bien.
  const old = plan.activeOthers.filter((r) => versionOf(r) < SONGS_SAFE_FROM);
  if (old.length > 0) {
    const wouldReach = (key: string) => old.some((r) => !r.have.includes(key) && !r.declined.includes(key));
    plan.upload = plan.upload.filter((job) => job.kind !== 'song' || !wouldReach(job.key));
  }
  const outdated = old.map((r) => r.name);
  if (outdated.join('\u0000') !== status.outdated.join('\u0000')) patch({ outdated });

  // 1. Equipos que llevan más de una semana sin aparecer: dejan de esperarse.
  for (const gone of plan.dropDevices) {
    const id = fileOf.get(gone.id);
    if (id) await tidy(drive.remove(id));
    note('info', tr('«{name}» lleva más de una semana sin conectarse: ya no se le espera.', { name: gone.name }));
  }

  // 2. Para siempre (corazón o fijado), o ya no.
  for (const { item, permanent } of plan.setPermanent) {
    // Si otro equipo lo quitó entre medias, no hay nada que marcar.
    await tidy(drive.setProperties(item.id, { permanent: permanent ? '1' : '0' }).then(() => void (item.permanent = permanent)));
  }

  // 3. Lo que ya tienen todos sale de Drive: del todo si sus bytes siguen en
  //    algún equipo (así deja de ocupar espacio en el acto); a la papelera de
  //    Drive si ya nadie lo tiene (ver plan.ts).
  const removed = new Set<string>();
  const forGood = new Set(plan.purge.map((item) => item.id));
  for (const item of plan.remove) {
    if (resting(item.id)) continue;
    const drop = (id: string) => (forGood.has(item.id) ? drive.remove(id) : drive.trash(id));
    try {
      await drop(item.id);
      const meta = metas.get(item.key);
      if (meta && !items.some((other) => other.key === item.key && other.id !== item.id && !plan.remove.includes(other))) await drop(meta.id);
    } catch (error) {
      if (breaksCycle(error)) throw error;
      rest(item.id);
      note('error', tr('Drive no dejó quitar «{name}»: se intentará más tarde.', { name: item.name }));
      continue;
    }
    removed.add(item.id);
    recentUploads.delete(item.id);
    note('remove', tr('«{name}» ya está en todos tus equipos: salió de Drive.', { name: item.name }));
  }

  // 4. Bajar lo que falta aquí. Uno que falla no detiene a los demás; dos seguidos son la red.
  const metered = !forced && (await onMeteredNetwork());
  const forWifi = (kind: ItemKind, size: number) => metered && (kind === 'song' || kind === 'recording' || size > LIGHT);
  let waiting = 0;
  let noRoom = false;
  let cuts = 0;
  const cut = (id: string, error: unknown) => {
    if (!(error instanceof DriveError) || (error.kind !== 'network' && error.kind !== 'server')) throw error;
    rest(id);
    cuts += 1;
    if (cuts > 1) throw error;
  };
  let transfers = 0;
  let bytes = 0;
  let moved = 0;
  const arrived: Song[] = [];
  const settle = async (song: Song): Promise<boolean> => {
    if ((await ctx.addSongs([song])) === 0) return false;
    arrived.push(song);
    writeState(userTag, early);
    rememberArrived([song]);
    return true;
  };
  for (const item of plan.download) {
    if (transfers >= MAX_TRANSFERS || bytes >= MAX_BYTES || noRoom) break;
    if (item.size > MAX_FILE || resting(item.id)) continue;
    if (forWifi(item.kind, item.size)) {
      waiting++;
      continue;
    }
    if (!roomFor(item.size)) {
      noRoom = true;
      break;
    }
    patch({ transfer: { name: item.name, direction: 'down' } });
    bytes += item.size;
    try {
      if (!(await receive(drive, item, metas, inv, ctx, arrived, settle))) continue;
    } catch (error) {
      if (error instanceof FileNotSaved) noRoom = true; // los demás motivos no salen de `receive`
      else cut(item.id, error);
      continue;
    }
    cuts = 0;
    stubborn.delete(item.id);
    inv.view.have.add(item.key);
    inv.view.declined.delete(item.key);
    transfers++;
    note('down', tr('«{name}» llegó de {device}.', { name: item.name, device: names.get(item.from) ?? tr('otro equipo') }));
  }
  moved += transfers;
  // Que el verificador y los avisos dejen de decir que la imagen es de otro equipo.
  if (plan.download.some((i) => i.kind === 'image' && inv.view.have.has(i.key))) await reconcileImageRefs(ctx.uid).catch(() => undefined);
  // Un adjunto o un archivo de recurso que llegó ya no falta: que el verificador lo vea ahora.
  if (plan.download.some((i) => (i.kind === 'attachment' || i.kind === 'note' || i.kind === 'recording') && inv.view.have.has(i.key))) window.dispatchEvent(new Event(SYNC_RECHECK_EVENT));

  // 5. Subir lo que otro equipo no tiene (o lo que va para siempre), sin llenar el Drive.
  transfers = 0;
  bytes = 0;
  cuts = 0;
  let warning: string | null = noRoom ? tr('No hay sitio en este equipo: Wire espera a que lo haya para seguir bajando.') : null;
  if (warning) note('error', warning);
  const uploaded: RelayItem[] = [];
  if (plan.upload.length > 0) {
    const budget: UploadBudget = {
      room: Number.POSITIVE_INFINITY,
      backlog: items.filter((i) => i.kind === 'song' && !removed.has(i.id) && !i.permanent).reduce((sum, i) => sum + i.size, 0),
      full: false,
    };
    const about = await drive.about().catch((error) => {
      if (breaksCycle(error)) throw error;
      return null;
    });
    if (about?.limit) budget.room = about.limit - about.usage - DRIVE_RESERVE;
    try {
      for (const job of plan.upload) {
        if (transfers >= MAX_TRANSFERS || bytes >= MAX_BYTES) break;
        if (resting(job.key)) continue;
        let sent: RelayItem | 'wifi' | null = null;
        try {
          sent = await send(drive, root, userTag, me.id, job, inv, budget, forWifi);
          cuts = 0;
        } catch (error) {
          cut(job.key, error);
        }
        if (sent === 'wifi') waiting++;
        else if (sent) {
          uploaded.push(sent);
          recentUploads.set(sent.id, { item: sent, at: steady() });
          transfers++;
          bytes += sent.size;
          note('up', tr('«{name}» subió a Drive.', { name: sent.name }));
        }
      }
    } catch (error) {
      // Drive lleno: se deja de subir, pero la vuelta sigue (bajar y dar parte no ocupa).
      if (!(error instanceof DriveError && error.kind === 'quota')) throw error;
      budget.full = true;
    }
    if (budget.full) {
      warning ??= tr('Tu Google Drive está casi lleno: Wire espera a que haya espacio para seguir subiendo.');
      note('error', warning);
    }
  }
  moved += uploaded.length;
  if (waiting > 0) note('info', tr('Con datos móviles, las canciones y las grabaciones esperan al wifi. «Sincronizar ahora» no espera.'));

  // 6. La ficha de este equipo.
  const record = ownRecord();
  try {
    await writeOwnRecord(drive, root, userTag, record, ownFile, false, inv);
  } catch (error) {
    // Con el Drive lleno puede no caber ni la ficha: se reintenta en la próxima vuelta.
    if (!(error instanceof DriveError && error.kind === 'quota')) throw error;
    warning = warning ?? error.message;
  }
  // Las claves, solo de canciones que siguen aquí (o acaban de llegar).
  const alive = new Set([...ctx.songs, ...arrived].map((song) => song.id));
  writeState(userTag, {
    known: record.have.filter((key) => !isSongItem(key) && !parseUpdate(key)),
    declined: record.declined,
    ids: Object.fromEntries(Object.entries(inv.ids).filter(([id]) => alive.has(id))),
  });

  // 7. La vista.
  const live = [...items.filter((i) => !removed.has(i.id)), ...uploaded];
  const after = planCycle(inv.view, records, live);
  const pins = new Set(readState(userTag).pins);
  const toLocal = (driveTime: number) => driveTime - (clockOffset ?? 0);
  patch({
    shareable: {
      songs: inv.songsByKey.size,
      files: [...inv.view.uploadable.values()].filter((k) => k !== 'song').length,
    },
    pendingUp: after.upload.filter((job) => !tooHeavy.has(job.key)).length,
    pendingDown: after.download.length,
    items: live
      .sort((a, b) => b.created - a.created)
      .map((i) => ({
        id: i.id,
        key: i.key,
        kind: i.kind,
        name: i.name,
        size: i.size,
        fromName: names.get(i.from) ?? tr('otro equipo'),
        permanent: after.setPermanent.find((s) => s.item.id === i.id)?.permanent ?? i.permanent,
        waiting: (after.waitingFor.get(i.id) ?? []).map((id) => names.get(id) ?? id),
        pinned: pins.has(i.key),
      })),
    devices: [
      { id: me.id, name: me.name, lastSeen: Date.now(), self: true, active: true },
      ...records.map((r) => ({ id: r.id, name: r.name, lastSeen: toLocal(r.lastSeen), self: false, active: inv.view.now - r.lastSeen <= WEEK_MS })),
    ],
  });
  return { moved, pending: after.upload.length + after.download.length, warning };
}

async function writeOwnRecord(drive: Drive, root: string, userTag: string, record: DeviceRecord, existing: DriveFile | undefined, force: boolean, inv: Inventory): Promise<DriveFile | undefined> {
  if (stopped || !wireConnection()) return existing;
  const digest = await hash(JSON.stringify({ ...record, lastSeen: 0 }));
  const lastWritten = extRead<{ digest: string; at: number } | null>(WIRE, 'lastRecord', null);
  const age = lastWritten ? Date.now() - lastWritten.at : -1;
  // Igual que la última y reciente: no hace falta. (Una edad negativa es un reloj que retrocedió: se escribe.)
  if (!force && existing && lastWritten?.digest === digest && age >= 0 && age < HEARTBEAT_MS) return existing;
  // Lo que dura cada canción, en el orden de `have`: el título y el artista no bastan para saber que es la misma.
  const seconds = record.have.map((key) => Math.round(inv.songsByKey.get(key)?.duration ?? 0));
  const body = new Blob([JSON.stringify({ ...record, seconds, version: RELAY_VERSION })], { type: 'application/json' });
  const create = () =>
    drive.upload(
      { name: `Equipo · ${safeName(record.name)}.json`, parents: [root], mimeType: 'application/json', appProperties: { frameWire: 'device', device: record.id, user: userTag } },
      body
    );
  let file: DriveFile;
  if (!existing) file = await create();
  else {
    try {
      file = await drive.replace(existing.id, body, 'application/json');
    } catch (error) {
      // Otro equipo la quitó entre medias (creyó a este ausente): se pone otra.
      if (!(error instanceof DriveError && error.kind === 'notFound')) throw error;
      file = await create();
    }
  }
  if (file.modified > 0) clockOffset = file.modified - Date.now();
  if (lastWritten?.digest !== digest) recordChanged = true;
  extWrite(WIRE, 'deviceFile', file.id);
  extWrite(WIRE, 'lastRecord', { digest, at: Date.now() });
  return file;
}

/**
 * Qué versiones nuevas (`update`, plan.ts) esperan todavía a alguien. Para el plan están servidos quien ya tiene esa o una más
 * nueva, quien aún no tiene lo de antes (recibirá primero eso) y quien lleva una Frame que no las conoce.
 */
function settleUpdates(inv: Inventory, records: DeviceRecord[], versionOf: (record: DeviceRecord) => number, items: RelayItem[]): void {
  const wanted = [...new Set([...items.filter((i) => i.kind === 'update').map((i) => i.key), ...inv.view.uploadable.keys()])].flatMap((key) => {
    const update = parseUpdate(key);
    return update ? [{ key, ...update }] : [];
  });
  if (wanted.length === 0) return;
  const newest = new Map<string, number>();
  for (const { base, at } of wanted) newest.set(base, Math.max(at, newest.get(base) ?? 0));
  const theirs = records.map((record) => {
    const have = new Set(record.have);
    const at = new Map<string, number>();
    for (const update of record.have.flatMap((key) => parseUpdate(key) ?? [])) at.set(update.base, Math.max(update.at, at.get(update.base) ?? 0));
    return { record, reached: (base: string) => (versionOf(record) < UPDATES_FROM || !have.has(base) ? Infinity : (at.get(base) ?? 0)) };
  });
  for (const { key, base, at } of wanted) {
    const current = at === newest.get(base);
    if (!current) inv.view.uploadable.delete(key);
    if (!current || inv.live.has(base) || !inv.view.have.has(base) || (inv.versions.get(base) ?? 0) >= at) inv.view.have.add(key);
    for (const { record, reached } of theirs) if (!current || reached(base) >= at) record.declined = [...record.declined, key];
  }
}

/**
 * El mismo título y el mismo artista, y otra canción: la de estudio aquí y la del directo allí. La más larga pasa a llevar una
 * clave suya, y así cada equipo recibe la del otro en vez de creer que ya la tiene.
 */
async function splitTakes(inv: Inventory, records: DeviceRecord[], peers: Map<string, PeerCard>): Promise<void> {
  for (const [key, song] of [...inv.songsByKey]) {
    const mine = Math.round(song.duration ?? 0);
    const longer = mine > 0 && records.some((record) => {
      const theirs = peers.get(record.id)?.seconds.get(key) ?? 0;
      return theirs > 0 && mine - theirs > OTHER_TAKE_S;
    });
    if (!longer) continue;
    const own = `${SONG}${await hash(`${key}${PART}${mine}`)}`;
    if (inv.view.have.has(own)) continue;
    inv.ids[song.id] = own;
    inv.songsByKey.delete(key);
    inv.songsByKey.set(own, song);
    inv.view.uploadable.delete(key);
    inv.view.uploadable.set(own, 'song');
    if (inv.view.keep.delete(key)) inv.view.keep.add(own);
    inv.view.have.delete(key);
    inv.view.have.add(own);
  }
}

/** Baja un objeto y comprueba que llegó entero. null: llegó mal (se reintenta en otra vuelta). */
async function fetchVerified(drive: Drive, item: RelayItem): Promise<Blob | null> {
  const blob = await drive.download(item.id, item.size);
  const whole = (item.size <= 0 || blob.size === item.size) && (!item.sha256 || blob.size > VERIFY_HASH_MAX || (await sha256Of(blob)) === item.sha256);
  if (whole) return blob;
  rest(item.id);
  note('error', tr('«{name}» llegó incompleto: se vuelve a intentar.', { name: item.name }));
  return null;
}

/** Siempre el mismo id para la misma canción: si Frame se cierra con el audio guardado y la ficha sin poner, la vuelta siguiente
 *  lo pisa en vez de dejar otro suelto. */
async function idOfArrival(uid: string, key: string): Promise<string> {
  const h = await hash(`${uid}:${key}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Trae un objeto del relevo y lo mete en Frame. false si aún no se puede. `settle`: pone la canción en la biblioteca. */
async function receive(
  drive: Drive,
  item: RelayItem,
  metas: Map<string, DriveFile>,
  inv: Inventory,
  ctx: WireContext,
  arrived: Song[],
  settle: (song: Song) => Promise<boolean>
): Promise<boolean> {
  try {
    if (item.kind === 'song') {
      const metaFile = metas.get(item.key);
      // Sin ficha de datos se espera: quien tenga la canción se la repone. Si pasa una hora y nadie
      // lo hizo, es que ya nadie la tiene: la de Drive es la última copia y entra con lo que se sabe.
      if (!metaFile && driveNow() - item.created < ORPHAN_META_MS) return false;
      const meta = metaFile ? (JSON.parse(await (await drive.download(metaFile.id)).text()) as Partial<SongMeta> | null) : metaFromName(item.name);
      if (!meta || typeof meta !== 'object') return false;
      const blob = await fetchVerified(drive, item);
      if (!blob || blob.size === 0) return false;
      // Su ficha ya estaba aquí sin audio (el equipo perdió el almacén): se repara en su sitio.
      const hollow = inv.silent.get(item.key);
      if (hollow) {
        await storeSongFile(hollow, new File([blob], hollow.fileName || item.name, { type: blob.type || 'audio/mpeg' }));
        inv.silent.delete(item.key);
        inv.songsByKey.set(item.key, hollow);
        inv.view.uploadable.set(item.key, 'song');
        return true;
      }
      const here = [...ctx.songs, ...arrived];
      const taken = new Set(here.map((s) => s.fileName.toLowerCase()));
      const id = await idOfArrival(ctx.uid, item.key);
      const original = typeof meta.fileName === 'string' && meta.fileName ? meta.fileName : item.name;
      let fileName = original;
      for (let n = 2; taken.has(fileName.toLowerCase()); n++) fileName = original.replace(/(\.[^.]+)?$/, ` (${n})$1`);
      const song: Song = {
        id: here.some((s) => s.id === id) ? crypto.randomUUID() : id,
        title: typeof meta.title === 'string' && meta.title ? meta.title : item.name,
        artist: typeof meta.artist === 'string' ? meta.artist : '',
        album: typeof meta.album === 'string' ? meta.album : '',
        picture: typeof meta.picture === 'string' ? meta.picture : '',
        fileName,
        ...(typeof meta.duration === 'number' && meta.duration > 0 ? { duration: meta.duration } : {}),
        ...(meta.isFavorite ? { isFavorite: true } : {}),
        owner: ctx.uid,
      };
      await storeSongFile(song, new File([blob], fileName, { type: blob.type || 'audio/mpeg' }));
      // En la biblioteca en el acto: a media tanda, un cierre no deja audios sin canción.
      inv.ids[song.id] = item.key;
      const entered = await settle(song).catch(() => null);
      if (!entered) {
        delete inv.ids[song.id];
        await dropSongFile(song.id, ctx.uid).catch(() => undefined);
        if (entered === null) throw new FileNotSaved('espacio');
        return false;
      }
      inv.songsByKey.set(item.key, song);
      if (meta.lyrics) await importLyrics(song.id, meta.lyrics, ctx.uid).catch(() => undefined);
      if (meta.lyricsAt) noteLyrics(ctx.uid, song.id, meta.lyricsAt);
      return true;
    }
    if (item.kind === 'image') {
      const [, imageKey, h] = parseImageKey(item.key) ?? [];
      const wanted = () => readImageRefs(ctx.uid).find((r) => r.id === imageKey && r.kind === 'own' && r.h === h);
      if (!imageKey || !wanted()) return false;
      const dataUrl = await blobToDataUrl(await drive.download(item.id, item.size));
      // La huella de la imagen ya dice si llegó entera.
      if ((await fingerprint(dataUrl)) !== h) {
        rest(item.id);
        return false;
      }
      // Mientras bajaba, la persona pudo poner otra: manda la suya.
      const current = wanted();
      if (!current) return false;
      await saveImage(imageKey, dataUrl, { who: ctx.uid, fromSync: true, at: current.at });
      imagesHere.add(item.key);
      return true;
    }
    const blob = await fetchVerified(drive, item);
    if (!blob) return false;
    const update = item.kind === 'update' ? parseUpdate(item.key) : null;
    if (item.kind === 'attachment' || update?.base.startsWith('a:')) {
      const base = update?.base ?? item.key;
      if (inv.live.has(base)) return false;
      const at = update?.at ?? item.at ?? item.created;
      await storeAttachmentCopy(base.slice(2), new File([blob], item.name, { type: blob.type, lastModified: at }), ctx.uid, !!update);
      inv.versions.set(base, at);
      inv.view.have.add(updateKey(base, at));
      return true;
    }
    if (update) {
      const song = inv.songsByKey.get(update.base);
      if (!song) return false;
      await importLyrics(song.id, JSON.parse(await blob.text()) as SongLyrics, ctx.uid);
      noteLyrics(ctx.uid, song.id, update.at);
      return true;
    }
    if (item.kind === 'recording') {
      const card = inv.recordings.get(item.key);
      if (!card) return false;
      // Con el tipo de su ficha: el reproductor lo necesita y Drive no siempre lo devuelve.
      await saveFile('grabacion', card.id, card.mimeType ? new Blob([blob], { type: card.mimeType }) : blob, { who: ctx.uid });
      return true;
    }
    await saveFile('documento', item.key.slice(2), blob, { who: ctx.uid, name: inv.noteFiles.get(item.key)?.fileName ?? item.name });
    return true;
  } catch (error) {
    if (breaksCycle(error) || (error instanceof FileNotSaved && error.why === 'espacio')) throw error;
    // Otro equipo lo quitó entre la lista y la bajada: nada que contar.
    if (error instanceof DriveError && error.kind === 'notFound') return false;
    rest(item.id);
    note('error', tr('No se pudo traer «{name}».', { name: item.name }));
    return false;
  }
}

/** Lo que no sube nunca, por su peso: no «falta por subir». */
const tooHeavy = new Set<string>();

/** Sube un objeto. null si no se pudo leer aquí, o si por ahora no debe subir; 'wifi', si espera a una red que no se pague. */
async function send(
  drive: Drive,
  root: string,
  userTag: string,
  deviceId: string,
  job: { key: string; kind: ItemKind; permanent: boolean },
  inv: Inventory,
  budget: UploadBudget,
  forWifi: (kind: ItemKind, size: number) => boolean
): Promise<RelayItem | 'wifi' | null> {
  // Lo que se sabe sin leer el archivo.
  if (tooHeavy.has(job.key)) return null;
  if (forWifi(job.kind, 0)) return 'wifi';
  if (job.kind === 'song' && !job.permanent && budget.backlog >= BACKLOG_MAX) return null;
  const at = inv.versions.get(job.key);
  const props = { frameWire: 'item', kind: job.kind, key: job.key, from: deviceId, permanent: job.permanent ? '1' : '0', user: userTag, ...(job.kind === 'attachment' && at ? { at: at.toString(36) } : {}) };
  let blob: Blob | null = null;
  let name = '';
  let song: Song | undefined;
  /** Está en la lista y no se deja leer: se dice, y descansa. */
  const unreadable = (what: string) => {
    rest(job.key);
    note('error', tr('Frame no puede leer «{name}» en este equipo.', { name: what }));
    return null;
  };
  if (job.kind === 'song') {
    song = inv.songsByKey.get(job.key);
    if (!song) return null;
    name = songDriveName(song);
    blob = await readSongFile(song).catch(() => null);
    if (!blob?.size) return unreadable(name);
  } else if (job.kind === 'attachment' || job.kind === 'update') {
    const update = parseUpdate(job.key);
    const base = update?.base ?? job.key;
    if (base.startsWith('a:')) {
      const file = await readAttachment(base.slice(2), false, inv.uid).catch(() => null);
      if (!file) return unreadable(tr('un adjunto'));
      // Cambió otra vez desde que empezó la vuelta: irá la de ahora, cuando se quede quieta.
      if (update && Math.round(file.lastModified) !== update.at) return null;
      blob = file;
      name = safeName(file.name);
    } else {
      const own = inv.songsByKey.get(base);
      const lyrics = own ? await storedLyrics(own.id, own.owner).catch(() => null) : null;
      if (!own || !lyrics) return null;
      blob = new Blob([JSON.stringify(lyrics)], { type: 'application/json' });
      name = `${songDriveName(own)}.letra.json`;
    }
  } else if (job.kind === 'recording') {
    const card = inv.recordings.get(job.key);
    const audio = card ? await readFile('grabacion', card.id, inv.uid).catch(() => null) : null;
    if (!card) return null;
    if (!audio?.size) return unreadable(card.name || tr('Grabación'));
    blob = audio;
    name = safeName(`${tr('Grabación')} · ${card.name || card.id}`) + (/mp4|m4a|aac/.test(audio.type) ? '.m4a' : /mpeg|mp3/.test(audio.type) ? '.mp3' : '.webm');
  } else if (job.kind === 'image') {
    const ref = inv.images.get(job.key);
    blob = ref ? await readFile('imagen', ref.id, inv.uid).catch(() => null) : null;
    if (!ref || !blob) return null;
    const entity = entityOfImage(inv.uid, ref.id);
    name = safeName(`${tr('Imagen')} · ${entity?.name ?? ref.id}`) + (blob.type === 'image/png' ? '.png' : blob.type === 'image/webp' ? '.webp' : '.jpg');
  } else {
    const n = inv.noteFiles.get(job.key);
    blob = n ? await readFile('documento', n.id, inv.uid, n.fileName).catch(() => null) : null;
    if (!n || !blob) return null;
    name = safeName(n.fileName ?? 'archivo');
  }
  if (blob.size > MAX_FILE) {
    tooHeavy.add(job.key);
    note('error', tr('«{name}» pesa demasiado para Wire: lleva archivos de hasta 300 MB.', { name }));
    return null;
  }
  if (forWifi(job.kind, blob.size)) return 'wifi';
  // El Drive del usuario no se llena: ni por falta de espacio (lo que venga detrás puede caber)…
  if (blob.size > budget.room) {
    budget.full = true;
    rest(job.key);
    return null;
  }
  // …ni porque un equipo tarde en bajar su música (lo que va para siempre no cuenta).
  if (song && !job.permanent && budget.backlog + blob.size > BACKLOG_MAX) return null;

  patch({ transfer: { name, direction: 'up' } });
  if (song) await uploadSongMeta(drive, root, userTag, job.key, song);
  const file = await drive.upload({ name, parents: [root], mimeType: blob.type || 'application/octet-stream', appProperties: props }, blob);
  // Drive dice cuánto recibió: si no es todo, esa copia no le sirve a nadie.
  if (file.size > 0 && file.size !== blob.size) {
    await drive.remove(file.id).catch(() => undefined);
    note('error', tr('«{name}» no subió entero: se vuelve a intentar.', { name }));
    return null;
  }
  budget.room -= blob.size;
  if (song && !job.permanent) budget.backlog += blob.size;
  return {
    id: file.id,
    key: job.key,
    kind: job.kind,
    from: deviceId,
    permanent: job.permanent,
    created: file.created || driveNow(),
    name: file.name,
    size: file.size || blob.size,
    ...(file.sha256 ? { sha256: file.sha256 } : {}),
  };
}
