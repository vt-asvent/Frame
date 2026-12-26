import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

// Archivos de apoyo de pdf.js (Biblioteca, 1.9.7): los decodificadores de imágenes
// JBIG2 y JPEG 2000 y el de color ICC, en WebAssembly, y las letras que pdf.js llega a
// pedir. Se sirven desde node_modules en desarrollo y se copian a dist/pdfjs/ al
// compilar: el repositorio no guarda binarios.
//
// De las 14 letras estándar solo pide dos, la de símbolos y la de adornos: las demás las
// busca en el sistema (`fetchStandardFontData` y `getFontSubstitution`, en su worker), y
// solo si el sistema no tiene ni Arial ni Helvetica usa las Liberation Sans. Windows
// siempre trae Arial; Android, no.
const ROOT = path.resolve(__dirname, '..', 'node_modules', 'pdfjs-dist');
const files = (android: boolean) =>
  [
    ...['jbig2.wasm', 'openjpeg.wasm', 'qcms_bg.wasm'].map((name) => ['wasm', 'wasm', name]),
    ...['FoxitSymbol.pfb', 'FoxitDingbats.pfb'].map((name) => ['standard_fonts', 'fonts', name]),
    ...(android ? ['Regular', 'Bold', 'Italic', 'BoldItalic'] : []).map((style) => ['standard_fonts', 'fonts', `LiberationSans-${style}.ttf`]),
  ].map(([from, to, name]) => ({ url: `pdfjs/${to}/${name}`, file: path.join(ROOT, from!, name!) }));

const TYPES: Record<string, string> = { '.wasm': 'application/wasm', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf' };

export function pdfjsAssets(android: boolean): Plugin {
  return {
    name: 'frame-pdfjs-assets',
    configureServer(server) {
      const byUrl = new Map(files(android).map((f) => [`/${f.url}`, f.file]));
      server.middlewares.use((req, res, next) => {
        const file = byUrl.get((req.url ?? '').split('?')[0]!);
        if (!file) return next();
        res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const f of files(android)) this.emitFile({ type: 'asset', fileName: f.url, source: fs.readFileSync(f.file) });
    },
  };
}
