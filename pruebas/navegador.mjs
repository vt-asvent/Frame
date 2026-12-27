// Un Edge o un Chrome sin ventana, con un perfil propio y TODO internet cerrado menos 127.0.0.1: ninguna prueba puede
// llegar a la nube de verdad. Sin dependencias: habla con el navegador por su protocolo de depuración.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROGRAMAS = [
  process.env.NAVEGADOR,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge',
];
export const espera = (ms) => new Promise((r) => setTimeout(r, ms));

/** La política de seguridad con que Tauri sirve una interfaz: la de su tauri.conf.json y la huella de cada guion suelto de su página. */
export function politica(dist, conf) {
  const guiones = [...readFileSync(path.join(dist, 'index.html'), 'utf8').replaceAll('\r\n', '\n').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, s]) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`);
  return Object.entries(JSON.parse(readFileSync(conf, 'utf8')).app.security.csp).map(([k, v]) => [k, v, ...(k === 'script-src' ? guiones : [])].join(' ')).join('; ');
}

/** Una conversación con el navegador: `pedir(método, datos)` y `al(suceso)`. */
export async function conversar(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, mal) => { ws.onopen = ok; ws.onerror = () => mal(new Error('el navegador no contesta')); });
  let id = 0;
  const pendientes = new Map();
  const oyentes = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) return oyentes.forEach((f) => f(m));
    const { ok, mal } = pendientes.get(m.id);
    pendientes.delete(m.id);
    if (m.error) mal(new Error(m.error.message)); else ok(m.result);
  };
  ws.onclose = () => pendientes.forEach(({ mal }) => mal(new Error('se cerró la página')));
  return {
    pedir: (method, params = {}) => new Promise((ok, mal) => { pendientes.set(++id, { ok, mal }); ws.send(JSON.stringify({ id, method, params })); }),
    al: (f) => oyentes.push(f),
    cerrar: () => ws.close(),
  };
}

/** Lo que se puede hacer con una página ya conectada: también la de un frame.exe o la de un teléfono por USB. */
export async function manejar(c) {
  const errores = [];
  c.al((m) => {
    // Lo que la política de seguridad no dejó pasar no es un error de JavaScript: se perdería sin que nadie lo viera.
    if (m.method === 'Log.entryAdded' && /Content Security Policy/.test(m.params.entry.text)) errores.push(`POLÍTICA: ${m.params.entry.text}`);
    if (m.method === 'Runtime.exceptionThrown') errores.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errores.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  await c.pedir('Page.enable');
  await c.pedir('Runtime.enable');
  await c.pedir('Log.enable');
  const ev = async (expresion) => {
    const r = await c.pedir('Runtime.evaluate', { expression: expresion, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const hasta = async (expresion, ms = 15_000) => {
    for (const fin = Date.now() + ms; Date.now() < fin; await espera(80)) {
      try { const v = await ev(expresion); if (v) return v; } catch { /* recargando */ }
    }
    throw new Error(`no ocurrió: ${expresion.slice(0, 160)}`);
  };
  const raton = async (x, y) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await c.pedir('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
    await espera(120);
  };
  return {
    ...c, ev, hasta, errores, clicEn: raton,
    ir: async (url) => { const cargada = new Promise((ok) => c.al((m) => m.method === 'Page.loadEventFired' && ok())); await c.pedir('Page.navigate', { url }); await cargada; },
    recargar: async () => { const cargada = new Promise((ok) => c.al((m) => m.method === 'Page.loadEventFired' && ok())); await c.pedir('Page.reload'); await cargada; },
    antesDeTodo: (guion) => c.pedir('Page.addScriptToEvaluateOnNewDocument', { source: guion }),
    texto: () => ev('document.body.innerText'),
    /** Clic de verdad en el centro del primer elemento visible que cumpla (y que diga `texto`, si se da), cuando está quieto y nada lo tapa. */
    clic: async (selector, texto = null) => {
      const { x, y } = await hasta(`(() => { const t = ${JSON.stringify(texto)};
        const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.disabled && (!t || [e.innerText, e.title, e.getAttribute('aria-label')].some((s) => s?.includes(t))); });
        if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        const antes = window.__donde; window.__donde = [e, x, y]; return antes?.[0] === e && antes[1] === x && antes[2] === y && e.contains(document.elementFromPoint(x, y)) ? { x, y } : null; })()`);
      await raton(x, y);
    },
    escribir: async (texto) => { await c.pedir('Input.insertText', { text: texto }); await espera(60); },
    // Intro escribe un salto: sin él, el motor no pulsa el botón que tiene el foco.
    tecla: async (key, code, vk, modifiers = 0) => { for (const type of [key === 'Enter' ? 'keyDown' : 'rawKeyDown', 'keyUp']) await c.pedir('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, modifiers, ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) }); await espera(80); },
    foto: async (archivo) => writeFileSync(archivo, Buffer.from((await c.pedir('Page.captureScreenshot', { format: 'png' })).data, 'base64')),
  };
}

export async function abrirNavegador({ ancho = 1366, alto = 768, args = [], movil = false } = {}) {
  const programa = PROGRAMAS.find((p) => p && existsSync(p));
  if (!programa) throw new Error('No hay Edge ni Chrome (di dónde está en NAVEGADOR)');
  const perfil = mkdtempSync(path.join(os.tmpdir(), 'frame-navegador-'));
  // Sin adivinar en qué está escrita una página que no lo dice, como el motor de Android: aquí tampoco puede pasar por buena.
  mkdirSync(path.join(perfil, 'Default'));
  writeFileSync(path.join(perfil, 'Default/Preferences'), JSON.stringify({ webkit: { webprefs: { uses_universal_detector: false } }, intl: { charset_default: 'windows-1252' } }));
  const proceso = spawn(programa, ['--headless=new', '--force-prefers-no-reduced-motion', `--user-data-dir=${perfil}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--mute-audio', '--disable-background-networking', '--disable-sync', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--window-size=${ancho},${alto}`, ...args, 'about:blank'], { stdio: 'ignore' });
  const nota = path.join(perfil, 'DevToolsActivePort');
  let puerto = '';
  for (let i = 0; i < 200 && !puerto; i++) { await espera(100); try { puerto = readFileSync(nota, 'utf8').split('\n')[0].trim(); } catch { /* aún no */ } }
  if (!puerto) { proceso.kill(); throw new Error('el navegador no arrancó'); }
  return {
    pagina: async (url, { antes } = {}) => {
      const t = await (await fetch(`http://127.0.0.1:${puerto}/json/new?about:blank`, { method: 'PUT' })).json();
      const p = await manejar(await conversar(t.webSocketDebuggerUrl));
      await p.pedir('Emulation.setDeviceMetricsOverride', { width: ancho, height: alto, deviceScaleFactor: 1, mobile: movil });
      if (antes) await p.antesDeTodo(antes);
      await p.ir(url);
      return p;
    },
    cerrar: async () => {
      const fin = new Promise((ok) => proceso.once('exit', ok));
      try { const v = await (await fetch(`http://127.0.0.1:${puerto}/json/version`)).json(); await (await conversar(v.webSocketDebuggerUrl)).pedir('Browser.close'); } catch { proceso.kill(); }
      await Promise.race([fin, espera(5000)]);
      for (let i = 0; i < 10; i++) try { rmSync(perfil, { recursive: true, force: true }); return; } catch { await espera(400); }
    },
  };
}
