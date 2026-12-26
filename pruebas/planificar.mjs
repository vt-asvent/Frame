// Racha, tareas que vencen, horario y clima: las cuentas que se ven en Inicio, con los módulos de verdad.
//   node pruebas/planificar.mjs
import { mirar, terminar } from './app.mjs';
import { cargar, guardado, navegador } from './modulo.mjs';

navegador();
const m = await cargar(`
export * from '@/lib/streak';
export * from '@/lib/task-due';
export { webUrl } from '@/lib/web-url';
export { noonIso } from '@/lib/dates';
export { cleanClass, tidyClasses, occurrences, minutesOf, currentTimetableImageKey, selectTimetable } from '@/lib/timetable';
export { forecastNow, loadWeatherCache, spotOf } from '@/lib/weather';
export { streakGoalOf } from '@/data/mode';
export { eventReminderSlots } from '@/components/calendar/calendar-model';
export { getEventsForDay } from '@/lib/calendar-events';
export { dueIso } from '@/lib/extensions/notion-import';`, { falsos: { '@/components/tasks/ReminderEditor': `export const describeReminder = () => ''; export const reminderFromTask = (t) => t;` } });

const Real = Date;
const hoyEs = (...cuando) => { const t = new Real(...cuando).getTime(); globalThis.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return t; } }; };
const pad = (n) => String(n).padStart(2, '0');
const clave = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const YO = '123456789012';
const pon = (nombre, valor) => guardado.set(`${nombre}_${YO}`, JSON.stringify(valor));

console.log('\nLa racha');
{
  const metas = { monday: 60, tuesday: 60, wednesday: 60, thursday: 60, friday: 60, saturday: 60, sunday: 0 };
  hoyEs(2026, 11, 24, 21); // jueves
  const dias = Array.from({ length: 20 }, (_, i) => new Real(2026, 11, 24 - i)).filter((d) => d.getDay() !== 0);
  const sesiones = dias.map((d) => ({ id: clave(d), startTime: new Real(d.getFullYear(), d.getMonth(), d.getDate(), 18).toISOString(), duration: 60, durationSec: 3600, perception: 0, mode: 'tiempo', subjects: [] }));
  const racha = (mas) => m.currentStreak({ now: new Date(), streakGoal: { mode: 'tiempo', grade: 'A', minutes: 60 }, studySessions: sesiones, dailyPerformances: [], studyGoals: metas, ...mas });
  mirar('con los domingos libres, tres semanas cumplidas son diecisiete días', racha() === dias.length && dias.length === 17, racha());
  mirar('un día que sí tocaba la corta', racha({ studySessions: sesiones.filter((s) => s.id !== '2026-12-19') }) === 4, racha({ studySessions: sesiones.filter((s) => s.id !== '2026-12-19') }));
  mirar('sin ninguna meta no hay días de descanso', racha({ studyGoals: Object.fromEntries(Object.keys(metas).map((k) => [k, 0])) }) === 4, racha({ studyGoals: Object.fromEntries(Object.keys(metas).map((k) => [k, 0])) }));
  mirar('y dos meses sin abrir Frame no son una racha', racha({ now: new Date(2027, 1, 24) }) === 0);
  pon('studySessions', sesiones);
  mirar('en el modo sencillo cuenta minutos también para las métricas', m.streakGoalOf(YO).mode === 'tiempo', m.streakGoalOf(YO));
  pon('advancedMode', true);
  mirar('y en el avanzado, la calificación', m.streakGoalOf(YO).mode === 'rendimiento');
}

console.log('\nLo que vence');
{
  hoyEs(2026, 11, 24, 9);
  const t = (id, dueDate) => ({ id, dueDate });
  const orden = m.byUrgency([t('vieja', '2026-11-03T05:00:00Z'), t('sin', null), t('mañana', '2026-12-25T17:00:00Z'), t('ayer', '2026-12-23T17:00:00Z'), t('hoy', '2026-12-24T05:00:00Z'), t('rota', 'mañana')]).map((x) => x.id).join();
  mirar('primero lo de hoy en adelante; detrás, lo vencido', orden === 'hoy,mañana,ayer,vieja', orden);
  mirar('hoy no está vencida, ayer sí', !m.isOverdue(t('hoy', '2026-12-24T05:00:00Z')) && m.isOverdue(t('ayer', '2026-12-23T17:00:00Z')));
  const en = (iso, timeZone) => new Intl.DateTimeFormat('sv', { timeZone, dateStyle: 'short' }).format(new Real(iso));
  const guardada = m.noonIso(new Real(2026, 11, 24));
  const zonas = ['America/Lima', 'America/Mexico_City', 'America/Los_Angeles', 'Europe/Madrid', 'Asia/Tokyo'].map((z) => en(guardada, z));
  mirar('la fecha es la misma en México, Los Ángeles, Madrid y Tokio', zonas.slice(0, 4).every((d) => d === '2026-12-24') && m.dueIso('2026-12-24') === guardada, zonas);
  mirar('«classroom.google.com» se abre', m.webUrl(' classroom.google.com ') === 'https://classroom.google.com' && m.webUrl('http://a.pe') === 'http://a.pe' && m.webUrl('javascript:alert(1)') === 'https://javascript:alert(1)' && m.webUrl(undefined) === '');
}

console.log('\nEventos');
{
  const dias = (kind) => ['2026-12-01', '2026-12-03', '2026-12-04'].map((d) => m.eventReminderSlots({ id: 'x', title: 'x', kind, date: '2026-12-04', time: '08:00', reminderEnabled: true, reminderTime: '08:00' }, d).length).join();
  mirar('un «Recordatorio» suena su día y no todos los de antes', dias('recordatorio') === '0,0,1' && dias('examen') === '1,1,1', dias('recordatorio'));
  mirar('un rango al revés dura su día, también en el recuadro del día', m.getEventsForDay([{ date: '2026-12-10', endDate: '2026-12-08' }], '2026-12-10').length === 1);
}

console.log('\nEl horario');
{
  const c = (start, end, mas) => ({ day: 1, start, end, subject: 'Taller', ...mas });
  mirar('24:30 no es una hora, 24:00 sí', m.cleanClass(c('23:00', '24:30')) === null && m.cleanClass(c('23:00', '24:00')) !== null);
  mirar('dos docentes seguidos siguen siendo dos', m.tidyClasses([c('08:00', '08:45', { teacher: 'Ana' }), c('08:45', '09:30', { teacher: 'Luis' })]).map((x) => x.teacher).join() === 'Ana,Luis');
  mirar('y si uno no lo dice, se unen con el que hay', JSON.stringify(m.tidyClasses([c('08:00', '08:45'), c('08:45', '09:30', { teacher: 'Luis' })])) === JSON.stringify([{ ...c('08:00', '09:30'), teacher: 'Luis' }]), m.tidyClasses([c('08:00', '08:45'), c('08:45', '09:30', { teacher: 'Luis' })]));
  hoyEs(2026, 11, 24, 9);
  const h = (id, month, createdAt = 1) => ({ id, month, createdAt, image: `timetableImage_${id}`, classes: [], read: 'done' });
  pon('timetables', [h('dic', '2026-12'), h('dic2', '2026-12', 2), h('ene', '2027-01')]);
  const visto = () => m.currentTimetableImageKey(YO).replace('timetableImage_', '');
  mirar('sin elegir, el último de este mes', visto() === 'dic2', visto());
  m.selectTimetable(YO, 'dic');
  mirar('el elegido', visto() === 'dic', visto());
  hoyEs(2027, 0, 1, 9);
  mirar('con el mes nuevo, su horario', visto() === 'ene', visto());
  hoyEs(2027, 1, 1, 9);
  m.selectTimetable(YO, 'dic');
  hoyEs(2027, 2, 1, 9);
  mirar('si el mes nuevo no tiene, sigue el elegido', visto() === 'dic', visto());
  guardado.set(`timetableSelected_${YO}`, 'dic'); // como lo guardaban antes
  hoyEs(2026, 11, 24, 9);
  mirar('lo elegido en una versión anterior vale en su mes', visto() === 'dic', visto());
  process.env.TZ = 'America/Santiago'; // el domingo 5 de septiembre de 2027 empieza a la una
  globalThis.Date = Real;
  const [clase] = m.occurrences([{ day: 7, start: '08:00', end: '09:00', subject: 'Taller' }], new Date(2027, 8, 5), 1);
  mirar('el día del cambio de hora la clase es a su hora', new Date(clase.start).getHours() === 8 && new Date(clase.end).getHours() === 9, new Date(clase.start).toString());
  process.env.TZ = 'America/Lima';
}

console.log('\nEl clima');
{
  globalThis.Date = Real;
  const aqui = { latitude: -13.52, longitude: -71.97 };
  const lunes = Date.parse('2026-12-21T09:00:00-05:00');
  const w = {
    current: { temperature: 27, apparent: 28, humidity: 80, weatherCode: 0, isDay: true, windSpeed: 5 }, fetchedAt: lunes, at: m.spotOf(aqui), utcOffset: -18000,
    daily: Array.from({ length: 6 }, (_, i) => ({ date: `2026-12-${21 + i}`, tMax: 20 + i, tMin: 10, weatherCode: 0, precipProb: 0 })),
    hourly: Array.from({ length: 8 }, (_, i) => { const t = new Date(lunes + (i + 1) * 3 * 3_600_000 - 18_000_000).toISOString().slice(0, 16); return { time: t, temperature: 10 + i, weatherCode: 2, isDay: false, precipProb: 0 }; }),
  };
  const dentro = (horas) => m.forecastNow(w, lunes + horas * 3_600_000);
  mirar('recién pedido: lo medido y los cinco días siguientes', dentro(1).now.temperature === 27 && dentro(1).days.map((d) => d.date.slice(-2)).join() === '22,23,24,25,26' && dentro(1).hours.length === 8);
  mirar('a las siete horas: lo previsto para esa hora, sin la humedad de la mañana', dentro(7).now.temperature === 11 && dentro(7).measured === null && dentro(7).hours.length === 6, dentro(7));
  mirar('el jueves por la noche no dice los grados del lunes ni enseña días que ya pasaron', dentro(84).now === null && dentro(84).hours.length === 0 && dentro(84).days.map((d) => d.date.slice(-2)).join() === '25,26', dentro(84));
  localStorage.setItem('weatherCache_sin-perfil', JSON.stringify(w));
  mirar('ni lo de otra ciudad', m.loadWeatherCache({ latitude: -3.75, longitude: -73.25 }) === null && m.loadWeatherCache(aqui)?.fetchedAt === lunes);
}
terminar();
