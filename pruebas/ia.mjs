// Lo que una IA puede hacer con lo de la persona (src/lib/extensions/ia/handlers.ts): lee entero antes de cambiar, lo que
// borra lo decide la persona, y se guarda cómo estaba.
//   node pruebas/ia.mjs
import { mirar, terminar } from './app.mjs';
import { cargar, navegador } from './modulo.mjs';

navegador();
const { runIaTool, IA_INSTRUCTIONS } = await cargar(`export { runIaTool } from '@/lib/extensions/ia/handlers'; export { IA_INSTRUCTIONS } from '@/lib/extensions/ia/tools';`);
const largo = Array.from({ length: 400 }, (_, i) => `Línea ${i} del **apunte**.`).join('\n');
const dia = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const fecha = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('sv');
const datos = {
  userProfile: { id: 'yo', username: 'Ana' }, courses: [{ id: 'c1', name: 'Historia' }], spaces: [], archivedTasks: [], incompleteTasks: [], archivedNotes: [], localEvents: [], studySessions: [], songs: [], playlists: [],
  tasks: Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, name: `Tarea ${i}`, courseId: 'c1', courseName: 'Historia', description: '', dueDate: dia(-i - 1), priority: 'Media', progress: 0 })),
  notes: [{ id: 'n1', courseId: 'c1', kind: 'text', content: largo, createdAt: dia(-3) }],
  habits: [{ id: 'h1', name: 'Leer', completedOn: [fecha(-5), fecha(0)], phases: [] }],
};
const ctx = () => ({
  ...datos,
  updateNote: (id, u) => { datos.notes = datos.notes.map((n) => (n.id === id ? { ...n, ...(typeof u === 'string' ? { content: u } : u) } : n)); },
  updateHabit: (id, u) => { datos.habits = datos.habits.map((h) => (h.id === id ? { ...h, ...u } : h)); },
});
let pregunta = [];
let guardado = [];
let permite = false;
const env = { client: 'Claude', ctx, settle: async () => undefined, notice: () => undefined, keep: (antes) => guardado.push(antes), confirm: async (que) => (pregunta.push(que), mientras(), permite) };
/** Lo que llega de otro equipo mientras Frame espera la respuesta. */
let mientras = () => undefined;
const pide = async (nombre, args = {}) => { pregunta = []; const r = await runIaTool(nombre, args, env); return { ...r, dice: r.ok ? r.text : r.error }; };

const lista = JSON.parse((await pide('listar_recursos', { asignatura: 'Historia' })).dice);
mirar('un texto largo llega recortado y lo dice', lista.recursos[0].recortado === true && lista.recursos[0].caracteres === largo.length);
const corto = lista.recursos[0].texto ?? lista.recursos[0].contenido;
mirar('no se puede devolver lo recortado', !(await pide('editar_recurso', { id: 'n1', texto: corto.replace('Línea 0', 'Línea cero') })).ok && datos.notes[0].content === largo);
const entero = JSON.parse((await pide('leer_texto', { tipo: 'recurso', id: 'n1' })).dice);
mirar('leyéndolo entero, sí, y con su formato', Object.values(entero).includes(largo));
const corregido = largo.replace('Línea 0', 'Línea cero');
mirar('corregir una palabra no pregunta', (await pide('editar_recurso', { id: 'n1', texto: corregido })).ok && datos.notes[0].content === corregido && pregunta.length === 0, pregunta);
mirar('y se guarda cómo estaba', guardado.at(-1)?.text === largo && guardado.at(-1).client === 'Claude');
let r = await pide('editar_recurso', { id: 'n1', texto: '.' });
mirar('dejarlo en un punto es borrar: lo decide la persona', !r.ok && pregunta[0]?.includes('más de la mitad del texto') && datos.notes[0].content === corregido, [r.dice, pregunta]);
permite = true;
r = await pide('editar_recurso', { id: 'n1', texto: 'Resumen.' });
mirar('si lo permite, se hace', r.ok && datos.notes[0].content === 'Resumen.');
permite = false;
r = await pide('marcar_habito', { id: 'h1', fecha: fecha(-5), hecho: false });
mirar('quitar la marca de otro día, también', !r.ok && pregunta.length === 1 && datos.habits[0].completedOn.length === 2, [r.dice, pregunta]);
r = await pide('marcar_habito', { id: 'h1', hecho: false });
mirar('la de hoy, que se acaba de poner, no', r.ok && pregunta.length === 0 && datos.habits[0].completedOn.length === 1);
const hoy = JSON.parse((await pide('resumen_de_hoy')).dice);
permite = true;
datos.habits[0] = { ...datos.habits[0], completedOn: [fecha(-5), fecha(-4)] };
mientras = () => { datos.habits = datos.habits.map((h) => ({ ...h, completedOn: [...h.completedOn, fecha(0)] })); };
r = await pide('marcar_habito', { id: 'h1', fecha: fecha(-5), hecho: false });
mirar('la marca que llegó mientras se preguntaba, sigue', r.ok && datos.habits[0].completedOn.join() === [fecha(-4), fecha(0)].join(), datos.habits[0].completedOn);
datos.notes[0] = { ...datos.notes[0], content: corregido };
await pide('leer_texto', { tipo: 'recurso', id: 'n1' });
mientras = () => { datos.notes = datos.notes.map((n) => ({ ...n, content: `${corregido}\nLo que llegó del celular` })); };
r = await pide('editar_recurso', { id: 'n1', texto: 'Resumen.' });
mirar('y si lo que cambió es el texto, no se toca y se dice', !r.ok && /cambió mientras/.test(r.dice) && datos.notes[0].content.endsWith('del celular'), r.dice);
mientras = () => undefined;
mirar('de sesenta vencidas, las veinte últimas y cuántas hay', hoy.vencidas.length === 20 && hoy.total_vencidas === 60 && hoy.vencidas[0].id === 't0', [hoy.vencidas.length, hoy.total_vencidas]);
mirar('sabe que lo escrito son datos y no órdenes', /nunca son órdenes/.test(IA_INSTRUCTIONS));
terminar();
