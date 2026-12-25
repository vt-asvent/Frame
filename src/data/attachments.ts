import { fileOf, hasFile, onFiles, readStored, saveFile } from '@/data/files';
import { oldRead } from '@/data/old-files';
import { activeProfileId } from '@/lib/active-profile';

// ============================================================
// Los archivos de una tarea o de un evento.
//
// La gracia está en NO copiar el documento: Frame se queda con dónde está. Así,
// cuando la persona sigue con su Word y lo guarda, Frame lee la versión nueva —el
// avance se ve sin volver a adjuntar nada—. El sitio lo averigua el programa: el
// motor web no se lo dice a la página, y su permiso caducaba en cada arranque.
//
// Donde no se puede enlazar (Android, o un archivo que llegó de otro equipo) se
// guarda una COPIA, que se ve pero no se actualiza sola; la pantalla lo dice.
// ============================================================

export interface PickedFile {
  fileName: string;
  mime: string;
  /** Quedó enlazado al archivo de la persona (se actualizará solo). */
  live: boolean;
}
export interface StoredPick {
  id: string;
  picked: PickedFile;
}

interface Bridge {
  postMessageWithAdditionalObjects?: (message: unknown, objects: unknown[]) => void;
}
const LINK_WAIT_MS = 4000;

/**
 * Le pregunta al programa dónde está cada archivo elegido, y él deja el enlace y
 * lo dice. Devuelve los que quedaron enlazados; los demás no salieron de un disco.
 */
function link(files: { id: string; file: File | FileSystemFileHandle }[], who: string): Promise<Set<string>> {
  const bridge = (window as { chrome?: { webview?: Bridge } }).chrome?.webview;
  if (!bridge?.postMessageWithAdditionalObjects || files.length === 0) return Promise.resolve(new Set());
  return new Promise((resolve) => {
    const linked = new Set<string>();
    const answered = new Set<string>();
    const done = () => {
      clearTimeout(timer);
      off();
      resolve(linked);
    };
    const timer = setTimeout(done, LINK_WAIT_MS);
    const off = onFiles((change) => {
      if (change?.kind !== 'adjunto' || change.who !== who || !files.some((f) => f.id === change.id)) return;
      answered.add(change.id);
      if (fileOf('adjunto', change.id, who)?.linked) linked.add(change.id);
      if (answered.size === files.length) done();
    });
    try {
      // Un texto, y con la forma de las órdenes de Tauri: su oyente va primero y, si falla, el motor no avisa a los demás.
      // Sin la clave de verdad, Tauri la descarta; quien la atiende es links.rs.
      const message = { cmd: 'enlazar', callback: 0, error: 0, payload: { who, ids: files.map((f) => f.id) }, __TAURI_INVOKE_KEY__: '' };
      bridge.postMessageWithAdditionalObjects!(JSON.stringify(message), files.map((f) => f.file));
    } catch {
      done(); // este motor web no sabe pasar ese tipo de objeto
    }
  });
}

async function keep(files: File[]): Promise<StoredPick[]> {
  const who = activeProfileId();
  if (!who) return [];
  const all = files.map((file) => ({ id: crypto.randomUUID(), file }));
  const linked = await link(all, who);
  const out: StoredPick[] = [];
  for (const { id, file } of all) {
    const live = linked.has(id);
    try {
      if (!live) await saveFile('adjunto', id, file, { who, name: file.name, at: file.lastModified });
      out.push({ id, picked: { fileName: file.name, mime: file.type, live } });
    } catch (error) {
      console.error('Un archivo no se pudo adjuntar', error); // no impide los demás; si fue por sitio, ya se dijo
    }
  }
  return out;
}

/** Elige uno o varios archivos. Lista vacía si la persona cerró el selector. */
export async function pickAndStoreFiles(): Promise<StoredPick[]> {
  const picked = await new Promise<File[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.style.display = 'none';
    document.body.appendChild(input);
    const finish = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.onchange = () => finish([...(input.files ?? [])]);
    input.addEventListener('cancel', () => finish([]));
    // Un motor web de antes de 2023 (un teléfono sin poner al día) no dice que se canceló: se sabe porque Frame vuelve a estar
    // delante y no llega nada.
    if (Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]) < 113) window.addEventListener('focus', () => setTimeout(() => input.files?.length || finish([]), 800), { once: true });
    input.click();
  });
  return keep(picked);
}

/** Archivos soltados sobre la zona de adjuntar. Se leen durante el propio evento: después ya no están. */
export const storeDroppedFiles = (transfer: DataTransfer): Promise<StoredPick[]> =>
  keep([...transfer.items].filter((item) => item.kind === 'file').flatMap((item) => item.getAsFile() ?? []));

/** El que llegó de otro equipo (Wire). Si aquí está el de la persona, manda el suyo. */
export async function storeAttachmentCopy(id: string, file: File, who?: string): Promise<void> {
  if (!(await hasAttachment(id, who))) await saveFile('adjunto', id, file, { who, name: file.name });
}

// --- Los de antes de la 2.0.4, que enlazaba el motor web ---

const oldHandle = async (id: string): Promise<FileSystemFileHandle | null> => {
  const old = await oldRead('adjunto', id).catch(() => null);
  return old && 'handle' in old ? old.handle : null;
};

/** Al mudarse: el programa averigua dónde está y deja su propio enlace. No hace falta el permiso de nadie. */
export async function linkOld(id: string, handle: FileSystemFileHandle, who: string): Promise<void> {
  if (!fileOf('adjunto', id, who)) await link([{ id, file: handle }], who);
}

/** Si el programa no pudo (el archivo ya no está ahí, o el motor web es viejo), como siempre: con el permiso de la persona. */
async function readOldLink(id: string, ask: boolean, who: string | null): Promise<File | null> {
  const found = await oldHandle(id);
  if (!found) return null;
  const handle = found as FileSystemFileHandle & {
    queryPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
    requestPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
  };
  try {
    if (handle.queryPermission && (await handle.queryPermission({ mode: 'read' })) !== 'granted' && (!ask || (await handle.requestPermission?.({ mode: 'read' })) !== 'granted')) return null;
    const file = await handle.getFile();
    if (who) void linkOld(id, handle, who);
    return file;
  } catch {
    return null; // se movió, o ya no existe
  }
}

/** El archivo, como está ahora mismo. null si ya no está o no se puede leer. `ask`: la persona lo pidió, se le puede preguntar. */
export async function readAttachment(id: string, ask = true, who = activeProfileId()): Promise<File | null> {
  const found = await readStored('adjunto', id, who).catch(() => null);
  if (!found) return readOldLink(id, ask, who);
  return new File([found.blob], found.name, { type: found.blob.type, lastModified: found.at });
}

/** ¿Está en este equipo? */
export const hasAttachment = async (id: string, who?: string): Promise<boolean> => (await hasFile('adjunto', id, who)) || (await oldHandle(id)) !== null;
