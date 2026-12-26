// Frame nunca usa sus datos leídos en otra codificación. La página los lleva dentro (megas), delante de su `<meta charset>`, y el motor
// no la espera: hasta llegar a ella leía «MatemÃ¡tica». En un celular pasó de verdad: Frame lo tomó por cambios y lo subió (2.0.5).
//   DIST=<dist>  SERVIR=<servir.exe>  node pruebas/tildes.mjs
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { abrirApp, espera, mirar, tarea, terminar } from './app.mjs';

const NOMBRE = 'Matemática, ñandú y 日本 🎵', LARGO = `${'a'.repeat(32_000)}ñ`.repeat(60);
const app = await abrirApp({ courses: [{ id: 'c1', name: NOMBRE, order: 0 }], tasks: [tarea('t1', NOMBRE)] }, { claves: { aLargo: LARGO, zLargo: LARGO } });
const bien = async (cuando) => {
  await app.ve('/tareas');
  const [como, uno, largos, se] = [await app.ev('document.characterSet'), (await app.lee('courses'))?.[0].name, await app.ev(`['aLargo', 'zLargo'].map((k) => (localStorage.getItem(k) ?? '').split('ñ').length - 1)`), await app.ev(`document.querySelector('main').innerText.includes(${JSON.stringify(NOMBRE)})`)];
  mirar(`${cuando}: cada letra es la que se escribió, y así se ve`, como === 'UTF-8' && uno === NOMBRE && largos.join() === '60,60' && se, JSON.stringify([como, uno, largos, se]));
};
try {
  await app.ev('window.__almacen.confirmar()');
  for (const vez of ['al volver a abrir', 'y otra vez']) { await app.recargar(); await app.listo(); await bien(vez); }
  await app.romperDisco('latin1');
  await app.recargar(); await espera(2500); await app.listo();
  await bien('aunque el motor la lea mal una vez');
  // Y lo que se escriba después no estropea lo de al lado.
  await app.ev(`(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('tasks_')); const l = JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify([...l, { ...l[0], id: 't2', name: 'Otra' }])); return window.__almacen.confirmar(); })()`);
  await app.matarYabrir();
  await bien('tras escribir y un cierre brusco');
  mirar('en el disco no hay ni una letra estropeada', app.enElDisco('Matemática') && !app.enElDisco('MatemÃ'));

  // Quien trabajó con la 2.0.4 o la 2.0.5 y se quedó con las letras cambiadas: al abrir esta, vuelven a ser las suyas.
  await app.ev(`(() => { for (const k of Object.keys(localStorage)) if (/^(courses|tasks)_/.test(k)) localStorage.setItem(k, new TextDecoder('windows-1252').decode(new TextEncoder().encode(localStorage.getItem(k)))); return window.__almacen.confirmar(); })()`);
  await app.matarYabrir();
  mirar('sin saber que las estrenó con ellas, no se toca nada', (await app.lee('courses'))[0].name.startsWith('MatemÃ'));
  writeFileSync(path.join(app.carpeta, 'mudado'), String(Date.UTC(2026, 11, 26, 3)));
  await app.matarYabrir();
  await bien('a quien le quedaron cambiadas');
  await app.matarYabrir();
  await bien('y al volver, sin repasarlo otra vez');
  mirar('queda anotado', app.enElDisco('lettersMended'));
} catch (e) { mirar('llegó al final', false, e.stack); } finally { await app.fin(); }
terminar();
