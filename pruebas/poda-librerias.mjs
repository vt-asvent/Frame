// La herramienta que quita de una librería lo que Frame no usa (scripts/poda-librerias.ts): solo lo que nadie nombra.
//   node pruebas/poda-librerias.mjs
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mirar, terminar } from './app.mjs';
import { raiz } from './modulo.mjs';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(path.join(os.tmpdir(), 'frame-poda-'));
await build({ entryPoints: [path.join(raiz, 'scripts/poda-librerias.ts')], outfile: path.join(dir, 'poda.mjs'), bundle: true, format: 'esm', platform: 'node', external: ['typescript', 'vite'], logLevel: 'error', banner: { js: `import { createRequire as c } from 'node:module'; const require = c(${JSON.stringify(pathToFileURL(path.join(raiz, 'package.json')).href)});` }, plugins: [{ name: 'ts', setup: (b) => b.onResolve({ filter: /^typescript$/ }, () => ({ path: pathToFileURL(path.join(raiz, 'node_modules/typescript/lib/typescript.js')).href, external: true })) }] });
const { podar, settle } = await import(pathToFileURL(path.join(dir, 'poda.mjs')));

const PANTALLA = `
const VERSION = 3;
function ayuda() { return 1; }
function nadieMeLlama() { return ayuda2(); }
function ayuda2() { return 2; }
class Documento {
  #paginas = [];
  #edicion = 0;
  constructor(puerto) { this.puerto = puerto; this.poner(); }
  poner() { this.#paginas.push(ayuda()); }
  abrir() { return this.puerto.pedir("Abrir"); }
  editar() { this.#edicion++; return this.puerto.pedir("Editar"); }
  porTexto() { return 5; }
  toString() { return 'documento'; }
  get titulo() { return VERSION; }
}
class Editor extends Documento { pintar() {} }
globalThis.libreria = { Documento, Editor };
export { Documento, Editor, ayuda };
`;
const OBRERO = `
class Obrero {
  static { this.escuchar(self); }
  static escuchar(handler) {
    handler.on("Abrir", () => leer());
    handler.on("Editar", () => escribir());
  }
}
function leer() { return 'leído'; }
function escribir() { return new Formulario(); }
class Formulario { rellenar() {} }
export { Obrero };
`;
const [uno, dos] = podar([{ name: 'a.mjs', text: PANTALLA, exports: ['Documento'] }, { name: 'b.mjs', text: OBRERO, exports: ['Obrero'] }], ['Documento', 'abrir', 'porTexto']);

mirar('se queda lo que Frame nombra, y lo que eso necesita', ['class Documento', 'abrir()', 'poner()', '#paginas', 'function ayuda()'].every((x) => uno.code.includes(x)));
mirar('se queda lo que solo se nombra como texto', uno.code.includes('porTexto()'));
mirar('se queda lo que el lenguaje llama solo', uno.code.includes("toString()"));
mirar('se va lo que nadie nombra, y lo que solo eso usaba', ['nadieMeLlama', 'ayuda2', 'editar()', '#edicion', 'class Editor', 'titulo', 'VERSION'].every((x) => !uno.code.includes(x)), uno.cut);
mirar('no publica nada para otros programas, y exporta lo justo', !uno.code.includes('globalThis') && uno.code.includes('export { Documento };'));
mirar('en el otro lado, la respuesta a un mensaje que nadie manda también se va', dos.code.includes('"Abrir"') && dos.code.includes('function leer()') && !dos.code.includes('"Editar"') && !dos.code.includes('escribir') && !dos.code.includes('Formulario'), dos.cut);
mirar('ninguna línea cambia de sitio', uno.code.split('\n').length === PANTALLA.split('\n').length && uno.code.split('\n').findIndex((l) => l.includes('abrir()')) === PANTALLA.split('\n').findIndex((l) => l.includes('abrir()')));

const pieza = path.join(dir, 'pieza.mjs');
writeFileSync(pieza, 'const nodo = mira();\nif (nodo) a();\n');
mirar('una condición contestada se cambia en su sitio', settle({ file: pieza, exports: [], settled: [['mira()', 'false', 1]] }).startsWith('const nodo = false;'));
let queja = '';
try { settle({ file: pieza, exports: [], settled: [['miraOtra()', 'false', 1]] }); } catch (e) { queja = String(e.message); }
mirar('si la librería cambió, no se adivina: se detiene y lo dice', /0 veces, y se esperaba 1/.test(queja), queja);
rmSync(dir, { recursive: true, force: true });
terminar();
