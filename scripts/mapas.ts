import { mkdirSync, readdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * Los mapas de fuente se generan sin que el código los cite, y al acabar de compilar salen de `dist/`: dentro de la app
 * pesarían varios megas que no le sirven a nadie. Quedan en `sourcemaps/<versión>/`, para leer la pila de un error
 * reportado:   node scripts/resolver-pila.mjs 1.5.7 "at Xy (index-AbC123.js:12:3456)"
 */
export function mapasAparte(version: string): Plugin {
  let raiz = '';
  return {
    name: 'frame:mapas-aparte',
    apply: 'build',
    configResolved: (config) => void (raiz = config.root),
    writeBundle({ dir }) {
      if (!dir) return;
      const destino = path.join(raiz, 'sourcemaps', version);
      mkdirSync(destino, { recursive: true });
      for (const archivo of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.map'))) {
        renameSync(path.join(dir, archivo), path.join(destino, path.basename(archivo)));
      }
    },
  };
}
