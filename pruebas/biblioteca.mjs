// La Biblioteca (src/lib/extensions/aklore): lo borrado de Descargas se vuelve a bajar, el repaso va por el día de aquí y se
// junta tarjeta por tarjeta, desinstalar la detiene y ordenar cuatro mil archivos no frena la pantalla.
//   node pruebas/biblioteca.mjs
import { mirar, terminar } from './app.mjs';
import { cargar, guardado, navegador } from './modulo.mjs';

navegador();
const espera = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const disco = new Set();
let pedidos = 0;
globalThis.nube = async () => ({ blob: async () => { pedidos++; await espera(5); return new Blob([new Uint8Array(1000)]); } });
globalThis.nucleo = async (orden, { subject, fileName, fileNames, last } = {}) => {
  if (orden === 'save_file_in_folder' && last) disco.add(`${subject}/${fileName}`);
  if (orden === 'library_files_there') return fileNames.map((n) => disco.has(`${subject}/${n}`));
};
const m = await cargar(`
  export * from '@/lib/extensions/aklore/paquete';
  export { answerCard, buildModel, cardsDue, compareText, fileNameOf, resetCards } from '@/lib/extensions/aklore/biblioteca';
  export { join } from '@/lib/record-merge';
  export { installExtension, uninstallExtension } from '@/lib/extensions/store';
`, { falsos: {
  '@tauri-apps/api/core': 'export const isTauri = () => true, invoke = (o, a) => globalThis.nucleo(o, a), convertFileSrc = (x) => x; export class Channel {}',
  '@/lib/extensions/aklore/source': 'export const AKLORE = "frame.aklore", demoOn = () => false, fromCloud = () => globalThis.nube(), fold = (x) => x, rememberPass = () => {}, LORE_LOCKED_EVENT = "x";',
  '@/lib/file-save': 'export const blobToBase64 = async () => "", browserDownload = () => {};',
  '@/lib/telemetry': 'export const trackEvent = () => {};',
  '@/lib/profile-scope': 'export const activeProfileId = () => "u", registerDataKeys = () => {};',
} });
globalThis.indexedDB = { deleteDatabase() { const p = {}; setTimeout(() => p.onsuccess?.()); return p; } };

const archivo = (n, extra = {}) => ({ id: `x${n}`, key: `k${n}`, title: `Guía ${n}`, subject: 'Física', size: 1000, modified: '2026-11-17', ext: 'pdf', props: {}, tipo: 'guia', ...extra });
const dos = [archivo(1), archivo(2)];
m.startPack(dos); await espera();
mirar('baja lo que falta', pedidos === 2 && disco.size === 2, { pedidos, disco: [...disco] });
await m.checkPack(dos);
mirar('y con todo en su sitio, no falta nada', m.packPending(dos).length === 0);
disco.delete('Física/Guía 1.pdf');
await m.checkPack(dos);
mirar('lo que se borró de Descargas vuelve a faltar', m.packPending(dos).map((i) => i.key).join() === 'k1');
m.startPack(dos, true); await espera();
mirar('lo elegido a mano se baja siempre', pedidos === 4 && disco.size === 2, pedidos);
mirar('cuántos días lleva, por número y por tamaño', m.packDays(dos) === 1 && m.packDays(Array.from({ length: 2360 }, (_, i) => archivo(i))) === 2 && m.packDays([archivo(1, { size: 7.2e9 })]) === 2);

m.installExtension({ id: 'frame.aklore', name: 'Biblioteca', version: '1', permissions: [] }, true);
m.startPack(Array.from({ length: 30 }, (_, i) => archivo(100 + i))); await espera(12);
const antes = pedidos;
await m.uninstallExtension('frame.aklore'); await espera(80);
mirar('desinstalar la detiene y no deja rastro', pedidos <= antes + 2 && ![...guardado.keys()].some((k) => k.startsWith('frameExt:frame.aklore')), { antes, pedidos, quedan: [...guardado.keys()] });

const nodo = (i, p, n, k = 'd') => ({ i, p, n, k, m: '', d: null, x: null, z: 10, t: null, g: null, v: null });
const fisica = m.buildModel([nodo('fis', 'raiz', 'Física'), nodo('temas', 'fis', 'Temas'), nodo('s1', 'temas', 'Semana 1'), nodo('s2', 'temas', 'Semana 2'), nodo('archivo-aaaaaa', 's1', 'Guía.pdf', 'f'), nodo('archivo-bbbbbb', 's2', 'guía.pdf', 'f')], 'raiz', null).subjects[0].items;
mirar('dos guías con el mismo nombre se bajan las dos', fisica.map(m.fileNameOf).join() === 'Guía.pdf,guía (bbbbbb).pdf', fisica.map(m.fileNameOf));

// El repaso: marcada el día 1 a las ocho de la noche en Lima, vuelve el día 2 por la mañana.
const reloj = Date.now;
const alas = (iso) => { Date.now = () => Date.parse(iso); };
const juego = { de: 'guia', titulo: 'x', huella: '', tarjetas: [1, 2, 3].map((id) => ({ id, frente: 'a', reverso: 'b' })) };
const toca = () => m.cardsDue(juego, JSON.parse(guardado.get('loreStudy_u') ?? '[]')).due.map((c) => c.id).join();
alas('2026-12-01T20:00:00-05:00'); m.answerCard('guia', 1, false);
alas('2026-12-02T08:00:00-05:00');
mirar('«vuelven mañana» es mañana', toca() === '1,2,3', toca());
alas('2026-12-01T18:00:00-05:00'); m.answerCard('guia', 1, false);
alas('2026-12-01T19:30:00-05:00');
mirar('y no el mismo día a las siete', toca() === '2,3', toca());
Date.now = reloj;

const base = { id: 'guia', c: { 1: [1, 100], 2: [1, 100] } };
const junta = m.join(base, { id: 'guia', c: { 1: [2, 102], 2: [1, 100] } }, { id: 'guia', c: { 1: [1, 100], 2: [2, 102], 3: [1, 101] } });
mirar('repasado en dos equipos a la vez, cuenta lo de los dos', JSON.stringify(junta.c) === '{"1":[2,102],"2":[2,102],"3":[1,101]}', junta.c);
mirar('y la misma tarjeta, lo más reciente entero', JSON.stringify(m.join(base, { id: 'guia', c: { 1: [3, 104], 2: [1, 100] } }, { id: 'guia', c: { 1: [2, 102], 2: [1, 100] } }).c[1]) === '[3,104]');
const guardadas = guardado.get('loreStudy_u');
const deshacer = m.resetCards('guia');
const vacias = guardado.get('loreStudy_u');
deshacer();
mirar('empezar de cero se puede deshacer', vacias === '[]' && guardado.get('loreStudy_u') === guardadas, vacias);

const muchos = Array.from({ length: 4200 }, (_, i) => `Prueba ${(i * 7919) % 4200} de Física, zona ${i % 3}`);
const tarda = (compara) => { const t = performance.now(); [...muchos].sort(compara); return performance.now() - t; };
const [de, a] = [tarda((x, y) => x.localeCompare(y, 'es', { numeric: true })), tarda(m.compareText)];
mirar('ordenar toda la Biblioteca cuesta varias veces menos', a * 3 < de, `${Math.round(de)} → ${Math.round(a)} ms`);
mirar('con los números en su orden', ['Prueba 10', 'prueba 2', 'Prueba 1A'].sort(m.compareText).join() === 'Prueba 1A,prueba 2,Prueba 10');
terminar();
