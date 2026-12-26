// Que las dos apps sigan siendo un solo código (ver src/lib/platform.ts).
//
//   node scripts/comprobar-capa.mjs "<carpeta de la app con capa>"
//
// Un archivo de la capa sustituye al de la base del mismo nombre. Si los dos se parecen mucho, es la misma pantalla copiada para
// cambiarle unas líneas: un arreglo en una no llegaría a la otra. Se une (IS_ANDROID, `android:`) o se parte en un puerto.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const capa = path.join(path.resolve(process.argv[2] ?? ''), 'src');
const archivos = (dir, dentro = '') => fs.readdirSync(path.join(dir, dentro), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? archivos(dir, path.join(dentro, e.name)) : [path.join(dentro, e.name)]));
const lineas = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 3 && !/^(\/\/|\*|\/\*|import )/.test(l));

const copiados = archivos(capa).filter((f) => {
  if (!/\.(tsx?|css)$/.test(f) || !fs.existsSync(path.join(base, f))) return false;
  const suyas = lineas(path.join(capa, f));
  const deBase = lineas(path.join(base, f)).reduce((n, l) => n.set(l, (n.get(l) ?? 0) + 1), new Map());
  const comunes = suyas.filter((l) => deBase.get(l) > 0 && deBase.set(l, deBase.get(l) - 1)).length;
  if (comunes < 25 || comunes < suyas.length / 2) return false;
  console.log(`${f}: ${comunes} de sus ${suyas.length} líneas son las de la base`);
  return true;
});
console.log(copiados.length ? `${copiados.length} por unir` : 'Un solo código: ningún archivo está dos veces.');
process.exit(copiados.length ? 1 : 0);
