// Lo que una Frame de la 2.0.3 tenía en el equipo: dos personas, con su música, sus fotos, sus grabaciones y sus documentos.
import { tarea, YO } from './app.mjs';

export const ELLA = '999999999999';

/** Lo que había en el motor web. Se escribe en su base antes de abrir la Frame nueva. */
export const sembrarBases = `(async () => {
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
export const deEntonces = {
  courses: [{ id: 'c1', name: 'Historia' }], archivedNotes: [], notes: [{ id: 'n1', courseId: 'c1', kind: 'file', content: '', fileName: 'Ensayo.docx', fileMime: 'application/x', createdAt: '2026-11-01T10:00:00.000Z', order: 0 }],
  tasks: [tarea('t1', 'Leer', { attachments: [{ id: 'a1', kind: 'file', label: 'Apuntes ñ.txt', live: false, addedAt: '2026-11-01T10:00:00.000Z' }] })],
  recordings: [{ id: 'g1', name: 'Clase', importance: 'media', kind: 'explicacion', recordedAt: '2026-11-01T10:00:00.000Z', courseId: null, durationSec: 60, mimeType: 'audio/webm;codecs=opus' }],
  playlists: [{ id: 'p1', name: 'Mía', songIds: ['s5', 's1', 's2'], order: 0 }],
};
export const deElla = { [`courses_${ELLA}`]: JSON.stringify([{ id: 'cx', name: 'Suya' }]), [`recordings_${ELLA}`]: JSON.stringify([{ id: 'gx', name: 'Suya' }]), [`tasks_${ELLA}`]: '[]' };
