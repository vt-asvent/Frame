// El reproductor, por la pantalla de verdad: lo que no suena no lo deja saltando sin fin, el teclado llega a todo, y en
// Android se entiende con el motor de música (de mentira) aunque se apague, siga solo o repita lo que contó.
//   node pruebas/musica.mjs          DIST=<dist de Android>, para el suyo (ver app.mjs)
import { abrirApp, espera, mirar, terminar, YO } from './app.mjs';

const ANDROID = /Movil/.test(process.env.DIST ?? '');
/** Un pitido de verdad, de estos segundos. */
const pitido = (segundos) => {
  const n = 8000 * segundos, wav = Buffer.alloc(44 + n);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) wav[44 + i] = 128 + Math.round(40 * Math.sin(i / 3));
  return wav;
};
const cancion = (i, title) => ({ id: `s${i}`, title, artist: 'Banda', album: '', fileName: `${title}.wav`, seq: 100 - i, duration: 2, owner: YO });
const nombres = ['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco', 'Seis', 'Siete', 'Ocho', 'Nueve', 'Diez'];
const MOTOR = `
  window.FrameWindow = { get: () => '10,0,20,0', route: () => { const r = window.__ruta ?? ''; window.__ruta = ''; return r; }, dark: (on) => (window.__oscuro = on) };
  window.__ordenes = []; window.__falla = null;
  window.__TAURI_INTERNALS__ = { invoke: async (orden, datos) => {
    if (orden !== 'playback') throw new Error('sin programa: ' + orden);
    window.__ordenes.push(structuredClone(datos));
    const f = window.__falla; if (f && datos.method === 'set' && datos.args.track) { const dice = f(datos.args); if (dice) throw dice; }
    return null;
  } };`;
const abrir = (archivos) => abrirApp({ songs: nombres.map((n, i) => cancion(i + 1, n)), playlists: [] }, { archivos, args: ['--autoplay-policy=no-user-gesture-required'], antes: ANDROID ? MOTOR : '' });
const poner = (app, nombre) => app.ev(`[...document.querySelectorAll('.cursor-pointer')].find((e) => e.innerText.startsWith('${nombre}')).click()`);
const titulo = (app) => app.ev(`document.querySelector('p.text-lg.font-semibold')?.innerText ?? ''`);
const boton = (nombre) => `document.querySelector('button[aria-label="${nombre}"]')`;

if (!ANDROID) {
  console.log('\nTodos los audios están dañados');
  let app = await abrir(Object.fromEntries(nombres.map((_, i) => [`cancion/s${i + 1}.wav`, Buffer.from('esto no es un audio'.repeat(40))])));
  try {
    await app.ev(`window.intentos = 0; document.addEventListener('error', (e) => { if (e.target.tagName === 'AUDIO') window.intentos++; }, true)`);
    await app.ve('/music');
    await poner(app, 'Uno');
    await espera(3000);
    const intentos = await app.ev(`window.intentos`);
    mirar('prueba unas pocas y se para', intentos >= 4 && intentos <= 7 && (await app.ev(`!!${boton('Reproducir')}`)), intentos);
  } finally { await app.fin(); }

  console.log('\nSuenan, y el teclado llega a todo');
  app = await abrir(Object.fromEntries(nombres.map((_, i) => [`cancion/s${i + 1}.wav`, i === 1 ? Buffer.from('roto'.repeat(99)) : pitido(2)])));
  const p = app;
  try {
    await app.ve('/music');
    await poner(app, 'Uno');
    await p.hasta(`document.querySelector('audio').currentTime > 0.3`);
    mirar('suena la que se pulsa', (await titulo(app)) === 'Uno' && (await app.ev(`!!${boton('Pausar')}`)));
    await p.hasta(`document.querySelector('p.text-lg.font-semibold')?.innerText === 'Tres'`, 9000);
    mirar('al terminar sigue la siguiente, y la dañada se salta', true);
    await app.ev(`${boton('Repetir')}.focus()`);
    await app.tecla('Enter', 'Enter', 13);
    await espera(200);
    mirar('«Repetir» con el teclado: siempre', (await app.ev(`${boton('Repetir')}.getAttribute('aria-pressed')`)) === 'true');
    await espera(2600);
    mirar('y la repite', (await titulo(app)) === 'Tres');
    await app.ev(`${boton('Abrir la vista Reproduciendo')}.focus(); ${boton('Abrir la vista Reproduciendo')}.click()`);
    await p.hasta(`!!document.querySelector('[aria-label="Reproduciendo"]')`);
    await espera(200);
    const dentro = `document.querySelector('[aria-label="Reproduciendo"]')?.contains(document.activeElement)`;
    const alAbrir = await app.ev(dentro);
    for (let i = 0; i < 25; i++) await app.tecla('Tab', 'Tab', 9);
    mirar('a pantalla completa, el foco entra y no se escapa', alAbrir && (await app.ev(dentro)), `${alAbrir}`);
    await app.tecla('Escape', 'Escape', 27);
    await espera(300);
    mirar('Escape la cierra y el foco vuelve a donde estaba', await app.ev(`!document.querySelector('[aria-label="Reproduciendo"]') && document.activeElement === ${boton('Abrir la vista Reproduciendo')}`));
    await app.ev(`document.querySelector('[aria-label="Volumen"] [role=slider], [role=slider][aria-label="Volumen"]').focus()`);
    for (let i = 0; i < 10; i++) await app.tecla('ArrowLeft', 'ArrowLeft', 37);
    await espera(300);
    await app.matarYabrir();
    await app.ve('/music');
    await poner(app, 'Cuatro');
    await p.hasta(`document.querySelector('audio').currentTime > 0.2`);
    mirar('el volumen es el de la última vez', Math.abs((await app.ev(`document.querySelector('audio').volume`)) - 0.5) < 0.01, await app.ev(`document.querySelector('audio').volume`));
  } finally { await app.fin(); }
} else {
  const app = await abrir(Object.fromEntries(nombres.map((_, i) => [`cancion/s${i + 1}.wav`, pitido(2)])));
  const p = app;
  const ordenes = () => app.ev(`window.__ordenes.splice(0)`);
  /** El motor cuenta algo (con el número de la última orden, como el de verdad). */
  const cuenta = (que) => app.ev(`window.__framePlayback({ seq: Date.now() + 1000, ...${JSON.stringify(que)} })`);
  const pista = (o) => JSON.parse(o.args.track);
  try {
    console.log('\nLa página y el motor de música');
    mirar('las barras de Android, y sus iconos según el tema de Frame', (await app.ev(`getComputedStyle(document.documentElement).getPropertyValue('--frame-inset-bottom')`)) === '20px' && (await app.ev(`window.__oscuro`)) === true);
    await app.ve('/music');
    await ordenes();
    await poner(app, 'Uno');
    await espera(500);
    let dadas = await ordenes();
    const primera = dadas.find((o) => o.method === 'set' && o.args.track);
    mirar('la canción, sus portadas y lo que sigue van al motor', pista(primera).id === 's1' && primera.args.play === true && primera.args.position === 0 && primera.args.words[2] === 'Pausar' && dadas.some((o) => (JSON.parse(o.args.queue ?? '[]')[0] ?? {}).id === 's2'), JSON.stringify(dadas).slice(0, 300));
    await cuenta({ t: 'state', id: 's1', pos: 700, dur: 2000, playing: true, rep: 0 });
    mirar('y su avance sale en la barra', (await app.ev(`document.querySelector('[aria-label="Avance de la canción"] [role=slider], [role=slider][aria-label="Avance de la canción"]').getAttribute('aria-valuenow')`)) > 0);
    await espera(3300);
    mirar('si el motor calla tres segundos, se le pregunta', (await ordenes()).some((o) => o.method === 'query'));

    // Android cerró el proceso del motor: una orden a medias no le sirve.
    await app.ev(`window.__falla = (a) => (a.position < 0 ? 'apagado' : null)`);
    await app.ev(`${boton('Pausar')}.click()`);
    await espera(400);
    dadas = await ordenes();
    const entera = dadas.at(-1);
    mirar('el motor se había apagado: la orden se repite entera, donde iba', dadas.length === 2 && entera.args.position === 700 && entera.args.play === false && !!entera.args.queue, JSON.stringify(dadas).slice(0, 300));
    await app.ev(`window.__falla = null; ${boton('Reproducir')}.click()`);
    await espera(300);
    await ordenes();

    await cuenta({ t: 'ended', id: 's1', alone: true });
    await espera(300);
    mirar('lo que el motor ya resolvió solo no se resuelve otra vez', !(await ordenes()).some((o) => o.method === 'set' && o.args.track) && (await titulo(app)) === 'Uno');
    await cuenta({ t: 'state', id: 's3', pos: 100, dur: 2000, playing: true, rep: 0 });
    await espera(300);
    mirar('y la página adopta la que suena', (await titulo(app)) === 'Tres' && !(await ordenes()).some((o) => o.args.track));
    await cuenta({ t: 'ended', id: 's3' });
    await espera(400);
    mirar('con Frame delante, la siguiente la elige la página', (await ordenes()).some((o) => o.args.track && pista(o).id === 's4'), await titulo(app));

    await cuenta({ t: 'error', id: 's4' });
    await p.hasta(`document.querySelector('audio').currentTime > 0.2`);
    mirar('la que el motor no abre suena con el de la página', true);
    await ordenes();
    await poner(app, 'Cinco');
    await espera(300);
    await poner(app, 'Cuatro');
    await espera(400);
    mirar('y la próxima vez se le vuelve a dar a él', (await ordenes()).some((o) => o.args.track && pista(o).id === 's4'));

    const tanda = { t: 'heard', batch: 'b1', list: [['s2', 40, 180, '', true]] };
    await cuenta(tanda);
    await cuenta(tanda);
    await espera(400);
    dadas = await ordenes();
    const hoy = Object.values((await app.lee('listening')) ?? {})[0];
    mirar('lo escuchado sin la página se apunta una vez, aunque se lo cuenten dos', dadas.filter((o) => o.method === 'heard' && o.args.batch === 'b1').length === 2 && Math.round(Object.values(hoy?.songs ?? {}).find((s) => s.t === 'Dos')?.s ?? 0) === 40, JSON.stringify(hoy?.songs));

    console.log('\nAtrás y los avisos');
    mirar('sin nada abierto, Atrás es de Android', (await app.ev(`window.__frameBack()`)) === false);
    await app.ev(`${boton('Abrir la vista Reproduciendo')}.click()`);
    await p.hasta(`!!document.querySelector('[aria-label="Reproduciendo"]')`);
    mirar('con la canción a pantalla completa, la cierra', (await app.ev(`window.__frameBack()`)) === true && (await espera(300), !(await app.ev(`!!document.querySelector('[aria-label="Reproduciendo"]')`))));
    await p.clic('header button', 'Grabaci');
    await p.hasta(`!!document.querySelector('[role=dialog]')`);
    mirar('y un recuadro, también', (await app.ev(`window.__frameBack()`)) === true && (await espera(500), !(await app.ev(`!!document.querySelector('[role=dialog]')`))));
    await app.ev(`window.__ruta = '/calendario'; window.__frameRoute()`);
    await espera(700);
    mirar('tocar un aviso lleva a su pantalla', (await app.ev(`location.hash`)) === '#/calendario');
  } finally { await app.fin(); }
}
terminar();
