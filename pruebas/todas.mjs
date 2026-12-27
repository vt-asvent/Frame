// Todas las pruebas que caben en este equipo, varias a la vez, y un resumen. Lo mismo que corre GitHub en cada push.
//   node pruebas/todas.mjs            todo
//   node pruebas/todas.mjs relevo ia  solo las que se llamen así (con «+»: que además digan esto)
//   FUTURO=400 node pruebas/todas.mjs con el reloj 400 días por delante: ninguna caduca (reloj.mjs)
// Con el repositorio privado al lado (../Frame Movil), también la capa de Android. Con FRAME_PG (un Postgres 17 con postgrest y
// safeupdate), las de la nube. Con la interfaz compilada (npx vite build) y el almacén (cargo build --release --example servir, en
// src-tauri/comun; o SERVIR=…), las que abren Frame entera en un navegador: «pantalla/…», de una en una.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const movil = path.resolve(raiz, '../Frame Movil');
const conMovil = existsSync(path.join(movil, 'src')) && existsSync(path.join(movil, 'node_modules'));
const TSC = path.join(raiz, 'node_modules/typescript/bin/tsc');
const DE_PANTALLA = ['acceso', 'galeria', 'tildes', 'enlaces', 'raras', 'reposo', 'datos', 'mudanza', 'grabacion', 'musica', 'carga', 'almacen/pagina'];
const APARTE = new Set(['actualizar-de-verdad', 'app', 'interfaz', ...DE_PANTALLA, 'navegador', 'modulo', 'disco', 'reloj', 'semilla-203', 'todas', 'avisos-android', 'programa']);
const deCarpeta = (dir) => readdirSync(path.join(raiz, dir)).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4));

const tareas = [['tipos', TSC, '--noEmit'], ['tipos del panel', TSC, '--noEmit', '-p', 'metricas']];
for (const n of deCarpeta('pruebas')) if (!APARTE.has(n)) tareas.push([n, `pruebas/${n}.mjs`]);
for (const n of deCarpeta('pruebas/modulos')) if (n !== 'entorno') tareas.push([`modulos/${n}`, `pruebas/modulos/${n}.mjs`]);
for (const n of ['listas', 'relevo', 'wire', 'sesion', 'panel']) tareas.push([n, `scripts/probar-${n}.mjs`]);
tareas.push(['relevo, controles', 'scripts/probar-relevo.mjs', '--controles']);
for (const g of ['uno', 'dos', 'tres', 'playlists', 'relojes', 'cruces', 'fallos', 'origen', 'convivencia', 'anterior', 'futuro', 'imagenes', 'corazon', 'recuperacion', 'dispositivos', 'grabaciones', 'azar', 'cupos'])
  tareas.push([`sincronización, ${g}`, 'scripts/probar-sincronizacion.mjs', `--solo=${g}`]);
if (conMovil) {
  tareas.push(['tipos de Android', TSC, '--noEmit', '-p', path.join(movil, 'tsconfig.json')], ['avisos-android', 'pruebas/avisos-android.mjs', movil]);
  for (const n of ['idioma', 'capa', 'ordenes']) tareas.push([`comprobar ${n}`, `scripts/comprobar-${n}.mjs`, movil]);
  for (const n of deCarpeta('pruebas/modulos')) if (n !== 'entorno') tareas.push([`modulos/${n} (Android)`, `pruebas/modulos/${n}.mjs`]);
}
if (process.env.FRAME_PG) for (const n of deCarpeta('pruebas/nube')) if (n !== 'local') tareas.push([`nube/${n}`, `pruebas/nube/${n}.mjs`]);

for (const [app, dir] of [['', raiz], [' (Android)', movil]]) if (existsSync(path.join(dir, 'interfaz/interfaz.bin'))) tareas.push([`interfaz${app}`, 'pruebas/interfaz.mjs', dir]);

const servir = process.env.SERVIR ?? path.join(raiz, 'src-tauri/comun/target/release/examples', `servir${process.platform === 'win32' ? '.exe' : ''}`);
if (existsSync(servir))
  for (const [app, dist] of [['', path.join(raiz, 'dist')], [' (Android)', path.join(movil, 'dist')]])
    if (existsSync(path.join(dist, 'index.html'))) for (const n of DE_PANTALLA) tareas.push([`pantalla/${n}${app}`, `pruebas/${n}.mjs`, dist]);

const pide = process.argv.slice(2).filter((p) => !p.startsWith('+')), exige = process.argv.slice(2).filter((p) => p.startsWith('+')).map((p) => p.slice(1));
// Las largas primero: así ninguna se queda sola al final.
const LARGAS = /azar|cupos|sesion|relevo, controles/;
const cola = tareas.filter(([n]) => (!pide.length || pide.some((p) => n.includes(p))) && exige.every((p) => n.includes(p))).sort((a, b) => LARGAS.test(b[0]) - LARGAS.test(a[0]));
const total = cola.length, malas = [], empezo = Date.now();
/** Las de la nube usan los mismos puertos, y cada navegador, medio giga: de una en una. */
const libre = { 'nube/': Promise.resolve(), 'pantalla/': Promise.resolve() };

async function correr([nombre, ...orden]) {
  const lanzar = () => new Promise((fin) => {
    const t = Date.now();
    const p = spawn(process.execPath, orden, { cwd: raiz, env: { ...process.env, ...(process.env.FUTURO ? { NODE_OPTIONS: `--import=${pathToFileURL(path.join(raiz, 'pruebas/reloj.mjs'))}` } : {}), ...(nombre.endsWith('(Android)') ? { CAPA: movil } : {}), ...(nombre.endsWith(', cupos') ? { PERSONAS: '40' } : {}), ...(nombre.startsWith('pantalla/') ? { DIST: orden[1], SERVIR: servir } : {}) } });
    let dice = '';
    p.stdout.on('data', (d) => (dice += d));
    p.stderr.on('data', (d) => (dice += d));
    const corta = setTimeout(() => { dice += '\n(se pasó de cinco minutos)'; p.kill(); }, 300_000);
    p.on('close', (codigo) => {
      clearTimeout(corta);
      console.log(`${codigo === 0 ? '  bien ' : '✗ MAL  '} ${nombre} · ${Math.round((Date.now() - t) / 1000)} s`);
      if (codigo !== 0) malas.push([nombre, dice]);
      fin();
    });
  });
  const grupo = Object.keys(libre).find((g) => nombre.startsWith(g));
  return grupo ? (libre[grupo] = libre[grupo].then(lanzar)) : lanzar();
}
const aLaVez = Number(process.env.A_LA_VEZ) || Math.max(2, Math.min(6, os.cpus().length - 2));
await Promise.all(Array.from({ length: aLaVez }, async () => { for (let t; (t = cola.shift()); ) await correr(t); }));
for (const [nombre, dice] of malas) console.log(`\n───── ${nombre}\n${dice.trim().split('\n').slice(-25).join('\n')}`);
console.log(malas.length ? `\n${malas.length} de ${total} MAL` : `\n${total} pruebas, todas bien · ${Math.round((Date.now() - empezo) / 1000)} s`);
process.exit(malas.length ? 1 : 0);
