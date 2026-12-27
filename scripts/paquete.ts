import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import type { Plugin } from 'vite';

// ============================================================
// La interfaz, en un solo archivo para el programa: interfaz/interfaz.bin.
//
// Tauri guarda cada archivo comprimido por su cuenta. Juntos comprimen bastante mejor,
// porque los trozos de una misma app se parecen. Van en bloques por el momento en que se
// piden, así abrir Frame no obliga a leer lo que no hace falta; las imágenes y las letras,
// que ya vienen comprimidas, van tal cual. Lo lee comun/src/interfaz.rs.
//
//   4 bytes: cuánto mide el índice · el índice · los bloques · lo que va tal cual
//   Índice, una línea por cosa:  «* <bytes comprimido> <bytes entero>» por bloque, en su orden,
//   y «<bloque o -> <desde> <bytes> <nombre>» por archivo.
//
// index.html no entra: Tauri lo prepara (política de seguridad) y lo guarda él, solo.
// ============================================================

const AS_IS = /\.(avif|webp|woff2|webm|ogg)$/;

export function paquete(): Plugin {
  let root = '';
  /** Lo que se carga siempre al abrir: el primer trozo, el de la app, y lo que los dos importan. */
  let first = new Set<string>();
  return {
    name: 'frame-paquete',
    apply: 'build',
    configResolved: (config) => void (root = config.root),
    generateBundle(_, bundle) {
      first = new Set();
      const visit = (name: string): void => {
        const chunk = bundle[name];
        if (first.has(name) || !chunk) return;
        first.add(name);
        if (chunk.type === 'chunk') [...chunk.imports, ...(chunk.viteMetadata?.importedCss ?? [])].forEach(visit);
      };
      for (const chunk of Object.values(bundle)) if (chunk.type === 'chunk' && (chunk.isEntry || chunk.name === 'App')) visit(chunk.fileName);
    },
    /** Todo eso se pide de una vez con la página. Si no, cada trozo espera al que lo nombra, y son tres viajes de ida y vuelta. Las
     *  ventanas pequeñas (la flotante de Estudio y el vistazo al horario) no lo necesitan. */
    transformIndexHtml: {
      order: 'post',
      handler: () => {
        const files = [...first].filter((name) => name.endsWith('.js')).map((name) => `/${name}`);
        return [{
          tag: 'script',
          children: `if((window.__TAURI_INTERNALS__?.metadata?.currentWebview?.label??'main')==='main')for(const href of ${JSON.stringify(files)})document.head.append(Object.assign(document.createElement('link'),{rel:'modulepreload',href}))`,
          injectTo: 'head-prepend',
        }];
      },
    },
    closeBundle() {
      if (first.size === 0) return; // la compilación falló antes
      const dist = path.join(root, 'dist');
      const blockOf = (name: string): string =>
        AS_IS.test(name) ? '-' : first.has(name) ? 'inicio' : /pdf/.test(name) ? 'pdf' : /\/i18n-/.test(name) ? 'idiomas' : /\/(info|terms|support)(-en)?-/.test(name) ? 'legales' : 'resto';
      const names = readdirSync(dist, { recursive: true, encoding: 'utf8' })
        .map((name) => name.replace(/\\/g, '/'))
        .filter((name) => name !== 'index.html' && statSync(path.join(dist, name)).isFile())
        // Los parecidos, seguidos.
        .sort((a, b) => path.extname(a).localeCompare(path.extname(b)) || a.localeCompare(b));
      const blocks = ['inicio', ...new Set(names.map(blockOf).filter((block) => block !== '-' && block !== 'inicio').sort())];
      const lines: string[] = [];
      const parts: Buffer[] = [];
      const pack = (block: string, index: string): Buffer => {
        let from = 0;
        const files = names.filter((name) => blockOf(name) === block).map((name) => {
          const data = readFileSync(path.join(dist, name));
          lines.push(`${index} ${from} ${data.length} ${name}`);
          from += data.length;
          return data;
        });
        return Buffer.concat(files);
      };
      const heads = blocks.map((block, i) => {
        const whole = pack(block, String(i));
        const small = brotliCompressSync(whole, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_SIZE_HINT]: whole.length } });
        parts.push(small);
        return `* ${small.length} ${whole.length}`;
      });
      parts.push(pack('-', '-'));
      const index = Buffer.from([...heads, ...lines].join('\n'));
      const size = Buffer.alloc(4);
      size.writeUInt32LE(index.length);
      const out = path.join(root, 'interfaz');
      rmSync(out, { recursive: true, force: true });
      mkdirSync(path.join(out, 'web'), { recursive: true });
      writeFileSync(path.join(out, 'interfaz.bin'), Buffer.concat([size, index, ...parts]));
      writeFileSync(path.join(out, 'web/index.html'), readFileSync(path.join(dist, 'index.html')));
    },
  };
}
