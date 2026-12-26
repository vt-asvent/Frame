import { hasFile } from '@/data/files';
import { saveImage } from '@/data/images';
import { publicFetch } from '@/lib/capped-fetch';
import { blobToDataUrl } from '@/lib/data-url';

/**
 * La foto de la cuenta de Google, para quien no tiene otra. Va sin fecha: si la
 * persona eligió la suya en otro equipo y aún no ha llegado, manda aquella.
 */
export async function adoptGooglePicture(uid: string, url: string | undefined): Promise<void> {
  if (!uid || !url) return;
  const key = `profileAvatar_${uid}`;
  try {
    if (await hasFile('imagen', key, uid)) return;
    const response = await publicFetch(url.replace(/=s\d+(-c)?/, '=s256$1'));
    if (response.ok) await saveImage(key, await blobToDataUrl(await response.blob()), { who: uid, at: 0 });
  } catch {
    /* la foto es un extra: nunca frena la entrada */
  }
}
