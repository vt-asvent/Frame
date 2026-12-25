import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

// Un solo código en dos capas (ver src/lib/platform.ts). La base es el `src/` de este repositorio; una app puede traer
// el suyo, y un archivo que esté en su capa sustituye al de la base del mismo nombre, se importe como se importe
// («@/lib/x» o «./x»). Las librerías salen siempre de aquí: una sola copia de cada una.

const FORMAS = ['', '.ts', '.tsx', '.css', '/index.ts', '/index.tsx'];
const esArchivo = (f: string) => existsSync(f) && statSync(f).isFile();

export function capas(raices: string[]): Plugin {
  const src = raices.map((r) => path.resolve(r));
  /** El archivo que manda para una ruta dentro de `src/`, buscando capa por capa. */
  const buscar = (rel: string): string | null => {
    for (const raiz of src) for (const forma of FORMAS) if (esArchivo(path.join(raiz, rel + forma))) return path.join(raiz, rel + forma);
    return null;
  };
  return {
    name: 'frame-capas',
    enforce: 'pre',
    resolveId(pedido, desde) {
      const [ruta, sufijo] = pedido.split(/(?=\?)/) as [string, string?];
      let rel: string | null = null;
      if (ruta.startsWith('@/')) rel = ruta.slice(2);
      else if (ruta.startsWith('/src/')) rel = ruta.slice(5); // la entrada, desde index.html
      else if (ruta.startsWith('.') && desde) {
        const origen = desde.split('?')[0]!;
        const raiz = src.find((r) => path.resolve(origen).startsWith(r + path.sep));
        if (raiz) rel = path.relative(raiz, path.resolve(path.dirname(origen), ruta));
      }
      if (rel === null || rel.startsWith('..')) return null;
      const archivo = buscar(rel);
      return archivo ? archivo.replace(/\\/g, '/') + (sufijo ?? '') : null;
    },
  };
}
