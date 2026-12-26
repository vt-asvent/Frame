// Vincular un invitado con una cuenta. Cada caso de aquí dejaba a alguien sin su música, sus grabaciones o sus documentos en
// la primera versión de la 2.0.4.
import { ANA, BETO, INVITADO, abrir, audio, cancion, dataUrl, disco, enBase, equipoNuevo, espera, listas, mirar, sembrar, terminar, zona } from './entorno.mjs';

const MUSICA = 'AetherMusicDB';
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const G = INVITADO;
const perfil = (id, mas = {}) => JSON.stringify({ id, username: 'x', ...mas });
/** Una cuenta y un invitado que usaron este equipo con la 2.0.3. */
function dosDeAntes() {
  equipoNuevo();
  sembrar(MUSICA, {
    song_metadata: [cancion('sA1', ANA), cancion('sA2', ANA), cancion('sG1', G), cancion('sG2', G, { title: 'sA1', fileName: 'sA1.mp3' })],
    song_files: ['sA1', 'sA2', 'sG1', 'sG2'].map((id) => ({ id, file: audio(id) })),
    recording_files: [{ id: 'gA', blob: audio('clase de Ana', 'audio/webm') }, { id: 'gG', blob: audio('clase del invitado', 'audio/webm') }],
    app_images: [{ key: 'noteFile_nA', dataUrl: dataUrl('application/pdf', 'pdf de Ana') }, { key: 'noteFile_nG', dataUrl: dataUrl(WORD, 'word del invitado') }, { key: `scheduleImage_${G}`, dataUrl: dataUrl('image/png', 'horario'), at: 7 }],
  });
  sembrar('FrameFileHandles', { handles: [{ key: 'taskFile_aA', kind: 'copy', blob: new Blob(['de Ana']), fileName: 'Guía.txt', lastModified: 5 }, { key: 'taskFile_aG', kind: 'copy', blob: new Blob(['de G']), fileName: 'Apuntes.txt', lastModified: 5 }] });
  sembrar('frame-escucha', { dias: [[ANA, 60], [G, 30]].map(([owner, s]) => ({ id: `${owner}|2026-11-03`, owner, day: '2026-11-03', s, p: 1, songs: {}, lists: {}, artists: {} })) });
  disco.mapa = {
    userProfile: perfil(G, { isGuest: true }), lastLocalProfile: perfil(G),
    ...listas(ANA, { courses: [{ id: 'cA', name: 'Historia' }], studyGoals: { monday: 200 }, notes: [{ id: 'nA', kind: 'file', courseId: 'cA', fileName: 'Lectura.pdf' }], tasks: [{ id: 'tA', attachments: [{ id: 'aA', kind: 'file' }] }], recordings: [{ id: 'gA' }], playlists: [{ id: 'pA', songIds: ['sA1'] }] }),
    ...listas(G, { courses: [{ id: 'cG', name: 'Física', uid: G }], studyGoals: { monday: 5 }, notes: [{ id: 'nG', kind: 'file', courseId: 'cG', fileName: 'Ensayo.docx' }], tasks: [{ id: 'tG', attachments: [{ id: 'aG', kind: 'file' }] }], recordings: [{ id: 'gG' }], playlists: [{ id: 'pG', songIds: ['sG2', 'sG1'] }], studyVideos: [{ id: 'v1' }] }),
  };
}
const TODO = ['adjunto/aA/Gu%C3%ADa.txt', 'adjunto/aG/Apuntes.txt', 'cancion/sA1.mp3', 'cancion/sA2.mp3', 'cancion/sG1.mp3', 'documento/nA/Lectura.pdf', 'documento/nG/Ensayo.docx', 'escucha/2026-11.json', 'grabacion/gA.weba', 'grabacion/gG.weba', `imagen/scheduleImage_${ANA}.png`];
async function comprobar(app) {
  const s = (nombre) => app.guardado.stored(ANA, nombre);
  mirar('todo lo que pesa, de las dos, en la carpeta de la cuenta', TODO.every((c) => disco.de(ANA).includes(c)), TODO.filter((c) => !disco.de(ANA).includes(c)));
  mirar('la canción que tenían las dos está una vez, y las playlists la encuentran', s('songs').map((x) => x.id).sort().join() === 'sA1,sA2,sG1' && s('songs').every((x) => x.owner === ANA) && s('playlists').find((p) => p.id === 'pG').songIds.join() === 'sA1,sG1', [s('songs').map((x) => x.id), s('playlists')]);
  mirar('las listas, sumadas; y lo que la cuenta ya tenía no se pisa', s('courses').map((c) => c.id).join() === 'cA,cG' && s('courses')[1].uid === ANA && s('notes').length === 2 && s('studyGoals').monday === 200 && JSON.parse(localStorage.getItem(`studyVideos_${ANA}`)).length === 1);
  const mes = JSON.parse(Buffer.from(disco.archivos.get(`${ANA}/escucha/2026-11.json`).bytes).toString());
  mirar('lo que escucharon, sumado una sola vez', mes['2026-11-03'].s === 90, mes['2026-11-03']);
}

for (const [como, hacer] of [
  ['El invitado ya había abierto esta versión; la cuenta, no', async (app) => app.entrar(G)],
  ['Ninguno la había abierto', async () => undefined],
  ['Los dos la habían abierto', async (app) => { await app.entrar(ANA); await app.entrar(G); }],
  ['La cuenta sí; el invitado acaba de entrar y vincula enseguida', async (app) => { await app.entrar(ANA); await app.mudanza.moveLibrary(G); }],
  ['El invitado vincula con su mudanza a medias, y su pantalla sigue ahí un rato', async (app) => { void app.entrar(G); while (disco.de(G).length < 2) await espera(1); }],
]) {
  zona(como);
  dosDeAntes();
  let app = await abrir();
  await hacer(app);
  await app.invitado.mergeGuestIntoAccount({ id: G }, ANA);
  // La pantalla del invitado sigue un momento: pinta algo suyo que aún está en la base de antes.
  await app.archivos.readFile('documento', 'nG', G, 'Ensayo.docx').catch(() => null);
  await espera(40);
  localStorage.setItem('userProfile', perfil(ANA));
  app = await abrir();
  await app.entrar(ANA);
  await espera(20);
  await comprobar(app);
  await app.invitado.mergeGuestIntoAccount({ id: G }, ANA); // repetirlo no duplica
  mirar('y repetirlo no cambia nada', app.guardado.stored(ANA, 'songs').length === 3 && app.guardado.stored(ANA, 'tasks').length === 2 && app.guardado.stored(ANA, 'recordings').length === 2);
}

zona('No cabe al juntar las listas');
{
  dosDeAntes();
  let app = await abrir();
  await app.entrar(G);
  const antes = disco.de(G);
  await app.mudanza.moveLibrary(ANA);
  disco.falla = (orden, cuerpo) => (/guardar|aligerar/.test(orden) && cuerpo.startsWith(`{"${ANA}"`) ? 'espacio' : null);
  const error = await app.invitado.mergeGuestIntoAccount(app.ofrecer.findGuestToAdopt(ANA), ANA).then(() => null, (e) => e.message);
  mirar('falla y lo dice', /espacio/.test(error ?? ''), error);
  disco.falla = null;
  app = await abrir();
  mirar('lo del invitado sigue intacto, también lo que pesa', JSON.stringify(disco.de(G)) === JSON.stringify(antes) && app.guardado.stored(G, 'tasks').length === 1 && app.guardado.stored(ANA, 'courses').length === 1, disco.de(G));
  mirar('y se puede volver a intentar', app.ofrecer.findGuestToAdopt(ANA)?.id === G);
  await app.invitado.mergeGuestIntoAccount({ id: G }, ANA);
  await app.entrar(ANA);
  await comprobar(app);
}

zona('Un documento del invitado está abierto en Word');
{
  dosDeAntes();
  let app = await abrir();
  await app.entrar(G);
  const pasar = disco.pedir;
  disco.pedir = (llave, orden, cuerpo) => {
    if (orden !== 'pasar-archivos') return pasar(llave, orden, cuerpo);
    const camino = `${G}/documento/nG/Ensayo.docx`;
    const suyo = disco.archivos.get(camino);
    disco.archivos.delete(camino);
    pasar(llave, orden, cuerpo);
    disco.archivos.set(camino, suyo);
    return 'en-uso';
  };
  await app.invitado.mergeGuestIntoAccount({ id: G }, ANA);
  mirar('lo demás pasa', disco.de(ANA).includes('grabacion/gG.weba') && disco.de(G).join() === 'documento/nG/Ensayo.docx', disco.de(G));
  disco.pedir = pasar;
  localStorage.setItem('userProfile', perfil(ANA));
  app = await abrir();
  await app.entrar(ANA);
  mirar('y ese, al abrir otra vez', disco.de(ANA).includes('documento/nG/Ensayo.docx') && disco.de(G).length === 0, [disco.de(G), enBase(MUSICA, 'song_files')]);
}
zona('La nube no contesta y la vinculación se queda a medias');
{
  const leo = JSON.parse(perfil(G, { isGuest: true, username: 'Leo', createdAt: '2026-09-01T00:00:00Z' }));
  const hace = (min) => { const m = JSON.parse(localStorage.getItem('frameGuestLinkPending')); localStorage.setItem('frameGuestLinkPending', JSON.stringify({ ...m, startedAt: new Date(Date.now() - min * 60_000).toISOString() })); };
  const empezar = async () => {
    equipoNuevo();
    disco.mapa = { userProfile: JSON.stringify(leo), ...listas(G, { tasks: [{ id: 't1', name: 'Tres meses de tareas' }] }), ...listas(BETO, { tasks: [{ id: 'tB', name: 'de Beto' }] }) };
    const app = await abrir();
    app.invitado.markGuestLinkPending(leo, {}, { email: 'Leo@Correo.pe ' });
    app.invitado.guestLinkFor({ id: ANA, email: 'leo@correo.pe' }); // entra su cuenta; la bajada falla y no se suma nada
    localStorage.setItem('userProfile', perfil(ANA));
    return app;
  };
  let app = await empezar();
  hace(40);
  mirar('al volver a entrar, aunque pase un rato, se termina', app.invitado.guestLinkFor({ id: ANA })?.guestId === G);
  mirar('a quien entra con otra cuenta no le caen los datos', app.invitado.guestLinkFor({ id: BETO, email: 'beto@correo.pe' }) === null && app.invitado.readPendingGuestLink()?.account === ANA);
  mirar('como mucho se le pregunta', app.ofrecer.findGuestToAdopt(BETO)?.id === G);
  mirar('y se puede volver a ser aquel invitado', app.ofrecer.closedGuests().map((g) => g.username).join() === 'Leo');
  await app.invitado.mergeGuestIntoAccount({ id: G }, ANA);
  app.invitado.clearGuestLinkPending();
  mirar('ya en su cuenta, no se ofrece más', app.ofrecer.closedGuests().length === 0 && app.ofrecer.findGuestToAdopt(ANA) === null && app.guardado.stored(ANA, 'tasks').length === 1);

  app = await empezar();
  const { account: _, ...sinCuenta } = app.invitado.readPendingGuestLink(); // se cerró Frame antes de abrir la sesión
  localStorage.setItem('frameGuestLinkPending', JSON.stringify(sinCuenta));
  mirar('quien entra enseguida con otro correo tampoco se los queda, y siguen para su dueño', app.invitado.guestLinkFor({ id: BETO, email: 'beto@correo.pe' }) === null && app.invitado.guestLinkFor({ id: ANA, email: 'LEO@correo.pe' })?.account === ANA);
  const { email: __, ...deAntes } = sinCuenta; // la que dejaba la 2.0.3
  localStorage.setItem('frameGuestLinkPending', JSON.stringify(deAntes));
  mirar('una marca que no dice de quién es: se pregunta', app.invitado.guestLinkFor({ id: BETO, email: 'beto@correo.pe' }) === null && app.invitado.readPendingGuestLink() === null && app.ofrecer.findGuestToAdopt(BETO)?.id === G);
  app.invitado.markGuestLinkPending(leo, {}, { account: ANA });
  app.invitado.forgetGuestLinks(new Set([ANA, G]));
  mirar('al eliminar la cuenta no queda ni su nombre', !Object.keys(localStorage).some((k) => !k.includes(G) && k !== 'userProfile' && localStorage.getItem(k).includes('Leo')), Object.keys(localStorage));
}

zona('Varios invitados en el mismo equipo');
{
  equipoNuevo();
  const [uno, dos] = ['333333333333', '444444444444'].map((id) => JSON.parse(perfil(id, { isGuest: true, username: id[0] })));
  disco.mapa = { ...listas(uno.id, { notes: [{ id: 'n' }] }), ...listas(dos.id, { notes: [{ id: 'm' }] }) };
  const app = await abrir();
  app.ofrecer.rememberGuest(uno);
  app.ofrecer.rememberGuest(dos);
  mirar('ninguno se queda sin puerta', app.ofrecer.closedGuests().map((g) => g.id).join() === `${dos.id},${uno.id}`);
  app.ofrecer.rememberAdoptionAnswer(ANA, dos.id);
  mirar('se pregunta por cada uno, una vez', app.ofrecer.findGuestToAdopt(ANA)?.id === uno.id);
  app.ofrecer.reopenGuest(uno.id);
  mirar('al volver a uno, queda el otro', app.ofrecer.closedGuests().map((g) => g.id).join() === dos.id);
  localStorage.setItem(`guestAdoptionAnswered_${BETO}`, '1'); // lo que apuntaba la 2.0.3
  mirar('lo que ya se contestó en la versión anterior vale', app.ofrecer.findGuestToAdopt(BETO) === null);
}

terminar();
