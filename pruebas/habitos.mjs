// Una sola cuenta para los hábitos: la tabla, los anillos, el mapa, Estudio y las métricas dicen lo mismo, el pasado se juzga con
// lo que regía entonces y las mañanas no son un fallo.
//   node pruebas/habitos.mjs
import { cargar, navegador } from './modulo.mjs';

navegador();

const m = await cargar(`
export { habitDay, habitStreak, habitView, habitViews, tallyDay } from '@/lib/habit-tally';
export { isScheduled, withHistory } from '@/lib/habit-schedule'; export { join } from '@/lib/record-merge';
export { buildDayIndex, computeMetrics } from '@/lib/academic-metrics';
export { goalsByDay } from '@/data/goals';`);

let mal = 0;
const mirar = (que, bien, detalle) => { console.log(`${bien ? '  bien ' : '✗ MAL  '} ${que}${bien ? '' : ` — ${JSON.stringify(detalle)}`}`); if (!bien) mal++; };
const Real = Date;
/** Hoy es este día a esta hora. */
const hoyEs = (...cuando) => { const t = new Real(...cuando).getTime(); globalThis.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return t; } }; };
const pad = (n) => String(n).padStart(2, '0');
const clave = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const rango = (a, b) => { const out = []; for (let d = new Real(...a); d <= new Real(...b); d = new Real(d.getFullYear(), d.getMonth(), d.getDate() + 1)) out.push(d); return out; };
const h = (mas) => ({ id: 'h', name: 'h', completedOn: [], isArchived: false, order: 1, phase: 'morning', createdAt: new Real(2026, 9, 1).toISOString(), ...mas });
const cuenta = (habitos, dias) => { const v = m.habitViews(habitos); const s = dias.map((d) => m.tallyDay(v, d)); return [s.reduce((a, x) => a + x.done, 0), s.reduce((a, x) => a + x.due, 0)].join('/'); };
const semana = rango([2026, 11, 14], [2026, 11, 20]);

hoyEs(2026, 11, 20, 22);
mirar('de lunes, miércoles y viernes, cumplido entero: 3 de 3', cuenta([h({ days: [1, 3, 5], completedOn: ['2026-12-14', '2026-12-16', '2026-12-18'] })], semana) === '3/3');
mirar('creado el jueves: no le faltan los días de antes', cuenta([h({ createdAt: new Real(2026, 11, 17).toISOString(), completedOn: ['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'] })], semana) === '4/4');
mirar('una marca en un día que no toca no tapa un fallo', cuenta([h({ days: [1, 3, 5], completedOn: ['2026-12-14', '2026-12-15', '2026-12-16'] })], semana) === '2/3', cuenta([h({ days: [1, 3, 5], completedOn: ['2026-12-14', '2026-12-15', '2026-12-16'] })], semana));

hoyEs(2026, 11, 21, 9);
const lunes = new Real(2026, 11, 21);
const diez = [...Array(2)].map(() => h({ completedOn: ['2026-12-21'] })).concat([...Array(4)].map(() => h({ phase: 'afternoon' })), [...Array(4)].map(() => h({ phase: 'night' })));
mirar('a las nueve, con lo de la mañana hecho: 2 de 2, y faltan 8', JSON.stringify(m.tallyDay(m.habitViews(diez), lunes)) === '{"due":2,"done":2,"pending":8}', m.tallyDay(m.habitViews(diez), lunes));
const sesenta = h({ completedOn: rango([2026, 9, 23], [2026, 11, 21]).map(clave) });
mirar('sesenta días seguidos son sesenta, también el lunes', m.habitStreak(m.habitView(sesenta), lunes) === 60, m.habitStreak(m.habitView(sesenta), lunes));
mirar('y el día que se mira puede ser de otra semana', m.habitStreak(m.habitView(sesenta), new Real(2026, 11, 13)) === 52, m.habitStreak(m.habitView(sesenta), new Real(2026, 11, 13)));
mirar('hoy sin marcar todavía no la corta', m.habitStreak(m.habitView({ ...sesenta, completedOn: sesenta.completedOn.slice(0, -1) }), lunes) === 59);

const lxv = rango([2026, 9, 26], [2026, 11, 20]);
const ingles = h({ createdAt: new Real(2026, 9, 26).toISOString(), days: [1, 3, 5], completedOn: lxv.filter((d) => [1, 3, 5].includes(d.getDay())).map(clave) });
const diario = { ...ingles, ...m.withHistory(ingles, { days: undefined }) };
mirar('pasarlo a diario no convierte en fallos ocho semanas perfectas', cuenta([diario], lxv) === '24/24' && m.isScheduled(diario, new Real(2026, 11, 22)), cuenta([diario], lxv));
const sabados = { ...diario, ...m.withHistory(diario, { days: [6] }) };
mirar('cambiarlo dos veces el mismo día deja solo lo último', sabados.spans.length === 2 && !m.isScheduled(sabados, new Real(2026, 11, 22)) && m.isScheduled(sabados, new Real(2026, 11, 26)), sabados.spans);
mirar('lo que no cambia la frecuencia no toca su historia', !('spans' in m.withHistory(ingles, { name: 'Inglés' })));

const treinta = rango([2026, 9, 22], [2026, 10, 20]);
hoyEs(2026, 10, 21, 9);
const correr = h({ createdAt: new Real(2026, 9, 22).toISOString(), completedOn: treinta.map(clave) });
const archivado = { ...correr, ...m.withHistory(correr, { isArchived: true }) };
hoyEs(2026, 11, 21, 9);
const devuelto = { ...archivado, ...m.withHistory(archivado, { isArchived: false }) };
const todo = rango([2026, 9, 22], [2026, 11, 20]);
mirar('archivarlo un mes y recuperarlo: esos días no son fallos, y la racha sigue', cuenta([devuelto], todo) === '30/30' && m.habitStreak(m.habitView(devuelto), new Real(2026, 11, 20)) === 30, cuenta([devuelto], todo));
mirar('archivado sigue contando en los días en que no lo estaba', cuenta([archivado], todo) === '30/30' && cuenta([{ ...correr, isArchived: true }], todo) === '30/30', cuenta([{ ...correr, isArchived: true }], todo));
mirar('uno archivado sin ninguna marca no cuenta', cuenta([h({ isArchived: true })], todo) === '0/0', cuenta([h({ isArchived: true })], todo));

// Una versión anterior cambia el hábito y deja su historia como estaba; y dos equipos pueden cambiarlo a la vez.
hoyEs(2026, 10, 1, 9);
const lunesAViernes = { ...correr, ...m.withHistory(correr, { days: [1, 2, 3, 4, 5] }) };
hoyEs(2026, 11, 21, 9);
const diciembre = rango([2026, 11, 1], [2026, 11, 20]);
mirar('archivado en una versión anterior: tampoco son fallos los días que lo estuvo', cuenta([{ ...lunesAViernes, isArchived: true }], diciembre) === '0/0', cuenta([{ ...lunesAViernes, isArchived: true }], diciembre));
const vuelto = { ...archivado, isArchived: false, completedOn: [...archivado.completedOn, ...rango([2026, 11, 5], [2026, 11, 20]).map(clave)] };
mirar('recuperado en una versión anterior: cuenta desde que se volvió a llevar', cuenta([vuelto], diciembre) === '16/16' && m.habitStreak(m.habitView(vuelto), new Real(2026, 11, 20)) === 30 + 16, [cuenta([vuelto], diciembre), m.habitStreak(m.habitView(vuelto), new Real(2026, 11, 20))]);
mirar('y con otros días puestos en una versión anterior, valen los de ahora', !m.isScheduled({ ...lunesAViernes, days: [6] }, new Real(2026, 11, 15)) && m.isScheduled({ ...lunesAViernes, days: [6] }, new Real(2026, 11, 19)));
hoyEs(2026, 11, 3, 9);
const conDias = { ...correr, ...m.withHistory(correr, { days: [1, 3, 5] }) };
hoyEs(2026, 11, 21, 9);
for (const [quien, gana, pierde] of [['archivarlo', archivado, conDias], ['cambiar sus días', conDias, archivado]]) {
  const junto = m.join(correr, gana, pierde);
  mirar(`archivado en un equipo y con otros días en el otro, sin verse; lo último, ${quien}: archivado, y sus días de noviembre siguen`, junto.isArchived && junto.days.join() === '1,3,5' && cuenta([junto], todo) === '30/30', [cuenta([junto], todo), junto.spans]);
}

hoyEs(2026, 11, 20, 22);
const nota = m.computeMetrics(m.buildDayIndex([], [], []), new Real(2026, 11, 14), new Real(2026, 11, 20), { goalOf: () => 0, since: '2026-12-01', habits: m.habitViews([h({ days: [1, 3, 5], completedOn: ['2026-12-14', '2026-12-16', '2026-12-18'] })]), performances: [] });
mirar('y Estudio dice lo mismo', nota.habitConsistency === 100, nota.habitConsistency);
console.log(mal ? `\n${mal} cosa(s) mal` : '\nTodo en su sitio');
process.exit(mal ? 1 : 0);
