// La pantalla de acceso: nadie entra sin aceptar los Términos, y consta cuáles aceptó. Y si cambian, Frame lo dice.
//   DIST=… SERVIR=… node pruebas/acceso.mjs
import { abrirApp, espera, mirar, terminar } from './app.mjs';

const app = await abrirApp({}, { acceso: true, ancho: 1200, alto: 860 });
const pulsa = (texto) => app.ev(`[...document.querySelectorAll('button')].filter((b) => b.textContent.includes(${JSON.stringify(texto)})).at(-1)?.click()`);
const dice = (texto) => app.ev(`document.body.innerText.includes(${JSON.stringify(texto)})`);
const quien = () => app.ev(`JSON.parse(localStorage.getItem('userProfile') ?? '{}').id ?? null`);
const guardado = async () => app.ev(`localStorage.getItem('termsAccepted_${await quien()}')`);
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
  mirar('está en el disco', app.enElDisco(`termsAccepted_${await quien()}`));
  mirar('a quien acaba de llegar no se le dice que cambiaron', !(await app.ev(`JSON.stringify(Object.entries(localStorage)).includes('terminos-')`)) && (await app.ev(`localStorage.getItem('termsSeen')`)) === JSON.stringify(consta.version));

  await app.ev(`localStorage.setItem('termsSeen', '"1.0"')`);
  await app.matarYabrir();
  const avisos = () => app.ev(`Object.keys(localStorage).filter((k) => k.startsWith('notif') || k.includes('Log')).map((k) => localStorage.getItem(k)).join('')`);
  const cuantos = (texto) => texto.split('"id":"terminos-').length - 1;
  mirar('unos Términos nuevos se dicen en la campana', cuantos(await avisos()) === 1, (await avisos()).slice(0, 300));
  await app.matarYabrir();
  mirar('una sola vez', cuantos(await avisos()) === 1);

  // Otra persona, en el mismo equipo: la casilla ya no se enseña, pero lo suyo lo acepta ella.
  const primera = await quien();
  await app.ev(`localStorage.removeItem('userProfile')`);
  await app.matarYabrir();
  mirar('en un equipo donde ya se aceptaron, la entrada no la repite', !(await app.ev(`!!document.querySelector('#terms')`)));
  await pulsa('Entrar como invitado');
  await app.hasta(`!!document.querySelector('[role=alertdialog] #terms')`);
  mirar('a la segunda persona se le pide dentro, y no consta nada suyo hasta entonces', (await quien()) !== primera && (await guardado()) === null && (await dice('Falta un paso')));
  await app.ev(`document.querySelector('[role=alertdialog] #terms').click()`);
  await espera(200);
  await pulsa('Continuar');
  await espera(400);
  mirar('marcada, consta con ella y se quita de en medio', !!JSON.parse((await guardado()) ?? 'null')?.version && !(await app.ev(`!!document.querySelector('[role=alertdialog]')`)));
} finally {
  await app.fin();
}
terminar();
