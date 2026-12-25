// Lo que la interfaz le pide al programa tiene que existir. Una orden que nadie registra falla en silencio (el fallo se
// atrapa y va a la consola): así Android grabó en silencio con Frame detrás, con el código que lo evitaba ya escrito.
//
//   node scripts/comprobar-ordenes.mjs [carpeta de Frame Movil]
//
// Mira cada `invoke('orden', …)` y las listas `generate_handler!`. Avisa también de las que ya no pide nadie.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const movil = process.argv[2] && path.resolve(process.argv[2]);
const archivos = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(ts|tsx)$/.test(e.name)).map((e) => path.join(e.parentPath, e.name));

const registradas = (app) => {
  const rust = readFileSync(path.join(app, 'src-tauri/src/lib.rs'), 'utf8');
  const lista = /generate_handler!\[([\s\S]*?)\]/.exec(rust)[1].replace(/\/\/.*$/gm, '').replace(/#\[[^\]]*\]/g, '');
  return new Set(lista.split(',').map((o) => o.trim().split('::').pop()).filter(Boolean));
};
/** orden → dónde se pide. Las que se eligen al momento (`invoke(a ? 'una' : 'otra')`) cuentan todas. */
const pedidas = (dir) => {
  const donde = new Map();
  for (const archivo of archivos(dir)) {
    const texto = readFileSync(archivo, 'utf8');
    for (const { 0: trozo, index } of texto.matchAll(/\binvoke(?:<[^()]*?>)?\(\s*[^,)]*/g))
      for (const [, orden] of trozo.matchAll(/['"]([a-z][a-z0-9_]+)['"]/g))
        if (!donde.has(orden)) donde.set(orden, `${path.relative(raiz, archivo)}:${texto.slice(0, index).split('\n').length}`);
  }
  return donde;
};

const windows = registradas(raiz);
const android = movil ? registradas(movil) : new Set();
const base = pedidas(path.join(raiz, 'src'));
const capa = movil ? pedidas(path.join(movil, 'src')) : new Map();
let mal = 0;
for (const [orden, sitio] of base) if (!windows.has(orden) && !android.has(orden)) { mal++; console.log(`✗ nadie atiende «${orden}» — ${sitio}`); }
for (const [orden, sitio] of capa) if (!android.has(orden)) { mal++; console.log(`✗ Android no atiende «${orden}» — ${sitio}`); }
if (movil) {
  const usadas = new Set([...base.keys(), ...capa.keys()]);
  for (const [app, lista] of [['Windows', windows], ['Android', android]]) for (const orden of lista) if (!usadas.has(orden)) { mal++; console.log(`✗ ${app}: ya nadie pide «${orden}»`); }
}
console.log(mal ? `\n${mal} por arreglar` : `${base.size + capa.size} órdenes, todas con quien las atienda`);
process.exit(mal ? 1 : 0);
