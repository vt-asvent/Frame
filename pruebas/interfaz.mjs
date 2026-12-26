// El paquete de la interfaz (interfaz/interfaz.bin): lleva lo mismo que `dist`, byte a byte, y nada más. Lo que lee el programa.
//   node pruebas/interfaz.mjs [carpeta de la app]      después de compilar la interfaz (npx vite build)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { mirar, terminar } from './app.mjs';
import { raiz } from './modulo.mjs';

const app = path.resolve(process.argv[2] ?? raiz);
const dist = path.join(app, 'dist');
const bin = readFileSync(path.join(app, 'interfaz/interfaz.bin'));
const html = readFileSync(path.join(dist, 'index.html'), 'utf8');

const largo = bin.readUInt32LE(0);
const lineas = bin.toString('utf8', 4, 4 + largo).split('\n');
let en = 4 + largo;
const bloques = lineas.filter((l) => l.startsWith('* ')).map((l) => {
  const [, comprimido, entero] = l.split(' ').map(Number);
  const datos = brotliDecompressSync(bin.subarray(en, (en += comprimido)));
  return { datos, entero };
});
const dentro = new Map(lineas.filter((l) => !l.startsWith('* ')).map((l) => {
  const [, bloque, desde, bytes, nombre] = /^(\S+) (\d+) (\d+) (.+)$/.exec(l);
  const datos = bloque === '-' ? bin.subarray(en) : bloques[Number(bloque)].datos;
  return [nombre, datos.subarray(Number(desde), Number(desde) + Number(bytes))];
}));
const fuera = readdirSync(dist, { recursive: true, encoding: 'utf8' }).map((f) => f.replace(/\\/g, '/')).filter((f) => f !== 'index.html' && statSync(path.join(dist, f)).isFile());

mirar('cada bloque mide lo que dice', bloques.length > 0 && bloques.every(({ datos, entero }) => datos.length === entero));
mirar('están todos los archivos de dist, y ninguno más', fuera.length === dentro.size && fuera.every((f) => dentro.has(f)), `${dentro.size} de ${fuera.length}`);
const otros = fuera.filter((f) => !dentro.get(f)?.equals(readFileSync(path.join(dist, f))));
mirar('byte a byte', otros.length === 0, otros.slice(0, 5));
mirar('nada sobra al final', en + lineas.filter((l) => l.startsWith('- ')).reduce((s, l) => s + Number(l.split(' ')[2]), 0) === bin.length);
mirar('index.html va aparte, igual', readFileSync(path.join(app, 'interfaz/web/index.html'), 'utf8') === html && !dentro.has('index.html'));
// Lo primero que pide la página está junto: abrir Frame no obliga a leer nada más.
const primeros = [...html.matchAll(/(?:src|href)="\/?(assets\/[^"]+)"/g)].map((m) => m[1]);
const suBloque = (f) => lineas.find((l) => l.endsWith(` ${f}`))?.split(' ')[0];
mirar('lo que se carga al abrir va en el mismo bloque', primeros.length > 0 && new Set(primeros.map(suBloque)).size === 1 && suBloque(primeros[0]) === suBloque(fuera.find((f) => /\/App-.*\.js$/.test(f))), primeros);
terminar();
