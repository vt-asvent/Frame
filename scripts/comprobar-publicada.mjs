// Mira una publicación desde fuera, como la mira una app instalada: qué versión anuncia cada dirección, si el archivo que
// entrega es el que dice (peso, huella y firma) y si alguna obliga a actualizar. Sin claves: solo lo que ve cualquiera.
//
//   node scripts/comprobar-publicada.mjs                 las dos plataformas
//   node scripts/comprobar-publicada.mjs windows 2.0.3   solo una, y que sea esa versión
//   node scripts/comprobar-publicada.mjs --local <instalador.exe>   la firma, antes de subir nada
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Desde qué versión se puede seguir sin actualizar: nunca se obliga a nadie (10-nov-2026). */
const MINIMA = { windows: '1.9.1', android: '1.3.1' };
const CASAS = ['vt-asvent', 'GasparRojasDiego'];
const PAGINAS = ['https://vt-asvent.github.io/frame-app', 'https://gasparrojasdiego.github.io/frame-app'];

let fallos = 0;
const mirar = (que, bien, detalle = '') => {
  console.log(`${bien ? '  bien ' : '✗ MAL  '} ${que}${detalle ? ` — ${detalle}` : ''}`);
  if (!bien) fallos++;
};
const bajar = async (url) => {
  const r = await fetch(`${url}${url.includes('?') ? '&' : '?'}v=${Date.now()}`, { signal: AbortSignal.timeout(300_000) });
  if (!r.ok) throw new Error(`${r.status} en ${url}`);
  return Buffer.from(await r.arrayBuffer());
};
const bajarJson = async (url) => JSON.parse(await bajar(url));
const huella = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** La firma de Tauri es la de minisign: Ed25519 sobre el resumen BLAKE2b del archivo, y otra sobre el comentario. */
function firmaBuena(bytes, firma) {
  const conf = JSON.parse(readFileSync(path.join(raiz, 'src-tauri/tauri.conf.json'), 'utf8'));
  const linea = (texto, n) => Buffer.from(Buffer.from(texto, 'base64').toString().split('\n')[n], 'base64');
  const publica = linea(conf.plugins.updater.pubkey, 1);
  const [, , comentario] = Buffer.from(firma, 'base64').toString().split('\n');
  const sello = linea(firma, 1);
  const clave = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publica.subarray(10)]), format: 'der', type: 'spki' });
  const mensaje = sello.subarray(0, 2).toString() === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes;
  const deQuien = sello.subarray(2, 10).equals(publica.subarray(2, 10));
  const global = Buffer.concat([sello.subarray(10), Buffer.from(comentario.replace('trusted comment: ', ''))]);
  return deQuien && verify(null, mensaje, clave, sello.subarray(10)) && verify(null, global, clave, linea(firma, 3));
}

async function windows(version) {
  const casas = await Promise.all(CASAS.map((c) => bajarJson(`https://github.com/${c}/frame-app/releases/latest/download/latest.json`)));
  for (const [i, m] of casas.entries()) {
    const de = CASAS[i];
    mirar(`Windows · ${de} anuncia la ${version ?? m.version}`, !version || m.version === version, m.version);
    mirar(`Windows · ${de} no obliga a nadie`, m.frame?.minimum === MINIMA.windows, `mínima ${m.frame?.minimum}`);
    const { url, signature } = m.platforms['windows-x86_64'];
    const exe = await bajar(url);
    mirar(`Windows · ${de} entrega lo que anuncia`, exe.length === m.frame.size && url.includes(`/${de}/`) && url.includes(m.version), `${exe.length} bytes`);
    mirar(`Windows · ${de} va firmada`, firmaBuena(exe, signature));
    const sha = huella(exe);
    const otra = huella(await bajar(`https://github.com/${de}/frame-app/releases/latest/download/Frame-Setup.exe`));
    mirar(`Windows · ${de} da el mismo instalador en la web`, otra === sha, sha.slice(0, 12));
    const pagina = await bajarJson(`${PAGINAS[i]}/version.json`);
    mirar(`Windows · la página de ${de} dice esa versión y esa huella`, pagina.version === m.version && pagina.sha256 === sha && pagina.size === exe.length, pagina.version);
  }
}

async function android(version) {
  for (const [i, pagina] of PAGINAS.entries()) {
    const m = await bajarJson(`${pagina}/android.json`);
    const de = CASAS[i];
    mirar(`Android · ${de} anuncia la ${version ?? m.version}`, !version || m.version === version, m.version);
    mirar(`Android · ${de} no obliga a nadie`, m.minimum === MINIMA.android, `mínima ${m.minimum}`);
    const apk = await bajar(m.url);
    mirar(`Android · ${de} entrega lo que anuncia`, apk.length === m.size && huella(apk) === m.sha256, `${apk.length} bytes`);
    const web = (await bajar(`${pagina}/`)).toString();
    mirar(`Android · el botón de la página de ${de} baja esa versión`, web.includes(`android-v${m.version}/`));
  }
}

const [que, dato] = process.argv.slice(2);
if (que === '--local') {
  const firma = `${dato}.sig`;
  mirar(`${path.basename(dato)} va firmada`, existsSync(firma) && firmaBuena(readFileSync(dato), readFileSync(firma, 'utf8').trim()));
} else {
  for (const [nombre, prueba] of Object.entries({ windows, android })) {
    if (que && que !== nombre) continue;
    await prueba(dato).catch((e) => mirar(`${nombre} · se pudo mirar entera`, false, e.message));
  }
}
console.log(fallos ? `\n${fallos} cosa(s) mal` : '\nTodo en su sitio');
process.exit(fallos ? 1 : 0);
