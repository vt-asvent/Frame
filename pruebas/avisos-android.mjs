// Lo que Frame móvil le entrega a Android para que avise él, con su módulo de verdad y un Android de mentira.
//   node pruebas/avisos-android.mjs "../Frame Movil"
import path from 'node:path';
import { mirar, terminar } from './app.mjs';
import { cargar, guardado, navegador, raiz } from './modulo.mjs';

const movil = path.resolve(process.argv[2] ?? path.join(raiz, '../Frame Movil'));
navegador();
let lista = [];
let dados = [];
Object.assign(globalThis, { timbres: 0, campana: [], prefs: { enabled: true, sound: true }, android: (que, args) => {
  if (que === 'remind') lista = JSON.parse(args.list);
  return que === 'given' ? { list: JSON.stringify(dados.splice(0)) } : null;
} });
const Fecha = Date;
let ahora = new Fecha('2026-12-28T09:00:00').getTime();
globalThis.Date = class extends Fecha { constructor(...x) { if (x.length) super(...x); else super(ahora); } static now() { return ahora; } };
const { startReminderVoice } = await cargar(`export * from '@/lib/reminder-voice';`, {
  capas: [path.join(movil, 'src'), path.join(raiz, 'src')], define: { __ANDROID__: 'true' },
  falsos: {
    '@tauri-apps/api/core': `export const isTauri = () => true; export const invoke = async (_, { method, args }) => globalThis.android(method, args);`,
    '@tauri-apps/plugin-notification': `export const cancel = async () => {}; export const isPermissionGranted = async () => true;`,
    '@/lib/notify': `export const chimeIfSeen = () => globalThis.timbres++; export const ensureNotificationPermission = async () => true;`,
    '@/lib/notification-log': `export const getNotificationPrefs = () => globalThis.prefs; export const logNotification = (x) => globalThis.campana.push(x);`,
  },
});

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
}
terminar();
