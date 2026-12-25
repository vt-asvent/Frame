// Nada de lo que hace una persona se pierde: por la pantalla de verdad, y con el programa muriendo en el peor momento.
//   node pruebas/datos.mjs          (ver app.mjs)
import { abrirApp, espera, mirar, tarea, terminar, YO } from './app.mjs';

const ANDROID = /Movil/.test(process.env.DIST ?? '');
const app = await abrirApp({
  courses: [{ id: 'c1', name: 'Historia' }, { id: 'c2', name: 'Física' }],
  tasks: [tarea('t1', 'Ensayo'), tarea('t2', 'Lectura'), tarea('t3', 'Mapa'), tarea('f1', 'Problemas', { courseId: 'c2', courseName: 'Física' })],
  archivedTasks: [tarea('v1', 'Vieja', { archivedAt: '2026-11-02T10:00:00.000Z' })],
  incompleteTasks: [tarea('i1', 'A medias', { archivedAt: '2026-11-03T10:00:00.000Z', outcome: 'incomplete' })],
  notes: [{ id: 'n1', courseId: 'c1', content: 'Apunte', createdAt: '2026-11-01T10:00:00.000Z', order: 0, kind: 'text' }],
  habits: [{ id: 'h1', name: 'Leer', completedOn: ['2026-12-01', '2026-12-02'], isArchived: false, order: 0 }, { id: 'h2', name: 'Correr', completedOn: [], isArchived: false, order: 1 }],
});
const p = app;
const ids = async (nombre) => ((await app.lee(nombre)) ?? []).map((x) => x.id).sort().join(' ');
const deshacer = async () => (ANDROID ? p.clic('[role=status] button, li button', 'Deshacer') : p.tecla('z', 'KeyZ', 90, 2));
const culminar = async (id) => {
  await p.clic(`#task-card-${id} button`, 'Culminar la tarea');
  await p.clic('[role=alertdialog] button', 'Culminar');
  await p.hasta(`!document.querySelector('#task-card-${id}')`);
};

try {
  console.log('\nTareas');
  await app.ve('/tareas');
  await culminar('t1');
  await app.matarYabrir();
  mirar('culminar y que Frame muera en el acto: queda culminada', !(await ids('tasks')).includes('t1') && (await ids('archivedTasks')).includes('t1'), `${await ids('tasks')} · ${await ids('archivedTasks')}`);

  await app.ve('/tareas');
  await culminar('t2');
  await p.ev(`document.querySelector('#task-card-t3 button[title="Editar"]').click()`);
  await p.hasta(`!!document.querySelector('#task-card-t3 textarea')`);
  await p.ev(`document.querySelector('#task-card-t3 textarea').focus()`);
  await p.escribir(' (hoy)');
  await p.clic('#task-card-t3 button', 'Guardar cambios');
  await p.ev(`document.activeElement?.blur()`);
  await deshacer();
  await p.hasta(`!!document.querySelector('#task-card-t2')`);
  await app.matarYabrir();
  const t3 = (await app.lee('tasks')).find((t) => t.id === 't3')?.name ?? '';
  mirar('deshacer con otro cambio en medio, y que Frame muera: vuelve, y el otro cambio sigue', (await ids('tasks')).includes('t2') && !(await ids('archivedTasks')).includes('t2') && t3.includes('(hoy)'), `${await ids('tasks')} · «${t3}»`);

  console.log('\nDisco lleno');
  await app.ve('/tareas');
  await app.romperDisco('espacio');
  await p.clic('#task-card-t2 button', 'Culminar la tarea');
  await p.clic('[role=alertdialog] button', 'Culminar');
  await espera(600);
  mirar('culminar sin sitio: la tarea sigue pendiente, y se dice', (await ids('tasks')).includes('t2') && (await p.ev(`!!document.querySelector('#task-card-t2')`)) && (await p.texto()).includes('No hay espacio para guardar'));
  await app.romperDisco('');
  await p.clic('#task-card-t2 button', 'Culminar la tarea');
  await p.clic('[role=alertdialog] button', 'Culminar');
  await espera(500);
  mirar('con sitio otra vez, se culmina', (await ids('archivedTasks')).includes('t2'));

  console.log('\nLo mismo desde dos sitios a la vez');
  // Llega algo de otro equipo entre un cambio hecho fuera de un clic (la IA, la cola de música) y el repintado.
  await p.ev(`(() => { const k = 'tasks_${YO}'; const llega = JSON.parse(localStorage.getItem(k)); llega.push({ ...llega[0], id: 'nueva', name: 'De la tablet' });
    setTimeout(() => { localStorage.setItem(k, JSON.stringify(llega)); window.dispatchEvent(new Event('frame:cloud-applied')); }, 0); })()`);
  await espera(300);
  mirar('lo que llega de otro equipo se ve y no se pierde', (await ids('tasks')).includes('nueva') && (await p.texto()).includes('De la tablet'));
  await p.ev(`(() => { const k = 'archivedTasks_${YO}'; const l = JSON.parse(localStorage.getItem(k)); l.push({ ...JSON.parse(localStorage.getItem('tasks_${YO}')).find((t) => t.id === 'nueva'), archivedAt: new Date().toISOString() }); localStorage.setItem(k, JSON.stringify(l)); window.dispatchEvent(new Event('frame:cloud-applied')); })()`);
  await espera(400);
  mirar('culminada en un equipo y editada en otro: no queda en las dos listas', !(await ids('tasks')).includes('nueva') && !(await p.ev(`!!document.querySelector('#task-card-nueva')`)));

  console.log('\nHábitos');
  await app.ve('/habitos');
  const lapiz = async () => p.ev(`[...document.querySelectorAll('button')].find((b) => b.querySelector('.lucide-pencil'))?.click()`);
  const papelera = async (n) => p.ev(`[...document.querySelectorAll('button')].filter((b) => b.querySelector('.lucide-trash-2, .lucide-trash2'))[${n}]?.click()`);
  await lapiz(); await espera(300); await papelera(0); await espera(500);
  mirar('la papelera de un hábito con marcas pregunta', (await ids('habits')) === 'h1 h2' && (await p.ev(`document.querySelector('[role=alertdialog]')?.innerText ?? ''`)).includes('(2)'));
  await p.clic('[role=alertdialog] button', 'Eliminar'); await espera(400);
  await p.ev(`document.activeElement?.blur()`); await deshacer(); await espera(400);
  mirar('y se puede deshacer, con sus marcas', (await app.lee('habits')).find((h) => h.id === 'h1')?.completedOn.length === 2, await ids('habits'));

  console.log('\nEliminar una asignatura');
  await p.ev(`location.hash = '#/cursos?id=c1'`); await espera(1200);
  if (!(await p.texto()).includes('Historia')) { await app.ve('/knowledge'); await p.clic('a, [role=link], button, div', 'Historia'); await espera(900); }
  const antes = { a: await ids('archivedTasks'), t: await ids('tasks') };
  await p.ev(`[...document.querySelectorAll('button')].find((b) => /Eliminar (la )?asignatura/.test(b.title + b.innerText + (b.getAttribute('aria-label') ?? '')))?.click()`); await espera(500);
  const hay = await p.ev(`!!document.querySelector('[role=alertdialog]')`);
  if (hay) {
    await p.clic('[role=alertdialog] button', 'Eliminar'); await espera(800);
    mirar('sus tareas culminadas se quedan en el registro', (await ids('archivedTasks')) === antes.a, `${antes.a} → ${await ids('archivedTasks')}`);
    mirar('y se van las vivas, las incompletas y los recursos', !(await ids('tasks')).includes('t3') && (await ids('incompleteTasks')) === '' && (await ids('notes')) === '' && (await ids('tasks')).includes('f1'), `${await ids('tasks')} · ${await ids('incompleteTasks')} · ${await ids('notes')}`);
    await deshacer(); await espera(700);
    await app.matarYabrir();
    mirar('deshacerlo lo devuelve todo, también al reabrir', (await ids('tasks')) === antes.t && (await ids('incompleteTasks')) === 'i1' && (await ids('notes')) === 'n1' && (await ids('courses')) === 'c1 c2', `${await ids('courses')} · ${await ids('tasks')} · ${await ids('notes')}`);
  } else mirar('se llega al botón de eliminar la asignatura', false, (await p.texto()).slice(0, 200));

  mirar('sin errores en la consola', p.errores.length === 0, p.errores.slice(0, 3).join(' ‖ ').slice(0, 500));
} catch (e) {
  mirar('la prueba llegó al final', false, e.stack);
} finally {
  await app.fin();
}
terminar();
