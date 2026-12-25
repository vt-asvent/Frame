// ============================================================
// Entorno de UN dispositivo simulado (scripts/probar-sincronizacion.mjs).
//
// Cada dispositivo corre en su propio contexto de Node (node:vm), así que
// este archivo se evalúa una vez por dispositivo: su almacenamiento local, su
// `window`, su `document` y su clase Storage (live-sync parchea el prototipo)
// son solo suyos. La nube y el canal en vivo son compartidos: los inyecta el
// probador como `__supabase`.
// ============================================================

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

const g = globalThis as unknown as Record<string, unknown>;
const windowEvents = new EventTarget();
const documentEvents = new EventTarget();

g.Storage = MemoryStorage;
g.localStorage = new MemoryStorage();
g.sessionStorage = new MemoryStorage();
g.addEventListener = windowEvents.addEventListener.bind(windowEvents);
g.removeEventListener = windowEvents.removeEventListener.bind(windowEvents);
g.dispatchEvent = windowEvents.dispatchEvent.bind(windowEvents);
g.window = globalThis;
g.navigator = { onLine: true, language: 'es-PE', userAgent: 'frame-prueba' };
g.document = {
  visibilityState: 'visible',
  documentElement: { dataset: {}, classList: { contains: () => false } },
  addEventListener: documentEvents.addEventListener.bind(documentEvents),
  removeEventListener: documentEvents.removeEventListener.bind(documentEvents),
  dispatchEvent: documentEvents.dispatchEvent.bind(documentEvents),
  createElement: (tag: string) => (tag === 'canvas' ? new FakeCanvas() : {}),
};

// ------------------------------------------------------------
// Imágenes (1.6.9): un IndexedDB en memoria con lo que usa data/old-files.ts, y una
// galería y un lienzo de mentira. El lienzo «dibuja» el recorte en el texto
// de la imagen: así se comprueba que el otro dispositivo rehízo el mismo
// encuadre, no solo que guardó algo.
// ------------------------------------------------------------
class FakeRequest<T = unknown> {
  result: T | undefined;
  error: unknown = null;
  onsuccess: ((event: { target: FakeRequest<T> }) => void) | null = null;
  onerror: ((event: { target: FakeRequest<T> }) => void) | null = null;
  onupgradeneeded: ((event: { target: FakeRequest<T> }) => void) | null = null;
  succeed(value: T) {
    setTimeout(() => {
      this.result = value;
      this.onsuccess?.({ target: this });
    }, 0);
    return this;
  }
}

type Rows = Map<string, unknown>;
const databases = new Map<string, { stores: Map<string, Rows>; keyPaths: Map<string, string> }>();

function fakeDatabase(name: string) {
  const base = databases.get(name)!;
  const store = (storeName: string) => {
    const rows = base.stores.get(storeName)!;
    const keyPath = base.keyPaths.get(storeName)!;
    return {
      put: (value: Record<string, unknown>) => {
        rows.set(String(value[keyPath]), structuredClone(value));
        return new FakeRequest().succeed(value[keyPath]);
      },
      get: (key: string) => new FakeRequest().succeed(rows.has(key) ? structuredClone(rows.get(key)) : undefined),
      delete: (key: string) => {
        rows.delete(key);
        return new FakeRequest().succeed(undefined);
      },
      getAllKeys: () => new FakeRequest().succeed([...rows.keys()]),
      getAll: () => new FakeRequest().succeed([...rows.values()].map((row) => structuredClone(row))),
      clear: () => {
        rows.clear();
        return new FakeRequest().succeed(undefined);
      },
    };
  };
  return {
    objectStoreNames: { contains: (storeName: string) => base.stores.has(storeName) },
    createObjectStore: (storeName: string, options: { keyPath: string }) => {
      base.stores.set(storeName, new Map());
      base.keyPaths.set(storeName, options.keyPath);
    },
    deleteObjectStore: (storeName: string) => base.stores.delete(storeName),
    // Como el motor real: avisa de que terminó cuando ya no le quedan peticiones. Quien guarda espera a esto.
    transaction: () => {
      const tx = { objectStore: store, error: null, oncomplete: null as (() => void) | null, onabort: null as (() => void) | null, onerror: null as (() => void) | null };
      setTimeout(() => setTimeout(() => tx.oncomplete?.(), 0), 0);
      return tx;
    },
    close: () => undefined,
  };
}

/** Los bytes de un archivo, como los da el motor web. */
g.FileReader = class {
  result = '';
  error: unknown = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then(
      (bytes) => {
        this.result = `data:${blob.type || 'application/octet-stream'};base64,${btoa(Array.from(new Uint8Array(bytes), (b) => String.fromCharCode(b)).join(''))}`;
        this.onload?.();
      },
      (error) => {
        this.error = error;
        this.onerror?.();
      }
    );
  }
};

g.indexedDB = {
  databases: async () => [...databases.keys()].map((name) => ({ name })),
  open(name: string) {
    const request = new FakeRequest<ReturnType<typeof fakeDatabase>>();
    setTimeout(() => {
      const fresh = !databases.has(name);
      if (fresh) databases.set(name, { stores: new Map(), keyPaths: new Map() });
      request.result = fakeDatabase(name);
      if (fresh) request.onupgradeneeded?.({ target: request });
      request.onsuccess?.({ target: request });
    }, 0);
    return request;
  },
};

/** Las imágenes de la galería de este dispositivo (ruta → tamaño). */
const gallery = new Map<string, [number, number]>([['/native_pictures/ciudades/central-park.webp', [1280, 660]]]);
(g as { __gallery?: typeof gallery }).__gallery = gallery;

class FakeImage {
  naturalWidth = 0;
  naturalHeight = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(value: string) {
    setTimeout(() => {
      const size = gallery.get(value);
      if (!size) return this.onerror?.();
      [this.naturalWidth, this.naturalHeight] = size;
      this.onload?.();
    }, 5);
  }
}
g.Image = FakeImage;

class FakeCanvas {
  width = 0;
  height = 0;
  private drawn: unknown[] = [];
  getContext() {
    return {
      imageSmoothingQuality: 'low',
      drawImage: (_image: unknown, ...box: number[]) => {
        this.drawn = box.map((n) => Math.round(n));
      },
    };
  }
  toDataURL(type = 'image/png') {
    return `data:${type};base64,${btoa(JSON.stringify({ box: this.drawn, size: [this.width, this.height] }))}`;
  }
}

// El programa pone su almacén antes de la primera línea de la app (pruebas/disco.mjs). Las versiones viejas no lo tenían.
(g.__alEntrar as (() => void) | undefined)?.();
