// La pantalla de acceso: nadie entra sin aceptar los Términos, y consta cuáles aceptó. Y si cambian, Frame lo dice.
//   DIST=… SERVIR=… node pruebas/acceso.mjs
import { abrirApp, espera, mirar, terminar } from './app.mjs';

const app = await abrirApp({}, { acceso: true, ancho: 1200, alto: 860 });
const pulsa = (texto) => app.ev(`[...document.querySelectorAll('button')].filter((b) => b.textContent.includes(${JSON.stringify(texto)})).at(-1)?.click()`);
const dice = (texto) => app.ev(`document.body.innerText.includes(${JSON.stringify(texto)})`);
const guardado = () => app.ev(`localStorage.getItem('termsAccepted')`);
try {
  mirar('la casilla está a la vista', await app.ev(`document.querySelector('#terms')?.getAttribute('aria-checked') === 'false'`));
  await pulsa('Entrar como invitado');
  await espera(500);
  mirar('sin marcarla no se entra, y dice qué falta', (await dice('marca que aceptas')) && !(await app.ev(`!!localStorage.getItem('userProfile')`)) && (await guardado()) === null);
  mirar('y el foco se va a la casilla', await app.ev(`document.activeElement?.id === 'terms'`));
  await pulsa('Términos y la Política');
  await app.hasta(`!!document.querySelector('[role=dialog]') && document.querySelector('[role=dialog]').innerText.length > 5000`);
  mirar('los Términos se leen desde ahí', await app.ev(`/contrato de adhesión/i.test(document.querySelector('[role=dialog]').innerText)`));
  await app.ev(`document.querySelector('[role=dialog] button:last-child')?.click()`);
  await espera(500);
  await app.ev(`document.querySelector('#terms').click()`);
  await espera(150);
  await pulsa('Entrar como invitado');
  await app.hasta(`!!document.querySelector('header button')`);
  await espera(900);
  const consta = JSON.parse(await guardado());
  mirar('marcada, se entra, y consta qué versión y cuándo', /^\d+\.\d+$/.test(consta?.version) && Date.now() - Date.parse(consta.at) < 60_000, consta);
  mirar('está en el disco', app.enElDisco('termsAccepted'));
  mirar('a quien acaba de llegar no se le dice que cambiaron', !(await app.ev(`JSON.stringify(Object.entries(localStorage)).includes('terminos-')`)) && (await app.ev(`localStorage.getItem('termsSeen')`)) === JSON.stringify(consta.version));

  await app.ev(`localStorage.setItem('termsSeen', '"1.0"')`);
  await app.matarYabrir();
  const avisos = () => app.ev(`Object.keys(localStorage).filter((k) => k.startsWith('notif') || k.includes('Log')).map((k) => localStorage.getItem(k)).join('')`);
  const cuantos = (texto) => texto.split('"id":"terminos-').length - 1;
  mirar('unos Términos nuevos se dicen en la campana', cuantos(await avisos()) === 1, (await avisos()).slice(0, 300));
  await app.matarYabrir();
  mirar('una sola vez', cuantos(await avisos()) === 1);
} finally {
  await app.fin();
}
terminar();
