// Las fotos que viajan con la cuenta (src/lib/image-sync.ts), contra una nube de mentira que solo guarda y borra archivos.
//   node pruebas/modulos/fotos.mjs
import { ANA, abrir, dataUrl, disco, equipoNuevo, espera, listas, mirar, terminar, zona } from './entorno.mjs';

const nube = new Map();
let sinRed = false;
const contesta = (data) => (sinRed ? { data: null, error: { message: 'Failed to fetch' } } : { data, error: null });
globalThis.__nube = {
  auth: { getSession: async () => ({ data: { session: { user: { id: ANA } } }, error: null }) },
  storage: { from: () => ({
    upload: async (ruta, blob) => { const r = contesta({}); if (!r.error) nube.set(ruta, blob); return r; },
    download: async (ruta) => (nube.has(ruta) ? contesta(nube.get(ruta)) : { data: null, error: { message: 'Object not found' } }),
    remove: async (rutas) => { const r = contesta([]); if (!r.error) rutas.forEach((ruta) => nube.delete(ruta)); return r; },
  }) },
};
const foto = (texto) => dataUrl('image/png', texto);
const indice = () => JSON.parse(localStorage.getItem(`syncedImages_${ANA}`) ?? '[]');
const deFoto = (clave) => [...nube.keys()].filter((ruta) => ruta.startsWith(`${ANA}/${clave}.`));
const vuelta = async () => { window.dispatchEvent(new Event('online')); await espera(1150); };
async function equipo(datos) {
  equipoNuevo();
  disco.mapa = { userProfile: JSON.stringify({ id: ANA, username: 'x' }), ...listas(ANA, datos) };
  const app = await abrir();
  await app.entrar(ANA);
  app.parar = (await app.de('lib/image-sync')).startImageSync(ANA);
  return app;
}

zona('Cambiar la foto de perfil');
let app = await equipo({ timetables: [{ id: 'h1', month: '2026-12' }] });
const PERFIL = `profileAvatar_${ANA}`;
await app.imagenes.saveImage(PERFIL, foto('la primera'), { who: ANA });
await vuelta();
const [primera] = deFoto(PERFIL);
mirar('sube', !!primera && indice().find((e) => e.id === PERFIL).h === primera.split('.').at(-1));
await app.imagenes.saveImage(PERFIL, foto('la segunda'), { who: ANA });
await vuelta(); await vuelta();
mirar('la de antes sigue mientras el índice no haya llegado', deFoto(PERFIL).length === 2, deFoto(PERFIL));
globalThis.__alDia = true; sinRed = true;
await vuelta();
sinRed = false;
await vuelta();
mirar('y se va cuando llega, aunque a la primera no hubiera red', deFoto(PERFIL).length === 1 && deFoto(PERFIL)[0] !== primera && !localStorage.getItem(`imageSyncReplaced_${ANA}`), deFoto(PERFIL));

zona('Borrar un horario');
await app.imagenes.saveImage('timetableImage_h1', foto('el horario'), { who: ANA });
await vuelta();
mirar('su foto está en la nube', deFoto('timetableImage_h1').length === 1);
localStorage.setItem(`timetables_${ANA}`, '[]'); // removeTimetable: primero la ficha
await app.imagenes.deleteImage('timetableImage_h1', { who: ANA });
await vuelta(); await vuelta();
mirar('se va de la nube', deFoto('timetableImage_h1').length === 0 && indice().find((e) => e.id === 'timetableImage_h1').gone === true, [deFoto('timetableImage_h1'), indice()]);
const dice = indice();
app.parar();

app = await equipo({ timetables: [{ id: 'h1', month: '2026-12' }, { id: 'h2', month: '2026-11' }] });
for (const id of ['h1', 'h2']) await app.imagenes.saveImage(`timetableImage_${id}`, foto(`el horario ${id}`), { who: ANA });
await vuelta();
localStorage.setItem(`timetables_${ANA}`, '[]');
localStorage.setItem(`syncedImages_${ANA}`, JSON.stringify([...dice, indice().find((e) => e.id === 'timetableImage_h2')]));
localStorage.setItem(`syncMeta_${ANA}`, JSON.stringify({ collections: { timetables: { h2: { d: new Date().toISOString() } } }, scalars: {} }));
await vuelta(); await vuelta();
mirar('y del otro equipo', !disco.de(ANA).some((c) => c.includes('timetableImage_h1')), disco.de(ANA));
mirar('también la que una versión anterior dejó en la nube al borrar su horario', deFoto('timetableImage_h2').length === 0 && !disco.de(ANA).some((c) => c.includes('timetableImage_h2')) && indice().find((e) => e.id === 'timetableImage_h2').gone === true, [deFoto('timetableImage_h2'), indice()]);
app.parar();
terminar();
