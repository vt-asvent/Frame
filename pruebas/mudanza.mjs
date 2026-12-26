// Una Frame de la 2.0.3, con dos personas y todo lo que pesa en las bases del motor web, se actualiza. Nada se pierde, nada
// se mezcla, y da igual que muera a mitad.
//   node pruebas/mudanza.mjs          (ver app.mjs)
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { abrirApp, espera, mirar, terminar, YO } from './app.mjs';
import { deElla, deEntonces, ELLA, sembrarBases } from './semilla-203.mjs';

const app = await abrirApp(deEntonces, { claves: deElla, bases: sembrarBases });
const p = app;
const huella = (de) => p.ev(`(async () => { const b = await (${de}); return b ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].slice(0, 8).join('.') + '·' + b.size : null; })()`);
const vieja = (almacen, id, campo) => `new Promise((r) => { const q = indexedDB.open('AetherMusicDB'); q.onsuccess = () => { const g = q.result.transaction('${almacen}').objectStore('${almacen}').get('${id}'); g.onsuccess = () => { q.result.close(); r(g.result?.${campo} ?? null); }; }; })`;
const nuevo = (quien, camino) => `fetch(__almacen.ver('${quien}/${camino}')).then((r) => (r.ok ? r.blob() : null))`;
const archivos = () => p.ev(`JSON.parse(JSON.stringify(__almacen.archivos))`);
const enOrden = (x) => JSON.stringify(x, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
const mudado = () => p.hasta(`localStorage.getItem('filesMoved_${YO}') !== null`, 40_000);

try {
  // Lo primero que se ve: la biblioteca, sin esperar a los audios. Y Frame muere en ese instante.
  await p.hasta(`(JSON.parse(localStorage.getItem('songs_${YO}') ?? '[]')).length > 0`, 15_000);
  // En un equipo rápido ya se mudaron: entonces se miran donde están ahora.
  const era = async (almacen, id, campo, ahora) => (await huella(vieja(almacen, id, campo))) ?? (await huella(nuevo(YO, ahora)));
  const antes = { s6: await era('song_files', 's6', 'file', 'cancion/s6.wav'), g1: await era('recording_files', 'g1', 'blob', 'grabacion/g1.weba') };
  await app.matarYabrir();
  p.errores.length = 0; // los de no poder escribir mientras el programa estaba muerto
  await mudado();

  console.log('\nSu música');
  const fichas = (await app.lee('songs')).sort((a, b) => a.seq - b.seq);
  mirar('todas sus canciones, y ninguna ajena', fichas.map((s) => s.title).join(' ') === 'Uno Dos Intro Intro Grande', JSON.stringify(fichas.map((s) => s.title)));
  mirar('dos distintas con el mismo nombre de archivo: las dos', new Set(fichas.map((s) => s.fileName)).size === 5 && fichas.some((s) => s.fileName === 'Intro (2).wav'), JSON.stringify(fichas.map((s) => s.fileName)));
  mirar('la repetida se quita, y la playlist pasa a la que queda', (await app.lee('playlists'))[0].songIds.join(' ') === 's2 s1', JSON.stringify(await app.lee('playlists')));
  const a = await archivos();
  mirar('cada audio en su carpeta', ['s1.wav', 's2.wav', 's3.wav', 's4.wav', 's6.wav'].every((n) => a[YO].cancion[n]), JSON.stringify(a[YO].cancion));
  mirar('un audio de 4 MB llega igual, byte a byte', antes.s6?.endsWith('·4016044') && (await huella(nuevo(YO, 'cancion/s6.wav'))) === antes.s6, `${antes.s6} · ${await huella(nuevo(YO, 'cancion/s6.wav'))}`);
  mirar('su portada y su letra', !!a[YO].portada?.['s1.png'] && !!a[YO].letra?.['s1.json'], JSON.stringify([a[YO].portada, a[YO].letra]));
  mirar('y la base suelta los audios que ya pasaron', (await huella(vieja('song_files', 's6', 'file'))) === null);

  console.log('\nLo demás');
  mirar('la grabación, igual byte a byte', antes.g1 !== null && (await huella(nuevo(YO, 'grabacion/g1.weba'))) === antes.g1, `${antes.g1}`);
  mirar('la imagen de la asignatura, con su fecha', a[YO].imagen?.['courseImage_c1.png']?.[1] === 1760000000000, JSON.stringify(a[YO].imagen));
  const enDisco = (r) => { try { return readFileSync(path.join(app.carpeta, YO, 'archivos', r), 'utf8'); } catch (e) { return String(e.code); } };
  mirar('el documento, con su nombre y en su sitio', enDisco('documento/n1/Ensayo.docx') === 'un documento de Word', enDisco('documento/n1/Ensayo.docx'));
  mirar('el adjunto de la tarea', enDisco('adjunto/a1/Apuntes ñ.txt') === 'apuntes de clase', JSON.stringify(a[YO].adjunto));
  const escucha = await p.ev(`({ mes: JSON.parse(localStorage.getItem('listening_${YO}')), archivos: __almacen.archivos['${YO}'].escucha })`);
  mirar('lo que escuchó: el mes en curso a mano y los cerrados en su archivo', Object.values(escucha.mes).reduce((s, d) => s + d.s, 0) === 40 && !!escucha.archivos['2026-10.json'] && JSON.parse(enDisco('escucha/2026-10.json'))['2026-10-03'].s === 100, JSON.stringify(escucha));
  mirar('la base conserva su copia de lo que no se puede volver a conseguir', (await huella(vieja('recording_files', 'g1', 'blob'))) === antes.g1);

  console.log('\nLo de otra persona');
  mirar('ni un archivo suyo se ha tocado', !a[ELLA] && (await huella(vieja('song_files', 'x1', 'file'))) !== null, JSON.stringify(a[ELLA] ?? null));
  mirar('y nada suyo está en la carpeta de esta', !readdirSync(path.join(app.carpeta, YO), { recursive: true }).some((f) => /[\\/_](x1|gx|cx|9{12})[./\\]/.test(String(f))));

  console.log('\nEn pantalla');
  await app.ve('/music');
  mirar('la biblioteca, con la portada', (await p.texto()).includes('Grande') && (await p.ev(`[...document.images].some((i) => i.src.includes('/portada/s1.png') && i.naturalWidth === 64)`)), (await p.texto()).slice(0, 200));
  await app.ve('/tareas');
  mirar('la tarea sigue con su adjunto', (await p.texto()).includes('Leer'));
  await app.ve('/knowledge');
  await p.hasta(`[...document.images].some((i) => i.src.includes('courseImage_c1.png'))`, 6000).catch(() => undefined);
  mirar('la imagen de la asignatura', await p.ev(`[...document.images].some((i) => i.src.includes('courseImage_c1.png') && i.naturalWidth === 64)`));

  await app.matarYabrir();
  await espera(1500);
  mirar('al abrir otra vez no se muda nada más', enOrden(await archivos()) === enOrden(a), `\n${enOrden(await archivos())}\n${enOrden(a)}`);
  mirar('sin errores en la consola', p.errores.length === 0, p.errores.slice(0, 4).join(' ‖ ').slice(0, 700));
} catch (e) {
  mirar('la prueba llegó al final', false, `${e.stack}\n${p.errores.slice(0, 4).join('\n')}`);
} finally {
  await app.fin();
}
terminar();
