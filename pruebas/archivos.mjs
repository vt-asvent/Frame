// «Sincronizar datos» visto desde la página (src/lib/sync-files.ts): lo que el programa le encarga con la lista de canciones, y
// seguir con el permiso de Drive que ya tenía una versión anterior. El reparto en sí se prueba en Rust (comun/src/reparto).
import { cargar, guardado, navegador } from './modulo.mjs';

navegador();
let mal = 0;
const mirar = (que, bien, visto) => { if (!bien) mal++; console.log(`${bien ? '  bien' : '✗ MAL '} ${que}${bien ? '' : ` → ${JSON.stringify(visto)}`}`); };
const ANA = '00000000-0000-4000-8000-000000000001', BETO = '00000000-0000-4000-8000-000000000002';
const pone = (k, v) => guardado.set(k, JSON.stringify(v)), lee = (k) => JSON.parse(guardado.get(k) ?? 'null');

const llamadas = [], avisos = [];
/** Un correo de Google: el Drive es el de la cuenta. (Partido, para que no parezca el de nadie.) */
const GMAIL = '@gmail.com';
const APAGADO = { on: false }, ENCENDIDO = { on: true, email: `ana${GMAIL}`, state: 'ok', down: 0, wait: 0, up: 0, wifi: 0, devices: [], jobs: 0 };
/** El programa: qué contesta a cada orden. */
let ordenes = {};
globalThis.__invoke = async (orden, datos) => { llamadas.push([orden, datos]); return ordenes[orden]?.(datos) ?? null; };
const oyentes = {};
globalThis.__listen = async (que, f) => { oyentes[que] = f; return () => delete oyentes[que]; };
globalThis.__toast = (t) => avisos.push(t);
globalThis.__borradas = [];
globalThis.indexedDB = { deleteDatabase: (n) => { globalThis.__borradas.push(n); const r = {}; queueMicrotask(() => r.onsuccess?.()); return r; } };

const m = await cargar(`export { startSyncFiles, syncFiles, setPlaying, hadDrive, turnOnSyncFiles } from '@/lib/sync-files'; export { songKeyIn, rememberSongKeys } from '@/lib/song-keys'; export { deliverPeerMessage, setPeerSender } from '@/lib/sync-peers';`, {
  falsos: {
    react: `export const useSyncExternalStore = (_, g) => g(); export const useMemo = (f) => f();`,
    '@tauri-apps/api/core': `export const isTauri = () => true; export const invoke = (...a) => globalThis.__invoke(...a);`,
    '@tauri-apps/api/event': `export const listen = (q, f) => globalThis.__listen(q, f);`,
    '@/hooks/use-toast': `export const toast = (t) => globalThis.__toast(t); export const noteSaveFailure = () => {};`,
    '@/data/move-files': `export const libraryMoved = () => true;`,
    '@/lib/google/auth': `export const driveKey = (correo) => ({ correo, cliente: 'c', secreto: 's' }); export const authorizeDrive = async (correo) => ({ ...driveKey(globalThis.__elige ?? correo), renueva: 'r' });`,
  },
});
const espera = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const cancion = (id, title, mas = {}) => ({ id, title, artist: 'Grupo', album: '', fileName: `${title}.mp3`, duration: 100, seq: 1, owner: ANA, ...mas });

console.log('\nLa lista de canciones');
{
  pone(`songs_${ANA}`, [cancion('a', 'Roi', { isFavorite: true }), cancion('b', 'Otra', { seq: 2 }), cancion('c', 'Repetida', { seq: 3 })]);
  pone(`playlists_${ANA}`, [{ id: 'p', name: 'Mía', songIds: ['b', 'a', 'c'] }]);
  m.rememberSongKeys(ANA, lee(`songs_${ANA}`));
  let encargos = [
    { n: 1, what: 'add', id: 'n', data: { title: 'Nueva', artist: 'Grupo', album: 'Disco', fileName: 'Roi.mp3', duration: 90, seq: 0 } },
    { n: 2, what: 'add', id: 'a', data: { title: 'Roi (en vivo)', artist: 'Grupo', album: null, fileName: 'x.mp3', duration: 101, seq: 9 } },
    { n: 3, what: 'remove', id: 'b', data: null },
    { n: 4, what: 'rename', id: 'c', data: 'c-de-todos' },
    { n: 5, what: 'copy', id: 'd', data: 'C:\\Documentos\\Frame\\Corregidos\\Ensayo.docx' },
  ];
  ordenes = { sync_files_user: () => ENCENDIDO, sync_files_jobs: () => encargos, sync_files_done: ({ jobs }) => { encargos = encargos.filter((e) => !jobs.includes(e.n)); } };
  m.setPlaying('c');
  const parar = m.startSyncFiles(ANA, `ana${GMAIL}`);
  await espera();
  mirar('dice quién está, y se sabe cómo va', llamadas[0][1].user === ANA && m.syncFiles().on, llamadas[0]);
  oyentes['sync-files']({ payload: { ...ENCENDIDO, jobs: 5 } });
  await espera();
  const lista = () => lee(`songs_${ANA}`), una = (id) => lista().find((s) => s.id === id);
  mirar('la que llegó entra en su sitio, con un nombre de archivo que no choca', lista()[0].id === 'n' && una('n').fileName === 'Roi (2).mp3' && una('n').owner === ANA, lista());
  mirar('a la que le cambiaron el título conserva lo demás', una('a').title === 'Roi (en vivo)' && una('a').fileName === 'Roi.mp3' && una('a').isFavorite && una('a').seq === 1, una('a'));
  mirar('la borrada se va, y en la playlist queda su clave', !una('b') && lee(`playlists_${ANA}`)[0].songIds[0] === 'k:otra\u001fgrupo', lee(`playlists_${ANA}`));
  mirar('la que suena no cambia de nombre todavía', !!una('c') && encargos.map((e) => e.n).join() === '4', encargos);
  mirar('del documento se dice dónde quedó', avisos.length === 1 && avisos[0].description.includes('Corregidos'), avisos);
  m.setPlaying(null);
  oyentes['sync-files']({ payload: { ...ENCENDIDO, jobs: 1 } });
  await espera();
  mirar('y al acabar, sí: también en la playlist', !una('c') && una('c-de-todos').title === 'Repetida' && lee(`playlists_${ANA}`)[0].songIds[2] === 'c-de-todos' && encargos.length === 0, lee(`playlists_${ANA}`));

  const dichos = [];
  m.setPeerSender((x) => dichos.push(x));
  oyentes['sync-files-told']({});
  mirar('lo que sube se dice a los demás dispositivos', dichos.length === 1 && dichos[0].t === 'files');
  llamadas.length = 0;
  m.deliverPeerMessage({ t: 'files' });
  await espera();
  mirar('y si lo dice otro, aquí se mira', llamadas.some(([o]) => o === 'sync_files_now'), llamadas);
  parar();
  await espera();
  mirar('al salir, se para', llamadas.at(-1)[0] === 'sync_files_user' && llamadas.at(-1)[1].user === null && m.syncFiles() === null);
}

console.log('\nEl permiso que ya tenía una versión anterior');
{
  const probar = async (conexion, status = APAGADO) => {
    llamadas.length = 0;
    pone('frameExt:frame.vieja:connection', conexion);
    pone('frameExt:frame.vieja:otra', 1);
    pone('frameExt:frame.ia:algo', 1);
    ordenes = { sync_files_user: () => status, sync_files_inherit: ({ key }) => (key ? ENCENDIDO : null) };
    const parar = m.startSyncFiles(ANA, `ana${GMAIL}`);
    await espera();
    const ofrecido = m.hadDrive();
    if (ofrecido && !llamadas.some(([o]) => o === 'sync_files_inherit')) await m.turnOnSyncFiles(ANA, `ana${GMAIL}`);
    const visto = { ofrecido, pidio: llamadas.some(([o]) => o === 'sync_files_on'), heredo: llamadas.find(([o]) => o === 'sync_files_inherit')?.[1], on: m.syncFiles().on, queda: guardado.has('frameExt:frame.vieja:connection') };
    parar();
    return visto;
  };
  let v = await probar({ owner: ANA, email: `Ana${GMAIL}` });
  mirar('si era el Drive de esta cuenta, al activarlo se sigue con él sin volver a pedirlo', v.ofrecido && !v.pidio && v.on && v.heredo.key.correo === `ana${GMAIL}` && v.heredo.from === 'frame.vieja' && !v.queda, v);
  mirar('lo de las extensiones que siguen no se toca', guardado.has('frameExt:frame.ia:algo') && globalThis.__borradas.join() === 'frameExt:frame.vieja', globalThis.__borradas);
  v = await probar({ owner: ANA, email: `otra${GMAIL}` });
  mirar('si era otro Drive, se olvida', !v.ofrecido && !v.on && v.heredo.key === null && !v.queda, v);
  v = await probar({ owner: BETO, email: `ana${GMAIL}` });
  mirar('si era de otra persona de este equipo, la espera a ella', !v.ofrecido && !v.on && !v.heredo && v.queda, v);
}

console.log('\nEncenderlo');
{
  llamadas.length = 0;
  ordenes = { sync_files_on: () => ENCENDIDO };
  await m.turnOnSyncFiles(ANA, `ana${GMAIL}`);
  mirar('la llave va al programa', llamadas[0][0] === 'sync_files_on' && llamadas[0][1].key.renueva === 'r', llamadas);
  globalThis.__elige = `otra${GMAIL}`;
  llamadas.length = 0;
  const no = await m.turnOnSyncFiles(ANA, `ana${GMAIL}`).then(() => '', (e) => e.message);
  mirar('con otra cuenta de Google, no: cada dispositivo tendría un Drive', no.includes(`ana${GMAIL}`) && llamadas.length === 0, no);
  await m.turnOnSyncFiles(BETO, 'beto@ejemplo.org');
  mirar('quien entró con un correo que no es de Google elige el que quiera', llamadas[0][0] === 'sync_files_on', llamadas);
}
console.log(mal ? `\n${mal} MAL` : '\nTodo bien');
process.exit(mal ? 1 : 0);
