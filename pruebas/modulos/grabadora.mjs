// La grabadora de verdad, con un micrófono de mentira que sigue la norma: al parar, primero queda parada, después entrega lo
// último y después avisa. Una clase grabada no se repite: aquí no se pierde ni un trozo.
import { ANA, BETO, INVITADO, abrir, disco, equipoNuevo, espera, listas, mirar, terminar, zona } from './entorno.mjs';

const pistas = [];
class MediaRecorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  constructor(flujo) { this.flujo = flujo; MediaRecorder.ultima = this; }
  start() { this.state = 'recording'; }
  entrega(texto) { this.ondataavailable?.({ data: new Blob([texto]) }); }
  pause() { this.state = 'paused'; }
  resume() { this.state = 'recording'; }
  stop(ultimo = 'ÚLTIMO') { this.state = 'inactive'; setTimeout(() => { this.entrega(ultimo); this.onstop?.(); }, 5); }
}
globalThis.MediaRecorder = MediaRecorder;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => {
  const pista = { onended: null, viva: true, stop() { this.viva = false; } };
  pistas.push(pista);
  return { getTracks: () => [pista], getAudioTracks: () => [pista] };
} } } });
const reloj = performance.now.bind(performance);
let salto = 0; // el tiempo de mentira que lleva grabado
performance.now = () => reloj() + salto;
const pasa = (ms) => (salto += ms);
const FICHA = { name: 'Clase', importance: 'media', kind: 'explicacion', courseId: null };

async function grabando(quien = ANA) {
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${quien}"}`, ...listas(quien, { recordings: [] }) };
  const app = await abrir();
  const avisos = [];
  app.grabadora.onRecorder((a) => avisos.push(a.what));
  await app.grabadora.startRecording(quien, 120);
  return { app, avisos, m: MediaRecorder.ultima };
}
const guardado = (quien) => disco.de(quien).filter((c) => c.startsWith('grabacion/')).map((c) => [c.split('.').at(-1), disco.archivos.get(`${quien}/${c}`).bytes.toString()]);

zona('Se guarda todo lo que se grabó');
{
  const { app, m, avisos } = await grabando();
  for (const t of ['uno ', 'dos ', 'tres ']) { pasa(1000); m.entrega(t); await espera(2); }
  pasa(700);
  app.grabadora.stopRecording('user');
  await espera(40);
  mirar('también lo último, que llega con la grabadora ya parada', JSON.stringify(guardado(ANA)) === '[["weba","uno dos tres ÚLTIMO"]]' && avisos.join() === 'ready', [guardado(ANA), avisos]);
  mirar('y queda con su ficha', (await app.grabadora.saveRecording(FICHA)) === 'saved' && app.guardado.stored(ANA, 'recordings').length === 1 && !pistas.at(-1).viva);
}
{
  const { app, m } = await grabando();
  pasa(1200); // se para antes de la primera entrega
  app.grabadora.stopRecording('user');
  await espera(40);
  await app.grabadora.saveRecording(FICHA);
  mirar('una de poco más de un segundo no se guarda vacía', guardado(ANA)[0]?.[1] === 'ÚLTIMO' && m.state === 'inactive', guardado(ANA));
}
{
  const { app, m, avisos } = await grabando();
  pasa(1000); m.entrega('uno ');
  // Se desenchufa el micrófono: el motor la para él solo, y nos avisa antes de entregar lo último.
  pasa(900); m.stop('lo último'); pistas.at(-1).onended();
  await espera(40);
  mirar('micrófono desenchufado: lo que había hasta ahí, una sola vez', guardado(ANA)[0]?.[1] === 'uno lo último' && avisos.join() === 'ready', [guardado(ANA), avisos]);
}
{
  const { app, m } = await grabando();
  disco.falla = (orden, cuerpo) => (orden === 'archivo' && cuerpo.includes('/grabacion/') ? 'espacio' : null);
  pasa(1000); m.entrega('uno '); pasa(1000); m.entrega('dos ');
  app.grabadora.stopRecording('user');
  await espera(40);
  mirar('sin sitio no se da por guardada', (await app.grabadora.saveRecording(FICHA)) === 'failed');
  disco.falla = null;
  mirar('y sigue en la memoria hasta que cabe, entera', (await app.grabadora.saveRecording(FICHA)) === 'saved' && guardado(ANA)[0][1] === 'uno dos ÚLTIMO', guardado(ANA));
}

zona('Su copia en Documentos');
{
  const { app, m } = await grabando();
  pasa(2000); m.entrega('la clase ');
  app.grabadora.stopRecording('user');
  await espera(40);
  const abiertos = [];
  let cabe = false;
  globalThis.__ordenes = {
    save_recording: () => { if (!cabe) throw new Error('no cabe'); return { path: 'C:/Documentos/clase.webm', format: 'webm' }; },
    open_local_file: ({ path }) => { if (!cabe) throw new Error('El archivo ya no está en el disco.'); abiertos.push(path); },
  };
  const ficha = () => app.guardado.stored(ANA, 'recordings')[0];
  mirar('si no cabe, está dentro de Frame', (await app.grabadora.saveRecording(FICHA)) === 'inside' && !ficha().filePath);
  cabe = true;
  await app.grabadora.openRecording(ANA, ficha(), 'open_local_file');
  mirar('y al abrirla desde su ficha se vuelve a hacer', abiertos.join() === 'C:/Documentos/clase.webm' && ficha().filePath === abiertos[0], [abiertos, ficha()]);
  globalThis.__ordenes = null;
}

zona('Cerrar la sesión a media grabación');
{
  const { app, m } = await grabando();
  pasa(1000); m.entrega('lo de Ana ');
  await app.grabadora.leaveRecording(); // RecordingDialog, al irse su dueña
  mirar('suelta el micrófono y la grabadora queda libre', !pistas.at(-1).viva && !app.grabadora.isRecorderBusy());
  await app.grabadora.startRecording(BETO, 120);
  mirar('quien entra puede grabar lo suyo', app.grabadora.isRecorderBusy());
  await app.grabadora.leaveRecording();
  const avisos = [];
  app.grabadora.onRecorder((a) => avisos.push(a.what));
  await app.grabadora.rescueRecording(ANA);
  mirar('a su dueña se le ofrece al volver, entera', avisos.join() === 'rescued' && guardado(ANA)[0][1] === 'lo de Ana ÚLTIMO' && (await app.grabadora.saveRecording(FICHA)) === 'saved' && app.guardado.stored(ANA, 'recordings').length === 1, [avisos, guardado(ANA)]);
}
{
  const { app, m } = await grabando(INVITADO);
  pasa(2000); m.entrega('del invitado ');
  await app.invitado.mergeGuestIntoAccount({ id: INVITADO }, ANA);
  const avisos = [];
  app.grabadora.onRecorder((a) => avisos.push(a.what));
  await app.grabadora.rescueRecording(ANA);
  mirar('un invitado que vincula su cuenta mientras graba la encuentra en ella', avisos.join() === 'rescued' && guardado(ANA)[0]?.[1] === 'del invitado ÚLTIMO', [avisos, guardado(ANA), guardado(INVITADO)]);
}
zona('La que no se quiso no vuelve');
{
  const { app, avisos } = await grabando();
  pasa(300);
  app.grabadora.stopRecording('user'); // sin querer: ni medio segundo
  await espera(40);
  const queda = disco.de(ANA);
  const otra = await abrir();
  const dice = [];
  otra.grabadora.onRecorder((a) => dice.push(a.what));
  await otra.grabadora.rescueRecording(ANA);
  mirar('una demasiado corta', avisos.join() === 'empty' && queda.length === 0 && dice.length === 0, [avisos, queda, dice]);
}
{
  const { app, m } = await grabando();
  pasa(1000); m.entrega('algo privado '); await espera(5);
  disco.falla = (orden, cuerpo) => (orden === 'archivo' && cuerpo.includes('/grabacion/') ? 'espacio' : null);
  pasa(1000); m.entrega('y más ');
  app.grabadora.stopRecording('user');
  await espera(40);
  await app.grabadora.discardRecording();
  mirar('una descartada con el disco lleno', disco.de(ANA).length === 0, disco.de(ANA));
  disco.falla = null;
}

terminar();
