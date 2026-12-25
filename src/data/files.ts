import { useMemo, useSyncExternalStore } from 'react';
import { oldDrop, oldIds, oldRead, oldWrite, type OldFile } from '@/data/old-files';
import { activeProfileId } from '@/lib/active-profile';
import { blobToBase64 } from '@/lib/data-url';
import { IS_ANDROID } from '@/lib/platform';
import { announceNoSpace, nativeStore } from '@/lib/safe-storage';

// ============================================================
// Lo que pesa de una persona: canciones, portadas, grabaciones, fotos y
// documentos. Cada cosa es un archivo en su carpeta (src-tauri/comun, archivos.rs).
//
// Qué hay se sabe sin preguntar (viene con la página), así que una foto se pinta
// a la primera y nadie dice «no está» mientras mira. Enseñarla es su dirección:
// el motor web la lee del disco cuando hace falta y la suelta cuando sobra. Los
// bytes solo pasan por aquí para guardarlos o para mandarlos a otro sitio.
//
// Lo de antes de la 2.0.4 estaba en las bases del motor web (old-files.ts): lo
// que se pide y aún no se mudó, se muda en el acto; lo demás, a ratos (move-files.ts).
// ============================================================

/** `documento`: el archivo de un recurso. `adjunto`: el de una tarea o un evento. `indice` y `escucha`: listas largas que casi nunca se leen. */
export type FileKind = 'cancion' | 'portada' | 'letra' | 'grabacion' | 'imagen' | 'documento' | 'adjunto' | 'indice' | 'escucha';

/** Conservan el nombre que les puso la persona: su programa los abre en su sitio. */
const WITH_NAME: ReadonlySet<FileKind> = new Set(['documento', 'adjunto']);

export interface StoredFile {
  /** Como está en el disco. */
  path: string;
  size: number;
  /** Cuándo cambió (ms). */
  at: number;
  type: string;
  /** De qué receta de la galería salió (image-refs.ts), en huella. */
  tag: string;
  /** El nombre de un documento. */
  label: string;
  /** Una grabación que no se terminó: lo grabado hasta el corte. */
  partial: boolean;
  /** Es el archivo de la persona, donde ella lo tenga: si lo cambia, cambia. */
  linked: boolean;
}

/** Cómo termina cada tipo en el disco. Los que no están aquí van escritos enteros, para que vuelvan igual. */
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml',
  pdf: 'application/pdf', json: 'application/json', txt: 'text/plain',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', wav: 'audio/wav', weba: 'audio/webm', webm: 'audio/webm',
};
const ENDS = new Map(Object.entries(TYPES).reverse().map(([end, type]) => [type, end]));

/** Lo que un nombre de archivo del almacén admite: letras sin acento, cifras y `-_`. Lo demás, `%C3%B1`. */
const escaped = (text: string): string => encodeURIComponent(text).replace(/[!'()*~.]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const endOf = (type: string): string => {
  const base = type.split(';')[0].trim().toLowerCase();
  // Un tipo que no lo es (lo dice quien manda el archivo) no puede decidir cómo se llama en el disco.
  return ENDS.get(base) ?? escaped(/^[\w.+-]+\/[\w.+-]+$/.test(base) ? base : 'application/octet-stream');
};
const typeOf = (end: string): string => TYPES[end.toLowerCase()] ?? (end.includes('%2F') ? decodeURIComponent(end) : 'application/octet-stream');

/** Un nombre que Windows y Android admitan, lo más parecido al que tenía. */
function plainName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let clean = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)\s*(\.|$)/i.test(clean)) clean = `_${clean}`;
  const [, base, end] = /^(.*?)(\.[^.]{1,12})?$/.exec(clean)!;
  let short = base;
  const fits = (text: string) => new TextEncoder().encode(text + (end ?? '')).length <= 150;
  while (!fits(short)) short = [...short].slice(0, -1).join('');
  return (short.trim() || 'archivo') + (end ?? '');
}

const store = () => {
  const native = nativeStore();
  return native?.ver ? native : null;
};

/** De quién es algo: su id a veces lo dice (la foto de perfil, la del horario); si no, de quien tiene Frame abierta. */
const PERSON = /_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{12})$/i;
const NAMES_ITS_PERSON = /^(profileAvatar|scheduleImage)_/;
const personOf = (id: string, who?: string | null): string | null =>
  who ?? ((NAMES_ITS_PERSON.test(id) && PERSON.exec(id)?.[1].toLowerCase()) || activeProfileId());

// ------------------------------------------------------------
// Qué hay
// ------------------------------------------------------------

type Index = Map<string, StoredFile[]>;
/** Se rehace cuando cambia lo que hay. */
const indexes = new Map<string, Index>();

function describe(kind: FileKind, name: string, [size, at]: [number, number]): [id: string, file: StoredFile] {
  const [first, real] = name.split('/');
  const partial = name.endsWith('.parte');
  const plain = partial ? first.slice(0, -6) : first;
  const [head, ...rest] = plain.split('.');
  const [id, tag = ''] = head.split('@');
  const label = real ? decodeURIComponent(real) : '';
  const end = real ? (label.split('.').pop() ?? '') : rest.join('.');
  return [decodeURIComponent(id), { path: `${kind}/${name}`, size, at, type: typeOf(end), tag, label, partial, linked: end === 'enlace' }];
}

function index(kind: FileKind, who: string): Index {
  const key = `${who}/${kind}`;
  let found = indexes.get(key);
  if (!found) {
    found = new Map();
    for (const [name, sizes] of Object.entries(store()?.archivos[who]?.[kind] ?? {})) {
      const [id, file] = describe(kind, name, sizes);
      found.set(id, [...(found.get(id) ?? []), file]);
    }
    indexes.set(key, found);
  }
  return found;
}

/** Un archivo, si está entero en este equipo. `label`: el nombre del documento, por si en su carpeta hay algo más. */
export function fileOf(kind: FileKind, id: string, who?: string | null, label?: string): StoredFile | null {
  const person = personOf(id, who);
  const all = person ? (index(kind, person).get(id) ?? []).filter((file) => !file.partial) : [];
  // Lo que Word dejó al «Guardar como» en la misma carpeta no es el documento; si el suyo ya no está, el más nuevo.
  return all.find((file) => label && file.label === plainName(label)) ?? all.sort((a, b) => b.at - a.at)[0] ?? null;
}

/** Los ids que hay de una clase. */
export const filesHere = (kind: FileKind, who: string): string[] => [...index(kind, who)].filter(([, files]) => files.some((f) => !f.partial)).map(([id]) => id);
/** Las grabaciones que se cortaron. */
export const partialFiles = (kind: FileKind, who: string): [id: string, file: StoredFile][] =>
  [...index(kind, who)].flatMap(([id, files]) => files.filter((f) => f.partial).map((f): [string, StoredFile] => [id, f]));

// ------------------------------------------------------------
// Lo que aún está en la base de antes
// ------------------------------------------------------------

const movedKey = (who: string) => `filesMoved_${who}`;
/** ¿Se mudó ya todo lo de esta persona? */
export const allMoved = (who: string): boolean => !!store() && localStorage.getItem(movedKey(who)) !== null;
export const markMoved = (who: string): void => localStorage.setItem(movedKey(who), String(Date.now()));

/** Sin el almacén del programa no hay direcciones: lo leído de la base vieja se enseña desde la memoria. */
const urls = new Map<string, string>();
/** Lo que se buscó en la base vieja y no estaba. */
const absent = new Set<string>();
const looking = new Map<string, Promise<OldFile | null>>();

/** Lo busca en la base vieja y, si está, lo trae a su sitio. Un archivo enlazado por el motor web no se puede traer (attachments.ts). */
export function bringOld(kind: FileKind, id: string, who: string, label?: string): Promise<OldFile | null> {
  const path = `${who}/${kind}/${id}`;
  if (absent.has(path)) return Promise.resolve(null);
  const already = looking.get(path);
  if (already) return already;
  const task = (async () => {
    const found = await oldRead(kind, id);
    if (!found || 'handle' in found) {
      if (!found) absent.add(path);
      return null;
    }
    if (store()) await saveFile(kind, id, found.blob, { who, at: found.at || Date.now(), recipe: found.recipe, name: found.name || label });
    else {
      const old = urls.get(path);
      if (old) URL.revokeObjectURL(old);
      urls.set(path, URL.createObjectURL(found.blob));
    }
    return found;
  })().finally(() => {
    looking.delete(path);
    tell(kind, id, who);
  });
  looking.set(path, task);
  task.catch((error) => console.error('No se pudo traer de la base anterior', path, error));
  return task;
}

// ------------------------------------------------------------
// Enseñar y leer
// ------------------------------------------------------------

/** Su dirección, para una etiqueta de imagen; null si no está. `undefined`: aún se está mirando. */
export function fileUrl(kind: FileKind, id: string, who?: string | null, label?: string): string | null | undefined {
  const person = personOf(id, who);
  if (!person) return null;
  const file = fileOf(kind, id, person, label);
  const native = store();
  if (file && native) return `${native.ver(`${person}/${file.path}`)}?v=${file.at}`;
  if (allMoved(person)) return null;
  const path = `${person}/${kind}/${id}`;
  if (urls.has(path)) return urls.get(path)!;
  if (absent.has(path)) return null;
  void bringOld(kind, id, person, label).catch(() => absent.add(path));
  return undefined;
}

/** Lo que se lee de una vez: ni la página ni el programa cargan con una grabación de cuatro horas entera. */
const READ_CHUNK = 8 * 1024 * 1024;

export interface FileContent {
  blob: Blob;
  /** Cómo se llama y cuándo cambió el de verdad: de un enlace, los del archivo de la persona. */
  name: string;
  at: number;
}

/** Lo que hay dentro, o null si no está en este equipo. */
export async function readStored(kind: FileKind, id: string, who?: string | null, label?: string): Promise<FileContent | null> {
  const person = personOf(id, who);
  if (!person) return null;
  const file = fileOf(kind, id, person, label);
  const native = store();
  if (!file || !native) {
    const old = allMoved(person) ? null : await bringOld(kind, id, person, label);
    return old && { blob: old.blob, name: old.name ?? label ?? '', at: old.at };
  }
  const parts: Blob[] = [];
  let { at, type } = file;
  let name = file.label;
  // Cuánto mide lo dice quien lo lee: un enlace o un documento abierto en Word pueden haber cambiado.
  for (let from = 0, total = Infinity; from < total; ) {
    const answer = await fetch(`${native.ver(`${person}/${file.path}`)}?v=${file.at}&de=${from}&hasta=${from + READ_CHUNK - 1}`);
    if (answer.status === 416) break; // vacío
    if (!answer.ok) return null; // el archivo ya no está
    total = Number(answer.headers.get('x-total'));
    at = Number(answer.headers.get('x-cambio')) || at;
    if (file.linked) {
      name = decodeURIComponent(answer.headers.get('x-nombre') ?? '');
      type = typeOf(name.split('.').pop() ?? '');
    }
    const part = await answer.blob();
    if (part.size === 0) break;
    parts.push(part);
    from += part.size;
  }
  return { blob: new Blob(parts, { type }), name, at };
}
export const readFile = async (kind: FileKind, id: string, who?: string | null, label?: string): Promise<Blob | null> =>
  (await readStored(kind, id, who, label))?.blob ?? null;

/**
 * Para oírlo. En Windows, su dirección: el motor web lo va leyendo del disco. En Android, entero en memoria: allí, al pedirlo
 * por partes, aplica dos veces el trozo y a partir de 1 MB no suena. `release`, al acabar.
 */
export async function playable(kind: FileKind, id: string, who?: string | null): Promise<{ url: string; release: () => void } | null> {
  const direct = IS_ANDROID ? null : fileUrl(kind, id, who);
  if (direct) return { url: direct, release: () => undefined };
  const whole = await readFile(kind, id, who);
  if (!whole?.size) return null;
  const url = URL.createObjectURL(whole);
  return { url, release: () => URL.revokeObjectURL(url) };
}

/** Dónde está, para que el programa lo abra o lo copie él mismo (`open_stored_file`…); null si no está, o si no hay almacén. */
export function storedPath(kind: FileKind, id: string, who?: string | null, label?: string): string | null {
  const person = personOf(id, who);
  const file = person && store() ? fileOf(kind, id, person, label) : null;
  return file && `${person}/${file.path}`;
}

// ------------------------------------------------------------
// Guardar y quitar
// ------------------------------------------------------------

/** Múltiplo de 3: en base64 no sobra nada. */
const WRITE_CHUNK = 1_572_864;

/** Por qué no se guardó un archivo. Si fue por sitio, ya se le dijo a la persona. */
export class FileNotSaved extends Error {
  constructor(readonly why: string) {
    super(`archivo sin guardar: ${why}`);
  }
}
function order(what: string, head: string, base64 = ''): void {
  const why = store()!.archivo(what, head, base64);
  if (!why) return;
  if (why === 'espacio') announceNoSpace();
  throw new FileNotSaved(why);
}

/** De cada archivo, un cambio cada vez. */
const queue = new Map<string, Promise<unknown>>();
function inTurn<T>(path: string, work: () => Promise<T>): Promise<T> {
  const turn = (queue.get(path) ?? Promise.resolve()).then(work, work);
  const done = turn.catch(() => undefined).then(() => {
    if (queue.get(path) === done) queue.delete(path);
  });
  queue.set(path, done);
  return turn;
}

export interface SaveOptions {
  who?: string | null;
  /** Cuándo cambió de verdad (ms), si lo trae otro equipo. */
  at?: number;
  /** De qué receta de la galería salió. */
  recipe?: string;
  /** El nombre de un documento. */
  name?: string;
  /** Cómo termina, si se sabe mejor que por su tipo (una canción que el navegador no reconoce). */
  end?: string;
}

/** Huella corta de una receta: cabe en un nombre de archivo. */
export function tagOf(recipe: string | undefined): string {
  if (!recipe) return '';
  let h = 0x811c9dc5;
  for (let i = 0; i < recipe.length; i++) h = Math.imul(h ^ recipe.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

const nameFor = (kind: FileKind, id: string, type: string, options: SaveOptions): string =>
  WITH_NAME.has(kind)
    ? `${escaped(id)}/${encodeURIComponent(plainName(options.name || `archivo.${endOf(type)}`)).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`
    : `${escaped(id)}${options.recipe ? `@${tagOf(options.recipe)}` : ''}.${options.end ?? endOf(type)}`;

/** Guarda un archivo entero. Al terminar está en el disco; si no, falla. */
export function saveFile(kind: FileKind, id: string, data: Blob, options: SaveOptions = {}): Promise<void> {
  const person = personOf(id, options.who);
  if (!person) return Promise.reject(new FileNotSaved('sin perfil'));
  const path = `${person}/${kind}/${id}`;
  return inTurn(path, async () => {
    const at = options.at ?? Date.now();
    absent.delete(path);
    if (!store()) {
      await oldWrite(kind, id, { blob: data, at, recipe: options.recipe, name: options.name }).catch((error) => {
        if (error instanceof DOMException && error.name === 'QuotaExceededError') announceNoSpace();
        throw error;
      });
      const old = urls.get(path);
      if (old) URL.revokeObjectURL(old);
      urls.set(path, URL.createObjectURL(data));
      return tell(kind, id, person);
    }
    const name = `${person}/${kind}/${nameFor(kind, id, data.type, options)}`;
    let from = 0;
    do {
      const piece = data.slice(from, from + WRITE_CHUNK);
      order('archivo', `${name}\n${from} ${data.size} ${Math.round(at)}`, await blobToBase64(piece));
      from += piece.size;
    } while (from < data.size);
  });
}

/**
 * Una grabación que va llegando: cada trozo queda en el disco en cuanto entra. Lo que falla espera aquí y va con el
 * siguiente, en su orden. Sin el almacén del programa solo se guarda entera, al acabar.
 */
export function growingFile(kind: FileKind, id: string, type: string, who: string) {
  const name = `${who}/${kind}/${nameFor(kind, id, type, {})}`;
  let written = 0;
  let waiting = new Blob([]);
  const write = async (): Promise<void> => {
    while (store() && waiting.size > 0) {
      const part = waiting.slice(0, WRITE_CHUNK);
      order('archivo', `${name}\n${written} - 0`, await blobToBase64(part));
      written += part.size;
      waiting = waiting.slice(part.size);
    }
  };
  return {
    add(piece: Blob): Promise<void> {
      waiting = new Blob([waiting, piece]);
      return inTurn(`${who}/${kind}/${id}`, write);
    },
    /** Lo que falte, y su nombre. Al terminar es un archivo como los demás. */
    finish: (): Promise<void> =>
      store()
        ? inTurn(`${who}/${kind}/${id}`, async () => {
            await write();
            order('archivo', `${name}\n${written} ${written} ${Date.now()}`);
          })
        : saveFile(kind, id, new Blob([waiting], { type }), { who }),
  };
}

/** Da por terminado lo que se quedó a medias: es lo que se grabó. */
export function finishPartial(who: string, id: string, file: StoredFile): Promise<void> {
  return inTurn(`${who}/grabacion/${id}`, async () => order('archivo', `${who}/${file.path.slice(0, -6)}\n${file.size} ${file.size} ${file.at}`));
}

/** Lo quita del equipo, también de la base de antes. */
export function dropFile(kind: FileKind, id: string, who?: string | null): Promise<void> {
  const person = personOf(id, who);
  if (!person) return Promise.resolve();
  const path = `${person}/${kind}/${id}`;
  return inTurn(path, async () => {
    if (!allMoved(person)) await oldDrop(kind, id);
    const old = urls.get(path);
    if (old) URL.revokeObjectURL(old);
    urls.delete(path);
    absent.add(path);
    if (index(kind, person).has(id)) order('quitar-archivo', `${person}/${kind}/${escaped(id)}`);
    else tell(kind, id, person);
  });
}

/** Todos los de una clase, estén ya mudados o no. */
export async function fileIds(kind: FileKind, who: string): Promise<Set<string>> {
  return new Set([...filesHere(kind, who), ...(allMoved(who) ? [] : await oldIds(kind))]);
}
/** ¿Está en este equipo? */
export async function hasFile(kind: FileKind, id: string, who?: string | null): Promise<boolean> {
  const person = personOf(id, who);
  if (!person) return false;
  return !!fileOf(kind, id, person) || (!allMoved(person) && (await oldRead(kind, id)) !== null);
}

/** Cómo se llamará un archivo que va a escribir el propio programa (una canción que copia del disco de la persona). */
export const storedName = (kind: FileKind, id: string, end: string, who: string): string => `${who}/${kind}/${escaped(id)}.${end}`;
/** Una canción de la carpeta que tenía Android: cambia de sitio sin copiarse. */
export const adoptSong = (who: string, id: string, end: string, size: number): void =>
  order('adoptar-cancion', `${storedName('cancion', id, end, who)}\n0 ${size} ${Date.now()}`);
/** La ruta de una canción en el disco, para el motor de música de Android, que la lee él mismo; null si no está. */
export function songPath(id: string, who?: string | null): string | null {
  const person = personOf(id, who);
  const file = person && store() ? fileOf('cancion', id, person) : null;
  return file && `${store()!.raiz}/${person}/archivos/${file.path}`;
}
/** La de su portada, para el aviso de Android. */
export function coverPath(id: string, who?: string | null): string | null {
  const person = personOf(id, who);
  const file = person && store() ? fileOf('portada', id, person) : null;
  return file && `${store()!.raiz}/${person}/archivos/${file.path}`;
}
/** El programa ya lo escribió. */
export const markFileSaved = (path: string, size: number): void => store()?.oye('archivo', `${path}\n0 ${size} ${Date.now()}`);

/** Lo de un invitado, para su cuenta. */
export const passFiles = (from: string, to: string): void => {
  if (store()) order('pasar-archivos', `${from}\n${to}`);
};
// ------------------------------------------------------------
// Avisos
// ------------------------------------------------------------

export interface FileChange {
  kind: FileKind;
  id: string;
  who: string;
}
const listeners = new Set<(change: FileChange | null) => void>();
let version = 0;
/** `null`: pudo cambiar cualquiera. */
function tell(kind: FileKind, id: string, who: string): void {
  version++;
  for (const listener of listeners) listener({ kind, id, who });
}
if (typeof window !== 'undefined')
  window.addEventListener('frame:archivo', (event) => {
    const change = (event as CustomEvent<{ persona: string; clase: FileKind; id: string } | null>).detail;
    if (!change) {
      indexes.clear();
      version++;
      for (const listener of listeners) listener(null);
      return;
    }
    indexes.delete(`${change.persona}/${change.clase}`);
    tell(change.clase, decodeURIComponent(change.id), change.persona);
  });

export function onFiles(listener: (change: FileChange | null) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Cambia cada vez que cambia algún archivo de esa clase. */
export function useFilesVersion(kind: FileKind): number {
  const { subscribe, now } = useMemo(() => {
    let mine = version;
    return {
      now: () => mine,
      subscribe: (repaint: () => void) =>
        onFiles((change) => {
          if (change && change.kind !== kind) return;
          mine = version;
          repaint();
        }),
    };
  }, [kind]);
  return useSyncExternalStore(subscribe, now);
}

/** La dirección de un archivo, siempre la de ahora. */
export function useFileUrl(kind: FileKind, id: string | null | undefined, who?: string | null, label?: string): string | null | undefined {
  return useSyncExternalStore(onFiles, () => (id ? fileUrl(kind, id, who, label) : null));
}
