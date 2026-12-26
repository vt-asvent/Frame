// Juntar dos versiones que cambiaron a la vez (src/lib/record-merge.ts): campo por campo y párrafo por párrafo.
//   node pruebas/juntar.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(os.tmpdir(), 'frame-juntar-'));
await build({ entryPoints: [path.join(raiz, 'src/lib/record-merge.ts')], outfile: path.join(dir, 'm.mjs'), bundle: true, format: 'esm', logLevel: 'error' });
const { join, joinText } = await import(pathToFileURL(path.join(dir, 'm.mjs')));
rmSync(dir, { recursive: true, force: true });
let mal = 0;
const es = (que, sale, debe) => { const a = JSON.stringify(sale), b = JSON.stringify(debe); if (a !== b) { mal++; console.log(`✗ ${que}\n   sale ${a}\n   debe ${b}`); } else console.log(`  bien  ${que}`); };
const B = 'uno\ndos\ntres\ncuatro\ncinco';
es('cambian párrafos distintos', joinText(B, 'uno\nDOS\ntres\ncuatro\ncinco', 'uno\ndos\ntres\ncuatro\nCINCO'), 'uno\nDOS\ntres\ncuatro\nCINCO');
es('al revés', joinText(B, 'uno\ndos\ntres\ncuatro\nCINCO', 'uno\nDOS\ntres\ncuatro\ncinco'), 'uno\nDOS\ntres\ncuatro\nCINCO');
es('los dos añaden al final', joinText(B, B + '\nsiete', B + '\nseis'), B + '\nsiete\nseis');
es('los dos añaden al principio', joinText(B, 'cero\n' + B, 'antes\n' + B), 'cero\nantes\n' + B);
es('uno borra un párrafo y el otro añade', joinText(B, 'uno\ntres\ncuatro\ncinco', B + '\nseis'), 'uno\ntres\ncuatro\ncinco\nseis');
es('uno borra todo y el otro añade: lo nuevo queda', joinText(B, '', B + '\nseis'), '\nseis');
es('el mismo párrafo: quedan los dos', joinText(B, 'uno\nDOS\ntres\ncuatro\ncinco', 'uno\ndos y medio\ntres\ncuatro\ncinco'), 'uno\nDOS\ndos y medio\ntres\ncuatro\ncinco');
es('lo mismo en los dos: una vez', joinText(B, 'uno\nDOS\ntres\ncuatro\ncinco', 'uno\nDOS\ntres\ncuatro\nCINCO'), 'uno\nDOS\ntres\ncuatro\nCINCO');
es('sin nada antes', joinText('', 'aquí', 'allí'), 'aquí\nallí');
es('contiguos', joinText('a\nb\nc\nd', 'a\nB\nc\nd', 'a\nb\nC\nd'), 'a\nB\nC\nd');
es('dos añaden en el mismo hueco del medio', joinText('a\nb', 'a\nx\nb', 'a\ny\nb'), 'a\nx\ny\nb');
const t = { id: 't', name: 'Ensayo', description: '', dueDate: null, order: 3, progress: 10, attachments: [{ id: 'a', label: 'A' }] };
es('campos distintos', join(t, { ...t, dueDate: '2027-01-03' }, { ...t, description: 'larga' }), { ...t, description: 'larga', dueDate: '2027-01-03' });
es('el mismo campo: el más reciente', join(t, { ...t, name: 'B' }, { ...t, name: 'C' }).name, 'B');
es('adjuntos de los dos', join(t, { ...t, attachments: [...t.attachments, { id: 'b' }] }, { ...t, attachments: [{ id: 'c' }] }).attachments, [{ id: 'c' }, { id: 'b' }]);
es('cursos de una colección', join({ courseIds: ['a', 'b'] }, { courseIds: ['a', 'b', 'c'] }, { courseIds: ['b', 'd'] }).courseIds, ['b', 'd', 'c']);
es('contadores', join({ c1: 10 }, { c1: 12 }, { c1: 13, c2: 1 }, 'completedTasksByCourse'), { c1: 15, c2: 1 });
es('contador suelto', join(10, 12, 13, 'completedTasks'), 15);
es('un campo quitado', join({ id: 1, url: 'x', n: 1 }, { id: 1, n: 1 }, { id: 1, url: 'x', n: 2 }), { id: 1, n: 2 });
es('hora de una sesión, todo junto', join({ startTime: 1, endTime: 2, duration: 1, notes: 'a' }, { startTime: 1, endTime: 5, duration: 4, notes: 'a' }, { startTime: 0, endTime: 2, duration: 2, notes: 'a\nb' }), { startTime: 1, endTime: 5, duration: 4, notes: 'a\nb' });
es('sin versión anterior, campo por campo', join(undefined, { id: 1, a: 1 }, { id: 1, b: 2 }), { id: 1, a: 1, b: 2 });
// Al azar: nada de lo añadido por ninguno se pierde, y da igual en qué orden lleguen (salvo quién manda).
let azar = 7; const r = (n) => (azar = (azar * 1103515245 + 12345) & 0x7fffffff) % n; let perdido = 0;
for (let i = 0; i < 20000; i++) { const base = Array.from({ length: r(6) }, (_, k) => `b${k}`); const cambia = (de, m) => { const x = [...de]; for (let j = 0; j <= r(3); j++) { const q = r(3); if (q === 0) x.splice(r(x.length + 1), 0, `${m}${i}-${j}`); else if (q === 1 && x.length) x.splice(r(x.length), 1); else if (x.length) x[r(x.length)] = `${m}${i}-${j}`; } return x; };
  const w = cambia(base, 'w'), l = cambia(base, 'l'); const sale = joinText(base.join('\n'), w.join('\n'), l.join('\n')).split('\n'); for (const x of [...w, ...l]) if (!base.includes(x) && x !== '' && !sale.includes(x)) { if (!perdido++) console.log('perdido', JSON.stringify({ base, w, l, sale, x })); } }
es('20 000 textos al azar: nada de lo escrito se pierde', perdido, 0);
console.log(mal ? `${mal} mal` : 'Todo bien');
process.exit(mal ? 1 : 0);
