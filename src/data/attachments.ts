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
 * Le pregunta al programa dónde está cada archivo elegido, y él deja el enlace.
 * Los que devuelve, enlazados; de los demás (no salieron de un disco), nada.
 */
function link(files: { id: string; file: File | FileSystemFileHandle }[], who: string): Promise<Set<string>> {
  const bridge = (window as { chrome?: { webview?: Bridge } }).chrome?.webview;
  if (!bridge?.postMessageWithAdditionalObjects || files.length === 0) return Promise.resolve(new Set());
  return new Promise((resolve) => {
    const linked = new Set<string>();
    const done = () => {
      clearTimeout(timer);
      off();
      resolve(linked);
    };
    const timer = setTimeout(done, LINK_WAIT_MS);
    const off = onFiles((change) => {
      if (change?.kind !== 'adjunto' || change.who !== who || !files.some((f) => f.id === change.id)) return;
      if (fileOf('adjunto', change.id, who)?.linked) linked.add(change.id);
      if (linked.size === files.length) done();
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
    input.click();
  });
  return keep(picked);
}

/** Archivos soltados sobre la zona de adjuntar. Se leen durante el propio evento: después ya no están. */
export const storeDroppedFiles = (transfer: DataTransfer): Promise<StoredPick[]> =>
  keep([...transfer.items].filter((item) => item.kind === 'file').flatMap((item) => item.getAsFile() ?? []));

/** El que llegó de otro equipo (Wire). */
export const storeAttachmentCopy = (id: string, file: File, who?: string): Promise<void> => saveFile('adjunto', id, file, { who, name: file.name });

/** Uno de antes de la 2.0.4, enlazado por el motor web: se le pide el permiso y, de paso, se deja enlazado por el programa. */
async function readOldLink(id: string, ask: boolean, who: string | null): Promise<File | null> {
  const old = await oldRead('adjunto', id).catch(() => null);
  if (!old || !('handle' in old)) return null;
  const handle = old.handle as FileSystemFileHandle & {
    queryPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
    requestPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
  };
  try {
    if (handle.queryPermission && (await handle.queryPermission({ mode: 'read' })) !== 'granted' && (!ask || (await handle.requestPermission?.({ mode: 'read' })) !== 'granted')) return null;
    const file = await handle.getFile();
    if (who) void link([{ id, file }], who);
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
export const hasAttachment = (id: string, who?: string): Promise<boolean> => hasFile('adjunto', id, who);
