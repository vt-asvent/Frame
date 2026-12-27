// En reposo Frame no gasta: si nadie la toca, o no es la ventana de delante, no se mueve nada en ninguna pantalla, y ninguna rueda
// gira esperando a quien no va a contestar. Un solo adorno en marcha le cuesta al motor web un cuarto de núcleo. Sin internet.
//   DIST=… SERVIR=… node pruebas/reposo.mjs
import { readFileSync } from 'node:fs';
import { abrirApp, espera, mirar, tarea, terminar } from './app.mjs';

const REPOSO = Number(/REST_MS = ([\d_]+)/.exec(readFileSync(new URL('../src/lib/attention.ts', import.meta.url), 'utf8'))?.[1].replaceAll('_', '') ?? 15_000);
const LARGO = 'Un nombre que no cabe en ninguna tarjeta de Frame por mucho que se estire la ventana, y que por eso desfila';
const hoy = new Date().toLocaleDateString('sv');
const app = await abrirApp({
  courses: [{ id: 'c1', name: 'Historia' }, { id: 'c2', name: LARGO }], tasks: [tarea('t1', LARGO, { dueDate: new Date().toISOString() })],
  habits: [{ id: 'h1', name: LARGO, completedOn: [], createdAt: new Date().toISOString(), order: 0 }],
  songs: [{ id: 'm1', title: LARGO, artist: LARGO, duration: 200, seq: 1 }], playlists: [{ id: 'p1', name: LARGO, order: 0, songIds: ['m1'], createdAt: new Date().toISOString() }],
  timetables: [{ id: 'k1', month: hoy.slice(0, 7), createdAt: Date.now(), read: 'done', classes: [1, 2, 3, 4, 5, 6, 7].flatMap((day) => [{ day, start: '00:00', end: '11:59', subject: 'Historia' }, { day, start: '12:00', end: '23:59', subject: 'Arte' }]) }],
  weatherPlace: { name: 'Huancayo', admin: 'Junín', country: 'Perú', countryCode: 'PE', latitude: -12.07, longitude: -75.21 }, // y nadie contesta
}, { ancho: 1366, alto: 900 });
const conFoco = (si) => app.pedir('Emulation.setFocusEmulationEnabled', { enabled: si });
const seMueven = () => app.ev(`document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity).map((a) => (a.animationName ?? 'desfile') + ' en «' + (a.effect.target.closest('div')?.innerText || a.effect.target.className?.baseVal || a.effect.target.className).toString().slice(0, 40) + '»')`);
const enReposo = async (donde) => { const l = await seMueven(); mirar(`en reposo, nada se mueve ${donde}`, l.length === 0, `${l.length}: ${l.slice(0, 3).join(', ')}`); };
const RUTAS = ['/', '/tareas', '/habitos', '/temporizador', '/calendario', '/knowledge', '/cursos?id=c1', '/cursos?id=c2', '/music', '/playlists?id=p1', '/biblioteca', '/extensiones', '/settings'];
/** Lo que late, brilla o desfila sin estar en ninguna de esas pantallas (la ventana de Estudio, el micrófono al grabar). */
const SUELTAS = ['animate-pulse', 'animate-marquee', 'animate-session-glow', 'animate-ping'];
try {
  await conFoco(true);
  await app.ve('/knowledge');
  await app.pedir('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
  mirar('mientras se usa, las olas de las asignaturas se mueven', (await seMueven()).some((a) => a.startsWith('frame-wave')));
  await app.ev(`document.body.insertAdjacentHTML('beforeend', '<div id="sueltas">${SUELTAS.map((c) => `<i class="${c}">x</i>`).join('')}</div>')`);
  mirar('y lo que late, brilla o desfila también', (await app.ev(`document.querySelector('#sueltas').getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length`)) === SUELTAS.length);
  await espera(REPOSO + 1500);
  await enReposo('de lo que late, brilla o desfila');
  await app.ev(`document.querySelector('#sueltas').remove()`);
  for (const ruta of RUTAS) {
    await app.ve(ruta);
    if (ruta === '/') await espera(1500);
    await enReposo(`en ${ruta}`);
  }
  await app.ve('/knowledge');
  await app.pedir('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 320, y: 340 });
  await espera(300);
  mirar('en cuanto se vuelve a tocar, siguen', (await seMueven()).some((a) => a.startsWith('frame-wave')));
  await conFoco(false);
  await app.ev(`window.dispatchEvent(new Event('blur'))`);
  if (!(await app.ev(`document.hasFocus()`))) await enReposo('con otra ventana delante');
} finally {
  await app.fin();
}
terminar();
