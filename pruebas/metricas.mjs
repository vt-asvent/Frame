// Las cifras del panel del responsable (metricas/src/lib/usage-model.ts) y lo que la app cuenta de los hábitos
// (src/lib/telemetry.ts): que digan lo que pasó.
//   node pruebas/metricas.mjs
import path from 'node:path';
import { mirar, terminar } from './app.mjs';
import { cargar, navegador, raiz } from './modulo.mjs';

navegador();
const m = await cargar(`export * from '@/lib/usage-model';`, { capas: [path.join(raiz, 'metricas/src'), path.join(raiz, 'src')] });
const HOY = 1088;
const iso = (dn) => new Date(Date.UTC(2024, 0, 1) + dn * 86_400_000 + 17 * 3_600_000).toISOString();
const dias = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const alguien = (id, activos, mas = {}) => ({ id, g: false, n: id, cc: 'PE', co: null, ci: 'Huancayo', re: null, la: 'es', dv: 'desktop', pl: 'windows', ve: '2.0.5', fs: iso(activos[0]), ls: iso(activos.at(-1)), a: activos, d: [], t: [0, 0, 0, 0, 0, 0, 0], sc: {}, e: {}, f: {}, st: null, bs: null, nd: 0, ...mas });
const foto = (users) => ({ v: 1, generated_at: iso(HOY), tz: 'America/Lima', epoch: '2024-01-01', today: HOY, since: HOY - 399, users, ev: {}, sc: {}, reports: {}, mx_open: [], errors: { open: 0, fixed: 0, ignored: 0 } });

const diez = foto(dias(1, 10).map((i) => alguien(`u${i}`, dias(HOY - 29, HOY))));
const cifras = ['7', '30', '90', '365'].map((plazo) => { const s = m.summarize(diez, m.presetRange(diez, plazo)); return `${s.avgDaily}/${s.stickiness}`; });
mirar('diez que la abren todos los días son diez al día y el 100 %, elija el plazo que elija', cifras.every((c) => c === '10/100'), cifras);
const dosMitades = foto(dias(1, 10).map((i) => alguien(`u${i}`, i <= 5 ? dias(HOY - 29, HOY) : [HOY - 20])));
mirar('y si la mitad vino un día, no', m.summarize(dosMitades, m.presetRange(dosMitades, '30')).stickiness === 52, m.summarize(dosMitades, m.presetRange(dosMitades, '30')));
const cordobas = foto([alguien('a', [HOY], { ci: 'Córdoba', cc: 'AR' }), alguien('b', [HOY], { ci: 'Córdoba', cc: 'ES' }), alguien('c', [HOY], { ci: 'Córdoba', cc: 'AR' }), alguien('d', [HOY], { ci: null })]);
const ciudades = m.byCity(cordobas.users, m.presetRange(cordobas, '30')).map((c) => `${c.key}:${c.users}`);
mirar('dos ciudades con el mismo nombre son dos', ciudades.join() === 'Córdoba:2,?:1,Córdoba (ES):1' || ciudades.join() === 'Córdoba:2,Córdoba (ES):1,?:1', ciudades);

// Un hábito de lunes y miércoles.
let informe;
globalThis.recibe = (p) => { informe = p; };
const app = await cargar(`export { syncTelemetry } from '@/lib/telemetry';`, { falsos: { '@/lib/supabase/client': `export const isSupabaseConfigured = true; export const getRecoveryClient = () => null;
  export const getSupabase = () => ({ rpc: async (_, { p }) => (globalThis.recibe(p), { data: null, error: null }), from: () => ({ insert: async () => ({ error: null, status: 201 }) }) });` } });
const reloj = Date.now;
Date.now = () => Date.parse('2026-12-23T18:00:00-05:00'); // miércoles
const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(RealDate.now()); } };
const cuenta = async (habits) => {
  localStorage.clear?.();
  await app.syncTelemetry({ userId: `u${Math.random().toString(36).slice(2, 10)}`, isGuest: false, studySessions: [], archivedTasks: [], habits, totalTasksCompleted: 0, totalSongs: 0, totalCourses: 0, totalPlaylists: 0, totalHabits: habits.length });
  const suma = (campo) => informe.days.reduce((n, d) => n + d[campo], 0);
  return { hecho: suma('hd'), tocaba: suma('hp'), semanas: informe.weeks.map((w) => w.habits_rate).filter((r) => r !== null) };
};
const LUNES_Y_MIERCOLES = ['2026-12-02', '2026-12-07', '2026-12-09', '2026-12-14', '2026-12-16', '2026-12-21', '2026-12-23'];
const cumple = await cuenta([{ id: 'h', name: 'Correr', days: [1, 3], createdAt: '2026-12-02T10:00:00-05:00', completedOn: LUNES_Y_MIERCOLES }]);
mirar('quien cumple siempre los días que le tocan sale al 100 %', cumple.hecho === 7 && cumple.tocaba === 7 && cumple.semanas.every((r) => r === 100), cumple);
const aRatos = await cuenta([{ id: 'h', name: 'Leer', createdAt: '2026-11-24T10:00:00-05:00', completedOn: ['2026-12-05', '2026-12-20'] }]);
mirar('quien marca dos días de un mes, no', aRatos.hecho === 2 && aRatos.tocaba === 27, aRatos);
globalThis.Date = RealDate;
Date.now = reloj;
terminar();
