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

interface StoredFile {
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
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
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
  const room = nativeStore()?.nombre ?? 150; // en Windows, lo que deja libre la ruta: Excel no abre una muy larga
  const fits = (text: string) => new TextEncoder().encode(text + (end ?? '')).length <= 150 && (text + (end ?? '')).length <= room;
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
/** Cuándo se volvió de una versión anterior: durante un mes se sigue mirando en las bases, por si falta la ficha de algo. */
const lateKey = (who: string) => `filesLate_${who}`;
const LATE_MS = 30 * 86_400_000;
export const stillLate = (who: string): boolean => {
  const since = Number(localStorage.getItem(lateKey(who)));
  return since > 0 && Date.now() - since < LATE_MS;
};
/** ¿Se mudó ya todo lo de esta persona? */
export const allMoved = (who: string): boolean => !!store() && localStorage.getItem(movedKey(who)) !== null;
export const markMoved = (who: string): void => localStorage.setItem(movedKey(who), String(Date.now()));

/** Lo que no tiene archivo aquí se enseña desde la memoria: sin el almacén del programa, o si no cupo al traerlo. */
const urls = new Map<string, string>();
function showFromMemory(path: string, blob: Blob | null): void {
  const old = urls.get(path);
  if (old) URL.revokeObjectURL(old);
  if (blob) urls.set(path, URL.createObjectURL(blob));
  else urls.delete(path);
}
/** Lo que se buscó en la base vieja y no estaba. Solo eso: lo que no se dejó leer se vuelve a mirar. */
const absent = new Set<string>();
const RETRY_MS = 30_000;
const resting = new Set<string>();
const looking = new Map<string, Promise<OldFile | null>>();

/** Traer algo de antes no puede dejar el disco sin sitio para seguir trabajando. */
const SPARE = 200 * 1024 * 1024;
/** Salvo que la persona lo esté pidiendo: para abrirlo en Word hace falta el archivo. */
const SPARE_ASKED = 5 * 1024 * 1024;
export const roomFor = (bytes: number, spare = SPARE): boolean => (nativeStore()?.libre() ?? 0) > bytes + spare;

/**
 * Lo busca en la base vieja y, si está, lo trae a su sitio. Si no cabe, se queda allí y se enseña igual: es suyo y está en
 * este equipo. Un archivo enlazado por el motor web no se puede traer (attachments.ts).
 */
function bringOld(kind: FileKind, id: string, who: string, label?: string, spare = SPARE): Promise<OldFile | null> {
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
    const here = store() && roomFor(found.blob.size, spare) && (await adoptFile(kind, id, who, found, label).then(() => true, (error) => void console.error('Sigue en la base anterior', path, error)));
    if (!here) showFromMemory(path, found.blob);
    return found;
  })().finally(() => {
    looking.delete(path);
    tell(kind, id, who);
  });
  looking.set(path, task);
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
  // Entera: el reproductor compara la suya con la que se le dio, y él siempre la dice entera.
  if (file && native) return new URL(`${native.ver(`${person}/${file.path}`)}?v=${file.at}`, window.location.href).href;
  const path = `${person}/${kind}/${id}`;
  if (urls.has(path)) return urls.get(path)!;
  if (allMoved(person) || absent.has(path)) return null;
  if (resting.has(path)) return undefined;
  bringOld(kind, id, person, label).catch((error) => {
    console.error('La base anterior no se dejó leer', path, error);
    resting.add(path);
    setTimeout(() => {
      resting.delete(path);
      tell(kind, id, person);
    }, RETRY_MS);
  });
  return undefined;
}

/** Lo que se lee de una vez: ni la página ni el programa cargan con una grabación de cuatro horas entera. */
const READ_CHUNK = 8 * 1024 * 1024;

interface FileContent {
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
/** Cuánto mide y cuándo cambió, preguntándoselo al disco sin leerlo; null si ya no está. */
export async function storedNow(kind: FileKind, id: string, who?: string | null): Promise<{ size: number; at: number } | null> {
  const person = personOf(id, who);
  const file = fileOf(kind, id, person);
  const native = store();
  if (!person || !file || !native) return null;
  const answer = await fetch(`${native.ver(`${person}/${file.path}`)}?de=0&hasta=0`);
  return answer.ok || answer.status === 416 ? { size: Number(answer.headers.get('x-total')), at: Number(answer.headers.get('x-cambio')) || file.at } : null;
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

/** Lo mismo, cuando la persona pide abrirlo o copiarlo: si aún está en la base de antes, se trae ahora. */
export async function bringPath(kind: FileKind, id: string, who?: string | null, label?: string): Promise<string | null> {
  const person = personOf(id, who);
  if (person && store() && !fileOf(kind, id, person, label) && !allMoved(person)) await bringOld(kind, id, person, label, SPARE_ASKED).catch(() => null);
  return storedPath(kind, id, person, label);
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
const order = (what: string, head: string, base64 = ''): void => settle(store()!.archivo(what, head, base64));
/** `why`: por qué no se hizo algo, o ''. */
function settle(why: string): void {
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

async function write(kind: FileKind, id: string, person: string, data: Blob, options: SaveOptions): Promise<void> {
  const name = `${person}/${kind}/${nameFor(kind, id, data.type, options)}`;
  // Lo que pesa (una canción) va sin que la pantalla espere cada trozo: setenta milisegundos, seis veces por segundo, se notan.
  const inBackground = data.size > WRITE_CHUNK ? store()!.trozo : undefined;
  let from = 0;
  do {
    const piece = data.slice(from, from + WRITE_CHUNK);
    const head = `${name}\n${from} ${data.size} ${Math.round(options.at ?? Date.now())}`;
    if (inBackground) settle(await inBackground(head, await piece.arrayBuffer()));
    else order('archivo', head, await blobToBase64(piece));
    from += piece.size;
  } while (from < data.size);
}

/** Guarda un archivo entero. Al terminar está en el disco; si no, falla. */
export function saveFile(kind: FileKind, id: string, data: Blob, options: SaveOptions = {}): Promise<void> {
  const person = personOf(id, options.who);
  if (!person) return Promise.reject(new FileNotSaved('sin perfil'));
  const path = `${person}/${kind}/${id}`;
  return inTurn(path, async () => {
    if (store()) {
      await write(kind, id, person, data, options);
      return showFromMemory(path, null);
    }
    await oldWrite(kind, id, { blob: data, at: options.at ?? Date.now(), recipe: options.recipe, name: options.name }).catch((error) => {
      if (error instanceof DOMException && error.name === 'QuotaExceededError') announceNoSpace();
      throw error;
    });
    absent.delete(path);
    showFromMemory(path, data);
    tell(kind, id, person);
  });
}

/** De cuatro en cuatro bytes: de uno en uno, comparar una canción paraba la pantalla una décima de segundo. */
function same(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const words = a.byteLength >> 2;
  const [x, y] = [new Uint32Array(a, 0, words), new Uint32Array(b, 0, words)];
  for (let i = 0; i < words; i++) if (x[i] !== y[i]) return false;
  const [p, q] = [new Uint8Array(a, words * 4), new Uint8Array(b, words * 4)];
  return p.every((byte, i) => byte === q[i]);
}
const sameBytes = async (a: Blob, b: Blob): Promise<boolean> => {
  if (a.size !== b.size) return false;
  for (let from = 0; from < a.size; from += READ_CHUNK) {
    const [x, y] = await Promise.all([a, b].map((blob) => blob.slice(from, from + READ_CHUNK).arrayBuffer()));
    if (!same(x, y)) return false;
  }
  return true;
};
/** Un audio con un id es siempre el mismo. */
const NEVER_CHANGES: ReadonlySet<FileKind> = new Set(['cancion', 'grabacion']);

/**
 * Trae uno de la base vieja a su sitio. Lo escrito se lee y se compara antes de darlo por bueno. Si aquí ya había otro, manda
 * el de aquí: es la copia ya comprobada de otra vez, o algo más nuevo que guardó la persona.
 */
export function adoptFile(kind: FileKind, id: string, who: string, old: OldFile, label?: string): Promise<void> {
  const path = `${who}/${kind}/${id}`;
  return inTurn(path, async () => {
    const here = fileOf(kind, id, who);
    if (here && (!NEVER_CHANGES.has(kind) || here.size === old.blob.size)) return;
    await write(kind, id, who, old.blob, { at: old.at || undefined, recipe: old.recipe, name: old.name || label });
    const now = await readFile(kind, id, who, old.name || label);
    if (now && (await sameBytes(old.blob, now))) return showFromMemory(path, null);
    order('quitar-archivo', `${who}/${kind}/${escaped(id)}`);
    throw new FileNotSaved('la copia no es igual');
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

/** Lo quita del equipo, también de la base de antes: aunque ya esté todo mudado, allí queda una copia un mes. */
export function dropFile(kind: FileKind, id: string, who?: string | null): Promise<void> {
  const person = personOf(id, who);
  if (!person) return Promise.resolve();
  const path = `${person}/${kind}/${id}`;
  return inTurn(path, async () => {
    await oldDrop(kind, id);
    showFromMemory(path, null);
    absent.add(path);
    // Siempre: una grabación a medias está en el disco y no en la lista.
    if (store()) order('quitar-archivo', `${person}/${kind}/${escaped(id)}`);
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
/** Canciones de la carpeta que tenía Android (`<id>.<tipo>`): cambian de sitio todas a la vez, sin copiarse. */
export const adoptSongs = (who: string, files: string[]): void => order('adoptar-canciones', [who, ...files].join('\n'));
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

interface FileChange {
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
