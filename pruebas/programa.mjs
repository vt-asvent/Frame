// El programa compilado, de verdad: abre aislado de la Frame instalada (otra carpeta, otra identidad, sin internet), guarda en su
// almacén, lo matan y al volver sigue ahí. Lo corre scripts/publicar.mjs al compilar: sin esto no hay nada que publicar.
//   node pruebas/programa.mjs <frame.exe>
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mirar, terminar } from './app.mjs';
import { conversar, espera, manejar } from './navegador.mjs';

const ID = 'com.frame.app.prueba';
const base = mkdtempSync(path.join(os.tmpdir(), 'frame-programa-'));
const local = path.join(base, 'AppData/Local'), motor = path.join(local, ID, 'EBWebView');
for (const d of ['AppData/Roaming', 'AppData/Local/Temp', 'Documents', 'Downloads', 'Desktop', 'Music']) mkdirSync(path.join(base, d), { recursive: true });
copyFileSync(process.argv[2], path.join(base, 'frame.exe'));
const fuera = 'http://127.0.0.1:9';
const env = {
  ...process.env, FRAME_IDENTIDAD: ID, USERPROFILE: base, HOMEPATH: base.slice(2), APPDATA: path.join(base, 'AppData/Roaming'), LOCALAPPDATA: local, TEMP: path.join(local, 'Temp'), TMP: path.join(local, 'Temp'),
  HTTPS_PROXY: fuera, HTTP_PROXY: fuera, ALL_PROXY: fuera, NO_PROXY: '127.0.0.1,localhost',
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --mute-audio --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"',
};
delete env.WEBVIEW2_USER_DATA_FOLDER;

async function abrir() {
  const nota = path.join(motor, 'DevToolsActivePort');
  rmSync(nota, { force: true });
  const programa = spawn(path.join(base, 'frame.exe'), [], { env, cwd: base, stdio: 'ignore' });
  let puerto = '', pagina;
  for (let i = 0; i < 400 && !pagina; i++) {
    await espera(100);
    try {
      puerto ||= readFileSync(nota, 'utf8').split(/\r?\n/)[0].trim();
      pagina = (await (await fetch(`http://127.0.0.1:${puerto}/json`)).json()).find((t) => /tauri\.localhost/.test(t.url) && t.type === 'page');
    } catch { /* aún no */ }
  }
  if (!pagina) { programa.kill(); throw new Error('el programa no abrió su ventana'); }
  const p = await manejar(await conversar(pagina.webSocketDebuggerUrl));
  await p.hasta(`document.body.innerText.length > 40`, 40_000);
  return { p, matar: async () => { programa.kill('SIGKILL'); await espera(1500); } };
}
const enElDisco = (texto) => existsSync(path.join(local, ID, 'datos')) && readdirSync(path.join(local, ID, 'datos'), { recursive: true, withFileTypes: true }).some((e) => e.isFile() && e.name !== 'candado' && readFileSync(path.join(e.parentPath, e.name), 'utf8').includes(texto));

/** Dos megas con una eñe cada 32 KB, delante y detrás de lo demás: el motor tiene que leerlas todas (pruebas/tildes.mjs). */
const LETRAS = `['aLargo', 'zLargo'].map((k) => (localStorage.getItem(k) ?? '').split('ñ').length - 1).join()`;
let abierta;
try {
  abierta = await abrir();
  let { p } = abierta;
  mirar('abre, y quien llega ve la pantalla de acceso', await p.ev(`!!document.querySelector('#terms')`));
  mirar('guarda en el almacén de Frame, y no en el del motor web', (await p.ev('typeof window.__almacen')) === 'object');
  mirar('dice que está guardado cuando lo está', await p.ev(`(localStorage.setItem('prueba', 'lo de siempre'), window.__almacen?.confirmar(['prueba']))`) && enElDisco('lo de siempre'));
  await p.ev(`for (const k of ['aLargo', 'zLargo']) localStorage.setItem(k, ('a'.repeat(32000) + 'ñ').repeat(30)); window.__almacen.confirmar()`);
  await p.recargar();
  await p.hasta(`document.body.innerText.length > 40`);
  let letras = await p.ev(LETRAS);
  mirar('lee bien cada letra al volver a cargar', letras === '30,30', letras);
  mirar('la política de seguridad deja pasar todo lo suyo, y no hay errores', p.errores.length === 0, p.errores.slice(0, 3).join(' ‖ '));
  await abierta.matar();
  abierta = await abrir();
  ({ p } = abierta);
  mirar('si Windows lo cierra a la fuerza, al volver está lo guardado', (await p.ev(`localStorage.getItem('prueba')`)) === 'lo de siempre');
  letras = await p.ev(LETRAS);
  mirar('y cada letra es la que era', letras === '30,30', letras);
} finally {
  await abierta?.matar();
  for (let i = 0; i < 20; i++) try { rmSync(base, { recursive: true, force: true }); break; } catch { await espera(500); }
}
terminar();
