import { dropFile, fileOf, fileUrl, readFile, saveFile, useFileUrl, type SaveOptions } from '@/data/files';
import { blobToDataUrl, dataUrlToBlob } from '@/lib/data-url';

// ============================================================
// Las imágenes de una persona: su foto, la de cada asignatura, colección,
// playlist y horario. Su clave dice de qué es cada una (`courseImage_<id>`).
//
// Para pintarla basta su dirección (`useStoredImage`, `imageUrl`). Su contenido
// (`imageData`) solo hace falta para mandarla a otro sitio o para su huella.
// ============================================================

/** Una imagen, siempre la de ahora. El segundo valor dice si ya se sabe: «no hay» no es «cargando». */
export function useStoredImage(key: string | null | undefined): [url: string | null, known: boolean] {
  const url = useFileUrl('imagen', key);
  return [url ?? null, url !== undefined];
}

// `who`, de quién es. Quien trabaja a ratos (la sincronización) lo dice siempre: entre una espera y otra pudo entrar otra persona.

export const imageUrl = (key: string, who?: string | null): string | null => fileUrl('imagen', key, who) ?? null;
export const imageData = async (key: string, who?: string | null): Promise<string | null> => {
  const blob = await readFile('imagen', key, who);
  return blob && blobToDataUrl(blob);
};

/** Con cuándo cambió (ms; 0, no se sabe) y de qué receta de la galería salió. */
export async function imageRecord(key: string, who?: string | null): Promise<{ dataUrl: string; at: number; tag: string } | null> {
  const dataUrl = await imageData(key, who);
  const file = fileOf('imagen', key, who);
  return dataUrl ? { dataUrl, at: file?.at ?? 0, tag: file?.tag ?? '' } : null;
}

export async function saveImage(key: string, dataUrl: string, options: Pick<SaveOptions, 'who' | 'at' | 'recipe'> = {}): Promise<void> {
  const blob = dataUrlToBlob(dataUrl);
  if (!blob || !/^image\/[\w.+-]+$/i.test(blob.type)) throw new Error('imagen ilegible');
  await saveFile('imagen', key, blob, options);
}

export const deleteImage = (key: string, { who }: Pick<SaveOptions, 'who'> = {}): Promise<void> => dropFile('imagen', key, who);
