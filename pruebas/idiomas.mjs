// Lo que se compone con palabras sueltas: plurales, días, listas y tiempos, en los ocho idiomas y con los módulos de verdad.
//   node pruebas/idiomas.mjs
import { mirar, terminar } from './app.mjs';
import { cargar, navegador } from './modulo.mjs';

navegador();
const m = await cargar(`
export { listText, setLang, tr, trc } from '@/lib/i18n';
export { dayWeekly } from '@/lib/day-names';
export { describeSchedule } from '@/lib/habit-schedule';
export { describeReminder } from '@/components/tasks/ReminderEditor';
export { formatDurationLabel, formatHoursMinutes, formatMinutes } from '@/lib/duration';
export { greetingPhrase } from '@/lib/header-phrases';`);
const en = async (lang, f) => { await m.setLang(lang); return f(); };
const IDIOMAS = ['es', 'en', 'de', 'fr', 'it', 'pt', 'ru', 'ja'];
const todos = async (f) => { const out = {}; for (const l of IDIOMAS) out[l] = await en(l, f); return out; };
const igual = (que, son, esperado) => mirar(que, JSON.stringify(son) === JSON.stringify(esperado), JSON.stringify(son));

const cuenta = (n) => `${n} ${n === 1 ? m.tr('tarea') : m.tr('tareas', { n })}`;
igual('en ruso, una, dos y cinco', await en('ru', () => [1, 2, 5, 11, 21, 22].map(cuenta)), ['1 задача', '2 задачи', '5 задач', '11 задач', '21 задача', '22 задачи']);
igual('sin cifra, la forma de muchos', await en('ru', () => m.tr('tareas')), 'задач');
igual('la cifra del propio texto elige', await en('ru', () => m.tr('Esta semana marcaste tus hábitos {habitChecksWeek} veces', { habitChecksWeek: 3 })), 'На этой неделе привычки отмечены 3 раза');
igual('«solo los lunes», en el idioma de cada uno', await todos(() => m.describeSchedule({ days: [1] })), {
  es: 'Solo los lunes', en: 'Only on Mondays', de: 'Nur montags', fr: 'Seulement le lundi', it: 'Solo il lunedì', pt: 'Somente às segundas-feiras', ru: 'Только по понедельникам', ja: '毎週月曜日のみ' });
igual('los sábados y los domingos', await todos(() => [m.dayWeekly(5), m.dayWeekly(6)].join(' · ')), {
  es: 'los sábados · los domingos', en: 'on Saturdays · on Sundays', de: 'samstags · sonntags', fr: 'le samedi · le dimanche', it: 'il sabato · la domenica', pt: 'aos sábados · aos domingos', ru: 'по субботам · по воскресеньям', ja: '毎週土曜日 · 毎週日曜日' });
igual('tres días', await todos(() => m.describeSchedule({ days: [1, 3, 5] })), {
  es: 'Lunes, miércoles y viernes', en: 'Monday, Wednesday and Friday', de: 'Montag, Mittwoch und Freitag', fr: 'Lundi, mercredi et vendredi', it: 'Lunedì, mercoledì e venerdì', pt: 'Segunda-feira, quarta-feira e sexta-feira', ru: 'Понедельник, среда и пятница', ja: '月曜日、水曜日、金曜日' });
igual('un recordatorio de los lunes', await todos(() => m.describeReminder({ enabled: true, time: '18:30', days: [1], repeatMinutes: 60 })), {
  es: 'Los lunes a las 18:30 · se repite cada 1 h', en: 'On Mondays at 18:30 · repeats every 1 h', de: 'Montags um 18:30 · wiederholt sich alle 1 Std.', fr: 'Le lundi à 18:30 · se répète tous les 1 h', it: 'Il lunedì alle 18:30 · si ripete ogni 1 h', pt: 'Às segundas-feiras às 18:30 · repete a cada 1 h', ru: 'По понедельникам в 18:30 · повторяется каждые 1 ч', ja: '毎週月曜日 18:30 · 1 時間ごとに繰り返し' });
igual('Física e Historia', await en('es', () => m.listText(['Física', 'Historia'])), 'Física e Historia');
igual('las horas, con sus unidades', await todos(() => [m.formatHoursMinutes(130), m.formatMinutes(65), m.formatDurationLabel(65)].join(' | ')), Object.fromEntries(IDIOMAS.map((l) => [l, l === 'ru' ? '2 ч 10 мин | 1ч 5м | 1м 05с' : l === 'ja' ? '2 時間 10 分 | 1時間 5分 | 1分 05秒' : `${l === 'de' ? '2 Std. 10 Min.' : '2 h 10 min'} | 1h 5m | 1m 05s`])));
igual('el saludo japonés', await en('ja', () => m.greetingPhrase(new Date(2026, 11, 24, 9), 'Ana').text), 'おはようございます、Anaさん');
terminar();
