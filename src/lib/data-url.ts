// Bytes ↔ texto. Las imágenes viajan por la nube y por Wire como `data:`, y su huella se calcula sobre ese texto.

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Los bytes de un `data:` en base64 o en texto; null si no lo es. */
export function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^,]*?)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const [, type, isBase64, payload] = match;
  try {
    return new Blob([isBase64 ? Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)) : decodeURIComponent(payload)], { type });
  } catch {
    return null; // cortado o con algo que no es base64
  }
}

/** Solo el base64, sin la cabecera. */
export const blobToBase64 = async (blob: Blob): Promise<string> => {
  const url = await blobToDataUrl(blob);
  return url.slice(url.indexOf(',') + 1);
};
