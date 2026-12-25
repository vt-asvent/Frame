import { extDatabase } from './store';

// Lo que pesa de una extensión (un índice, una imagen) va en su propia base y no en el almacén de ajustes: ahí viven
// las tareas y las notas de la persona, y solo caben 5 MB. Al desinstalarla se borra con todo lo suyo.

const STORE = 'files';

async function withFiles<T>(id: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(extDatabase(id), 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Lo guardado con ese nombre, o null (también si la base no se deja leer). */
export const readExtFile = <T>(id: string, name: string): Promise<T | null> =>
  withFiles<T | undefined>(id, 'readonly', (store) => store.get(name)).then(
    (value) => value ?? null,
    () => null
  );

/** Guarda algo con ese nombre; `null` lo borra. Falla si no se pudo. */
export const writeExtFile = (id: string, name: string, value: unknown): Promise<unknown> =>
  withFiles(id, 'readwrite', (store): IDBRequest => (value === null ? store.delete(name) : store.put(value, name)));
