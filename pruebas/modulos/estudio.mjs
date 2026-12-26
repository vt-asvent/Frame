// El tiempo de estudio, las notas del día y lo que se dice al guardar, con el reloj, el huso y el disco en la mano.
//   node pruebas/modulos/estudio.mjs                          la laptop
//   CAPA="../Frame Movil" node pruebas/modulos/estudio.mjs    el teléfono
import { ANA, abrir, disco, equipoNuevo, espera, listas, mirar, terminar, zona } from './entorno.mjs';

const MOVIL = !!process.env.CAPA;
const MIN = 60_000;
const HORA = 60 * MIN;

// --- El reloj ---
const rendimiento = performance.now.bind(performance);
const ahora = Date.now;
const Fecha = Date;
let salto = 0;
/** Lo que el teléfono pasó dormido: el reloj de la página se para, y ni la hora ni el del sistema lo hacen. */
let dormido = 0;
performance.now = () => rendimiento() + salto;
globalThis.Date = class extends Fecha {
  constructor(...x) { if (x.length) super(...x); else super(ahora() + salto + dormido); }
  static now() { return ahora() + salto + dormido; }
};
const pasa = (ms) => (salto += ms);
const avisos = (globalThis.__avisos = []);
const finales = (globalThis.__finDeSesion = []);

async function abierta(mas = {}, nuevo = true) {
  if (nuevo) {
    equipoNuevo();
    disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, mas) };
  }
  const app = await abrir();
  if (MOVIL) globalThis.__ordenes = { steady_clock: () => performance.now() + dormido + 5 * HORA, schedule_wake: () => null };
  app.suelta = app.reloj.study.bind(ANA);
  avisos.length = finales.length = 0;
  await espera(20);
  return app;
}
/** Lo que hace MainApp al abrir. */
const alAbrir = async (app) => { const queda = app.rescate.readRecoverableSession(ANA); return queda && (await app.reloj.study.takeUp(queda)); };
const segundo = () => { window.dispatchEvent(new Event('focus')); return espera(5); };

zona('Retomar una sesión y que Frame muera antes de reanudarla');
{
  let app = await abierta();
  localStorage.setItem(`activeSession_${ANA}`, JSON.stringify({ duration: 5400, selectionMode: 'tiempo', timerMode: 'stopwatch', timerTime: 5400, updatedAt: new Date().toISOString(), origin: 'live' }));
  app.reloj.study.resume(await alAbrir(app));
  app = await abierta({}, false); // sin despedirse
  mirar('al abrir se vuelve a ofrecer, entera', (await alAbrir(app))?.duration === 5400, await alAbrir(app));
}

if (!MOVIL) {
  zona('El equipo se duerme con la sesión en marcha');
  {
    const app = await abierta();
    app.reloj.study.choose('stopwatch');
    app.reloj.study.start();
    for (let i = 0; i < 18; i++) { pasa(MIN); await segundo(); } // minimizada, un segundo por minuto
    const llevaba = app.reloj.studied();
    pasa(8 * HORA);
    await segundo();
    mirar('se queda en pausa con lo que llevaba, y lo dice', app.reloj.study.get().open && !app.reloj.study.get().running && app.reloj.studied() === llevaba && avisos.join() === 'Sesión en pausa', [app.reloj.studied(), llevaba, avisos]);
    app.reloj.study.toggle(); // la vista flotante: «Reanudar»
    pasa(MIN);
    mirar('al reanudar sigue la misma, sin las horas dormidas', app.reloj.studied() === llevaba + 60, app.reloj.studied());
  }
  {
    const app = await abierta();
    app.reloj.study.choose('stopwatch');
    app.reloj.study.start();
    pasa(4 * MIN);
    await segundo();
    pasa(8 * HORA);
    app.reloj.study.pause(); // la orden de la flotante llega antes que el siguiente segundo
    mirar('«Pausar» nada más despertar no cuenta la noche', app.reloj.studied() === 240 && Math.abs(Date.now() - 8 * HORA - Date.parse(app.reloj.studiedUntil())) < 2000, [app.reloj.studied(), app.reloj.studiedUntil()]);
    app.reloj.study.askFinish();
    mirar('y al cerrarla se registra con su hora de verdad', app.reloj.study.get().finish === 'asked' && app.reloj.studied() === 240);
  }
} else {
  zona('El teléfono durmió antes de pulsar «Iniciar»');
  {
    const app = await abierta();
    dormido += 3 * HORA;
    app.reloj.study.choose('stopwatch');
    app.reloj.study.start();
    await espera(10);
    pasa(2000);
    await segundo();
    mirar('el cronómetro empieza en cero', app.reloj.study.get().running && app.reloj.studied() <= 3, app.reloj.studied());
    app.reloj.study.pause();
    dormido += HORA;
    app.reloj.study.start();
    await espera(10);
    pasa(1000);
    await segundo();
    mirar('y al reanudar, esa hora tampoco cuenta', app.reloj.studied() <= 5, app.reloj.studied());
    pasa(MIN);
    dormido += 20 * MIN; // con la sesión en marcha y la pantalla apagada, sí: se está estudiando
    await segundo();
    mirar('con la sesión en marcha sí cuenta', Math.abs(app.reloj.studied() - 21 * 60) <= 6, app.reloj.studied());
    app.reloj.study.reset();
    app.suelta();
  }
  {
    const app = await abierta();
    dormido += 10 * MIN;
    app.reloj.study.choose('focus', 1500);
    app.reloj.study.start();
    await espera(10);
    pasa(1000);
    await segundo();
    mirar('un pomodoro no termina en el acto', app.reloj.study.get().running && app.reloj.study.get().finish === null && app.reloj.studied() <= 2 && avisos.length === 0, [app.reloj.studied(), avisos]);
    app.reloj.study.reset();
    app.suelta();
  }

  zona('Android cierra Frame a mitad de una sesión');
  {
    let app = await abierta();
    app.reloj.study.choose('stopwatch');
    app.reloj.study.start();
    pasa(40 * MIN);
    await segundo();
    pasa(2 * MIN);
    app = await abierta({}, false);
    mirar('de hace un momento, sigue sin preguntar', (await alAbrir(app)) === null && app.reloj.study.get().running && app.reloj.studied() === 42 * 60, app.reloj.studied());
    app.reloj.study.pause();
  }
  {
    let app = await abierta();
    app.reloj.study.choose('stopwatch');
    app.reloj.study.start();
    pasa(40 * MIN);
    await segundo();
    pasa(4 * HORA);
    app = await abierta({}, false);
    const ofrece = await alAbrir(app);
    mirar('y su final ya no lo dirá Android', finales.at(-1) === null, finales);
    mirar('de hace horas, se ofrecen las dos cuentas', ofrece?.origin === 'away' && Math.abs(ofrece.duration - 280 * 60) < 3 && ofrece.closed.duration === 40 * 60 && !app.reloj.study.get().open, ofrece);
  }
  {
    let app = await abierta();
    app.reloj.study.choose('focus', 3600);
    app.reloj.study.start();
    pasa(5 * MIN);
    await segundo();
    pasa(20 * HORA);
    app = await abierta({}, false);
    const ofrece = await alAbrir(app);
    mirar('un temporizador que acabó hace rato no pasa de su hora, ni vuelve a avisar', ofrece?.duration === 3600 && ofrece.closed.duration === 300 && Math.abs(Date.now() - Date.parse(ofrece.updatedAt) - (20 * HORA - 55 * MIN)) < 3000 && avisos.length === 0 && finales.every((x) => x === null), [ofrece, avisos, finales]);
  }
  {
    const app = await abierta();
    app.reloj.study.choose('focus', 1500);
    app.reloj.study.start();
    pasa(30 * MIN); // bloqueado: el aviso lo da Android a su hora
    await segundo();
    mirar('con Frame detrás, el final se dice una sola vez', app.reloj.study.get().finish === 'auto' && avisos.length === 0 && finales.length === 1, [avisos, finales]);
  }
}

zona('Dejarla para otro momento');
{
  let app = await abierta();
  app.reloj.study.choose('stopwatch');
  app.reloj.study.start();
  await espera(10);
  for (let i = 0; i < 40; i++) { pasa(MIN); await segundo(); }
  app.reloj.study.pause();
  const paro = Date.now();
  pasa(2 * HORA);
  mirar('se guarda', app.reloj.study.suspend() === true);
  app = await abierta({}, false);
  const ofrece = await alAbrir(app);
  mirar('se estudió cuando se paró, no cuando se cerró Frame', Math.abs(Date.parse(ofrece.updatedAt) - paro) < 2000, [ofrece.updatedAt, new Date(paro).toISOString()]);
  app.reloj.study.resume(ofrece);
  mirar('tampoco si se retoma y se finaliza', Math.abs(Date.parse(app.reloj.studiedUntil()) - paro) < 2000, app.reloj.studiedUntil());
  app.reloj.study.reset();
  app.suelta();
}
{
  const app = await abierta();
  app.reloj.study.choose('stopwatch');
  app.reloj.study.start();
  await espera(10);
  for (let i = 0; i < 10; i++) { pasa(MIN); await segundo(); }
  disco.falla = (orden) => (/guardar|aligerar/.test(orden) ? 'espacio' : null);
  for (let i = 0; i < 20; i++) { pasa(4 * MIN); await segundo(); }
  mirar('con el disco lleno no dice que quedó guardada', app.reloj.study.suspend() === false && app.seguro.settle() === false);
  const { addLooseNote } = await app.de('lib/loose-notes');
  mirar('ni una anotación sin asignatura', addLooseNote(ANA, 'primera') === null && addLooseNote(ANA, 'segunda') === null);
  disco.falla = null;
  const alFin = [app.reloj.study.suspend(), app.seguro.settle(), addLooseNote(ANA, 'tercera') !== null, JSON.parse(disco.mapa[`looseNotes_${ANA}`] ?? '[]').length];
  mirar('con sitio, las dos cosas', alFin.join() === 'true,true,true,1', alFin);
  app.reloj.study.reset();
  app.suelta();
}

zona('Las notas de los días cerrados');
{
  const app = await abierta();
  const { settleGrades } = app.notas;
  const metas = (n) => Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => [d, n]));
  const sesion = (id, hora, minutos, enfoque = 16) => ({ id, startTime: hora, durationSec: minutos * 60, duration: minutos, perception: enfoque, mode: 'rendimiento', subjects: ['H'] });
  const dia = (n) => `2026-11-${String(n).padStart(2, '0')}`;
  const hoy = new Date('2026-12-20T12:00:00');
  const vieja = (n, minutos, meta, enfoque = 16) => { const score = Math.min(20, enfoque * (minutos / meta)); return { id: dia(n), date: dia(n), score, grade: 'AD', subjects: ['H'] }; };
  // La 2.0.3 no guardaba la meta. Después la persona la subió a 180.
  const antes = [vieja(1, 90, 60), vieja(2, 90, 72), vieja(3, 50, 47), vieja(4, 100, 60)];
  const sesiones = [[1, 90], [2, 90], [3, 50], [4, 100]].map(([n, m]) => sesion(`s${n}`, `${dia(n)}T10:00:00`, m));
  const una = settleGrades(antes, sesiones, metas(180), {}, hoy).grades;
  mirar('ninguna nota de antes cambia porque hoy la meta sea otra', una.every((p, i) => p.score === antes[i].score && p.grade === 'AD'), una.map((p) => p.score));
  mirar('y se sabe con qué meta fue', una[1].goal === 72 && una[2].goal === 47 && una[0].goal === 72, una.map((p) => p.goal));
  mirar('a la segunda no hay nada que hacer', settleGrades(una, sesiones, metas(180), {}, hoy).grades === una);
  const mas = settleGrades(una, [...sesiones, sesion('s5', `${dia(3)}T18:00:00`, 47)], metas(180), {}, hoy).grades;
  mirar('si llega otra sesión de ese día, sube con la meta que había', mas[2].score === 20 && mas[2].goal === 47, mas[2]);
  const sinMeta = settleGrades([{ ...vieja(1, 90, 60), score: 12, of: undefined }], [sesiones[0]], metas(0), {}, hoy).grades;
  const otraMas = settleGrades(sinMeta, [sesiones[0], sesion('s6', `${dia(1)}T20:00:00`, 10)], metas(0), {}, hoy).grades;
  mirar('un día sin meta conserva su nota aunque lleguen sesiones', otraMas.length === 1 && otraMas[0].id === dia(1) && otraMas[0].score > 0, otraMas);
}
{
  // El celular, en Lima; la laptop se quedó en la hora del Pacífico. Una sesión de las 00:30 de Lima es de dos días distintos.
  const app = await abierta();
  const { settleGrades } = app.notas;
  const metas = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => [d, 60]));
  const s = (id, startTime, minutos) => ({ id, startTime, durationSec: minutos * 60, duration: minutos, perception: 15, mode: 'rendimiento', subjects: [] });
  const sesiones = [s('a', '2026-11-20T05:30:00Z', 40), s('b', '2026-11-20T15:00:00Z', 30), s('c', '2026-11-18T15:00:00Z', 30)];
  const en = (huso, notas) => { process.env.TZ = huso; return settleGrades(notas, sesiones, metas, {}, new Date('2026-12-20T12:00:00Z')).grades; };
  let notas = [];
  let cambios = 0;
  for (let vuelta = 0; vuelta < 12; vuelta++) { const nuevas = en(vuelta % 2 ? 'America/Los_Angeles' : 'America/Lima', notas); if (nuevas !== notas) cambios++; notas = nuevas; }
  mirar('dos equipos en husos distintos no se corrigen sin fin', cambios <= 2, `${cambios} de 12 vueltas cambian algo`);
  process.env.TZ = 'Asia/Tokyo';
  mirar('y viajar no recalifica lo que ya estaba', en('Asia/Tokyo', notas).filter((p) => notas.some((q) => q.id === p.id)).every((p) => notas.find((q) => q.id === p.id).score === p.score));
  delete process.env.TZ;
}

zona('Lo que se dice al guardar');
{
  const evento = { id: 'e1', title: 'Proyecto', date: '2026-12-01', endDate: '2026-12-20', attachments: [{ id: 'pdf', kind: 'file' }] };
  const app = await abierta({ localEvents: [evento], tasks: [{ id: 't1', name: 'Ensayo', courseId: 'c1' }], courses: [{ id: 'c1', name: 'Historia' }] });
  const { plannerFor } = await app.de('data/planner');
  const { undoLast } = await app.de('data/undo');
  const plan = plannerFor(ANA);
  await app.archivos.saveFile('adjunto', 'pdf', new Blob(['pdf']), { who: ANA, name: 'Guía.pdf' });
  const lista = (n) => app.guardado.stored(ANA, n);
  plan.changeEvents({ update: [{ id: 'e1', changes: { endDate: '2026-12-09' } }], add: [{ ...evento, id: undefined, date: '2026-12-13' }] });
  plan.changeEvents({ remove: ['e1'] });
  await espera(10);
  mirar('borrar una mitad de un evento partido no se lleva el archivo de la otra', lista('localEvents').length === 1 && disco.de(ANA).includes('adjunto/pdf/Gu%C3%ADa.pdf'), disco.de(ANA));
  plan.changeEvents({ remove: [lista('localEvents')[0].id] });
  await espera(10);
  mirar('y al borrar la última, sí', disco.de(ANA).length === 0, disco.de(ANA));

  plan.removeTask('t1');
  disco.falla = (orden) => (/guardar|aligerar/.test(orden) ? 'espacio' : null);
  avisos.length = 0;
  mirar('con el disco lleno, deshacer no dice que lo hizo', undoLast() === false && !avisos.includes('Acción deshecha') && lista('tasks').length === 0, avisos);
  mirar('ni una tarea nueva dice que está', plan.addTask({ name: 'Otra', courseId: '' }) === null && (await plan.addNote('c1', 'texto')) === null && plan.addLocalEvent({ title: 'x', date: '2026-12-01' }) === null && plan.addHabit('Leer') === null && plan.addSpace('Letras', ['c1']) === null);
  disco.falla = null;
  avisos.length = 0;
  mirar('y se puede volver a intentar', undoLast() === true && avisos.includes('Acción deshecha') && lista('tasks')[0]?.name === 'Ensayo', avisos);
  const conArchivo = await plan.addNote('c1', 'Lectura', { kind: 'file', fileName: 'Lectura.pdf', fileMime: 'application/pdf', file: new Blob(['pdf'], { type: 'application/pdf' }) });
  mirar('un recurso con archivo tiene su archivo', !!conArchivo && (await app.archivos.hasFile('documento', conArchivo, ANA)));
}
zona('Una sesión y el avance de sus tareas');
{
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { tasks: [{ id: 't1', name: 'Ensayo', progress: 30, estimatedMinutes: 100 }, { id: 't2', name: 'Lectura', progress: 95, estimatedMinutes: 100 }, { id: 't3', name: 'Sin estimar', progress: 10 }, { id: 't4', name: 'Otra', progress: 0, estimatedMinutes: 10 }] }) };
  const app = await abrir();
  const { plannerFor } = await app.de('data/planner');
  const yo = plannerFor(ANA);
  const avances = () => app.guardado.stored(ANA, 'tasks').map((x) => x.progress).join();
  const sesion = { durationSec: 3600, sessionType: 'Cronómetro', perception: 0, mode: 'tiempo', subjects: ['Lengua'], subjectIds: ['c1'], taskIds: ['t1', 't2', 't3'] };
  yo.addStudySession(sesion);
  mirar('avanzan en proporción a lo suyo, sin pasar de cien', avances() === '50,100,10,0', avances());
  yo.deleteStudySession(app.guardado.stored(ANA, 'studySessions')[0].id);
  mirar('al eliminarla, el avance se va con ella', avances() === '30,95,10,0' && app.guardado.stored(ANA, 'studySessions').length === 0, avances());
  yo.addStudySession(sesion);
  yo.updateTask('t1', { progress: 80 });
  yo.deleteStudySession(app.guardado.stored(ANA, 'studySessions')[0].id);
  mirar('lo que se cambió después no se toca', avances() === '80,95,10,0', avances());
  disco.libre = 100; // no cabe la sesión: tampoco el avance
  mirar('o todo o nada', yo.addStudySession(sesion) === false && avances() === '80,95,10,0' && app.guardado.stored(ANA, 'studySessions').length === 0, avances());
  disco.libre = Infinity;
}

zona('Los vídeos de dos equipos');
{
  equipoNuevo();
  const cuarenta = Array.from({ length: 40 }, (_, n) => ({ id: `v${n}`, title: String(n) }));
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { studyVideos: cuarenta }) };
  const app = await abrir();
  const videos = await app.de('lib/study-videos');
  videos.writeStudyVideos(ANA, videos.readStudyVideos(ANA).filter((v) => v.id !== 'v0'));
  mirar('quitar uno quita uno', videos.readStudyVideos(ANA).length === 39, videos.readStudyVideos(ANA).length);
  mirar('y no se añade otro hasta que quepa', videos.addStudyVideo(ANA, { id: 'nuevo' }) === 'full');
}

terminar();
