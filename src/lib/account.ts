import { wipeOldFiles } from '@/data/move-files';
import { oldSongs, oldStoresExist } from '@/data/old-files';
import { disconnectGoogle } from '@/lib/google/auth';
import { guestsOf, profilesOnDevice } from '@/lib/profile-scope';
import { forgetWireOf } from '@/lib/extensions/wire/relay';
import { forgetAllExtensions } from '@/lib/extensions/store';
import { silenceReminders } from '@/lib/reminder-voice';
import { nativeStore } from '@/lib/safe-storage';

/** Rescate para `onblocked`: una conexión viva en otra ventana dejaría la
 *  promesa sin resolver y el diálogo colgado con el indicador de carga. */
const DELETE_TIMEOUT_MS = 3000;

function deleteIndexedDb(name: string): Promise<void> {
  return new Promise<void>((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const rescue = window.setTimeout(finish, DELETE_TIMEOUT_MS);
    const done = () => {
      window.clearTimeout(rescue);
      finish();
    };

    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = done;
      request.onerror = done;
      // `onblocked` no resuelve: lo hará el temporizador de rescate.
    } catch {
      done();
    }
  });
}

/** Todas las bases que Frame tenga en el equipo, también las que se estrenen mañana: una lista escrita a mano siempre
 *  olvida alguna (pasó con los adjuntos y con el índice de la Biblioteca). */
async function wipeStores(): Promise<void> {
  const all = await indexedDB.databases().catch(() => []);
  await Promise.all(all.map(({ name }) => name && deleteIndexedDb(name)));
}

/**
 * Borra TODO el rastro local del usuario en este dispositivo: tokens de
 * Google, localStorage completo (incluida la sesión `aether-auth`
 * de Supabase), sessionStorage y las dos bases IndexedDB (música/imágenes y
 * Asignaturas).
 *
 * `localStorage.clear()` es deliberadamente total: es la única forma fiable
 * de cubrir las decenas de claves globales y con sufijo `_<uid>` del proyecto.
 * Por eso NO debe usarse al cerrar sesión, solo al eliminar la cuenta.
 *
 * Llamar siempre después de `signOut()` y del borrado remoto.
 */
/** ¿Hay en este equipo algo de otra persona? Su música cuenta aunque no tenga nada más. Ante la duda, sí:
 *  la vía completa arrasa con todo y lo de los demás no tiene copia. */
async function othersOnDevice(mine: Set<string>): Promise<boolean> {
  for (const uid of profilesOnDevice()) if (!mine.has(uid)) return true;
  if (!(await oldStoresExist())) return false;
  const songs = await oldSongs().catch(() => null);
  return !songs || songs.some((song) => !!song.owner && !mine.has(song.owner));
}

/**
 * Borra del equipo lo que Frame guardó del usuario `uid`.
 *
 * Si es el ÚNICO perfil del equipo se arrasa con todo (almacenamiento y bases
 * de datos). Si hay otro, solo se borran las claves de este usuario: antes un
 * `localStorage.clear()` y el borrado de las bases enteras destruían también
 * las asignaturas, la música y los adjuntos del otro perfil, sin avisar.
 */
export async function wipeLocalAccountData(uid?: string): Promise<void> {
  // Los invitados que esta cuenta absorbió son ella misma.
  const mine = new Set(uid ? [uid, ...guestsOf(uid)] : []);
  // Los avisos que Android tuviera encargados de esta persona.
  await silenceReminders().catch(() => undefined);
  // La llave de Drive de Wire, si la conectó esta persona: se retira el permiso y se borra.
  if (uid) await forgetWireOf(mine).catch(() => undefined);
  if (uid && (await othersOnDevice(mine))) {
    try {
      disconnectGoogle();
    } catch {
      /* revocar tokens es un extra */
    }
    // Lo suyo que quede en las bases de antes de la 2.0.5. Antes que sus claves: de ellas salen los ids.
    await wipeOldFiles(mine).catch((error) => console.error('Quedó algo en las bases de antes', error));
    try {
      const doomed: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i) ?? '';
        // `<clave>_<id>`, `<clave>_<id>_<algo>` y, en las extensiones, `…:<id>`.
        if ([...mine].some((id) => key.endsWith(`_${id}`) || key.includes(`_${id}_`) || key.endsWith(`:${id}`))) doomed.push(key);
      }
      // El perfil abierto era el suyo.
      doomed.push('userProfile', 'userProfile__corrupt', 'aether-auth');
      doomed.forEach((key) => localStorage.removeItem(key));
      // Y su carpeta: sus archivos y las copias de estos días.
      for (const id of mine) nativeStore()?.olvidar(id);
      window.sessionStorage.clear();
    } catch {
      /* no bloquear el flujo */
    }
    return;
  }

  try {
    disconnectGoogle();
  } catch {
    /* revocar tokens es un extra: nunca debe frenar el borrado */
  }

  // Las extensiones de este equipo, con sus carpetas y llaves (1.7.3).
  await forgetAllExtensions().catch(() => undefined);

  await wipeStores();

  try {
    window.localStorage.clear();
  } catch {
    /* no bloquear el flujo */
  }
  try {
    window.sessionStorage.clear();
  } catch {
    /* no bloquear el flujo */
  }
}
