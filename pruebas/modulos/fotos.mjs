// Las fotos que subieron las versiones anteriores a la 2.0.9 (src/lib/image-sync.ts), contra una nube de mentira que solo guarda.
//   node pruebas/modulos/fotos.mjs
import { ANA, abrir, dataUrl, disco, equipoNuevo, espera, listas, mirar, terminar, zona } from './entorno.mjs';

const nube = new Map();
let sinRed = false, subidas = 0;
globalThis.__nube = {
  auth: { getSession: async () => ({ data: { session: { user: { id: ANA } } }, error: null }) },
  storage: { from: () => ({
    upload: async () => { subidas++; return { data: {}, error: null }; },
    remove: async () => { subidas++; return { data: [], error: null }; },
    download: async (ruta) => (nube.has(ruta) && !sinRed ? { data: nube.get(ruta), error: null } : { data: null, error: { message: 'Object not found' } }),
  }) },
};
const foto = (texto) => dataUrl('image/png', texto);
const arriba = (clave, huella, texto) => { nube.set(`${ANA}/${clave}.${huella}`, new Blob([texto], { type: 'image/png' })); return { id: clave, h: huella, t: '2026-12-20T00:00:00Z', m: Date.parse('2026-12-20') }; };
const llega = async (fichas) => { localStorage.setItem(`syncedImages_${ANA}`, JSON.stringify(fichas)); window.dispatchEvent(new Event('frame:cloud-applied')); await espera(2250); };
const hay = (clave) => disco.de(ANA).some((c) => c.includes(clave));
const PERFIL = `profileAvatar_${ANA}`;
async function equipo(datos) {
  equipoNuevo();
  disco.mapa = { userProfile: JSON.stringify({ id: ANA, username: 'x' }), ...listas(ANA, datos) };
  const app = await abrir();
  await app.entrar(ANA);
  app.parar = (await app.de('lib/image-sync')).startImageRestore(ANA);
  return app;
}

zona('Un equipo nuevo');
const fichas = [arriba(PERFIL, 'aa11', 'la de perfil'), arriba('scheduleImage', 'bb22', 'el horario'), arriba('courseImage_c1', 'cc33', 'la asignatura'), arriba('profileAvatar_99999999-9999-4999-8999-999999999999', 'dd44', 'de otra cuenta'), { ...arriba('timetableImage_h1', 'ee55', 'un horario borrado'), gone: true }];
let app = await equipo({ courses: [{ id: 'c1', name: 'Historia' }] });
sinRed = true;
await llega(fichas);
mirar('sin red, no se queda a medias', !hay('profileAvatar') && !localStorage.getItem(`imageSyncBase_${ANA}`));
sinRed = false;
await llega(fichas);
mirar('recupera las fotos que subió una versión anterior', hay(PERFIL) && hay(`scheduleImage_${ANA}`) && hay('courseImage_c1'), disco.de(ANA));
mirar('ni las de otra cuenta ni las borradas', !hay('99999999') && !hay('timetableImage_h1'), disco.de(ANA));

zona('Lo que la persona hace aquí manda');
await app.imagenes.saveImage(PERFIL, foto('una nueva'), { who: ANA });
await llega(fichas);
mirar('su foto nueva no se pisa', (await app.imagenes.imageData(PERFIL, ANA)) === foto('una nueva'));
await app.imagenes.deleteImage(PERFIL, { who: ANA });
await llega(fichas);
mirar('la que quitó no vuelve', !hay(PERFIL), disco.de(ANA));
mirar('y a la nube de Frame no se sube ni se quita nada', subidas === 0, subidas);
app.parar();

app = await equipo({ courses: [{ id: 'c1', name: 'Historia' }] });
await app.imagenes.saveImage(PERFIL, foto('la de aquí'), { who: ANA });
await llega(fichas);
mirar('donde ya había una, se queda la de aquí', (await app.imagenes.imageData(PERFIL, ANA)) === foto('la de aquí') && hay('courseImage_c1'));
app.parar();

zona('La foto propia que llega antes que su ficha');
app = await equipo({ courses: [{ id: 'c1', name: 'Historia' }, { id: 'c2', name: 'Arte' }], imageRefs: ['c1', 'c2'].map((id) => ({ id: `courseImage_${id}`, kind: 'none', at: Date.parse('2026-12-20') })) });
await app.imagenes.saveImage('courseImage_c1', foto('puesta ayer en otro dispositivo'), { who: ANA, at: Date.parse('2026-12-31') });
await app.imagenes.saveImage('courseImage_c2', foto('la que quitó después'), { who: ANA, at: Date.parse('2026-12-01') });
const parar = (await app.de('lib/image-refs')).startImageRefs(ANA);
await espera(2200);
mirar('no la quita la ficha de antes, que aún dice «sin foto»', hay('courseImage_c1') && !hay('courseImage_c2'), disco.de(ANA));
parar();
app.parar();
terminar();
