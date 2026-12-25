// Una Frame de la 2.0.3, con dos personas y todo lo que pesa en las bases del motor web, se actualiza. Nada se pierde, nada
// se mezcla, y da igual que muera a mitad.
//   node pruebas/mudanza.mjs          (ver app.mjs)
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { abrirApp, espera, mirar, tarea, terminar, YO } from './app.mjs';

const ELLA = '999999999999';

/** Lo que había en el motor web. Se escribe en su base antes de abrir la Frame nueva. */
const sembrarBases = `(async () => {
  const abre = (nombre, version, almacenes) => new Promise((r, m) => { const p = indexedDB.open(nombre, version); p.onupgradeneeded = () => almacenes.forEach(([a, k]) => p.result.createObjectStore(a, { keyPath: k })); p.onsuccess = () => r(p.result); p.onerror = () => m(p.error); });
  const pon = (db, a, filas) => new Promise((r, m) => { const t = db.transaction(a, 'readwrite'); filas.forEach((f) => t.objectStore(a).put(f)); t.oncomplete = r; t.onerror = () => m(t.error); });
  const wav = (n) => { const m = 8000, b = new ArrayBuffer(44 + m * 2), v = new DataView(b), s = (i, t) => [...t].forEach((c, j) => v.setUint8(i + j, c.charCodeAt(0))); s(0, 'RIFF'); v.setUint32(4, 36 + m * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, m * 2, true); for (let i = 0; i < m; i++) v.setInt16(44 + i * 2, Math.sin(i / (n + 2)) * 9000, true); return new Blob([b], { type: 'audio/wav' }); };
  const png = (color) => { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, 64, 64); return c.toDataURL('image/png'); };
  const grande = new Uint8Array(4_000_000).map((_, i) => (i * 31 + (i >> 9)) & 255);
  const m = await abre('AetherMusicDB', 4, [['song_metadata', 'id'], ['song_files', 'id'], ['app_images', 'key'], ['recording_files', 'id']]);
  const cancion = (id, title, mas = {}) => ({ id, title, artist: 'Ana', album: '', picture: '', fileName: title + '.wav', seq: +id.slice(1), duration: 1, owner: '${YO}', ...mas });
  await pon(m, 'song_metadata', [
    cancion('s1', 'Uno', { picture: png('red'), isFavorite: true }), cancion('s2', 'Dos'),
    cancion('s3', 'Intro', { fileName: '01 - Intro.wav', artist: 'Disco A' }), cancion('s4', 'Intro', { fileName: '01 - Intro.wav', artist: 'Disco B', duration: 9 }),
    cancion('s5', 'Dos'), // la misma dos veces: un fallo viejo al borrar
    cancion('s6', 'Grande', { fileName: 'Grande.wav' }), cancion('x1', 'Ajena', { owner: '${ELLA}', picture: png('blue') }),
  ]);
  await pon(m, 'song_files', ['s1', 's2', 's3', 's4', 's5', 'x1'].map((id, i) => ({ id, file: wav(i) })).concat({ id: 's6', file: new Blob([wav(7), grande], { type: 'audio/wav' }) }));
  await pon(m, 'recording_files', [{ id: 'g1', blob: new Blob([grande.slice(0, 2_500_001)], { type: 'audio/webm;codecs=opus' }) }, { id: 'gx', blob: new Blob(['de ella'], { type: 'audio/webm' }) }]);
  await pon(m, 'app_images', [
    { key: 'courseImage_c1', dataUrl: png('green'), at: 1760000000000 }, { key: 'profileAvatar_${YO}', dataUrl: png('gold'), at: 5 }, { key: 'profileAvatar_${ELLA}', dataUrl: png('black'), at: 5 },
    { key: 'noteFile_n1', dataUrl: 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,' + btoa('un documento de Word') },
    { key: 'lyrics_s1', dataUrl: JSON.stringify({ v: 4, synced: [{ time: 1, text: 'La la' }], plain: '', missing: false, offset: 0 }) },
    { key: 'courseImage_cx', dataUrl: png('pink'), at: 5 },
  ]);
  const h = await abre('FrameFileHandles', 1, [['handles', 'key']]);
  await pon(h, 'handles', [{ key: 'taskFile_a1', kind: 'copy', blob: new Blob(['apuntes de clase']), fileName: 'Apuntes ñ.txt', lastModified: 1750000000000 }]);
  const e = await abre('frame-escucha', 1, [['dias', 'id']]);
  const dia = (owner, day, s) => ({ id: owner + '|' + day, owner, day, s, p: 1, songs: { k: { t: 'Uno', a: 'Ana', s, p: 1 } }, lists: {}, artists: {} });
  await pon(e, 'dias', [dia('${YO}', '2026-10-03', 100), dia('${YO}', new Date().toLocaleDateString('sv'), 40), dia('${YO}', '*', 140), dia('${ELLA}', '2026-10-03', 7)]);
  [m, h, e].forEach((d) => d.close());
  return true;
})()`;
const deEntonces = {
  courses: [{ id: 'c1', name: 'Historia' }], archivedNotes: [], notes: [{ id: 'n1', courseId: 'c1', kind: 'file', content: '', fileName: 'Ensayo.docx', fileMime: 'application/x', createdAt: '2026-11-01T10:00:00.000Z', order: 0 }],
  tasks: [tarea('t1', 'Leer', { attachments: [{ id: 'a1', kind: 'file', label: 'Apuntes ñ.txt', live: false, addedAt: '2026-11-01T10:00:00.000Z' }] })],
  recordings: [{ id: 'g1', name: 'Clase', importance: 'media', kind: 'explicacion', recordedAt: '2026-11-01T10:00:00.000Z', courseId: null, durationSec: 60, mimeType: 'audio/webm;codecs=opus' }],
  playlists: [{ id: 'p1', name: 'Mía', songIds: ['s5', 's1', 's2'], order: 0 }],
};
const deElla = { [`courses_${ELLA}`]: JSON.stringify([{ id: 'cx', name: 'Suya' }]), [`recordings_${ELLA}`]: JSON.stringify([{ id: 'gx', name: 'Suya' }]), [`tasks_${ELLA}`]: '[]' };

const app = await abrirApp(deEntonces, { claves: deElla, bases: sembrarBases });
const p = app;
const huella = (de) => p.ev(`(async () => { const b = await (${de}); return b ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].slice(0, 8).join('.') + '·' + b.size : null; })()`);
const vieja = (almacen, id, campo) => `new Promise((r) => { const q = indexedDB.open('AetherMusicDB'); q.onsuccess = () => { const g = q.result.transaction('${almacen}').objectStore('${almacen}').get('${id}'); g.onsuccess = () => { q.result.close(); r(g.result?.${campo} ?? null); }; }; })`;
const nuevo = (quien, camino) => `fetch(__almacen.ver('${quien}/${camino}')).then((r) => (r.ok ? r.blob() : null))`;
const archivos = () => p.ev(`JSON.parse(JSON.stringify(__almacen.archivos))`);
const enOrden = (x) => JSON.stringify(x, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
const mudado = () => p.hasta(`localStorage.getItem('filesMoved_${YO}') !== null`, 40_000);

try {
  // Lo primero que se ve: la biblioteca, sin esperar a los audios. Y Frame muere en ese instante.
  await p.hasta(`(JSON.parse(localStorage.getItem('songs_${YO}') ?? '[]')).length > 0`, 15_000);
  const antes = { s6: await huella(vieja('song_files', 's6', 'file')), g1: await huella(vieja('recording_files', 'g1', 'blob')) };
  await app.matarYabrir();
  p.errores.length = 0; // los de no poder escribir mientras el programa estaba muerto
  await mudado();

  console.log('\nSu música');
  const fichas = (await app.lee('songs')).sort((a, b) => a.seq - b.seq);
  mirar('todas sus canciones, y ninguna ajena', fichas.map((s) => s.title).join(' ') === 'Uno Dos Intro Intro Grande', JSON.stringify(fichas.map((s) => s.title)));
  mirar('dos distintas con el mismo nombre de archivo: las dos', new Set(fichas.map((s) => s.fileName)).size === 5 && fichas.some((s) => s.fileName === 'Intro (2).wav'), JSON.stringify(fichas.map((s) => s.fileName)));
  mirar('la repetida se quita, y la playlist pasa a la que queda', (await app.lee('playlists'))[0].songIds.join(' ') === 's2 s1', JSON.stringify(await app.lee('playlists')));
  const a = await archivos();
  mirar('cada audio en su carpeta', ['s1.wav', 's2.wav', 's3.wav', 's4.wav', 's6.wav'].every((n) => a[YO].cancion[n]), JSON.stringify(a[YO].cancion));
  mirar('un audio de 4 MB llega igual, byte a byte', antes.s6 !== null && (await huella(nuevo(YO, 'cancion/s6.wav'))) === antes.s6, `${antes.s6} · ${await huella(nuevo(YO, 'cancion/s6.wav'))}`);
  mirar('su portada y su letra', !!a[YO].portada?.['s1.png'] && !!a[YO].letra?.['s1.json'], JSON.stringify([a[YO].portada, a[YO].letra]));
  mirar('y la base suelta los audios que ya pasaron', (await huella(vieja('song_files', 's6', 'file'))) === null);

  console.log('\nLo demás');
  mirar('la grabación, igual byte a byte', antes.g1 !== null && (await huella(nuevo(YO, 'grabacion/g1.weba'))) === antes.g1, `${antes.g1}`);
  mirar('la imagen de la asignatura, con su fecha', a[YO].imagen?.['courseImage_c1.png']?.[1] === 1760000000000, JSON.stringify(a[YO].imagen));
  const enDisco = (r) => { try { return readFileSync(path.join(app.carpeta, YO, 'archivos', r), 'utf8'); } catch (e) { return String(e.code); } };
  mirar('el documento, con su nombre y en su sitio', enDisco('documento/n1/Ensayo.docx') === 'un documento de Word', enDisco('documento/n1/Ensayo.docx'));
  mirar('el adjunto de la tarea', enDisco('adjunto/a1/Apuntes ñ.txt') === 'apuntes de clase', JSON.stringify(a[YO].adjunto));
  const escucha = await p.ev(`({ mes: JSON.parse(localStorage.getItem('listening_${YO}')), archivos: __almacen.archivos['${YO}'].escucha })`);
  mirar('lo que escuchó: el mes en curso a mano y los cerrados en su archivo', Object.values(escucha.mes).reduce((s, d) => s + d.s, 0) === 40 && !!escucha.archivos['2026-10.json'] && JSON.parse(enDisco('escucha/2026-10.json'))['2026-10-03'].s === 100, JSON.stringify(escucha));
  mirar('la base conserva su copia de lo que no se puede volver a conseguir', (await huella(vieja('recording_files', 'g1', 'blob'))) === antes.g1);

  console.log('\nLo de otra persona');
  mirar('ni un archivo suyo se ha tocado', !a[ELLA] && (await huella(vieja('song_files', 'x1', 'file'))) !== null, JSON.stringify(a[ELLA] ?? null));
  mirar('y nada suyo está en la carpeta de esta', !readdirSync(path.join(app.carpeta, YO), { recursive: true }).some((f) => /[\\/_](x1|gx|cx|9{12})[./\\]/.test(String(f))));

  console.log('\nEn pantalla');
  await app.ve('/music');
  mirar('la biblioteca, con la portada', (await p.texto()).includes('Grande') && (await p.ev(`[...document.images].some((i) => i.src.includes('/portada/s1.png') && i.naturalWidth === 64)`)), (await p.texto()).slice(0, 200));
  await app.ve('/tareas');
  mirar('la tarea sigue con su adjunto', (await p.texto()).includes('Leer'));
  await app.ve('/knowledge');
  await p.hasta(`[...document.images].some((i) => i.src.includes('courseImage_c1.png'))`, 6000).catch(() => undefined);
  mirar('la imagen de la asignatura', await p.ev(`[...document.images].some((i) => i.src.includes('courseImage_c1.png') && i.naturalWidth === 64)`));

  await app.matarYabrir();
  await espera(1500);
  mirar('al abrir otra vez no se muda nada más', enOrden(await archivos()) === enOrden(a), `\n${enOrden(await archivos())}\n${enOrden(a)}`);
  mirar('sin errores en la consola', p.errores.length === 0, p.errores.slice(0, 4).join(' ‖ ').slice(0, 700));
} catch (e) {
  mirar('la prueba llegó al final', false, `${e.stack}\n${p.errores.slice(0, 4).join('\n')}`);
} finally {
  await app.fin();
}
terminar();
