// Fichas raras: cada campo de cada cosa guardada, ausente, nulo, de otro tipo o con una palabra que no se conoce, todas a la vez.
// Ninguna pantalla se cae ni enseña «NaN» o «undefined». Los campos salen de la tabla de formas (src/data/shape.ts).
//   DIST=… SERVIR=… node pruebas/raras.mjs
import { YO, abrirApp, espera, mirar, terminar } from './app.mjs';
import { cargar, guardado, navegador } from './modulo.mjs';

const { SHAPES, shaped } = await cargar(`export { SHAPES, shaped } from '@/data/shape';`);
const hoy = new Date().toLocaleDateString('sv');
const dia = (n) => new Date(Date.now() - n * 86_400_000).toLocaleDateString('sv');
/** Un valor bueno para cada campo: el primero que le encaja. */
const MUESTRAS = [`${hoy}T12:00:00.000Z`, 5, true, ['Historia'], [1], [{ id: 'x' }], { a: 1 }];
const RAROS = [undefined, null, 5, 'algo', true, ['Historia'], [null, 7], [{}], { a: 1 }];
const POR_DIA = new Set(['dayColors', 'dailyPerformances']);
const cosas = {};
let mal = 0, cuantas = 0;
for (const [coleccion, forma] of Object.entries(SHAPES)) {
  const buena = { ...Object.fromEntries(Object.entries(forma).map(([campo, { fits }]) => [campo, MUESTRAS.find(fits)])), ...('courseId' in forma ? { courseId: 'c1' } : {}), ...('time' in forma ? { time: '09:00', date: hoy } : {}) };
  const id = (n) => (POR_DIA.has(coleccion) ? dia(n) : `${coleccion}-${n}`);
  cosas[coleccion] = [{ ...buena, id: coleccion === 'playlists' ? 'p1' : id(0) }, null, 'nada', { ...buena, id: undefined }];
  for (const [campo, regla] of Object.entries(forma)) for (const raro of RAROS) {
    const cosa = { ...buena, id: id(++cuantas), [campo]: raro };
    cosas[coleccion].push(cosa);
    const queda = shaped(coleccion, cosa);
    const bien = queda && Object.entries(forma).every(([c, { fits, or }]) => (queda[c] === undefined || queda[c] === null ? or === undefined : fits(queda[c])));
    if (!bien && !mal++) console.log(`   ${coleccion}.${campo} = ${JSON.stringify(raro)} → ${JSON.stringify(queda?.[campo])}`);
    if (regla.fits(raro) && queda !== cosa && !mal++) console.log(`   ${coleccion}.${campo} = ${JSON.stringify(raro)} estaba bien y se cambió`);
  }
}
mirar(`${cuantas} fichas raras: a cada una se le completa lo que le falta, y a la que está bien no se la toca`, mal === 0, mal);

// Editar una no reescribe a las demás: seguirían como estaban en el disco, y la sincronización no las toma por cambios de aquí.
navegador();
const { edit, stored } = await cargar(`export { edit, stored } from '@/data/stored';`);
const crudas = JSON.stringify([{ id: 'a', name: 'Leer' }, { id: 'b', name: 'Correr', deOtraVersion: 1 }, { id: 'c', completedOn: ['2026-12-01'], name: 7 }]);
guardado.set(`habits_${YO}`, crudas);
mirar('de una versión vieja, se leen completas', stored(YO, 'habits').every((h, i) => Array.isArray(h.completedOn) && h.order === i && typeof h.name === 'string'), JSON.stringify(stored(YO, 'habits')));
edit(YO, 'habits', (lista) => lista.map((h) => (h.id === 'b' ? { ...h, name: 'Nadar' } : h)));
const [a, b, c] = JSON.parse(guardado.get(`habits_${YO}`));
mirar('y al editar una, las demás quedan en el disco como estaban', JSON.stringify([a, c]) === JSON.stringify([JSON.parse(crudas)[0], JSON.parse(crudas)[2]]) && b.name === 'Nadar' && b.deOtraVersion === 1, guardado.get(`habits_${YO}`));

cosas.courses = [{ id: 'c1', name: 'Historia' }, ...cosas.courses];
cosas.songs = []; // sus portadas y su audio son archivos: aquí no están
const app = await abrirApp({ ...cosas, advancedMode: true }, { ancho: 1280, alto: 900 });
const GRAVE = /Frame falló|TypeError|RangeError|Cannot read|is not a function|Invalid time|Maximum update/;
const RUTAS = ['/', '/tareas', '/habitos', '/temporizador', '/calendario', '/cursos', '/cursos?id=c1', '/knowledge', '/music', '/playlists?id=p1', '/biblioteca', '/extensiones', '/settings'];
try {
  for (const avanzado of [true, false]) {
    await app.ev(`localStorage.setItem('advancedMode_${YO}', '${avanzado}')`);
    for (const ruta of RUTAS) {
      app.errores.length = 0;
      await app.ev(`location.hash = '#${ruta}'`);
      await espera(700);
      const error = app.errores.find((e) => GRAVE.test(e));
      const roto = await app.ev(`(document.body.innerText.match(/\\bNaN\\b|\\bundefined\\b|Invalid Date|\\[object Object\\]/g) ?? []).slice(0, 4).join()`);
      mirar(`${avanzado ? 'avanzado' : 'normal'} ${ruta}`, !error && !roto, String(error ?? roto).slice(0, 260));
    }
  }
} finally {
  await app.fin();
}
terminar();
