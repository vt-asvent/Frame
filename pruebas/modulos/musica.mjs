// Importar música cuando algo va mal, y lo que viene de versiones de antes.
import { ANA, abrir, audio, dataUrl, disco, equipoNuevo, listas, mirar, sembrar, terminar, zona } from './entorno.mjs';

/** Una carpeta con estas canciones, como la da el explorador de Windows. */
const carpeta = (nombres) => ({ kind: 'folder', name: 'Música', files: nombres.map((n) => ({ path: `C:\\Música\\${n}`, rel: n, name: n, size: n.length + 100 })) });
const contenido = new Map();
/** El programa: lee y copia lo elegido (lib.rs, music_read y music_import). */
const programa = (elegido) => ({
  ext_music_folder_scan: () => elegido,
  music_read: ({ path }) => contenido.get(path) ?? Buffer.from(`audio de ${path}`),
  music_picker: ({ method, args }) => (method === 'readBase64' ? { data: Buffer.from(contenido.get(args.uri) ?? `audio de ${args.uri}`).toString('base64') } : {}), // el de Android
  music_import: ({ path = undefined, uri, to }) => {
    path ??= uri; // en Android, una dirección
    if (!elegido.files.some((f) => f.path === path)) throw new Error('Ese archivo no se eligió para importar.');
    if (disco.falla?.('music_import', to)) throw 'No hay espacio libre.';
    const bytes = Buffer.from(`audio de ${path}`);
    disco.archivos.set(to, { bytes, cambio: Date.now() });
    return bytes.length;
  },
});
const nombres = Array.from({ length: 20 }, (_, i) => `Banda - Canción ${String(i).padStart(2, '0')}.mp3`);

zona('Una importación que se detiene y se repite');
{
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { songs: [] }) };
  const app = await abrir();
  globalThis.__ordenes = programa(carpeta(nombres));
  const origen = await app.nativo.scanSourceFolder('mp3');
  mirar('de la carpeta de una extensión también se sabe dónde está cada una', origen.files.every((f) => f.at.startsWith('C:\\Música\\')));
  const plan = await app.importar.planMusicImport(origen, app.canciones.songsOf(ANA));
  let tandas = 0;
  const importar = () => app.importar.storeImportedSongs(plan, app.canciones.songsOf(ANA), ANA, () => {}, async (t) => { if (++tandas === 2) throw new Error('sin espacio'); await app.canciones.addToLibrary(ANA, t); }, () => false);
  mirar('la segunda tanda no cabe: se detiene', await importar().then(() => false, () => true));
  mirar('lo que había entrado, entero; y de la tanda que no entró no queda nada', app.guardado.stored(ANA, 'songs').length === 15 && disco.de(ANA).filter((c) => c.startsWith('cancion/')).length === 15, disco.de(ANA).length);
  const segunda = await importar();
  const mudas = app.canciones.songsOf(ANA).filter((s) => !app.canciones.hasSongAudio(s));
  mirar('al repetirla entran las que faltaban, y las de antes siguen sonando', app.guardado.stored(ANA, 'songs').length === 20 && mudas.length === 0 && segunda.imported === 20 && segunda.skipped.length === 0, [app.guardado.stored(ANA, 'songs').length, mudas.length, segunda.imported, segunda.skipped]);
  // Una de la biblioteca perdió su audio: volver a importarla se lo devuelve.
  const [una] = app.canciones.songsOf(ANA);
  await app.archivos.dropFile('cancion', una.id, ANA);
  await app.importar.storeImportedSongs(await app.importar.planMusicImport(origen, []), app.canciones.songsOf(ANA), ANA, () => {}, async (t) => void (await app.canciones.addToLibrary(ANA, t)), () => false);
  mirar('y a la que perdió su audio se lo devuelve', app.canciones.hasSongAudio(una) && app.guardado.stored(ANA, 'songs').length === 20, app.guardado.stored(ANA, 'songs').length);
}

zona('Canciones elegidas en el explorador');
{
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { songs: [] }) };
  const app = await abrir();
  // El programa solo lee lo último que la persona eligió, y hasta que se le dice que ya está.
  let permiso = null, tanda = 0;
  const elige = () => (permiso = carpeta([1, 2].map((n) => `Banda - Tanda ${tanda} ${n}.mp3`)));
  const conPermiso = (orden) => (datos) => { if (!permiso) throw 'Ese archivo no se eligió para importar.'; return programa(permiso)[orden](datos); };
  globalThis.__ordenes = {
    music_pick: () => elige(),
    music_pick_release: () => void (permiso = null),
    music_read: conPermiso('music_read'), music_import: conPermiso('music_import'),
    music_picker: (x) => (x.method === 'pickFiles' ? { files: elige().files.map((f) => ({ ...f, uri: f.path, path: f.rel, mime: 'audio/mpeg' })) } : programa(permiso).music_picker(x)),
  };
  for (tanda of [1, 2]) {
    const plan = await app.importar.planMusicImport(await app.importar.chooseMusic(false), app.canciones.songsOf(ANA));
    const fin = await app.importar.storeImportedSongs(plan, app.canciones.songsOf(ANA), ANA, () => {}, async (t) => void (await app.canciones.addToLibrary(ANA, t)), () => false);
    await app.importar.dropChosen();
    mirar(`entran las que elige la ${tanda}.ª vez`, fin.imported === 2 && fin.skipped.length === 0 && app.canciones.songsOf(ANA).filter((s) => app.canciones.hasSongAudio(s)).length === 2 * tanda, [fin.imported, fin.skipped]);
  }
  mirar('y al acabar, lo elegido ya no se puede leer', !!process.env.CAPA || permiso === null);
}

zona('Una carpeta que exportó Frame');
{
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { songs: [] }) };
  const app = await abrir();
  const indice = { app: 'Frame', kind: 'music', songs: ['Uno', 'Dos'].map((title, i) => ({ id: `s${i}`, order: i, title, artist: 'Banda', album: '', file: `${title}.mp3`, originalFileName: `${title}.mp3`, isFavorite: i === 0, lyrics: { plain: 'letra vieja, sin tiempos' } })), playlists: [{ name: 'La mía', songIds: ['s1', 's0', 'otra'] }] };
  const elegido = carpeta(['Uno.mp3', 'Dos.mp3', 'frame-musica.json']);
  contenido.set('C:\\Música\\frame-musica.json', Buffer.from(JSON.stringify(indice)));
  globalThis.__ordenes = programa(elegido);
  const origen = await app.nativo.scanSourceFolder('x');
  const importar = async () => app.importar.storeImportedSongs(await app.importar.planMusicImport(origen, app.canciones.songsOf(ANA)), app.canciones.songsOf(ANA), ANA, () => {}, async (t) => void (await app.canciones.addToLibrary(ANA, t)), () => false);
  const { ids } = await importar();
  const suyas = app.canciones.songsOf(ANA);
  const [lista] = (await app.importar.planMusicImport(origen, [])).playlists;
  mirar('con otro id: con el de antes las puede tener, o haber borrado, otro dispositivo; y sus playlists las encuentran', !suyas.some((s) => /^s\d$/.test(s.id)) && lista.songIds.map((id) => suyas.find((s) => s.id === ids.get(id))?.title).join() === 'Dos,Uno', [suyas.map((s) => s.id), lista, [...ids]]);
  mirar('entran, y las favoritas conservan su corazón', suyas.length === 2 && app.corazones.favoritesToApply(ANA, app.guardado.stored(ANA, 'songs')).length === 0 && suyas.find((s) => s.title === 'Uno').isFavorite === true, suyas);
  const uno = suyas.find((s) => s.title === 'Uno').id;
  await app.letras.importLyrics(uno, { synced: [{ time: 1, text: 'mejorada' }], plain: 'mejorada' }, ANA);
  await importar();
  mirar('volver a elegirla no pisa la letra que la persona mejoró', (await app.letras.storedLyrics(uno, ANA)).plain === 'mejorada', await app.letras.storedLyrics(uno, ANA));
}

zona('Llega de otro dispositivo mientras se importa');
{
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { songs: [] }) };
  const app = await abrir();
  const elegido = carpeta(nombres.slice(0, 3));
  globalThis.__ordenes = programa(elegido);
  const plan = await app.importar.planMusicImport(await app.nativo.scanSourceFolder('mp3'), []);
  // Cuando va por la tercera, «Sincronizar datos» pone la primera en la lista.
  const llega = (hechas) => { if (hechas === 2) app.guardado.edit(ANA, 'songs', () => [{ id: 'de-otro', owner: ANA, title: 'Canción 00', artist: 'Banda', album: '', fileName: 'x.mp3', duration: 43 }]); };
  const fin = await app.importar.storeImportedSongs(plan, [], ANA, llega, async (t) => void (await app.canciones.addToLibrary(ANA, t)), () => false);
  const hay = app.guardado.stored(ANA, 'songs');
  mirar('no se repite, y su copia se va', hay.length === 3 && fin.ids.get(plan.entries[0].song.id) === 'de-otro' && disco.de(ANA).filter((c) => c.startsWith('cancion/')).length === 2, [hay, [...fin.ids], disco.de(ANA)]);
}

zona('Lo ya descargado con una versión de antes');
{
  equipoNuevo();
  sembrar('AetherMusicDB', { app_images: [{ key: `musicDownloaded_${ANA}`, dataUrl: '[["v:abc","s1"]]' }] });
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { songs: [] }) };
  const app = await abrir();
  await app.mudanza.moveIndex(ANA); // lo pide yt-mp3-downloads.ts antes de leerlo
  mirar('se conoce desde la primera vez', (await (await app.archivos.readFile('indice', 'musicDownloaded', ANA)).text()) === '[["v:abc","s1"]]');
}
terminar();
