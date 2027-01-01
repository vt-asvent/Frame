import { hasFile } from '@/data/files';
import { saveImage } from '@/data/images';
import { blobToDataUrl } from '@/lib/data-url';
import { reportError } from '@/lib/error-report';
import { readImageRefs } from '@/lib/image-refs';
import { imageOwnership, isLeakedScheduleImage, scheduleImageKey } from '@/lib/profile-scope';
import { safeRead, safeWrite } from '@/lib/safe-storage';
import { getSupabase } from '@/lib/supabase/client';
import { CLOUD_APPLIED_EVENT } from '@/lib/supabase/sync';

// ============================================================
// Las fotos que subieron las versiones anteriores a la 2.0.9.
//
// La foto de perfil, las de los horarios y, hasta la 1.6.7, las de asignaturas,
// colecciones y playlists iban al almacén de fotos de la nube de Frame. Desde
// la 2.0.9 todos los archivos de la persona van por su propio Google Drive
// («Sincronizar datos», sync-files.ts) y aquí ya no se sube nada: lo que quedó
// arriba se baja una vez al equipo que no lo tenga.
//
// Los archivos están en el bucket privado `user-images`, en la carpeta de la
// cuenta (`<uid>/<clave>.<huella>`); nadie más puede leerla (0007). Cuál es el
// bueno lo dice el índice, que viaja con la cuenta (`syncedImages`).
// ============================================================

const BUCKET = 'user-images';

/** Ficha del índice. */
interface Entry {
  /** La clave de la imagen; la del horario, sin el id de su dueño. */
  id: string;
  /** La huella de lo que hay arriba. */
  h?: string;
  /** Cuándo cambió la imagen (ms). */
  m?: number;
  /** La persona la borró. */
  gone?: boolean;
}

/** Qué versión de cada una ya pasó por este equipo: si luego falta es que aquí la quitaron, y no vuelve. */
const seenKey = (uid: string) => `imageSyncBase_${uid}`;

async function restore(uid: string): Promise<void> {
  const files = getSupabase()?.storage.from(BUCKET);
  const entries = safeRead<Entry[]>(`syncedImages_${uid}`, []);
  if (!files || !Array.isArray(entries)) return;
  const seen = safeRead<Record<string, { r: string | null }>>(seenKey(uid), {});
  const chosen = new Set(readImageRefs(uid).map((ref) => ref.id));
  for (const { id, h, m, gone } of entries) {
    if (!h || gone || seen[id]?.r === h || chosen.has(id) || imageOwnership(uid, id) !== 'mine' || (id === 'scheduleImage' && isLeakedScheduleImage(uid, h))) continue;
    const key = id === 'scheduleImage' ? scheduleImageKey(uid) : id;
    if (!(await hasFile('imagen', key, uid))) {
      const { data } = await files.download(`${uid}/${encodeURIComponent(id)}.${h}`);
      if (!data) continue; // sin red, o ya no está: se mira otra vez al abrir
      // Arriba va reducida: si otro equipo tiene la original, es más nueva que esta.
      await saveImage(key, await blobToDataUrl(data), { who: uid, at: Math.max(1, (m ?? 0) - 1) });
      if (id === 'scheduleImage') window.dispatchEvent(new Event('scheduleImageUpdated'));
    }
    seen[id] = { r: h };
    safeWrite(seenKey(uid), seen);
  }
}

export function startImageRestore(uid: string): () => void {
  let timer = 0;
  let running = Promise.resolve();
  const soon = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => (running = running.then(() => restore(uid)).catch((error) => console.error('Quedaron fotos por bajar', error))), 2000);
  };
  // El índice llega con los datos de la cuenta: en un equipo nuevo, después de abrir.
  window.addEventListener(CLOUD_APPLIED_EVENT, soon);
  soon();
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener(CLOUD_APPLIED_EVENT, soon);
  };
}

/** Al borrar la cuenta, sus imágenes de la nube también se van. Las que no se dejen las quita la limpieza de cada noche. */
export async function removeCloudImages(uid: string): Promise<void> {
  const files = getSupabase()?.storage.from(BUCKET);
  if (!files) return;
  for (let round = 0; round < 6; round++) {
    const { data, error } = await files.list(uid, { limit: 1000 });
    if (data?.length === 0) return;
    const gone = error ? null : (await files.remove(data.map((object) => `${uid}/${object.name}`))).data;
    if (!gone?.length) await new Promise((resolve) => setTimeout(resolve, 500 * (round + 1)));
  }
  reportError({ scope: 'sync', name: 'FotosSinDueno', message: 'Quedaron fotos de una cuenta eliminada' });
}
