// Lo que ya no nombra nadie se va, y lo que alguien nombra se queda: archivos, documentos, fotos y colecciones vacías.
//   node pruebas/modulos/sueltos.mjs
import { ANA, abrir, audio, dataUrl, disco, equipoNuevo, espera, listas, mirar, terminar, zona } from './entorno.mjs';

globalThis.__avisos = [];
const papel = (texto) => new Blob([texto], { type: 'application/pdf' });
const guardados = () => Object.keys(disco.archivos ?? {});
const DIA = 86_400_000;
const real = Date.now;
const adelantar = (dias) => { Date.now = () => real() + dias * DIA; };

zona('Archivos sueltos');
{
  equipoNuevo();
  disco.mapa = {
    userProfile: `{"id":"${ANA}"}`,
    ...listas(ANA, {
      tasks: [{ id: 't1', name: 'Leer', attachments: [{ id: 'a-tarea', kind: 'file' }] }], archivedTasks: [{ id: 't2', name: 'x', attachments: [{ id: 'a-hecha', kind: 'file' }] }],
      localEvents: [{ id: 'e1', date: '2026-12-24', attachments: [{ id: 'a-evento', kind: 'file' }] }], archivedNotes: [{ id: 'n1', kind: 'file', fileName: 'guia.pdf' }],
      courses: [{ id: 'c1', name: 'Historia' }], spaces: [{ id: 's1', name: 'Quinto', courseIds: ['c1'] }],
    }),
  };
  let app = await abrir();
  await app.entrar(ANA);
  const { saveFile, filesHere } = app.archivos;
  for (const id of ['a-tarea', 'a-hecha', 'a-evento', 'a-suelto']) await saveFile('adjunto', id, papel(id), { who: ANA, name: `${id}.pdf`, at: Date.parse('2020-01-01') });
  for (const id of ['n1', 'n-suelta']) await saveFile('documento', id, papel(id), { who: ANA, name: `${id}.pdf` });
  for (const clave of ['courseImage_c1', 'spaceImage_s1', 'spaceImage_que-ya-no', `profileAvatar_${ANA}`]) await app.imagenes.saveImage(clave, dataUrl('image/png', clave), { who: ANA });
  const hay = (a) => ['adjunto', 'documento', 'imagen'].flatMap((k) => a.archivos.filesHere(k, ANA)).sort().join(' ');
  const todo = hay(app);
  let sueltos = await app.de('lib/pending-purge');
  await sueltos.dropLoose(ANA);
  mirar('lo que acaba de quedar suelto se apunta, no se borra', hay(app) === todo && Object.keys(JSON.parse(localStorage.getItem(`looseFiles_${ANA}`))).length === 3, localStorage.getItem(`looseFiles_${ANA}`));
  // Uno lo nombra una tarea que llega de otro equipo.
  app.guardado.edit(ANA, 'tasks', (l) => [...l, { id: 't9', name: 'De la tablet', attachments: [{ id: 'a-suelto', kind: 'file' }] }]);
  adelantar(8);
  await sueltos.dropLoose(ANA);
  mirar('una semana después se va lo que sigue sin dueño, y solo eso', hay(app) === todo.replace('n-suelta ', '').replace(' spaceImage_que-ya-no', ''), hay(app));
  localStorage.setItem(`tasks_${ANA}`, '[{"id":'); // una lista a medias
  await sueltos.dropLoose(ANA);
  adelantar(20);
  await sueltos.dropLoose(ANA);
  mirar('si una lista no se puede leer, no se toca nada', hay(app).includes('a-tarea'), hay(app));
  Date.now = real;
}

zona('El tamaño de todo (Ctrl y «+», «−» o 0)');
{
  equipoNuevo();
  const { nextZoom } = await (await abrir()).de('lib/zoom');
  const pasos = [1];
  for (let i = 0; i < 6; i++) pasos.push(nextZoom(pasos.at(-1), '+'));
  mirar('crece paso a paso y se detiene', pasos.join(' ') === '1 1.1 1.25 1.5 1.75 1.75 1.75', pasos);
  mirar('se achica, y el 0 lo deja como siempre', nextZoom(1, '-') === 0.9 && nextZoom(0.8, '-') === 0.8 && nextZoom(1.5, '0') === 1 && nextZoom(1, '=') === 1.1);
  mirar('las demás teclas no son para esto', nextZoom(1, 'z') === null && nextZoom(1, 'Control') === null);
}

zona('Colecciones y recursos');
{
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { courses: [{ id: 'c1', name: 'Historia' }, { id: 'c2', name: 'Arte' }], spaces: [{ id: 's1', name: 'Quinto', courseIds: ['c1'] }, { id: 's0', name: 'De una versión anterior', courseIds: [] }], archivedNotes: [{ id: 'n1', courseId: 'c1', kind: 'file', fileName: 'diario.pdf', content: 'mío' }] }) };
  const app = await abrir();
  await app.entrar(ANA);
  const { plannerFor } = await app.de('data/planner');
  const { undoLast, settleUndo } = await app.de('data/undo');
  const hacer = plannerFor(ANA);
  const colecciones = () => app.guardado.stored(ANA, 'spaces').map((s) => `${s.name}:${s.courseIds}`).join(' ');
  mirar('la que se quedó vacía no se ve', colecciones() === 'Quinto:c1', colecciones());
  hacer.updateSpace('s1', { courseIds: [] });
  mirar('y al sacar la última asignatura, desaparece', colecciones() === '' && localStorage.getItem(`spaces_${ANA}`) !== null, colecciones());
  mirar('su nombre queda libre', hacer.addSpace('Quinto', ['c1']) !== null && hacer.addSpace('De una versión anterior', ['c2']) !== null, colecciones());
  hacer.deleteCourse('c1');
  mirar('borrar la única asignatura se la lleva', colecciones() === 'De una versión anterior:c2', colecciones());
  undoLast();
  mirar('y deshacerlo la devuelve en su sitio', colecciones() === 'Quinto:c1 De una versión anterior:c2', colecciones());
  await app.archivos.saveFile('documento', 'n1', papel('diario'), { who: ANA, name: 'diario.pdf' });
  hacer.deleteArchivedNote('n1');
  mirar('un recurso archivado se puede eliminar del todo', app.guardado.stored(ANA, 'archivedNotes').length === 0 && app.archivos.filesHere('documento', ANA).length === 1);
  settleUndo();
  await espera(50);
  mirar('con su archivo', app.archivos.filesHere('documento', ANA).length === 0, app.archivos.filesHere('documento', ANA));
}
terminar();
