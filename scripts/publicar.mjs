// Publicar Frame: compilar, subir y mirar desde fuera que quedó bien. Un guion para Windows, Android y la web, sin pasos que
// recordar: lo que falte se comprueba antes de subir nada, y si algo se corta, se vuelve a lanzar y sigue donde quedó.
//
//   node scripts/publicar.mjs compilar windows|android        el instalador o el APK, firmados
//   node scripts/publicar.mjs windows [--notas "…"]           lo compilado, a las dos casas y a la web
//   node scripts/publicar.mjs android [--notas "…"]
//   node scripts/publicar.mjs web ["qué cambió"]              la página y su espejo
//   node scripts/publicar.mjs comprobar [windows|android] [versión]   lo publicado, como lo ve cualquiera (sin claves)
//   node scripts/publicar.mjs llegan [versión]                una máquina limpia instala versiones viejas y se actualiza a la publicada
//   node scripts/publicar.mjs vigente <versión>               cuál se ofrece en Windows: para retirar una, la anterior
//   node scripts/publicar.mjs viejas [--quitar]               los instaladores de versiones viejas (sin --quitar, solo la lista)
//   … --ensayo                                                 hace todas las comprobaciones y no sube nada
//
// Nadie ve una versión a medias: el release nace como borrador, se suben sus archivos, GitHub dice la huella de cada uno y,
// solo si es la del disco, se hace visible. Y nunca se obliga a actualizar: MINIMA no se toca al publicar.
// En Windows, además, una máquina limpia se actualiza a la recién publicada como lo hará la gente; si no llega entera, se
// vuelve a ofrecer la anterior.
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOVIL = path.resolve(RAIZ, '../Frame Movil');
/** Desde qué versión se puede seguir sin actualizar: nunca se obliga a nadie (10-nov-2026). */
const MINIMA = { windows: '1.9.1', android: '1.3.1' };
/** Cada una con su página: la primera es la de ahora; la segunda la leen las versiones anteriores a la 1.7.3. */
const CASAS = [
  { de: 'vt-asvent', web: path.join(RAIZ, 'website-vt'), pagina: 'https://vt-asvent.github.io/frame-app' },
  { de: 'GasparRojasDiego', web: path.join(RAIZ, 'website'), pagina: 'https://gasparrojasdiego.github.io/frame-app' },
];
/** El certificado con que van firmados todos los APK: con otro, Android no instala la versión nueva encima. */
const CERTIFICADO = 'cbe1509fa79e8c3cb86bd63c9acd2ef99e0929541f4bb1cf5981d5aa32779993';
const APK = path.join(MOVIL, 'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk');

const di = (texto) => console.log(`==> ${texto}`);
const git = (donde, ...a) => execFileSync('git', ['-C', donde, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
/** Lo que aún no está en Git, por su contenido: compilar cambia los finales de línea de Cargo.toml, y eso no es un cambio. */
const sinGuardar = (repo) => `${git(repo, 'diff', 'HEAD', '--name-only')}\n${git(repo, 'ls-files', '--others', '--exclude-standard')}`.trim();
const json = (archivo) => JSON.parse(readFileSync(archivo, 'utf8'));
const huella = (bytes) => createHash('sha256').update(bytes).digest('hex');
const mayor = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;
const exigir = (bien, porque) => {
  if (!bien) throw new Error(porque);
};

// ---------------------------------------------------------------- compilar

const raizDe = (app) => (app === 'windows' ? RAIZ : MOVIL);
/** Lo que no entra en lo compilado: cambiarlo no obliga a compilar otra vez. */
const APARTE = /^(pruebas|\.github|nube-ia|supabase|copia)\/|^scripts\/publicar\.mjs$|\.md$/;
const mismoCodigo = (repo, uno, otro) => git(repo, 'diff', '--name-only', uno, otro).split('\n').every((f) => !f || APARTE.test(f));
const versionDe = (app) => json(path.join(raizDe(app), 'src-tauri/tauri.conf.json')).version;
const artefactoDe = (app) => (app === 'windows' ? path.join(RAIZ, `src-tauri/target/release/bundle/nsis/Frame_${versionDe(app)}_x64-setup.exe`) : APK);
/** De qué código salió lo compilado. */
const actaDe = (app) => `${artefactoDe(app)}.acta.json`;
const codigoDe = (app) => (app === 'windows' ? { frame: git(RAIZ, 'rev-parse', 'HEAD') } : { frame: git(RAIZ, 'rev-parse', 'HEAD'), movil: git(MOVIL, 'rev-parse', 'HEAD') });

function compilar(app) {
  const donde = raizDe(app);
  for (const repo of app === 'windows' ? [RAIZ] : [RAIZ, MOVIL]) exigir(!sinGuardar(repo), `Hay cambios sin guardar en ${path.basename(repo)}: el acta diría un código que no es.`);
  const codigo = codigoDe(app);
  // La capa de Android vive en el repositorio privado, donde GitHub no la prueba: aquí. Lo que no necesita la interfaz, antes de compilarla.
  const probar = (cuales, servir) => execFileSync(process.execPath, ['pruebas/todas.mjs', ...cuales], { cwd: RAIZ, stdio: 'inherit', env: { ...process.env, SERVIR: servir } });
  if (app === 'android') probar(['Android', 'avisos-android', 'comprobar'], 'ninguno');
  const env = { ...process.env, CARGO_TERM_COLOR: 'never', NODE_OPTIONS: '--max-old-space-size=3072' };
  // Los mensajes de los paquetes de Rust llevan la ruta donde se compilaron: el nombre de usuario de esta laptop, 400 veces.
  const apodos = { [path.join(os.homedir(), '.cargo')]: 'cargo', [path.join(os.homedir(), '.rustup')]: 'rustup', [donde]: 'frame', [RAIZ]: 'frame' };
  env.CARGO_ENCODED_RUSTFLAGS = Object.entries(apodos).map(([de, a]) => `--remap-path-prefix=${de}=${a}`).join('\x1f');
  if (app === 'windows') Object.assign(env, { TAURI_SIGNING_PRIVATE_KEY: readFileSync(path.join(RAIZ, 'keys/frame-updater.key'), 'utf8'), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' });
  else {
    env.JAVA_HOME ??= 'C:\\Program Files\\Android\\Android Studio\\jbr';
    env.NDK_HOME ??= path.join(env.ANDROID_HOME, 'ndk', readdirSync(path.join(env.ANDROID_HOME, 'ndk')).sort().at(-1));
    env.GRADLE_OPTS ??= '-Dorg.gradle.daemon=false -Dorg.gradle.workers.max=2';
  }
  const extra = process.env.EXTRA?.split(' ') ?? [];
  const orden = app === 'windows' ? ['build', ...extra] : ['android', 'build', '--apk', '--target', 'aarch64', ...extra];
  execFileSync(process.execPath, [path.join(donde, 'node_modules/@tauri-apps/cli/tauri.js'), ...orden], { cwd: donde, env, stdio: 'inherit' });
  // Sin acta no se publica: lo que sale de aquí, al menos, abre, guarda y encuentra lo guardado.
  rmSync(actaDe(app), { force: true });
  if (app === 'windows') execFileSync(process.execPath, [path.join(RAIZ, 'pruebas/programa.mjs'), path.join(RAIZ, 'src-tauri/target/release/frame.exe')], { cwd: RAIZ, stdio: 'inherit' });
  else {
    const comun = path.join(RAIZ, 'src-tauri/comun');
    execFileSync('cargo', ['build', '--release', '--example', 'servir'], { cwd: comun, stdio: 'inherit' });
    probar(['pantalla/', '+(Android)'], path.join(comun, `target/release/examples/servir${process.platform === 'win32' ? '.exe' : ''}`));
  }
  exigir(JSON.stringify(codigoDe(app)) === JSON.stringify(codigo), 'El código cambió mientras se compilaba: hay que compilar otra vez');
  const bytes = readFileSync(artefactoDe(app));
  writeFileSync(actaDe(app), JSON.stringify({ version: versionDe(app), ...codigo, sha256: huella(bytes), peso: bytes.length, prueba: extra.length > 0 }, null, 1));
  di(`${path.basename(artefactoDe(app))} · ${bytes.length} bytes · ${huella(bytes)}`);
}

// ---------------------------------------------------------------- comprobar antes

/** La firma de Tauri es la de minisign: Ed25519 sobre el resumen BLAKE2b del archivo, y otra sobre el comentario. */
function firmaBuena(bytes, firma) {
  const linea = (texto, n) => Buffer.from(Buffer.from(texto, 'base64').toString().split('\n')[n], 'base64');
  const publica = linea(json(path.join(RAIZ, 'src-tauri/tauri.conf.json')).plugins.updater.pubkey, 1);
  const [, , comentario] = Buffer.from(firma, 'base64').toString().split('\n');
  const sello = linea(firma, 1);
  const clave = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publica.subarray(10)]), format: 'der', type: 'spki' });
  const mensaje = sello.subarray(0, 2).toString() === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes;
  const global = Buffer.concat([sello.subarray(10), Buffer.from(comentario.replace('trusted comment: ', ''))]);
  return sello.subarray(2, 10).equals(publica.subarray(2, 10)) && verify(null, mensaje, clave, sello.subarray(10)) && verify(null, global, clave, linea(firma, 3));
}

function certificadoDe(apk) {
  const herramientas = path.join(process.env.ANDROID_HOME, 'build-tools');
  const java = path.join(process.env.JAVA_HOME ?? 'C:\\Program Files\\Android\\Android Studio\\jbr', 'bin/java');
  const dice = execFileSync(java, ['-jar', path.join(herramientas, readdirSync(herramientas).sort().at(-1), 'lib/apksigner.jar'), 'verify', '--print-certs', apk], { encoding: 'utf8' });
  return /certificate SHA-256 digest: ([0-9a-f]{64})/.exec(dice)?.[1];
}

const casaDe = (repo) => /github\.com[:/](.+?)(?:\.git)?$/.exec(git(repo, 'remote', 'get-url', 'origin'))[1];

/** Las pruebas de GitHub sobre este mismo código, hasta que terminen: si alguna falla, no se publica. */
async function probado(repo) {
  const casa = casaDe(repo);
  const commit = git(repo, 'rev-parse', 'HEAD');
  for (let vez = 0; ; vez++) {
    const { workflow_runs: pasos } = await github('GET', `/repos/${casa}/actions/runs?head_sha=${commit}&event=push&per_page=50`);
    const mal = pasos.find((r) => r.status === 'completed' && !['success', 'skipped', 'neutral'].includes(r.conclusion));
    exigir(!mal, `Las pruebas de ${casa} no pasaron con este código: ${mal?.html_url}`);
    if (pasos.length ? pasos.every((r) => r.status === 'completed') : vez > 2 && !existsSync(path.join(repo, '.github/workflows/pruebas.yml'))) return;
    exigir(vez < 120, `Las pruebas de ${casa} no terminan`);
    if (vez === 0) di(`Espero a las pruebas de ${casa}`);
    await new Promise((sigue) => setTimeout(sigue, 20_000));
  }
}

/** Todo lo que tiene que cuadrar antes de que nadie vea nada. */
async function listo(app) {
  const donde = raizDe(app), version = versionDe(app);
  const cargo = readFileSync(path.join(donde, 'src-tauri/Cargo.toml'), 'utf8'), candado = readFileSync(path.join(donde, 'src-tauri/Cargo.lock'), 'utf8');
  const paquete = json(path.join(donde, 'package-lock.json'));
  const dicen = {
    'tauri.conf.json': version, 'Cargo.toml': /^version = "(.+)"/m.exec(cargo)?.[1], 'Cargo.lock': /name = "frame"\r?\nversion = "(.+)"/.exec(candado)?.[1],
    'package.json': json(path.join(donde, 'package.json')).version, 'package-lock.json': paquete.version, 'package-lock.json (raíz)': paquete.packages[''].version,
  };
  exigir(new Set(Object.values(dicen)).size === 1, `Las versiones no cuadran: ${JSON.stringify(dicen)}`);
  exigir(/^\d\.\d\.\d$/.test(version), `${version} no es una versión de Frame (tres cifras, de una en una)`);

  for (const repo of app === 'windows' ? [RAIZ] : [RAIZ, MOVIL]) {
    exigir(!sinGuardar(repo), `Hay cambios sin guardar en ${path.basename(repo)}`);
    git(repo, 'fetch', '--quiet', 'origin', 'main');
    exigir(git(repo, 'rev-parse', 'HEAD') === git(repo, 'rev-parse', 'origin/main'), `El código de ${path.basename(repo)} no está en main de GitHub`);
    await probado(repo);
  }
  const artefacto = artefactoDe(app);
  exigir(existsSync(artefacto) && existsSync(actaDe(app)), `Falta compilar la ${version}: node scripts/publicar.mjs compilar ${app}`);
  const bytes = readFileSync(artefacto), acta = json(actaDe(app)), codigo = codigoDe(app);
  exigir(acta.sha256 === huella(bytes) && acta.version === version, 'El archivo no es el del acta: hay que compilar otra vez');
  exigir(!acta.prueba, 'Se compiló para pruebas (EXTRA): hay que compilar otra vez');
  exigir(Object.entries(codigo).every(([de, commit]) => acta[de] && mismoCodigo(de === 'movil' ? MOVIL : RAIZ, acta[de], commit)), `Se compiló con otro código (${JSON.stringify(acta)}): hay que compilar otra vez`);
  const firma = app === 'windows' ? readFileSync(`${artefacto}.sig`, 'utf8').trim() : null;
  exigir(app === 'windows' ? firmaBuena(bytes, firma) : certificadoDe(artefacto) === CERTIFICADO, 'La firma no es la de Frame: nadie podría actualizar');

  const publicada = await anunciada(app).catch(() => null);
  exigir(!publicada || !mayor(publicada, version), `Ya está publicada la ${publicada}, que es mayor`);
  for (const { de, web } of CASAS) {
    exigir(existsSync(path.join(web, '.git')), `Falta ${web} (la web de ${de})`);
    exigir(!git(web, 'status', '--porcelain'), `Hay cambios sin guardar en la web de ${de}: publícalos o quítalos antes`);
    git(web, 'pull', '--quiet', '--ff-only');
  }
  di(`Frame ${version} para ${app}: ${bytes.length} bytes · ${huella(bytes)}`);
  return { version, artefacto, bytes, sha256: huella(bytes), firma };
}

// ---------------------------------------------------------------- subir

let llave;
async function github(metodo, ruta, cuerpo, tipo = 'application/json') {
  llave ??= /^password=(.+)$/m.exec(execFileSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' }))[1];
  const url = ruta.startsWith('https:') ? ruta : `https://api.github.com${ruta}`;
  for (let vez = 1; ; vez++) {
    const r = await fetch(url, { method: metodo, headers: { authorization: `Bearer ${llave}`, accept: 'application/vnd.github+json', 'content-type': tipo }, body: Buffer.isBuffer(cuerpo) || !cuerpo ? cuerpo : JSON.stringify(cuerpo) }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
    if (r.ok) return r.status === 204 ? null : r.json();
    const dice = (await r.text()).slice(0, 300);
    if (vez === 4 || (r.status >= 400 && r.status < 500 && r.status !== 429)) throw new Error(`GitHub contestó ${r.status} a ${metodo} ${ruta}: ${dice}`);
    await new Promise((sigue) => setTimeout(sigue, 3000 * vez));
  }
}

/** Un release con sus archivos: en borrador hasta que GitHub confirme la huella de cada uno. */
async function lanzar(de, { etiqueta, nombre, notas, ultimo, archivos }) {
  const repo = `/repos/${de}/frame-app/releases`;
  const igual = (r, { como, bytes }) => r.assets?.find((a) => a.name === como)?.digest === `sha256:${huella(bytes)}`;
  let release = (await github('GET', `${repo}?per_page=100`)).find((r) => r.tag_name === etiqueta);
  if (release && !release.draft) {
    exigir(archivos.every((a) => a.como === 'latest.json' || igual(release, a)), `${de} ya tiene la ${etiqueta} con otros archivos: hay que subir de versión`);
    return di(`${de}: ${etiqueta} ya estaba publicada`);
  }
  release ??= await github('POST', repo, { tag_name: etiqueta, name: nombre, body: notas, draft: true });
  for (const archivo of archivos) {
    if (igual(release, archivo)) continue;
    const viejo = release.assets?.find((a) => a.name === archivo.como);
    if (viejo) await github('DELETE', `${repo}/assets/${viejo.id}`); // el de un intento cortado, en este borrador
    di(`${de}: subo ${archivo.como} (${(archivo.bytes.length / 1048576).toFixed(1)} MB)`);
    await github('POST', `https://uploads.github.com${repo}/${release.id}/assets?name=${encodeURIComponent(archivo.como)}`, archivo.bytes, archivo.tipo);
  }
  release = await github('GET', `${repo}/${release.id}`);
  for (const archivo of archivos) exigir(igual(release, archivo), `${de}: ${archivo.como} no llegó entero`);
  await github('PATCH', `${repo}/${release.id}`, { name: nombre, body: notas, draft: false, make_latest: String(ultimo) });
  di(`${de}: ${etiqueta} publicada`);
}

/** La misma página en las dos casas: cambia, guarda, sube y copia. */
function publicarWeb(mensaje, cambiar = () => undefined) {
  const [espejo, origen] = CASAS;
  const subir = (web) => {
    if (git(web, 'status', '--porcelain')) {
      git(web, 'add', '-A');
      git(web, 'commit', '--quiet', '-m', mensaje);
    }
    git(web, 'push', '--quiet');
  };
  cambiar(origen.web);
  subir(origen.web);
  const [van, sobran] = [git(origen.web, 'ls-files').split('\n'), git(espejo.web, 'ls-files').split('\n')];
  for (const f of van) {
    mkdirSync(path.dirname(path.join(espejo.web, f)), { recursive: true });
    cpSync(path.join(origen.web, f), path.join(espejo.web, f));
  }
  for (const f of sobran) if (f && !van.includes(f)) rmSync(path.join(espejo.web, f));
  subir(espejo.web);
  di(`Las dos páginas, al día: ${mensaje}`);
}

const verHuella = (archivo) => `\`\`\`powershell\nGet-FileHash .\\${archivo} -Algorithm SHA256\n\`\`\``;

/** Lo que dice la página de la versión de Windows. */
function fichaDeWindows(web, { version, date, size, sha256 }) {
  const pagina = path.join(web, 'index.html');
  writeFileSync(path.join(web, 'version.json'), `${JSON.stringify({ version, date, size, sha256 }, null, 2)}\n`);
  writeFileSync(pagina, readFileSync(pagina, 'utf8').replace(/(<span data-size>)[^<]*/g, `$1${Math.round(size / 1048576)} MB`)); // lo que se lee antes de que cargue version.json
}

/** Cuál se ofrece en Windows. Quien ya instaló otra se queda en ella: los datos valen de una a otra desde la 2.0.4. */
async function vigente(version) {
  let suya;
  for (const { de } of CASAS) {
    const release = await github('GET', `/repos/${de}/frame-app/releases/tags/v${version}`);
    await github('PATCH', `/repos/${de}/frame-app/releases/${release.id}`, { make_latest: 'true' });
    suya ??= release;
  }
  const { size, digest } = suya.assets.find((a) => a.name === `Frame_${version}_x64-setup.exe`);
  publicarWeb(`Se ofrece Frame ${version} para Windows`, (web) => fichaDeWindows(web, { version, date: suya.published_at, size, sha256: digest.replace('sha256:', '') }));
  di(`Windows: ahora se ofrece la ${version}`);
}

/** ¿Llega la gente a esta versión, y entera? Una máquina limpia de GitHub instala versiones viejas, trabaja en ellas y pulsa «Actualizar ahora». */
async function llegan(version, desde) {
  const flujo = `/repos/${casaDe(RAIZ)}/actions/workflows/actualizar.yml`, antes = Date.now() - 10_000;
  await github('POST', `${flujo}/dispatches`, { ref: 'main', inputs: { hasta: version, ...(desde && { desde: JSON.stringify(desde) }) } });
  di(`Una máquina limpia se actualiza a la ${version} como lo hará la gente`);
  for (let vez = 0; vez < 90; vez++) {
    await new Promise((sigue) => setTimeout(sigue, 20_000));
    const suya = (await github('GET', `${flujo}/runs?event=workflow_dispatch&per_page=5`)).workflow_runs.find((r) => Date.parse(r.created_at) > antes);
    if (suya?.status === 'completed') {
      di(`${suya.conclusion === 'success' ? 'Llega entera' : 'NO llega entera'}: ${suya.html_url}`);
      return suya.conclusion === 'success';
    }
  }
  return false;
}

async function publicar(app, { notas = '', ensayo }) {
  const anterior = await anunciada(app).catch(() => null);
  const { version, bytes, sha256, firma } = await listo(app);
  if (ensayo) return di('Ensayo: todo cuadra. No se subió nada.');
  const cuando = new Date().toISOString().replace(/\.\d+Z/, 'Z');
  const binario = 'application/octet-stream';
  for (const { de } of CASAS) {
    if (app === 'windows') {
      const suyo = `Frame_${version}_x64-setup.exe`;
      const latest = {
        version, notes: `Frame ${version}`, pub_date: cuando,
        frame: { size: bytes.length, minimum: MINIMA.windows }, // lo lee src/lib/updater.ts
        platforms: { 'windows-x86_64': { signature: firma, url: `https://github.com/${de}/frame-app/releases/download/v${version}/${suyo}` } },
      };
      await lanzar(de, {
        etiqueta: `v${version}`, nombre: `Frame ${version}`, ultimo: true,
        notas: `Frame ${version} — instalador para Windows 10 y 11 (64 bits). La app instalada avisa de la versión nueva y se actualiza con un clic. ${notas}\n\n**SHA-256 del instalador:** \`${sha256}\`\n\nCompruébalo en PowerShell antes de instalar:\n\n${verHuella('Frame-Setup.exe')}\n\nCada versión va firmada: Frame solo instala actualizaciones con la firma de Asvent.`,
        archivos: [
          { como: suyo, bytes, tipo: binario }, { como: 'Frame-Setup.exe', bytes, tipo: binario },
          { como: 'SHA256SUMS.txt', bytes: Buffer.from(`${sha256}  ${suyo}\n${sha256}  Frame-Setup.exe\n`), tipo: 'text/plain' },
          { como: 'latest.json', bytes: Buffer.from(JSON.stringify(latest, null, 2)), tipo: 'application/json' },
        ],
      });
    } else {
      // Nunca «latest»: el actualizador de Windows dejaría de encontrar el suyo.
      await lanzar(de, {
        etiqueta: `android-v${version}`, nombre: `Frame ${version} para Android`, ultimo: false,
        notas: `Frame ${version} para Android (teléfonos y tablets, Android 8 o superior). Se instala encima de la versión anterior sin perder datos, también desde «Actualizar ahora» dentro de la app. ${notas}\n\n**SHA-256 del APK:** \`${sha256}\`\n\n${verHuella('Frame-Android.apk')}`,
        archivos: [{ como: 'Frame-Android.apk', bytes, tipo: 'application/vnd.android.package-archive' }],
      });
    }
  }
  publicarWeb(`Frame ${version} para ${app === 'windows' ? 'Windows' : 'Android'}`, (web) => {
    if (app === 'windows') return fichaDeWindows(web, { version, date: cuando, size: bytes.length, sha256 });
    const escribir = (archivo, texto) => writeFileSync(path.join(web, archivo), texto);
    const mega = `${Math.round(bytes.length / 1048576)} MB`;
    const indice = readFileSync(path.join(web, 'index.html'), 'utf8');
    const apk = `https://github.com/vt-asvent/frame-app/releases/download/android-v${version}/Frame-Android.apk`;
    escribir('android.json', `${JSON.stringify({ version, minimum: MINIMA.android, url: apk, sha256, size: bytes.length, date: cuando }, null, 2)}\n`);
    escribir('index.html', indice.replace(/(<span data-size-android>)[^<]*/g, `$1${mega}`).replace(/https:\/\/github\.com\/[\w-]+\/frame-app\/releases\/download\/android-v[\d.]+\/Frame-Android\.apk/g, apk));
  });
  // GitHub tarda un par de minutos en servir la página nueva.
  for (let vez = 1; vez <= 8; vez++) {
    const mal = await comprobar(app, version, vez < 8);
    if (!mal) break;
    exigir(vez < 8, 'Publicada, pero desde fuera algo no cuadra (arriba, en rojo)');
    await new Promise((sigue) => setTimeout(sigue, 30_000));
  }
  if (app === 'windows') {
    const otra = anterior && anterior !== version ? anterior : null;
    const desde = [...new Set(['2.0.2', otra, 'ella misma'].filter(Boolean))];
    // Dos veces: que un tropiezo de GitHub no retire una versión buena.
    if (!(await llegan(version, desde)) && !(await llegan(version, desde))) {
      if (otra) await vigente(otra);
      throw new Error(`Quien se actualiza no llega entero a la ${version}${otra ? `: se vuelve a ofrecer la ${otra}` : ''}`);
    }
  }
  di(`Frame ${version} para ${app}: publicada y comprobada desde fuera`);
}

// ---------------------------------------------------------------- mirar desde fuera

const bajar = async (url) => {
  const r = await fetch(`${url}${url.includes('?') ? '&' : '?'}v=${Date.now()}`, { signal: AbortSignal.timeout(300_000) });
  exigir(r.ok, `${r.status} en ${url}`);
  return Buffer.from(await r.arrayBuffer());
};
const bajarJson = async (url) => JSON.parse(await bajar(url));
const anunciada = async (app) => (app === 'windows' ? (await bajarJson(`https://github.com/${CASAS[0].de}/frame-app/releases/latest/download/latest.json`)).version : (await bajarJson(`${CASAS[0].pagina}/android.json`)).version);

/** Lo publicado, como lo ve una app instalada: qué anuncia cada casa, si entrega lo que dice y si obliga a alguien. */
async function comprobar(app, version, callado = false) {
  let mal = 0;
  const mirar = (que, bien, detalle = '') => {
    if (!bien) mal++;
    if (!callado) console.log(`${bien ? '  bien ' : '✗ MAL  '} ${que}${detalle ? ` — ${detalle}` : ''}`);
  };
  for (const { de, pagina } of CASAS) {
    try {
      if (app === 'windows') {
        const m = await bajarJson(`https://github.com/${de}/frame-app/releases/latest/download/latest.json`);
        mirar(`Windows · ${de} anuncia la ${version ?? m.version}`, !version || m.version === version, m.version);
        if (callado && mal) return mal;
        mirar(`Windows · ${de} no obliga a nadie`, m.frame?.minimum === MINIMA.windows, `mínima ${m.frame?.minimum}`);
        const { url, signature } = m.platforms['windows-x86_64'];
        const exe = await bajar(url), sha = huella(exe);
        mirar(`Windows · ${de} entrega lo que anuncia`, exe.length === m.frame.size && url.includes(`/${de}/`) && url.includes(m.version), `${exe.length} bytes`);
        mirar(`Windows · ${de} va firmada`, firmaBuena(exe, signature));
        mirar(`Windows · ${de} da el mismo instalador en la web`, huella(await bajar(`https://github.com/${de}/frame-app/releases/latest/download/Frame-Setup.exe`)) === sha, sha.slice(0, 12));
        const dice = await bajarJson(`${pagina}/version.json`);
        mirar(`Windows · la página de ${de} dice esa versión y esa huella`, dice.version === m.version && dice.sha256 === sha && dice.size === exe.length, dice.version);
      } else {
        const m = await bajarJson(`${pagina}/android.json`);
        mirar(`Android · ${de} anuncia la ${version ?? m.version}`, !version || m.version === version, m.version);
        if (callado && mal) return mal;
        mirar(`Android · ${de} no obliga a nadie`, m.minimum === MINIMA.android, `mínima ${m.minimum}`);
        const apk = await bajar(m.url);
        mirar(`Android · ${de} entrega lo que anuncia`, apk.length === m.size && huella(apk) === m.sha256, `${apk.length} bytes`);
        mirar(`Android · el botón de la página de ${de} baja esa versión`, (await bajar(`${pagina}/`)).toString().includes(`android-v${m.version}/`));
      }
    } catch (error) {
      mirar(`${app} · ${de} se pudo mirar entera`, false, error.message);
    }
  }
  return mal;
}

// ---------------------------------------------------------------- versiones viejas

/** Los instaladores de versiones viejas de Frame. Se quedan las dos últimas de cada app y todo lo de las demás que viven en la misma casa. */
async function viejas(quitar) {
  for (const { de } of CASAS) {
    const todos = [];
    for (let n = 1, tanda; (tanda = await github('GET', `/repos/${de}/frame-app/releases?per_page=100&page=${n}`)).length > 0; n++) todos.push(...tanda);
    for (const serie of [/^v(\d[\d.]*)$/, /^android-v(\d[\d.]*)$/]) {
      const suyos = todos.filter((r) => serie.test(r.tag_name) && !r.draft).sort((a, b) => (mayor(serie.exec(a.tag_name)[1], serie.exec(b.tag_name)[1]) ? -1 : 1));
      const sobran = suyos.slice(2).flatMap((r) => r.assets.filter((a) => /\.(exe|msi|msix|apk)$/.test(a.name)).map((a) => ({ id: a.id, nombre: `${r.tag_name}/${a.name}`, peso: a.size })));
      di(`${de}: se quedan ${suyos.slice(0, 2).map((r) => r.tag_name).join(' y ')}; sobran ${sobran.length} (${Math.round(sobran.reduce((s, a) => s + a.peso, 0) / 1048576)} MB)`);
      for (const { id, nombre } of sobran) {
        console.log(`    ${nombre}`);
        if (quitar) await github('DELETE', `/repos/${de}/frame-app/releases/assets/${id}`);
      }
    }
  }
}

// ----------------------------------------------------------------

const [que, dato, ...resto] = process.argv.slice(2);
const opcion = (nombre) => { const i = process.argv.indexOf(nombre); return i < 0 ? undefined : process.argv[i + 1]; };
const ensayo = process.argv.includes('--ensayo');
const APPS = ['windows', 'android'];
try {
  if (que === 'compilar' && APPS.includes(dato)) compilar(dato);
  else if (APPS.includes(que)) await publicar(que, { notas: opcion('--notas'), ensayo });
  else if (que === 'web') {
    const mensaje = !dato || dato.startsWith('--') ? 'La página, al día' : dato;
    if (ensayo) di(`Ensayo: ${git(CASAS[1].web, 'status', '--short') || 'nada que publicar'}`);
    else publicarWeb(mensaje);
  }
  else if (que === 'llegan') exigir(await llegan(dato ?? (await anunciada('windows'))), 'Quien se actualiza no llega entero');
  else if (que === 'vigente') {
    exigir(/^\d\.\d\.\d$/.test(dato ?? ''), 'Di cuál: node scripts/publicar.mjs vigente 2.0.6');
    await vigente(dato);
  }
  else if (que === 'viejas') await viejas(process.argv.includes('--quitar'));
  else if (que === 'comprobar') {
    let mal = 0;
    for (const app of APPS) if (!dato || dato === app) mal += await comprobar(app, resto[0]);
    exigir(!mal, `${mal} cosa(s) mal`);
    di('Todo en su sitio');
  } else console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^\/\/ ?/gm, ''));
} catch (error) {
  console.error(`✗ ${error.message}`);
  process.exit(1);
}
