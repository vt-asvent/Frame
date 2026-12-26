// Ninguna petición a internet espera para siempre: una red que acepta la conexión y calla (el portal de un colegio, un wifi saturado)
// dejaba el botón girando. Todas pasan por capped-fetch.ts, y con lo que tiene un motor web de 2021 (`AbortSignal.timeout` es de 2022).
//   node pruebas/peticiones.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mirar, terminar } from './app.mjs';
import { cargar, navegador } from './modulo.mjs';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Las que no van a internet (los archivos de Frame) o llevan su propia señal, que se mira en la misma línea. */
const PROPIAS = /capped-fetch\.ts$|data[\\/]files\.ts$|native-pictures\.ts$/;
const sueltas = [], modernas = [];
for (const dir of ['src', '../Frame Movil/src'].map((d) => path.join(raiz, d)).filter(existsSync))
  for (const f of readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)))
    for (const [i, linea] of readFileSync(path.join(dir, f), 'utf8').split('\n').entries()) {
      const codigo = linea.replace(/\/\/.*|^\s*\*.*/, '');
      if (/(?<![\w.])fetch\(/.test(codigo) && !PROPIAS.test(f) && !/signal/.test(readFileSync(path.join(dir, f), 'utf8').split('\n').slice(i, i + 6).join(' '))) sueltas.push(`${f}:${i + 1}`);
      if (/AbortSignal\.(timeout|any)\(/.test(codigo)) modernas.push(`${f}:${i + 1}`);
    }
mirar('ninguna petición sale sin plazo', !sueltas.length, sueltas.join(', '));
mirar('ni con lo que un motor de 2021 no tiene', !modernas.length, modernas.join(', '));

navegador();
const { cappedFetchWith } = await cargar(`export * from '@/lib/capped-fetch';`);
const sordo = http.createServer((q, r) => { if (q.url === '/medio') { r.writeHead(200, { 'content-type': 'application/json' }); r.write('{"a":'); } });
await new Promise((ok) => sordo.listen(0, '127.0.0.1', ok));
const pide = cappedFetchWith(() => ({ answerMs: 300, unsizedBodyMs: 300, bytesPerMs: 4 }));
for (const [que, ruta] of [['quien no contesta', ''], ['quien se calla a medias', 'medio']]) {
  const t = Date.now();
  const como = await Promise.race([pide(`http://127.0.0.1:${sordo.address().port}/${ruta}`).then((r) => r.text()).then(() => 'contestó', (e) => `falló: ${e.message}`), new Promise((r) => setTimeout(r, 4000, 'sigue esperando'))]);
  mirar(`a ${que} se le deja a su plazo`, como.startsWith('falló') && Date.now() - t < 2000, como);
}
sordo.closeAllConnections();
sordo.close();
terminar();
