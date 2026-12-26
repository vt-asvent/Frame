// Todo lo que lleva a otra parte, llega: cada dirección escrita en el código es una pantalla que existe, abrir una asignatura o una
// playlist abre la suya (también desde una dirección con barra final, como las que guardaron versiones viejas), y un enlace de fuera
// se abre en el navegador, sin que la ventana de Frame salga nunca de Frame.
//   DIST=<dist>  SERVIR=<servir.exe>  node pruebas/enlaces.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirApp, espera, mirar, tarea, terminar } from './app.mjs';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pantallas = new Set(['/', ...[...readFileSync(path.join(raiz, 'src/App.tsx'), 'utf8').matchAll(/'(\/[\w/]+)': \(\) => import/g)].map((m) => m[1])]);
const perdidas = [];
let direcciones = 0;
for (const dir of ['src', '../Frame Movil/src', '../Frame Movil/src-tauri/gen/android/app/src/main/java'].map((d) => path.join(raiz, d)).filter(existsSync))
  for (const f of readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(tsx?|kt)$/.test(f)))
    for (const [, donde] of readFileSync(path.join(dir, f), 'utf8').matchAll(/(?:avigate\(|to=|href=\{?|href: |route: |ROUTE = |"route", )\s*[`'"](\/[^`'"?$]*)/g)) {
      direcciones++;
      if (!pantallas.has(donde)) perdidas.push(`${f}: ${donde}`);
    }
mirar(`las ${direcciones} direcciones del código son pantallas de Frame`, direcciones > 60 && !perdidas.length, perdidas.join(' · '));

const hoy = new Date();
hoy.setHours(18, 0, 0, 0);
const app = await abrirApp({
  courses: [{ id: 'c1', name: 'Historia', order: 0 }, { id: 'c2', name: 'Física', order: 1 }],
  tasks: [tarea('t1', 'Ensayo', { dueDate: hoy.toISOString() })],
  playlists: [{ id: 'p1', name: 'Para estudiar', songIds: [], createdAt: '2026-11-01T10:00:00.000Z' }],
  notes: [{ id: 'n1', courseId: 'c1', content: 'Aula virtual', url: 'http://aula.ejemplo.edu/curso?id=7', createdAt: '2026-11-01T10:00:00.000Z', order: 0, kind: 'url' }],
}, { antes: 'window.__fuera = []; window.open = (u) => (window.__fuera.push(String(u)), null);' });
const texto = () => app.ev(`(document.querySelector('main')?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 160)`);
const llega = async (que, ruta) => {
  await espera(1200);
  const [donde, dice] = [await app.ev('location.hash'), await texto()];
  mirar(que, ruta.test(donde), `${donde} · «${dice}»`);
};
const pulsa = (elige) => app.ev(`(() => { const e = ${elige}; e?.click(); return !!e; })()`);
try {
  await app.ve('/knowledge');
  await pulsa(`[...document.querySelectorAll('main *')].find((e) => !e.children.length && e.textContent.trim() === 'Historia')`);
  await llega('la tarjeta de una asignatura abre esa asignatura', /^#\/cursos\/?\?id=c1$/);

  if (!process.env.DIST?.includes('Movil')) {
    await app.ve('/');
    await pulsa(`[...document.querySelectorAll('a')].find((a) => a.textContent.includes('Para estudiar'))`);
    await llega('la playlist del panel lateral se abre', /^#\/playlists\/?\?id=p1$/);
  }

  await app.ve('/calendario');
  const sitio = await app.ev(`(() => { const r = [...document.querySelectorAll('main *')].find((e) => !e.children.length && e.textContent.trim() === 'Ensayo')?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (sitio) await app.clicEn(sitio.x, sitio.y);
  else await pulsa(`[...document.querySelectorAll('main button, main [role=button], main [role=gridcell]')].find((e) => e.textContent.trim().startsWith(String(${hoy.getDate()})))`);
  await espera(900);
  const boton = await pulsa(`[...document.querySelectorAll('button')].find((b) => /Ir a la asignatura/.test(b.title + (b.getAttribute('aria-label') ?? '')))`);
  if (boton) await llega('«Ir a la asignatura», desde un día del calendario', /^#\/cursos\/?\?id=c1/);
  else mirar('«Ir a la asignatura», desde un día del calendario', process.env.DIST?.includes('Movil'), `no está el botón · ${await texto()}`);

  await app.ve('/cursos/?id=c2');
  mirar('una dirección guardada con la barra de antes abre lo mismo', (await texto()).includes('Física'), await texto());

  await app.ve('/cursos?id=c1');
  await pulsa(`[...document.querySelectorAll('main button')].find((b) => b.textContent.includes('Recursos'))`);
  await espera(900);
  const antes = await app.ev('location.href');
  await pulsa(`document.querySelector('a[href^="http://aula"]')`);
  await espera(600);
  const [fuera, ahora] = [await app.ev('window.__fuera'), await app.ev('location.href')];
  mirar('un enlace de fuera se abre en el navegador, y Frame se queda donde estaba', fuera?.join() === 'http://aula.ejemplo.edu/curso?id=7' && ahora === antes, JSON.stringify({ fuera, ahora }));
} catch (e) {
  mirar('llegó al final', false, e.stack);
} finally {
  await app.fin();
}
terminar();
