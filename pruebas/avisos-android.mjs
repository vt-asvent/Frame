// Lo que Frame móvil le entrega a Android para que avise él, con su módulo de verdad y un Android de mentira.
//   node pruebas/avisos-android.mjs "../Frame Movil"
import { build } from 'esbuild';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mirar, terminar } from './app.mjs';

process.env.TZ = 'America/Lima';
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const movil = path.resolve(process.argv[2] ?? path.join(raiz, '../Frame Movil'));
const dir = mkdtempSync(path.join(os.tmpdir(), 'frame-avisos-android-'));
const FALSOS = {
  '@tauri-apps/api/core': `export const isTauri = () => true; export const invoke = async (_, { method, args }) => globalThis.android(method, args);`,
  '@tauri-apps/plugin-notification': `export const cancel = async () => {}; export const isPermissionGranted = async () => true;`,
  '@/lib/notify': `export const chimeIfSeen = () => globalThis.timbres++; export const ensureNotificationPermission = async () => true;`,
  '@/lib/notification-log': `export const getNotificationPrefs = () => globalThis.prefs; export const logNotification = (x) => globalThis.campana.push(x);`,
};
await build({
  entryPoints: [path.join(movil, 'src/lib/reminder-voice.ts')], outfile: path.join(dir, 'voz.mjs'), bundle: true, format: 'esm', platform: 'browser', logLevel: 'error', jsx: 'automatic', nodePaths: [path.join(raiz, 'node_modules')],
  define: { __ANDROID__: 'true', __APP_VERSION__: '"0"', __BUILD_DATE__: '""', 'import.meta.env': '{}' },
  plugins: [{ name: 'capa', setup(b) {
    b.onResolve({ filter: /.*/ }, ({ path: pide }) => {
      if (pide in FALSOS) return { path: pide, namespace: 'falso' };
      if (!pide.startsWith('@/')) return undefined;
      const hallado = [movil, raiz].flatMap((r) => ['.ts', '.tsx', '/index.ts'].map((fin) => path.join(r, 'src', pide.slice(2) + fin))).find(existsSync);
      return hallado && { path: hallado };
    });
    b.onLoad({ filter: /.*/, namespace: 'falso' }, ({ path: pide }) => ({ contents: FALSOS[pide], loader: 'js' }));
  } }],
});

const guardado = new Map();
globalThis.Storage = class {};
globalThis.localStorage = { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => void guardado.set(k, String(v)), removeItem: (k) => void guardado.delete(k), key: (i) => [...guardado.keys()][i] ?? null, get length() { return guardado.size; } };
globalThis.window = Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} });
globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, documentElement: { dataset: {} } };
let lista = [];
let dados = [];
Object.assign(globalThis, { timbres: 0, campana: [], prefs: { enabled: true, sound: true }, android: (que, args) => {
  if (que === 'remind') lista = JSON.parse(args.list);
  return que === 'given' ? { list: JSON.stringify(dados.splice(0)) } : null;
} });
const Fecha = Date;
let ahora = new Fecha('2026-12-28T09:00:00').getTime();
globalThis.Date = class extends Fecha { constructor(...x) { if (x.length) super(...x); else super(ahora); } static now() { return ahora; } };
const { startReminderVoice } = await import(pathToFileURL(path.join(dir, 'voz.mjs')));

const YO = '123456789012';
const pon = (nombre, valor) => guardado.set(`${nombre}_${YO}`, JSON.stringify(valor));
const tarea = (id, mas) => ({ id, name: id, courseName: '', progress: 0, dueDate: null, reminderEnabled: true, reminderTime: '18:00', reminderDays: [], reminderRepeatMinutes: 0, ...mas });
const espera = (ms = 20) => new Promise((r) => setTimeout(r, ms));
try {
  pon('localEvents', Array.from({ length: 12 }, (_, i) => ({ id: `examen${i}`, title: 'Examen', date: '2027-02-20', kind: 'examen', reminderEnabled: true, reminderTime: '20:00' })));
  pon('tasks', [tarea('importante', { reminderTime: '15:00', reminderRepeatMinutes: 30 }), ...Array.from({ length: 12 }, (_, i) => tarea(`t${i}`))]);
  const voz = startReminderVoice(YO);
  await espera();
  const de = (id) => lista.filter((n) => n.mark.split('#')[1] === id);
  const hoy = de('importante').filter((n) => n.at.startsWith('2026-12-28'));
  mirar('con muchos recordatorios, los de hoy siguen repitiéndose', hoy.length === 18, `${lista.length} avisos, ${hoy.length} hoy`);
  mirar('y no se pasa de los que Android puede leer', lista.length <= 500);
  mirar('ninguno repetido', new Set(lista.map((n) => n.mark)).size === lista.length);

  dados = ['t#a#2026-12-28#0@1', 't#b#2026-12-28#0@1'].map((mark) => ({ mark, title: 'Recordatorio de tarea', body: mark, route: '/tareas', givenAt: ahora }));
  voz.refresh();
  await espera();
  mirar('en la campana, dos de la misma hora son dos', new Set(campana.map((x) => x.id)).size === 2, campana.map((x) => x.id).join(' '));

  campana.length = 0;
  prefs.enabled = false;
  ahora = new Fecha('2026-12-28T18:01:00').getTime();
  voz.refresh();
  await espera();
  mirar('apagados no se encargan, y quedan en la campana', lista.length === 0 && campana.filter((x) => /^t\d/.test(x.detail)).length === 12, `${lista.length} · ${campana.length}`);
  voz.refresh();
  await espera();
  mirar('una sola vez', campana.filter((x) => /^t\d/.test(x.detail)).length === 12);
  voz.stop();
} catch (e) {
  mirar('la prueba llegó al final', false, e.stack);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
terminar();
