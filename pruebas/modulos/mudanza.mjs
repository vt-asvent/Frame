// Mudar lo que pesa cuando algo va mal: no cabe, falla una vez, hay enlaces, dos personas comparten ids. Cada caso de aquí
// era un fallo de la primera versión de la 2.0.4, encontrado antes de publicarla.
import { ANA, BETO, INVITADO, abrir, audio, cancion, dataUrl, disco, enBase, equipoNuevo, espera, hayBases, listas, mirar, motor, sembrar, terminar, zona } from './entorno.mjs';

const MB = 1024 * 1024;
const MUSICA = 'AetherMusicDB';
const ENLACES = 'FrameFileHandles';
const DIA = 86_400_000;
const lleno = (n, valor) => new Blob([Buffer.alloc(n, valor)], { type: 'audio/webm' });

zona('Un fallo de un instante no da nada por perdido');
{
  equipoNuevo();
  sembrar(MUSICA, { recording_files: [{ id: 'g1', blob: audio('clase de dos horas', 'audio/webm') }, { id: 'g2', blob: audio('otra', 'audio/webm') }], app_images: [{ key: 'courseImage_c1', dataUrl: dataUrl('image/png', 'mi foto'), at: 5 }] });
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { recordings: [{ id: 'g1' }, { id: 'g2' }], courses: [{ id: 'c1', name: 'Historia' }] }) };
  let app = await abrir();
  const falla = new Set(['/g1.', '/courseImage_c1']);
  disco.falla = (orden, cuerpo) => { const cual = [...falla].find((f) => orden === 'archivo' && cuerpo.includes(f)); return cual ? (falla.delete(cual), 'disco') : null; };
  const suena = await app.archivos.playable('grabacion', 'g1', ANA);
  mirar('la grabación que no se pudo guardar suena igual', !!suena && (await (await app.archivos.readFile('grabacion', 'g1', ANA)).text()) === 'clase de dos horas');
  app.imagenes.imageUrl('courseImage_c1', ANA); // alguien la pinta una vez y no vuelve a preguntar
  await espera(30);
  await app.entrar(ANA);
  mirar('y la mudanza las lleva después', disco.de(ANA).join() === 'grabacion/g1.weba,grabacion/g2.weba,imagen/courseImage_c1.png', disco.de(ANA));
  app = await abrir();
  mirar('al abrir otra vez están', (await app.archivos.hasFile('grabacion', 'g1', ANA)) && !!app.archivos.fileUrl('imagen', 'courseImage_c1', ANA));
}
{
  equipoNuevo();
  sembrar(MUSICA, { song_metadata: [cancion('s1', ANA)], song_files: [{ id: 's1', file: audio('el audio bueno') }], recording_files: [{ id: 'g1', blob: audio('la clase', 'audio/webm') }] });
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { recordings: [{ id: 'g1' }] }) };
  const poner = disco.archivos.set.bind(disco.archivos);
  disco.archivos.set = (k, v) => poner(k, /s1\.mp3$|g1\.weba$/.test(k) ? { ...v, bytes: Buffer.from('basura') } : v); // un disco que miente
  let app = await abrir();
  await app.entrar(ANA);
  mirar('una copia que no es igual no se da por buena, y el original no se suelta', enBase(MUSICA, 'song_files').join() === 's1' && enBase(MUSICA, 'recording_files').join() === 'g1' && !localStorage.getItem(`filesMoved_${ANA}`) && disco.de(ANA).length === 0, [enBase(MUSICA, 'song_files'), disco.de(ANA)]);
  disco.archivos.set = poner;
  app = await abrir();
  await app.entrar(ANA);
  mirar('cuando el disco se porta bien, pasa', disco.de(ANA).join() === 'cancion/s1.mp3,grabacion/g1.weba' && !!localStorage.getItem(`filesMoved_${ANA}`));
}

zona('Con poco sitio');
{
  equipoNuevo();
  sembrar(MUSICA, { song_metadata: [cancion('s1', ANA)], song_files: [{ id: 's1', file: lleno(4 * MB, 1) }], recording_files: [1, 2, 3, 4].map((i) => ({ id: `g${i}`, blob: lleno(8 * MB, i) })), app_images: ['c1', 'c2'].map((c) => ({ key: `courseImage_${c}`, dataUrl: dataUrl('image/png', 'x'.repeat(300_000)), at: 5 })) });
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { recordings: [1, 2, 3, 4].map((i) => ({ id: `g${i}` })), courses: [{ id: 'c1' }, { id: 'c2' }] }) };
  disco.libre = 220 * MB; // de aquí hay que dejar 200
  let app = await abrir();
  // Tres imágenes en pantalla, como useFileUrl: suscritas y volviendo a preguntar en cada aviso.
  let preguntas = 0;
  const ver = () => { preguntas++; return ['c1', 'c2'].map((c) => app.imagenes.imageUrl(`courseImage_${c}`, ANA)); };
  const fuera = app.archivos.onFiles(ver);
  ver();
  await app.entrar(ANA);
  mirar('la mudanza para antes de comerse el sitio', disco.libre > 199 * MB && !localStorage.getItem(`filesMoved_${ANA}`), `${disco.libre / MB} MB libres`);
  mirar('lo que no pasó sigue en su base', ['g3', 'g4'].every((id) => enBase(MUSICA, 'recording_files').includes(id)) && enBase(MUSICA, 'song_files').join() === 's1', enBase(MUSICA, 'recording_files'));
  const suenan = await Promise.all([['cancion', 's1'], ['grabacion', 'g1'], ['grabacion', 'g4']].map(([k, id]) => app.archivos.playable(k, id, ANA)));
  mirar('y todo suena y se ve, haya pasado o no', suenan.every(Boolean) && ver().every(Boolean));
  mirar('sin preguntar sin parar', preguntas < 40, `${preguntas} veces`);
  mirar('no queda ningún trozo a medias', !disco.de(ANA).some((c) => c.endsWith('.parte')));
  fuera();
  mirar('una tarea se guarda', app.guardado.edit(ANA, 'tasks', () => [{ id: 't', name: 'Ensayo' }]));
  disco.libre = 4000 * MB;
  app = await abrir();
  await app.entrar(ANA);
  mirar('en cuanto hay sitio, termina', !!localStorage.getItem(`filesMoved_${ANA}`) && disco.de(ANA).length === 7 && enBase(MUSICA, 'song_files').length === 0, disco.de(ANA));
}
{
  equipoNuevo();
  sembrar(MUSICA, { recording_files: [{ id: 'g1', blob: lleno(8 * MB, 1) }] });
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { recordings: [{ id: 'g1' }] }) };
  disco.libre = 300 * MB;
  const app = await abrir();
  await app.entrar(ANA);
  mirar('con el sitio justo no se guarda dos veces lo mismo', disco.de(ANA).join() === 'grabacion/g1.weba' && enBase(MUSICA, 'recording_files').length === 0);
}

zona('Los documentos que la 2.0.3 dejó enlazados');
{
  equipoNuevo();
  const handle = { getFile: async () => new File(['versión 7, la de hoy'], 'Ensayo.docx'), queryPermission: async () => 'prompt', requestPermission: async () => 'granted' };
  sembrar(MUSICA, {});
  sembrar(ENLACES, { handles: [{ key: 'taskFile_a1', kind: 'handle', handle }, { key: 'taskFile_a2', kind: 'handle', handle }] });
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { tasks: [{ id: 't', attachments: [{ id: 'a1', kind: 'file' }, { id: 'a2', kind: 'file' }] }] }) };
  let app = await abrir();
  await app.entrar(ANA);
  mirar('ninguno cuenta como «no está aquí»', (await app.adjuntos.hasAttachment('a1', ANA)) && (await app.adjuntos.hasAttachment('a2', ANA)));
  await app.adjuntos.storeAttachmentCopy('a2', new File(['versión 1, de hace un mes'], 'Ensayo.docx'), ANA); // Wire
  mirar('y una copia que llegue de otro equipo no los sustituye', (await (await app.adjuntos.readAttachment('a2', true, ANA)).text()) === 'versión 7, la de hoy');
  localStorage.setItem(`filesMoved_${ANA}`, String(Date.now() - 40 * DIA));
  app = await abrir();
  await app.entrar(ANA);
  await espera(30);
  mirar('pasado el mes se va lo demás, y los enlaces no', hayBases().join() === ENLACES && (await (await app.adjuntos.readAttachment('a1', true, ANA)).text()) === 'versión 7, la de hoy', hayBases());
}

zona('Lo que se borra, se borra');
{
  equipoNuevo();
  sembrar(MUSICA, { recording_files: [{ id: 'g1', blob: audio('privada', 'audio/webm') }, { id: 'g2', blob: audio('otra', 'audio/webm') }], app_images: [{ key: 'noteFile_n1', dataUrl: dataUrl('application/pdf', 'pdf') }] });
  sembrar(ENLACES, { handles: [{ key: 'taskFile_a1', kind: 'copy', blob: new Blob(['guía']), fileName: 'Guía.pdf', lastModified: 5 }] });
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { recordings: [{ id: 'g1' }, { id: 'g2' }], notes: [{ id: 'n1', kind: 'file', fileName: 'Libro.pdf' }], tasks: [{ id: 't', attachments: [{ id: 'a1', kind: 'file' }] }] }) };
  let app = await abrir();
  await app.entrar(ANA);
  mirar('mudado, con una copia un mes', disco.de(ANA).join() === 'adjunto/a1/Gu%C3%ADa.pdf,documento/n1/Libro.pdf,grabacion/g1.weba,grabacion/g2.weba' && enBase(MUSICA, 'recording_files').length === 2, disco.de(ANA));
  app.guardado.edit(ANA, 'recordings', (l) => l.filter((r) => r.id !== 'g1'));
  await app.archivos.dropFile('grabacion', 'g1', ANA);
  await app.archivos.dropFile('documento', 'n1', ANA);
  await app.archivos.dropFile('adjunto', 'a1', ANA);
  mirar('al borrar se va también esa copia', enBase(MUSICA, 'recording_files').join() === 'g2' && enBase(MUSICA, 'app_images').length === 0 && enBase(ENLACES, 'handles').length === 0);
  localStorage.setItem(`filesMoved_${ANA}`, String(Date.now() - 40 * DIA));
  app = await abrir();
  await app.entrar(ANA);
  await espera(30);
  mirar('pasado el mes, las bases de antes desaparecen enteras', hayBases().length === 0, hayBases());
  mirar('y lo suyo sigue', await app.archivos.hasFile('grabacion', 'g2', ANA));
}

zona('Dos personas con los mismos ids, y una elimina su cuenta');
{
  equipoNuevo();
  const suyas = { courses: [{ id: 'c1' }], notes: [{ id: 'n1', kind: 'file', fileName: 'Lectura.pdf' }], tasks: [{ id: 't', attachments: [{ id: 'a1', kind: 'file' }] }], recordings: [{ id: 'g1' }] };
  sembrar(MUSICA, { song_metadata: [cancion('sA', ANA), cancion('sB', BETO)], song_files: ['sA', 'sB'].map((id) => ({ id, file: audio(id) })), recording_files: [{ id: 'g1', blob: audio('clase compartida', 'audio/webm') }, { id: 'gPriv', blob: audio('de Ana', 'audio/webm') }], app_images: [{ key: 'noteFile_n1', dataUrl: dataUrl('application/pdf', 'pdf') }, { key: 'courseImage_c1', dataUrl: dataUrl('image/png', 'png'), at: 5 }] });
  sembrar(ENLACES, { handles: [{ key: 'taskFile_a1', kind: 'copy', blob: new Blob(['guía']), fileName: 'Guía.txt', lastModified: 5 }] });
  sembrar('frame-escucha', { dias: [ANA, BETO].map((owner) => ({ id: `${owner}|2026-11-03`, owner, day: '2026-11-03', s: 60, p: 1, songs: {}, lists: {}, artists: {} })) });
  sembrar('FrameRecordingDraft', { drafts: [{ id: 'gx', uid: ANA, pieces: 1, mime: 'audio/webm', recordedAt: '2026-12-01T10:00:00Z', durationMs: 1000 }, { id: 'gy', uid: BETO, pieces: 1, mime: 'audio/webm', recordedAt: '2026-12-01T10:00:00Z', durationMs: 1000 }], pieces: ['gx#0', 'gy#0'].map((key) => ({ key, blob: new Blob([key]) })) });
  disco.estrenado = false; // la 2.0.3 dejaba cada lista con su copia al lado
  for (const [k, v] of Object.entries({ userProfile: `{"id":"${ANA}","email":"a@x"}`, ...listas(ANA, { ...suyas, recordings: [{ id: 'g1' }, { id: 'gPriv' }] }), ...listas(BETO, suyas) })) { motor.setItem(k, v); motor.setItem(`${k}__bak`, v); }
  let app = await abrir();
  mirar('al mudarse, sus copias de antes ya no hacen falta', !Object.keys(motor).some((k) => k.endsWith('__bak')));
  mirar('eliminar la cuenta dice que no queda nada', (await app.cuenta.wipeLocalAccountData(ANA)) === true);
  const restos = [...Object.keys(motor).filter((k) => k.includes(ANA) || k.startsWith('userProfile')), ...Object.keys(disco.mapa).filter((k) => k.includes(ANA)), ...disco.de(ANA), ...enBase('frame-escucha', 'dias').filter((k) => k.includes(ANA)), ...enBase('FrameRecordingDraft', 'pieces').filter((k) => k.startsWith('gx')), ...enBase(MUSICA, 'song_files').filter((k) => k === 'sA'), ...enBase(MUSICA, 'recording_files').filter((k) => k === 'gPriv')];
  mirar('y no queda nada suyo en ningún sitio', restos.length === 0, restos);
  app = await abrir();
  await app.entrar(BETO);
  mirar('lo de la otra persona, entero, también lo que compartían', disco.de(BETO).join() === 'adjunto/a1/Gu%C3%ADa.txt,cancion/sB.mp3,documento/n1/Lectura.pdf,escucha/2026-11.json,grabacion/g1.weba,grabacion/gy.weba,imagen/courseImage_c1.png', disco.de(BETO));
}

zona('Una grabación que la 2.0.3 dejó sin guardar');
{
  equipoNuevo();
  sembrar(MUSICA, { recording_files: [{ id: 'gEntera', blob: audio('entera', 'audio/webm') }] });
  sembrar('FrameRecordingDraft', {
    drafts: [{ id: 'gCortada', uid: ANA, pieces: 3, mime: 'audio/webm;codecs=opus', recordedAt: '2026-12-02T10:00:00Z', durationMs: 30_000 }, { id: 'gEntera', uid: ANA, pieces: 0, mime: 'audio/webm', recordedAt: '2026-12-03T10:00:00Z', durationMs: 60_000 }],
    pieces: [0, 1].map((n) => ({ key: `gCortada#${n}`, blob: new Blob([`trozo ${n} `]) })), // el tercero no llegó
  });
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { recordings: [] }) };
  const app = await abrir();
  const primera = await app.borradores.takeRescue(ANA);
  mirar('se ofrece al abrir, con lo que se grabó', primera?.id === 'gCortada' && primera.durationMs === 30_000 && (await (await app.archivos.readFile('grabacion', 'gCortada', ANA)).text()) === 'trozo 0 trozo 1 ', primera);
  await app.borradores.dropDraft(ANA, 'gCortada');
  const segunda = await app.borradores.takeRescue(ANA);
  mirar('y la que ya estaba entera, también', segunda?.id === 'gEntera' && (await (await app.archivos.readFile('grabacion', 'gEntera', ANA)).text()) === 'entera', segunda);
}

zona('Se volvió un tiempo a la 2.0.3 y otra vez a esta');
{
  equipoNuevo();
  disco.estrenado = false;
  sembrar(MUSICA, { song_metadata: [cancion('s1', INVITADO)], song_files: [{ id: 's1', file: audio('uno') }], recording_files: [{ id: 'g1', blob: audio('una', 'audio/webm') }] });
  for (const [k, v] of Object.entries({ deviceDataScoped: '1', userProfile: `{"id":"${INVITADO}"}`, ...listas(INVITADO, { tasks: [{ id: 't1', name: 'Vieja' }], recordings: [{ id: 'g1' }] }), ...listas(ANA, { tasks: [{ id: 'tA', name: 'de Ana' }] }) })) motor.setItem(k, v);
  let app = await abrir();
  await app.entrar(INVITADO);
  app.guardado.edit(INVITADO, 'tasks', (l) => l.map((t) => ({ ...t, name: 'Corregida aquí' })));
  // La 2.0.3, con su almacén: una semana de trabajo.
  motor.setItem('deviceDataScoped', '1');
  motor.setItem(`tasks_${INVITADO}`, JSON.stringify([{ id: 't1', name: 'Vieja' }, { id: 't2', name: 'De esa semana' }]));
  motor.setItem(`recordings_${INVITADO}`, JSON.stringify([{ id: 'g1' }, { id: 'g2' }]));
  sembrar(MUSICA, { song_metadata: [cancion('s2', INVITADO)], song_files: [{ id: 's2', file: audio('dos') }], recording_files: [{ id: 'g2', blob: audio('dos', 'audio/webm') }] });
  app = await abrir();
  app.antes.recoverOldVersionWork();
  await app.entrar(INVITADO);
  mirar('lo de esa semana está, y lo corregido aquí no se pisa', app.guardado.stored(INVITADO, 'tasks').map((t) => t.name).join() === 'Corregida aquí,De esa semana', app.guardado.stored(INVITADO, 'tasks'));
  mirar('con su música y sus grabaciones', disco.de(INVITADO).join() === 'cancion/s1.mp3,cancion/s2.mp3,grabacion/g1.weba,grabacion/g2.weba' && app.guardado.stored(INVITADO, 'songs').length === 2, disco.de(INVITADO));
  app = await abrir();
  mirar('una sola vez', window.__almacen.deAntes === null);
}
{
  // Una cuenta: vuelve a la 2.0.3 una semana. Unas cosas las subió aquella versión y otras no.
  equipoNuevo();
  disco.estrenado = false;
  sembrar(MUSICA, { recording_files: [{ id: 'g1', blob: audio('una', 'audio/webm') }] });
  const viejas = [{ id: 't1', name: 'Vieja' }, { id: 't2', name: 'La que se borrará' }, { id: 't3', name: 'Otra' }];
  for (const [k, v] of Object.entries({ deviceDataScoped: '1', userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { tasks: viejas, recordings: [{ id: 'g1' }] }) })) motor.setItem(k, v);
  let app = await abrir();
  await app.entrar(ANA);
  app.antes.noteMovedRows();
  app.guardado.edit(ANA, 'tasks', (l) => l.filter((t) => t.id !== 't2').map((t) => (t.id === 't1' ? { ...t, name: 'Corregida aquí' } : t)));
  const subida = { id: 't5', name: 'Hecha allí y subida' };
  const { recordPrint } = await app.de('lib/sync-merge');
  motor.setItem('deviceDataScoped', '1');
  motor.setItem(`tasks_${ANA}`, JSON.stringify([viejas[0], viejas[1], { ...viejas[2], name: 'Cambiada allí' }, { id: 't4', name: 'Hecha allí sin red' }, subida]));
  motor.setItem(`lastSyncedSnapshot_${ANA}`, JSON.stringify({ v: 3, collections: { tasks: { t5: recordPrint(subida) } }, scalars: {} }));
  sembrar(MUSICA, { recording_files: [{ id: 'g2', blob: audio('la clase de esa semana', 'audio/webm') }] });
  app = await abrir();
  app.antes.recoverOldVersionWork();
  await app.entrar(ANA);
  const nombres = () => app.guardado.stored(ANA, 'tasks').map((t) => t.name).join('|');
  mirar('de una cuenta también vuelve lo que no llegó a subir', nombres() === 'Corregida aquí|Cambiada allí|Hecha allí sin red', nombres());
  mirar('la ficha de una grabación llega más tarde de la nube, y su audio está', !app.archivos.allMoved(ANA) && (await app.archivos.hasFile('grabacion', 'g2', ANA)));
  app.guardado.edit(ANA, 'recordings', (l) => [...l, { id: 'g2' }]);
  await app.entrar(ANA);
  mirar('y pasa a su sitio', disco.de(ANA).join() === 'grabacion/g1.weba,grabacion/g2.weba', disco.de(ANA));
  sembrar(MUSICA, { recording_files: [{ id: 'g3', blob: audio('nadie sabe de quién', 'audio/webm') }] });
  localStorage.removeItem(`filesLate_${ANA}`);
  localStorage.setItem(`filesMoved_${ANA}`, String(Date.now() - 40 * DIA));
  app = await abrir();
  await app.entrar(ANA);
  await espera(30);
  mirar('lo que no tiene ficha no se tira al mes', enBase(MUSICA, 'recording_files').includes('g3'), hayBases());
}
{
  // Un invitado borra cosas aquí, abre un minuto la versión de antes y vuelve.
  equipoNuevo();
  disco.estrenado = false;
  for (const [k, v] of Object.entries({ deviceDataScoped: '1', userProfile: `{"id":"${INVITADO}"}`, ...listas(INVITADO, { tasks: [{ id: 't1', name: 'Borrada aquí' }, { id: 't2', name: 'Sigue' }], courses: [{ id: 'c1', name: 'Borrada' }] }) })) motor.setItem(k, v);
  let app = await abrir();
  await app.entrar(INVITADO);
  app.antes.noteMovedRows();
  app.guardado.edit(INVITADO, 'tasks', (l) => l.filter((t) => t.id !== 't1'));
  app.guardado.edit(INVITADO, 'courses', () => []);
  motor.setItem('deviceDataScoped', '1');
  app = await abrir();
  app.antes.recoverOldVersionWork();
  mirar('lo que borró no vuelve', app.guardado.stored(INVITADO, 'tasks').map((t) => t.id).join() === 't2' && app.guardado.stored(INVITADO, 'courses').length === 0, app.guardado.stored(INVITADO, 'tasks'));
  // Y pasó a una cuenta; la versión de antes no lo sabe y sigue abriendo al invitado.
  await app.invitado.mergeGuestIntoAccount({ id: INVITADO }, ANA);
  motor.setItem('deviceDataScoped', '1');
  motor.setItem(`tasks_${INVITADO}`, JSON.stringify([{ id: 't1', name: 'Borrada aquí' }, { id: 't2', name: 'Sigue' }, { id: 't9', name: 'Hecha allí' }]));
  app = await abrir();
  app.antes.recoverOldVersionWork();
  mirar('lo de un invitado que ya es una cuenta, a su cuenta', app.guardado.stored(ANA, 'tasks').map((t) => t.id).join() === 't2,t9', app.guardado.stored(ANA, 'tasks'));
}

zona('Con poco sitio, abrir un documento de antes');
{
  equipoNuevo();
  sembrar(MUSICA, { app_images: [{ key: 'noteFile_n1', dataUrl: dataUrl('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'un ensayo') }] });
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { notes: [{ id: 'n1', kind: 'file', fileName: 'Ensayo.docx' }] }) };
  disco.libre = 150 * MB;
  const app = await abrir();
  await app.entrar(ANA);
  mirar('la mudanza espera a tener sitio', disco.de(ANA).length === 0 && !!(await app.archivos.readFile('documento', 'n1', ANA, 'Ensayo.docx')));
  mirar('pero si la persona lo abre, se trae ese', (await app.archivos.bringPath('documento', 'n1', ANA, 'Ensayo.docx')) === `${ANA}/documento/n1/Ensayo.docx`, disco.de(ANA));
}

terminar();
