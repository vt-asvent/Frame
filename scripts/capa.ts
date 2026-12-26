import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

// Un solo código en dos capas (ver src/lib/platform.ts). La base es el `src/` de este repositorio; una app puede traer
// el suyo, y un archivo que esté en su capa sustituye al de la base del mismo nombre, se importe como se importe
// («@/lib/x» o «./x»). Las librerías salen siempre de aquí: con dos copias de una (la de cada carpeta `node_modules`), lo que
// pone una no lo ve la otra. En Android, Ajustes y Extensiones pedían la navegación a la que no la tenía, y se caían.

const FORMAS = ['', '.ts', '.tsx', '.css', '/index.ts', '/index.tsx'];
const esArchivo = (f: string) => existsSync(f) && statSync(f).isFile();

export function capas(raices: string[]): Plugin {
  const src = raices.map((r) => path.resolve(r));
  const base = src[src.length - 1]!;
  /** El archivo que manda para una ruta dentro de `src/`, buscando capa por capa. */
  const buscar = (rel: string): string | null => {
    for (const raiz of src) for (const forma of FORMAS) if (esArchivo(path.join(raiz, rel + forma))) return path.join(raiz, rel + forma);
    return null;
  };
  return {
    name: 'frame-capas',
    enforce: 'pre',
    async resolveId(pedido, desde, opciones) {
      const [ruta, sufijo] = pedido.split(/(?=\?)/) as [string, string?];
      const deOtraCapa = !desde || src.slice(0, -1).some((r) => path.resolve(desde.split('?')[0]!).startsWith(r + path.sep));
      if (deOtraCapa && /^[a-z@]/i.test(ruta) && !ruta.startsWith('@/') && !path.isAbsolute(ruta))
        return this.resolve(pedido, path.join(base, 'main.tsx'), { ...opciones, skipSelf: true });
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
