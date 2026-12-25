// Que las dos apps sigan siendo un solo código (ver src/lib/platform.ts).
//
//   node scripts/comprobar-capa.mjs "<carpeta de la app con capa>"
//
// Un archivo de la capa sustituye al de la base del mismo nombre. Si los dos se parecen mucho, es la misma pantalla
// copiada para cambiarle unas líneas: un arreglo en una no llegará a la otra. Se une (IS_ANDROID, `android:`) o se parte en
// un puerto. Lo que aún está por unir se anota en `capa.json` de esa app con las líneas que comparte hoy: puede bajar,
// nunca subir. Sale con código 1 si algo empeora o si sobra una anotación.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const app = path.resolve(process.argv[2] ?? '');
const capa = path.join(app, 'src');
const anotados = JSON.parse(fs.readFileSync(path.join(app, 'capa.json'), 'utf8'));
/** Un archivo comparte «mucho» si más de la mitad de sus líneas con contenido están también en el otro. */
const PARECIDO = 0.5;

const archivos = (dir, dentro = '') =>
  fs.readdirSync(path.join(dir, dentro), { withFileTypes: true }).flatMap((e) => {
    const r = dentro ? `${dentro}/${e.name}` : e.name;
    return e.isDirectory() ? archivos(dir, r) : [r];
  });
const lineas = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 3 && !/^(\/\/|\*|\/\*|import )/.test(l));

let mal = 0;
const vistos = new Set();
for (const f of archivos(capa)) {
  if (!/\.(tsx?|css)$/.test(f) || !fs.existsSync(path.join(base, f))) continue;
  const suyas = lineas(path.join(capa, f));
  const deBase = new Map();
  for (const l of lineas(path.join(base, f))) deBase.set(l, (deBase.get(l) ?? 0) + 1);
  let comunes = 0;
  for (const l of suyas) if (deBase.get(l)) { comunes++; deBase.set(l, deBase.get(l) - 1); }
  if (comunes < 25 || comunes / suyas.length < PARECIDO) continue;
  vistos.add(f);
  const tope = anotados[f];
  if (tope === undefined || comunes > tope) {
    mal++;
    console.log(`${f}: ${comunes} de ${suyas.length} líneas son las de la base${tope === undefined ? ' y no está anotado' : ` (antes, ${tope})`}`);
  } else if (process.argv.includes('--bajar') && comunes < tope) anotados[f] = comunes;
}
for (const f of Object.keys(anotados)) {
  if (vistos.has(f)) continue;
  if (process.argv.includes('--bajar')) delete anotados[f];
  else { mal++; console.log(`${f}: ya no hace falta anotarlo en capa.json`); }
}
if (process.argv.includes('--bajar')) fs.writeFileSync(path.join(app, 'capa.json'), `${JSON.stringify(anotados, null, 2)}\n`);
console.log(mal ? `${mal} por revisar` : `Un solo código: ${vistos.size} archivos aún por unir, ninguno más que antes.`);
process.exit(mal ? 1 : 0);
