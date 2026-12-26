// Importar de Notion (src/lib/extensions/notion-import.ts): fechas y estados en las ocho lenguas de Frame, la asignatura que
// es, y nada dos veces.
//   node pruebas/notion.mjs
import { mirar, terminar } from './app.mjs';
import { cargar, navegador } from './modulo.mjs';

navegador();
const n = await cargar(`export * from '@/lib/extensions/notion-import';`);
const tabla = (filas) => ({ name: 'Tareas', header: Object.keys(filas[0]), rows: filas.map((f) => Object.values(f)) });
const CURSOS = [{ id: 'c1', name: 'Historia' }, { id: 'c2', name: 'Arte' }, { id: 'c3', name: 'Matemática' }];
const lee = (filas, cursos = CURSOS) => { const t = tabla(filas); return n.interpretTable(t, n.guessMapping(t), cursos); };

const malas = Object.entries({
  'October 6, 2026': '2026-10-06', 'Oct 6, 2026 3:30 PM': '2026-10-06', '6 de octubre de 2026': '2026-10-06', '6 octobre 2026': '2026-10-06', '6. Oktober 2026': '2026-10-06', '6 ottobre 2026': '2026-10-06',
  '6 de outubro de 2026': '2026-10-06', '6 октября 2026 г.': '2026-10-06', '2026年10月6日': '2026-10-06', '1 août 2026': '2026-08-01', '3 мая 2026': '2026-05-03', '15 de setiembre de 2026': '2026-09-15', '1. März 2026': '2026-03-01', '2 déc. 2026': '2026-12-02',
  '06/10/2026': '2026-10-06', '10/25/2026': '2026-10-25', '2026-10-06': '2026-10-06', '31/02/2026': null, mañana: null,
}).filter(([texto, debe]) => (n.parseNotionDate(texto, 'dmy')?.date ?? null) !== debe);
mirar('las fechas, en las ocho lenguas', malas.length === 0, malas.map(([t]) => t).join(' | '));
Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true });
mirar('06/10/2026 en un equipo de Estados Unidos es junio', lee([{ Name: 'x', Date: '06/10/2026' }])[0].date === '2026-06-10');
Object.defineProperty(navigator, 'language', { value: 'es-PE', configurable: true });
mirar('y en uno de Perú, octubre', lee([{ Nombre: 'x', Fecha: '06/10/2026' }])[0].date === '2026-10-06');

const hecha = (estado) => lee([{ Nombre: 'x', Estado: estado }])[0].done;
const si = ['Done', 'Completada ✅', '✅ Hecho', '100%', 'Archivado', 'Cancelado', 'Yes', '✓', 'Terminé', 'Erledigt', 'Concluído', 'Выполнено', '完了'].filter((e) => !hecha(e));
const no = ['', 'Sin terminar', 'Not done', 'No hecho', 'En curso', '50%', 'Por hacer', 'Nicht erledigt', '未完了'].filter(hecha);
mirar('qué está hecho y qué no', si.length + no.length === 0, `falta ${si.join('|')} · sobra ${no.join('|')}`);

const curso = (texto) => lee([{ Nombre: 'x', Asignatura: texto }])[0].courseId;
mirar('la asignatura, por palabras enteras', curso('Martes') === null && curso('Historia del Perú') === 'c1' && curso('Mate') === 'c3' && curso('arte') === 'c2' && curso('Artes') === 'c2', [curso('Martes'), curso('Historia del Perú'), curso('Mate')]);
mirar('las columnas en otra lengua', JSON.stringify(n.guessMapping(tabla([{ Titre: 'a', Échéance: '6 octobre 2026', Statut: 'Fait', Matière: 'Arte' }]))) === JSON.stringify({ title: 'Titre', date: 'Échéance', status: 'Statut', priority: null, kind: null, course: 'Matière', description: null }));
mirar('una que se llama «Límite»', n.guessMapping(tabla([{ Nombre: 'a', Límite: '06/10/2026' }])).date === 'Límite');

const rango = lee([{ Nombre: 'Feria', Fecha: '6 de octubre de 2026 15:30 → 8 de octubre de 2026 18:00' }])[0];
mirar('un rango con sus horas', rango.startDate === '2026-10-06' && rango.date === '2026-10-08' && rango.startTime === '15:30' && rango.time === '18:00', rango);
mirar('una fecha que no se entiende se puede decir', lee([{ Nombre: 'x', Fecha: '6 de octubre de 2026' }, { Nombre: 'y', Fecha: 'la semana que viene' }]).filter((i) => i.oddDate).map((i) => i.oddDate).join() === 'la semana que viene');

const pagina = '# Ensayo\n\nEstado: Hecho\nFecha: 6 de octubre de 2026\n\nTema: la independencia\nMás texto';
mirar('de una página se van sus propiedades y no lo que escribió la persona', n.pageBody(pagina, ['Nombre', 'Estado', 'Fecha']) === 'Tema: la independencia\nMás texto', n.pageBody(pagina, ['Nombre', 'Estado', 'Fecha']));
mirar('y sin propiedades, nada', n.pageBody('# Ensayo\n\nTema: la independencia', ['Estado']) === 'Tema: la independencia');

const filas = lee([
  { Nombre: 'Leer', Fecha: '2026-10-06', Asignatura: 'Historia' }, { Nombre: 'Leer', Fecha: '2026-10-06', Asignatura: 'Arte' }, { Nombre: 'Leer', Fecha: '2026-10-06', Asignatura: 'Arte' },
  { Nombre: 'Ensayo', Fecha: '2026-10-09', Asignatura: 'Historia' }, { Nombre: 'Borrada', Fecha: '2026-10-10', Asignatura: '' }, { Nombre: 'Nueva', Fecha: '', Asignatura: '' },
]);
const dice = (aqui, antes) => [...n.findDuplicates(filas, 'tasks', aqui, antes).values()].map((d) => d ?? '-').join();
const h = (t, f, c) => n.notionFingerprint('tasks', t, f, c);
mirar('dos iguales de cursos distintos son dos; repetida en el archivo, una', dice([], []) === '-,-,file,-,-,-', dice([], []));
mirar('lo que ya está, lo que cambió de fecha y lo que se borró', dice([h('Leer', '2026-10-06', 'Historia'), h('Ensayo', '2026-10-07', 'Historia')], ['t|borrada|2026-10-10']) === 'frame,-,file,moved,before,-', dice([h('Leer', '2026-10-06', 'Historia'), h('Ensayo', '2026-10-07', 'Historia')], ['t|borrada|2026-10-10']));
terminar();
