import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

const CLAVES = '\0claves-de-los-idiomas';
const leer = (archivo: string): Record<string, string> => {
  const t = readFileSync(archivo, 'utf8');
  return Function(`return ${t.slice(t.indexOf('= {') + 2, t.lastIndexOf('};') + 1)}`)() as Record<string, string>;
};

/**
 * Los siete diccionarios llevan las mismas claves, que son el texto en español. Al compilar salen una sola vez, en un trozo que
 * comparten, y cada idioma trae solo sus textos.
 */
export function idiomas(carpeta: string): Plugin {
  let claves: string[] = [];
  return {
    name: 'frame-idiomas',
    apply: 'build',
    enforce: 'pre',
    buildStart: () => void (claves = Object.keys(leer(`${carpeta}/i18n-en.ts`))),
    resolveId: (id) => (id === CLAVES ? id : null),
    load(id) {
      if (id === CLAVES) return `export default ${JSON.stringify(claves)}`;
      if (!/[\\/]i18n-\w\w\.ts$/.test(id)) return null;
      const textos = leer(id);
      if (Object.keys(textos).length !== claves.length || claves.some((c) => !(c in textos))) this.error(`${id} no tiene las mismas claves que los demás (scripts/comprobar-idioma.mjs)`);
      return `import claves from ${JSON.stringify(CLAVES)};\nconst textos = ${JSON.stringify(claves.map((c) => textos[c]))};\nexport default Object.fromEntries(claves.map((c, i) => [c, textos[i]]));`;
    },
  };
}
