// Una clase grabada no se pierde: ni si Frame muere a mitad, ni al terminar sin guardarla, ni con el disco lleno.
//   node pruebas/grabacion.mjs          (ver app.mjs)
import { abrirApp, espera, mirar, terminar, YO } from './app.mjs';

const app = await abrirApp({ courses: [{ id: 'c1', name: 'Historia' }], recordings: [] }, {
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  // El permiso del micrófono, a voluntad: \`window.permiso()\` lo concede.
  antes: `(() => { const m = navigator.mediaDevices; if (!m) return; const real = m.getUserMedia.bind(m); m.getUserMedia = async (q) => { window.pedido = (window.pedido ?? 0) + 1; if (sessionStorage.getItem('espera')) await new Promise((r) => (window.permiso = r)); window.pista = await real(q); return window.pista; }; })()`.replaceAll('\\`', '`'),
});
const p = app;
const fichas = () => app.lee('recordings');
const audios = () => p.ev(`Object.entries(__almacen.archivos['${YO}']?.grabacion ?? {}).map(([n, [b]]) => [n, b])`);
const abrirRecuadro = async () => { await p.clic('header button', 'Grabaci'); await p.hasta(`!!document.querySelector('[role=dialog]')`); await espera(300); };
const suena = (id) => p.ev(`(async () => { const n = Object.keys(__almacen.archivos['${YO}'].grabacion).find((n) => n.startsWith('${id}')); const a = new Audio(__almacen.ver('${YO}/grabacion/' + n)); a.muted = true; await new Promise((r, m) => { a.oncanplaythrough = r; a.onerror = () => m(new Error('no suena')); }); await a.play(); await new Promise((r) => setTimeout(r, 400)); return a.currentTime > 0.1; })()`);

try {
  console.log('\nFrame muere a mitad de la clase');
  await abrirRecuadro();
  await p.clic('[role=dialog] button', 'Iniciar grabaci');
  await p.hasta(`document.querySelector('[role=dialog]')?.innerText.includes('Grabando')`);
  await espera(12_500); // el primer segundo se escribe en el acto; lo demás, cada 10 s
  await app.matarYabrir();
  await p.hasta(`document.querySelector('[role=dialog]')?.innerText.includes('Guardar grabación')`, 8000);
  const dura = await p.ev(`document.querySelector('[role=dialog] p.tabular-nums')?.innerText`);
  mirar('al volver ofrece lo grabado, con su duración', /^00:(09|1\d)$/.test(dura), dura);
  await p.clic('[role=dialog] button', 'Guardar');
  await p.hasta(`(JSON.parse(localStorage.getItem('recordings_${YO}')) ?? []).length === 1`);
  const [uno] = await fichas();
  mirar('guardada: ficha y audio', (await audios()).some(([n, b]) => n.startsWith(uno.id) && b > 10_000), JSON.stringify(await audios()));
  mirar('y suena', await suena(uno.id));
  await app.matarYabrir();
  await espera(1200);
  mirar('al abrir otra vez no la vuelve a ofrecer', !(await p.ev(`!!document.querySelector('[role=dialog]')`)) && (await fichas()).length === 1);

  console.log('\nTerminada pero sin guardar');
  await abrirRecuadro();
  await p.clic('[role=dialog] button', 'Iniciar grabaci');
  await espera(2500);
  await p.clic('[role=dialog] button', 'Terminar');
  await p.hasta(`document.querySelector('[role=dialog]')?.innerText.includes('Guardar grabación')`);
  await espera(400);
  await app.matarYabrir();
  await p.hasta(`document.querySelector('[role=dialog]')?.innerText.includes('Guardar grabación')`, 8000);
  mirar('también vuelve', true);
  await p.clic('[role=dialog] button', 'Descartar audio');
  await p.clic('[role=alertdialog] button', 'descartar');
  await espera(700);
  mirar('descartarla la quita del disco', (await audios()).length === 1 && (await fichas()).length === 1, JSON.stringify(await audios()));

  console.log('\nCon el disco lleno');
  await abrirRecuadro();
  await p.clic('[role=dialog] button', 'Iniciar grabaci');
  await espera(1800);
  await app.romperDisco('espacio');
  await espera(1500);
  await p.clic('[role=dialog] button', 'Terminar');
  await p.hasta(`document.querySelector('[role=dialog]')?.innerText.includes('Guardar grabación')`);
  await p.clic('[role=dialog] button', 'Guardar');
  await espera(900);
  mirar('no dice que está guardada, y sigue ahí', (await fichas()).length === 1 && (await p.texto()).includes('No se pudo guardar el audio') && (await p.ev(`document.querySelector('[role=dialog]')?.innerText.includes('Guardar grabación')`)));
  await app.romperDisco('');
  await p.clic('[role=dialog] button', 'Guardar');
  await p.hasta(`JSON.parse(localStorage.getItem('recordings_${YO}')).length === 2`);
  mirar('con sitio, se guarda entera y suena', await suena((await fichas())[1].id));

  console.log('\nEl permiso del micrófono');
  await p.ev(`sessionStorage.setItem('espera', '1')`);
  await abrirRecuadro();
  await p.clic('[role=dialog] button', 'Iniciar grabaci');
  await p.hasta(`!!window.permiso`);
  await p.clic('[role=dialog] button', 'Cancelar');
  await p.ev(`window.permiso()`);
  await espera(700);
  mirar('cancelar mientras se pide no graba, y suelta el micrófono', await p.ev(`window.pista?.getTracks().every((t) => t.readyState === 'ended') && !document.querySelector('[role=dialog]')`));
  mirar('sin errores en la consola', p.errores.filter((e) => !/sin guardar|no cabe|dejar de|WebSocket|Sin aviso de grabación/i.test(e)).length === 0, p.errores.slice(0, 4).join(' ‖ ').slice(0, 600));
} catch (e) {
  mirar('la prueba llegó al final', false, `${e.stack}\n${p.errores.slice(0, 4).join('\n')}\n${await p.texto().catch(() => '')}`.slice(0, 1500));
} finally {
  await app.fin();
}
terminar();
