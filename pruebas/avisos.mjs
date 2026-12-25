// Los recordatorios: cuáles hay, cuándo tocan, hasta cuándo sirven y que ninguno se da dos veces. Sin pantalla.
//   node pruebas/avisos.mjs
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { mirar, terminar } from './app.mjs';

process.env.TZ = 'America/Lima';
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(os.tmpdir(), 'frame-avisos-'));
const salida = path.join(dir, 'reminders.mjs');
await build({
  entryPoints: [path.join(raiz, 'src/data/reminders.ts')], outfile: salida, bundle: true, format: 'esm', platform: 'browser', logLevel: 'error',
  alias: { '@': path.join(raiz, 'src') }, define: { __ANDROID__: 'false', __APP_VERSION__: '"0"', __BUILD_DATE__: '""', 'import.meta.env': '{}' }, jsx: 'automatic',
});
const guardado = new Map();
globalThis.Storage = class {}; // aquí no hay motor web que vigilar
globalThis.localStorage = { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => void guardado.set(k, String(v)), removeItem: (k) => void guardado.delete(k), key: (i) => [...guardado.keys()][i] ?? null, get length() { return guardado.size; } };
globalThis.window = Object.assign(globalThis, { localStorage, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} });
const { remindersOf, givenReminders, noteGiven, wasGiven } = await import(pathToFileURL(salida));

const YO = '123456789012';
const pon = (nombre, valor) => guardado.set(`${nombre}_${YO}`, JSON.stringify(valor));
const a = (texto) => new Date(texto).getTime();
const hora = (ms) => new Date(ms).toLocaleString('sv').slice(5, 16);
const tarea = (id, mas) => ({ id, courseId: 'c', name: `Tarea ${id}`, courseName: 'Historia', progress: 0, order: 0, dueDate: null, reminderEnabled: true, reminderTime: '18:00', reminderDays: [], reminderRepeatMinutes: 0, ...mas });
const evento = (id, mas) => ({ id, title: `Evento ${id}`, date: '2026-12-28', kind: 'evento', ...mas });
const ahora = a('2026-12-25T10:00:00'); // viernes

try {
  pon('localEvents', []);
  console.log('\nTareas');
  pon('tasks', [tarea('t1'), tarea('apagada', { reminderEnabled: false }), tarea('hecha', { progress: 100 }), tarea('lunes', { reminderDays: [1], reminderTime: '07:30' })]);
  let r = remindersOf(YO, ahora);
  mirar('cada día a su hora; ni la apagada ni la culminada', r[0].mark === 't#t1#2026-12-25#0' && hora(r[0].at) === '12-25 18:00' && !r.some((x) => /apagada|hecha/.test(x.mark)));
  mirar('solo los días elegidos', r.filter((x) => x.mark.includes('#lunes#')).every((x) => new Date(x.at).getDay() === 1) && hora(r.find((x) => x.mark.includes('#lunes#')).at) === '12-28 07:30');
  mirar('dos meses por delante sin abrir Frame', r.filter((x) => x.mark.startsWith('t#t1#')).length === 60);
  r = remindersOf(YO, a('2026-12-25T22:15:00'));
  mirar('abrir Frame tarde da el de hoy, una vez', r[0].mark === 't#t1#2026-12-25#0' && r[0].at < a('2026-12-25T22:15:00') && r[1].at > a('2026-12-25T22:15:00'));
  pon('tasks', [tarea('v', { dueDate: '2026-12-26T12:00:00' })]);
  r = remindersOf(YO, ahora);
  mirar('lo que falta se cuenta desde el día del aviso', r.slice(0, 3).map((x) => x.text(x.at).body).join('|') === 'Tarea v — Historia · vence mañana|Tarea v — Historia · vence hoy|Tarea v — Historia · vencida', r.slice(0, 3).map((x) => x.text(x.at).body).join('|'));
  pon('tasks', [tarea('r', { reminderRepeatMinutes: 120 })]);
  r = remindersOf(YO, a('2026-12-25T21:10:00'));
  mirar('una que se repite: solo el tramo de ahora, y vale hasta el siguiente', hora(r[0].at) === '12-25 20:00' && hora(r[0].until) === '12-25 21:59' && hora(r[1].at) === '12-25 22:00' && hora(r[1].until) === '12-25 23:59', `${hora(r[0].at)} ${hora(r[0].until)} ${hora(r[1].at)}`);

  console.log('\nEventos');
  pon('tasks', []);
  pon('localEvents', [evento('e1', { reminderEnabled: true, reminderTime: '08:00', time: '10:00' }), evento('viejo', { time: '15:00', remindBefore: 10 }), evento('recordar', { kind: 'recordatorio', reminderEnabled: true, reminderTime: '09:00', endDate: '2026-12-29' })]);
  r = remindersOf(YO, ahora);
  const de = (id) => r.filter((x) => x.mark.split('#').includes(id));
  mirar('el de hoy, pendiente, y uno cada día hasta que pasa', de('e1').map((x) => hora(x.at)).join(' ') === '12-25 08:00 12-26 08:00 12-27 08:00 12-28 08:00', de('e1').map((x) => hora(x.at)).join(' '));
  mirar('el último día, sirve hasta la hora del evento', hora(de('e1').at(-1).until) === '12-28 10:00');
  mirar('un «Recordatorio», solo sus días', de('recordar').map((x) => hora(x.at)).join(' ') === '12-28 09:00 12-29 09:00');
  const diez = r.find((x) => x.mark.startsWith('viejo#'));
  mirar('«10 min antes» dice la verdad según cuándo se dé', hora(diez.at) === '12-28 14:50' && diez.text(diez.at).body.startsWith('En 10 min') && diez.text(a('2026-12-28T15:05:00')).body.startsWith('Ahora') && hora(diez.until) === '12-28 15:15', diez.text(diez.at).body);

  console.log('\nNi uno dos veces');
  noteGiven(YO, { [diez.mark]: diez.at });
  mirar('lo dado, dado', wasGiven(givenReminders(YO), diez));
  pon('localEvents', [evento('viejo', { time: '16:00', remindBefore: 10 })]);
  mirar('si el evento se mueve, avisa a la hora nueva', !wasGiven(givenReminders(YO), remindersOf(YO, ahora)[0]));
  guardado.delete(`remindersGiven_${YO}`);
  guardado.set(`taskReminderLastSent_tasks_${YO}`, JSON.stringify({ t1: '2026-12-25#0' }));
  guardado.set(`localEventReminderSent_localEvents_${YO}`, JSON.stringify({ 'r#e1#2026-12-25#0': Date.now() }));
  pon('tasks', [tarea('t1')]);
  mirar('ni lo que ya avisó la versión anterior', wasGiven(givenReminders(YO), remindersOf(YO, a('2026-12-25T19:00:00')).find((x) => x.mark === 't#t1#2026-12-25#0')) && 'r#e1#2026-12-25#0' in givenReminders(YO));
  pon('tasks', Array.from({ length: 200 }, (_, i) => tarea(`n${i}`, { reminderRepeatMinutes: 15, reminderTime: '00:00' })));
  const t0 = performance.now();
  const muchos = remindersOf(YO, ahora).length;
  mirar('doscientas tareas que avisan cada cuarto de hora no pesan', performance.now() - t0 < 600, `${Math.round(performance.now() - t0)} ms, ${muchos}`);
} catch (e) {
  mirar('la prueba llegó al final', false, e.stack);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
terminar();
