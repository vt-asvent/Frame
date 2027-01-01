import { dropFile, filesHere } from '@/data/files';
import { stored } from '@/data/stored';
import { CLOUD_APPLIED_EVENT, deletedIds } from '@/lib/sync-merge';

// ============================================================
// Grabaciones entre dispositivos (2.0.0). La ficha viaja con la cuenta
// (storage-snapshot.ts) y el audio con «Sincronizar datos» (sync-files.ts).
// Aquí, lo que faltaba para que borrar en un equipo borre en todos: cuando la
// ficha de una grabación tiene lápida (se borró aquí o llegó borrada de otro
// equipo) y ya no está en este, su audio interno también se va.
//
// La copia que la laptop deja en Documentos\Frame\Grabaciones es un archivo
// del usuario: solo la quita quien borra la grabación en esa laptop.
// ============================================================

export function startRecordingsSweep(uid: string): () => void {
  const sweep = () => {
    const alive = new Set(stored(uid, 'recordings').map((record) => record.id));
    const here = new Set(filesHere('grabacion', uid));
    for (const id of deletedIds(uid, 'recordings')) if (!alive.has(id) && here.has(id)) void dropFile('grabacion', id, uid).catch(() => undefined);
  };
  window.addEventListener(CLOUD_APPLIED_EVENT, sweep);
  sweep();
  return () => window.removeEventListener(CLOUD_APPLIED_EVENT, sweep);
}
