// Con cinco años de colegio dentro, Frame responde igual: cuánto se congela al abrir, en cada pantalla y con cada gesto.
//   node pruebas/carga.mjs [--ver]          (ver app.mjs)
import { abrirApp, espera, mirar, tarea, terminar, YO } from './app.mjs';

const dia = (n) => new Date(Date.UTC(2026, 11, 25, 17) - n * 864e5);
const cursos = Array.from({ length: 14 }, (_, i) => ({ id: `c${i}`, name: `Asignatura ${i}`, order: i }));
const de = (n) => cursos[n % 14];
const N = { canciones: 5000, sesiones: 5000, culminadas: 3000, tareas: 120, recursos: 800, eventos: 900, dias: 1800 };
const datos = {
  courses: cursos,
  tasks: Array.from({ length: N.tareas }, (_, i) => tarea(`t${i}`, `Tarea ${i}`, { courseId: de(i).id, courseName: de(i).name, order: i, dueDate: dia(-1 - i).toISOString(), estimatedMinutes: 45 })),
  archivedTasks: Array.from({ length: N.culminadas }, (_, i) => tarea(`a${i}`, `Hecha ${i}`, { courseId: de(i).id, courseName: de(i).name, progress: 100, archivedAt: dia(i * 0.6).toISOString(), outcome: 'completed' })),
  notes: Array.from({ length: N.recursos }, (_, i) => ({ id: `n${i}`, courseId: de(i).id, content: `Apunte ${i}. `.repeat(20), createdAt: dia(i).toISOString(), order: i, kind: 'text' })),
  studySessions: Array.from({ length: N.sesiones }, (_, i) => {
    const min = 25 + (i % 7) * 5, at = dia(i * 0.36);
    return { id: `e${i}`, startTime: at.toISOString(), endTime: new Date(+at + min * 6e4).toISOString(), duration: min, durationSec: min * 60, sessionType: 'Temporizador', perception: 8 + (i % 13), subjects: [de(i).name], subjectIds: [de(i).id], mode: i % 2 ? 'tiempo' : 'rendimiento', notes: 'Repaso del tema.' };
  }),
  habits: Array.from({ length: 24 }, (_, i) => ({ id: `h${i}`, name: `Hábito ${i}`, completedOn: Array.from({ length: N.dias }, (_, d) => dia(d).toISOString().slice(0, 10)).filter((_, d) => (d + i) % 5 !== 0), isArchived: false, order: i })),
  localEvents: Array.from({ length: N.eventos }, (_, i) => ({ id: `ev${i}`, title: `Evento ${i}`, date: dia(i * 2 - 60).toISOString().slice(0, 10), type: 'evento' })),
  songs: Array.from({ length: N.canciones }, (_, i) => ({ id: `s${i}`, title: `Canción ${i}`, artist: `Artista ${i % 300}`, album: `Álbum ${i % 700}`, fileName: `Cancion ${i}.mp3`, seq: i, duration: 200, owner: YO, isFavorite: i % 9 === 0 })),
  playlists: Array.from({ length: 12 }, (_, p) => ({ id: `p${p}`, name: `Lista ${p}`, order: p, songIds: Array.from({ length: p ? 80 : 1000 }, (_, i) => `s${(i * 7 + p) % N.canciones}`), createdAt: dia(p).toISOString() })),
};
const VIGIA = `window.__largas = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__largas.push([Math.round(e.startTime), Math.round(e.duration)]))).observe({ type: 'longtask', buffered: true });
  new MutationObserver((_, o) => { if (document.querySelector('main')) { window.__vista = performance.now(); o.disconnect(); } }).observe(document, { childList: true, subtree: true });`;
const t0 = Date.now();
const app = await abrirApp(datos, { antes: VIGIA });
/** Los topes son los de esta laptop en calma. Si ahora va más lenta (otros programas, el calor), suben lo mismo que tarda de más un
 *  trabajo fijo que no es de Frame: se mide a Frame, y no al equipo. */
const FIJO = `(() => { let m = Infinity; for (let v = 0; v < 7; v++) { const t = performance.now(); const l = Array.from({ length: 12000 }, (_, i) => ({ id: 'x' + i, n: (i * 7919) % 12000, t: 'Tarea ' + i })); for (let k = 0; k < 3; k++) JSON.parse(JSON.stringify(l)).sort((a, b) => a.n - b.n); m = Math.min(m, performance.now() - t); } return m; })()`;
const EN_CALMA = 17;
let lenta = 1;
const calibrar = async () => { lenta = Math.min(4, Math.max(1, (await app.ev(FIJO)) / EN_CALMA)); };
/** Cuánto estuvo la página sin poder contestar durante esto (tareas de más de 50 ms). */
const mide = async (que, hacer, topeEnCalma, pausa = 1200) => {
  await calibrar();
  const tope = Math.round(topeEnCalma * lenta);
  await espera(120);
  await app.ev(`window.__largas.length = 0`);
  await hacer();
  await espera(pausa);
  const largas = (await app.ev(`window.__largas`)).map(([, d]) => d);
  const peor = Math.max(0, ...largas), suma = largas.reduce((a, b) => a + b, 0);
  mirar(`${que}: ${suma} ms ocupada, la vez más larga ${peor}`, peor <= tope, `tope ${tope}`);
};
try {
  await app.matarYabrir();
  await espera(2500);
  const largas = await app.ev(`window.__largas`);
  mirar(`abrir: ${largas.reduce((a, [, d]) => a + d, 0)} ms ocupada, la vez más larga ${Math.max(0, ...largas.map(([, d]) => d))}`, Math.max(0, ...largas.map(([, d]) => d)) <= 900);
  // React retiene 300 ms lo que llega detrás de un hueco vacío: la interfaz se monta ya cargada (main.tsx).
  const hueco = await app.ev(`(() => { const cargada = Math.max(...performance.getEntriesByType('resource').filter((r) => /\\/App-/.test(r.name)).map((r) => r.responseEnd)); return Math.round(window.__vista - cargada - window.__largas.filter(([t]) => t >= cargada && t < window.__vista).reduce((a, [, d]) => a + d, 0)); })()`);
  await calibrar();
  mirar(`abrir: ${hueco} ms de brazos cruzados con la interfaz ya cargada`, hueco < 100 + 30 * lenta);
  for (const ruta of ['/tareas', '/habitos', '/temporizador', '/calendario', '/cursos', '/music', '/playlists?id=p0', '/settings', '/']) await mide(`ir a ${ruta}`, () => app.ev(`location.hash = '#${ruta}'`), 500);
  await app.ve('/music');
  await mide('marcar un corazón', () => app.ev(`[...document.querySelectorAll('.cursor-pointer')][0]?.click()`).then(() => espera(600)).then(() => app.ev(`document.querySelector('button[title="Favorita"]')?.click()`)), 120);
  await mide('escribir en la búsqueda de música', async () => { await app.ev(`document.querySelector('input')?.focus()`); await app.escribir('can'); }, 120);
  await app.ve('/tareas');
  await mide('culminar una tarea', async () => { await app.clic('#task-card-t5 button', 'Culminar la tarea'); await app.clic('[role=alertdialog] button', 'Culminar'); }, 200);
  await app.ve('/habitos');
  await mide('marcar un hábito', () => app.ev(`document.querySelector('[role=checkbox], button[aria-pressed]')?.click()`), 150);
  const memoria = await app.ev(`Math.round(performance.memory.usedJSHeapSize / 1048576)`);
  mirar(`memoria de la página: ${memoria} MB`, memoria < 260);
} finally { await app.fin(); }
console.log(`(${Math.round((Date.now() - t0) / 1000)} s)`);
console.log(`equipo: ${lenta.toFixed(1)} veces más lento que en calma`);
terminar();
