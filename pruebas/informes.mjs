// Las cifras de los informes, de «Progreso académico» y de la racha, con los módulos de verdad.
//   node pruebas/informes.mjs            FUENTE=<otra carpeta src> la mira en otra versión
import { build } from 'esbuild';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { mirar, terminar } from './app.mjs';

process.env.TZ = 'America/Lima';
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = process.env.FUENTE ?? path.join(raiz, 'src');
const dir = mkdtempSync(path.join(os.tmpdir(), 'frame-informes-'));
const usa = (nombre, ruta) => (existsSync(path.join(src, `${ruta}.ts`)) ? `export * as ${nombre} from '@/${ruta}';` : `export const ${nombre} = {};`);
await build({
  stdin: { contents: [usa('rend', 'lib/performance-report'), usa('pend', 'lib/pending-report'), usa('doc', 'lib/report-doc'), usa('metricas', 'lib/academic-metrics'), usa('metas', 'data/goals'), usa('notas', 'data/grades')].join('\n'), resolveDir: raiz, loader: 'ts' },
  outfile: path.join(dir, 'm.mjs'), bundle: true, format: 'esm', platform: 'browser', logLevel: 'error', jsx: 'automatic', nodePaths: [path.join(raiz, 'node_modules')], alias: { '@': src },
  define: { __ANDROID__: 'false', __APP_VERSION__: '"0"', __BUILD_DATE__: '""', 'import.meta.env': '{}' },
});
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
globalThis.window = Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} });
globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, documentElement: { dataset: {}, setAttribute() {} } };
const Fecha = Date;
let ahora = new Fecha('2026-12-24T22:00:00').getTime();
globalThis.Date = class extends Fecha { constructor(...x) { if (x.length) super(...x); else super(ahora); } static now() { return ahora; } };
const { rend, pend, doc, metricas, metas, notas } = await import(pathToFileURL(path.join(dir, 'm.mjs')));
rmSync(dir, { recursive: true, force: true });

const METAS = { monday: 240, tuesday: 90, wednesday: 240, thursday: 90, friday: 240, saturday: 120, sunday: 360 };
const DIAS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** El texto del documento dentro del .docx. */
const palabra = async (m) => {
  const zip = Buffer.from(await (await doc.renderDocxBlobPacked(m)).arrayBuffer());
  for (let i = zip.indexOf('PK\x01\x02', 0, 'latin1'); i >= 0; i = zip.indexOf('PK\x01\x02', i + 4, 'latin1')) {
    if (zip.toString('utf8', i + 46, i + 46 + zip.readUInt16LE(i + 28)) !== 'word/document.xml') continue;
    const de = zip.readUInt32LE(i + 42);
    const trozo = zip.subarray(de + 30 + zip.readUInt16LE(de + 26) + zip.readUInt16LE(de + 28)).subarray(0, zip.readUInt32LE(i + 20));
    return (zip.readUInt16LE(i + 10) ? inflateRawSync(trozo) : trozo).toString('utf8');
  }
  return '';
};
let n = 0;
const sesion = (fin, min, mas = {}) => { const f = new Date(fin); return { id: `s${n++}`, startTime: new Date(f - min * 60_000).toISOString(), endTime: f.toISOString(), duration: min, durationSec: min * 60, mode: 'tiempo', perception: 0, subjects: ['Física'], ...mas }; };
const tarea = (id, vence, mas = {}) => ({ id, name: id, description: '', courseId: 'c1', courseName: 'Física', dueDate: vence ? new Date(`${vence}T12:00:00`).toISOString() : null, priority: 'Alta', progress: 0, ...mas });
const hecha = (id, vence, dia, mas = {}) => tarea(id, vence, { progress: 100, archivedAt: new Date(`${dia}T18:00:00`).toISOString(), ...mas });
const base = { studentName: 'Ana', sessions: [], tasks: [], archivedTasks: [], incompleteTasks: [], courses: [{ id: 'c1', name: 'Física' }], spaces: [], performances: [], studyGoals: METAS };
const informe = (scope, dia, datos) => { const d = rend.buildReport({ ...base, ...datos, scope, reference: new Date(`${dia}T12:00:00`) }); return { d, m: rend.buildPerformanceDoc(d) }; };
const kpi = (m, nombre) => m.blocks.find((b) => b.kind === 'kpis').items.find((i) => i.label === nombre);
const lee = (m) => m.blocks.filter((b) => b.kind === 'callout' || b.kind === 'paragraph').map((b) => b.text).join(' ');
const embudo = (m) => m.blocks.find((b) => b.kind === 'funnel').steps.map((s) => s.value).join();
const barras = (m) => m.blocks.find((b) => b.kind === 'bars');
/** «Progreso académico», con lo que cada versión le pase. */
const pantalla = (dia, hasta, { studySessions = [], archivedTasks = [], tasks = [], performances = [], goals = METAS } = {}) => {
  const [a, b] = [new Date(`${dia}T00:00:00`), new Date(`${hasta}T23:59:59`)];
  const indice = metricas.buildDayIndex.length === 4 ? metricas.buildDayIndex(studySessions, archivedTasks, tasks, []) : metricas.buildDayIndex(studySessions, archivedTasks, []);
  return metricas.computeMetrics(indice, a, b, { studyGoals: goals, goalOf: metas.goalsByDay?.(goals, performances), since: metas.studySince?.(studySessions), activeHabits: [], performances });
};

// Desde el 10 de noviembre, cada día su meta entera.
const cumplidas = [];
for (let d = new Date('2026-11-10T20:00:00'); d <= new Date(); d = new Date(+d + 86_400_000)) cumplidas.push(sesion(d, METAS[DIAS[d.getDay()]]));
{
  const { m } = informe('anio', '2026-12-24', { sessions: cumplidas });
  mirar('los días de antes de usar Frame no son meta incumplida', kpi(m, 'Cumplimiento de meta').value === '100 %' && kpi(m, 'Cumplimiento de meta').note === '45 de 45 días con meta cumplida', `${kpi(m, 'Cumplimiento de meta').value} · ${kpi(m, 'Cumplimiento de meta').note}`);
  mirar('y el informe lo dice', lee(m).includes('El registro empieza el 10 de noviembre de 2026'));
  mirar('los días con estudio, sobre los que cuentan', kpi(m, 'Días con estudio').value === '45 / 45', kpi(m, 'Días con estudio').value);
  mirar('el anual no habla de una meta diaria que no dibuja', !barras(m).legend && !/d[ií]a/.test(barras(m).caption), `${barras(m).caption} · ${barras(m).legend}`);
  const nov = informe('mes', '2026-11-15', { sessions: cumplidas }).m;
  mirar('ni en el mes del alta', kpi(nov, 'Cumplimiento de meta').value === '100 %', kpi(nov, 'Cumplimiento de meta').value);
  const oct = informe('mes', '2026-10-15', { sessions: cumplidas }).m;
  mirar('ni en uno de antes', kpi(oct, 'Cumplimiento de meta').value === '—' && kpi(oct, 'Cumplimiento de meta').note !== 'sin metas configuradas');
  const p = pantalla('2026-11-01', '2026-11-30', { studySessions: cumplidas });
  mirar('en pantalla, lo mismo', Math.round(p.goalCompliance) === 100 && p.daysMeetingGoal === 21 && p.elapsedDays === 21, `${p.goalCompliance} · ${p.daysMeetingGoal}/${p.elapsedDays}`);
}
{
  const tres = [1, 2, 3].map((d) => sesion(`2026-12-0${d}T20:00:00`, 100));
  const antes = [sesion('2026-01-05T20:00:00', 10)];
  ahora = new Fecha('2026-12-03T22:00:00').getTime();
  const { m } = informe('mes', '2026-12-03', { sessions: [...antes, ...tres] });
  mirar('el día 3 se divide entre 3', kpi(m, 'Días con estudio').value === '3 / 3', kpi(m, 'Días con estudio').value);
  ahora = new Fecha('2026-12-24T22:00:00').getTime();
}
{
  const vencidas = Array.from({ length: 20 }, (_, i) => tarea(`v${i}`, `2026-12-0${(i % 9) + 1}`));
  const datos = { sessions: cumplidas, archivedTasks: [hecha('a', '2026-12-10', '2026-12-09'), hecha('b', '2026-12-12', '2026-12-12')], tasks: vencidas };
  const { m } = informe('mes', '2026-12-24', datos);
  mirar('dos a tiempo y veinte vencidas no es un 100 % de puntualidad', kpi(m, 'Puntualidad').value === '9 %' && kpi(m, 'Puntualidad').note.includes('20'), `${kpi(m, 'Puntualidad').value} · ${kpi(m, 'Puntualidad').note}`);
  mirar('y la lectura lo cuenta', lee(m).includes('Vencieron sin entregarse: 20'));
  const p = pantalla('2026-12-01', '2026-12-31', { studySessions: cumplidas, archivedTasks: datos.archivedTasks, tasks: vencidas });
  mirar('en pantalla, lo mismo', Math.round(p.punctuality) === 9 && p.tasksWithDue === 22, `${p.punctuality} · ${p.tasksOnTime}/${p.tasksWithDue}`);
  mirar('las no completadas se dicen', lee(informe('mes', '2026-12-24', { ...datos, incompleteTasks: [hecha('x', null, '2026-12-05', { outcome: 'incomplete' })] }).m).includes('Dadas por no completadas: 1'));
}
{
  // Marzo: 5 hechas de 5. Hoy hay 20 pendientes de diciembre, y una de marzo se entregó en abril.
  const marzo = Array.from({ length: 5 }, (_, i) => hecha(`m${i}`, '2026-03-10', '2026-03-09'));
  const hoy = Array.from({ length: 20 }, (_, i) => tarea(`h${i}`, i % 2 ? '2026-12-30' : null));
  const { d, m } = informe('mes', '2026-03-15', { archivedTasks: marzo, tasks: hoy });
  mirar('lo pendiente de hoy no entra en un mes pasado', embudo(m) === '5,5,5,5' && d.pendingTotal === 0, embudo(m));
  const tarde = informe('mes', '2026-03-15', { archivedTasks: [...marzo, hecha('t', '2026-03-20', '2026-04-02')], tasks: hoy });
  mirar('lo que se entregó después, ese mes quedó sin entregar', embudo(tarde.m) === '6,5,5,5' && kpi(tarde.m, 'Puntualidad').value === '83 %' && lee(tarde.m).includes('Pendientes al cierre del periodo: 1'), `${embudo(tarde.m)} · ${kpi(tarde.m, 'Puntualidad').value}`);
  mirar('del mes en curso, todas las de hoy', informe('mes', '2026-12-24', { tasks: hoy }).d.pendingTotal === 20);
}
{
  const sinCurso = informe('mes', '2026-12-24', { sessions: cumplidas, tasks: [tarea('x', null, { courseName: '' })], archivedTasks: [hecha('y', null, '2026-12-05', { courseName: undefined })] }).m;
  const filas = sinCurso.blocks.filter((b) => b.kind === 'table').flatMap((b) => b.rows.map((r) => r[0].text));
  mirar('una tarea sin asignatura no deja una fila sin nombre', filas.filter((f) => f === 'Sin asignatura').length >= 2 && filas.every(Boolean), filas.slice(0, 3).join('|'));
}
{
  // Abril con sus metas; en diciembre se bajan a 30 minutos.
  const abril = Array.from({ length: 30 }, (_, i) => sesion(`2026-04-${String(i + 1).padStart(2, '0')}T20:00:00`, 40));
  const cambiar = metas.changeGoals ?? ((_, nuevas) => nuevas);
  const bajas = Object.fromEntries(DIAS.map((d) => [d, 30]));
  const nuevas = cambiar(METAS, bajas, new Date('2026-12-20T10:00:00'));
  const antes = kpi(informe('mes', '2026-04-10', { sessions: abril }).m, 'Cumplimiento de meta');
  const luego = kpi(informe('mes', '2026-04-10', { sessions: abril, studyGoals: nuevas }).m, 'Cumplimiento de meta');
  mirar('cambiar la meta hoy no reescribe abril', antes.value === luego.value && antes.note === luego.note, `${antes.value} → ${luego.value}`);
  if (metas.goalOf) {
    const dia = (t) => new Date(`${t}T12:00:00`);
    mirar('vale desde el día en que se cambia', metas.goalOf(nuevas, dia('2026-12-19')) === 120 && metas.goalOf(nuevas, dia('2026-12-20')) === 30);
    const otra = metas.changeGoals(nuevas, { ...bajas, sunday: 50 }, new Date('2026-12-20T18:00:00'));
    mirar('dos cambios el mismo día cuentan como uno', otra.before.length === 1 && metas.goalOf(otra, dia('2026-12-19')) === 120 && metas.goalOf(otra, dia('2026-12-20')) === 50);
    const ultima = metas.changeGoals(otra, METAS, new Date('2026-12-23T09:00:00'));
    mirar('y tres épocas, cada una con la suya', [metas.goalOf(ultima, dia('2026-12-18')), metas.goalOf(ultima, dia('2026-12-22')), metas.goalOf(ultima, dia('2026-12-23'))].join() === '240,30,240');
    mirar('guardar las mismas no apunta nada', metas.changeGoals(ultima, METAS) === ultima);
  }
  const dia = '2026-04-05';
  const nota = notas.gradeDay?.(dia, { sessions: [{ subjects: [] }], minutes: 60, focus: 10 }, 60);
  if (nota) mirar('la meta que se guardó con la nota de un día manda', metas.goalsByDay(nuevas, [nota])(new Date(`${dia}T12:00:00`)) === 60);
}
{
  const p = pantalla('2026-12-21', '2026-12-27', { studySessions: [sesion('2026-12-22T10:00:00', 60, { mode: 'rendimiento', perception: 18 }), sesion('2026-12-22T12:00:00', 60)] });
  mirar('la percepción media no se hunde con sesiones sin enfoque', p.avgPerception === 18, p.avgPerception);
  const mucho = [sesion('2026-12-22T20:00:00', 300)];
  const semana = pantalla('2026-12-21', '2026-12-27', { studySessions: mucho });
  const papel = kpi(informe('semana', '2026-12-24', { sessions: mucho }).m, 'Cumplimiento de meta').value;
  mirar('la meta dice lo mismo en la pantalla y en el papel', `${semana.goalCompliance} %` === papel, `${semana.goalCompliance} · ${papel}`);
  const uno = [sesion('2026-12-24T20:00:00', 300)];
  mirar('también cuando pasa de cien', `${pantalla('2026-12-24', '2026-12-24', { studySessions: uno }).goalCompliance} %` === '333 %', pantalla('2026-12-24', '2026-12-24', { studySessions: uno }).goalCompliance);
}
{
  const seis = Array.from({ length: 6 }, (_, i) => tarea(`p${i}`, '2027-02-10'));
  const rango = { start: new Date('2026-12-21T00:00:00'), end: new Date('2026-12-27T23:59:59'), label: 'esta semana' };
  const m = pend.buildPendingReport({ ...base, tasks: seis, range: rango });
  mirar('una semana sin entregas no es «todo culminado»', !lee(m).includes('Todo lo registrado está culminado') && lee(m).includes('Fuera de este periodo quedan por hacer: 6.'), lee(m));
  mirar('sin nada por hacer, sí', lee(pend.buildPendingReport({ ...base, range: rango })).includes('Todo lo registrado está culminado'));
  const con = pend.buildPendingReport({ ...base, tasks: [...seis, tarea('hoy', '2026-12-24')], range: rango });
  mirar('y con alguna, también dice las de fuera', lee(con).includes('Fuera de este periodo quedan por hacer: 6.'));
  const texto = doc.renderDocMarkdown(con);
  mirar('la IA lee la parte de cada uno, no el recuento como si fuera un porcentaje', /\| Alta \| 1 \| 100 % \|/.test(texto), texto.match(/\| Alta .*/)?.[0]);
}
{
  const raro = `${'a'.repeat(239)}😀 y sigue ${String.fromCharCode(0xffff)}${String.fromCharCode(0xfffe)}${String.fromCharCode(0xd83d)}`;
  const m = pend.buildPendingReport({ ...base, tasks: [tarea('t', '2026-12-30', { description: raro })] });
  const cuerpo = await palabra(m);
  mirar('Word abre un informe con caracteres prohibidos', cuerpo.length > 1000 && !/[\uFFFE\uFFFF]/.test(cuerpo) && !cuerpo.includes('\uFFFD'), `${cuerpo.length} · ${[...cuerpo].filter((c) => /[\uFFFD-\uFFFF]/.test(c)).length}`);
  mirar('y el emoji del corte sale entero', cuerpo.includes('😀…'));
  const mes = informe('mes', '2026-12-24', { sessions: cumplidas }).m;
  const marcas = (await palabra(mes)).match(/<w:tcW w:w="30" w:type="dxa"\/><w:shd [^>]*w:fill="1F2430"/g)?.length ?? 0;
  mirar('Word dibuja la marca de la meta que explica', barras(mes).items.filter((i) => i.target !== undefined).length === 31 && marcas === 31, marcas);
}
if (process.env.GUARDAR) for (const [f, m] of [['mes', informe('mes', '2026-12-24', { sessions: cumplidas }).m], ['anio', informe('anio', '2026-12-24', { sessions: cumplidas }).m]]) (await import('node:fs')).writeFileSync(path.join(process.env.GUARDAR, `${f}.docx`), Buffer.from(await (await doc.renderDocxBlobPacked(m)).arrayBuffer()));
terminar();
