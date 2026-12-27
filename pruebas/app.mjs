// Frame de verdad, sin ventana: su interfaz compilada, en Edge, sobre el almacén de Rust escribiendo en una carpeta
// temporal (src-tauri/comun/examples/servir.rs). Se puede matar el programa en cualquier momento y volver a abrirlo.
//
//   DIST=<dist de Windows o de Android>   SERVIR=<servir.exe>
//   (cargo build --release --example servir, en src-tauri/comun)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirNavegador, espera, politica } from './navegador.mjs';
import { adelantado } from './reloj.mjs';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.DIST ?? path.join(raiz, 'dist');
const SERVIR = process.env.SERVIR ?? path.join(raiz, 'src-tauri/comun/target/release/examples', `servir${process.platform === 'win32' ? '.exe' : ''}`);
export const YO = '123456789012';
export { espera };

export const tarea = (id, name, mas = {}) => ({
  id, courseId: 'c1', name, description: '', dueDate: null, priority: 'Media', kind: 'Tarea', difficulty: 'Media', progress: 0, order: 0, courseName: 'Historia',
  reminderEnabled: false, ...mas,
});

/** Lo que hay al empezar: un invitado con estos datos (`{ tasks: [...] }`) y estas claves sueltas. */
const semilla = (datos, claves) => {
  const todo = { appLanguage: 'es', userProfile: JSON.stringify({ id: YO, username: 'Prueba', isGuest: true, createdAt: '2026-08-01T12:00:00.000Z' }), ...claves };
  for (const [nombre, valor] of Object.entries(datos)) todo[`${nombre}_${YO}`] = JSON.stringify(valor);
  return `if (!localStorage.getItem('sembrado')) { const c = ${JSON.stringify({ ...todo, sembrado: '1' })}; for (const k in c) localStorage.setItem(k, c[k]); }`;
};

/** `acceso`: nadie ha entrado todavía; lo primero que se ve es la pantalla de acceso.
 *  `bases`: código que se ejecuta en la dirección de Frame antes de abrirla (para sembrar las bases del motor web).
 *  `archivos`: los de esta persona que ya están en el disco, `{ 'cancion/s1.wav': bytes }`. */
export async function abrirApp(datos = {}, { claves = {}, args = [], ancho, alto, antes = '', bases = '', archivos = {}, acceso = false } = {}) {
  const carpeta = mkdtempSync(path.join(os.tmpdir(), 'frame-prueba-'));
  for (const [nombre, bytes] of Object.entries(archivos)) {
    const donde = path.join(carpeta, YO, 'archivos', nombre);
    mkdirSync(path.dirname(donde), { recursive: true });
    writeFileSync(donde, bytes);
  }
  const nav = await abrirNavegador({ args, ancho, alto });
  let programa = null;
  let puerto = 0;
  const arrancar = async () => {
    const conf = [path.join(DIST, '../src-tauri/tauri.conf.json'), path.join(raiz, 'src-tauri/tauri.conf.json')].find(existsSync);
    programa = spawn(SERVIR, [DIST, carpeta, String(puerto)], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, POLITICA: politica(DIST, conf) } });
    puerto = await new Promise((ok, mal) => { programa.stdout.once('data', (d) => ok(+String(d))); programa.once('error', mal); });
  };
  await arrancar();
  const guion = `${adelantado}${semilla(datos, acceso ? { ...claves, userProfile: undefined } : claves)}\n${antes}`;
  const p = await nav.pagina(`http://127.0.0.1:${puerto}/${bases && '__falla'}`, { antes: guion });
  if (bases) {
    await p.ev(bases);
    await p.ir(`http://127.0.0.1:${puerto}/`);
  }
  const app = {
    ...p, carpeta, puerto: () => puerto,
    /** Lo guardado de esta persona. */
    lee: (nombre) => p.ev(`JSON.parse(localStorage.getItem('${nombre}_${YO}'))`),
    /** Lo que dice el DISCO, no la página. */
    enElDisco: (texto) => readdirSync(carpeta, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && e.name !== 'candado').some((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8').includes(texto)),
    listo: async () => { await p.hasta(`!!document.querySelector('header button, #terms') || document.body.innerText.includes('Entrar como invitado')`).catch(() => { throw new Error(`Frame no abrió. ${p.errores.slice(0, 3).join('\n')}`); }); await espera(900); },
    /** El programa muere aquí y ahora (un corte, un cierre forzado) y se vuelve a abrir. */
    matarYabrir: async () => { programa.kill('SIGKILL'); await espera(250); await arrancar(); await p.ir(`http://127.0.0.1:${puerto}/`); await app.listo(); },
    /** A partir de ahora (o ya no) el disco no admite nada: `espacio` o `disco`. */
    romperDisco: (como) => fetch(`http://127.0.0.1:${puerto}/__falla?${como}`),
    /** Va a una pantalla sin recargar. */
    ve: async (ruta) => { await p.ev(`location.hash = '#${ruta}'`); await espera(900); },
    fin: async () => { const callado = p.errores.filter((e) => e.startsWith('POLÍTICA')); if (callado.length) mirar('la política de seguridad deja pasar todo lo de Frame', false, callado[0]); await nav.cerrar(); programa.kill('SIGKILL'); await espera(200); for (let i = 0; i < 8 && existsSync(carpeta); i++) try { rmSync(carpeta, { recursive: true, force: true }); } catch { await espera(300); } },
  };
  await app.listo();
  return app;
}

// --- Contar lo que pasa ---

let fallos = 0;
export const mirar = (que, bien, detalle = '') => {
  console.log(`${bien ? '  bien ' : '✗ MAL  '} ${que}${detalle && !bien ? ` — ${detalle}` : ''}`);
  if (!bien) fallos++;
};
export const terminar = () => { console.log(fallos ? `\n${fallos} cosa(s) mal` : '\nTodo en su sitio'); process.exit(fallos ? 1 : 0); };
