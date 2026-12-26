// El almacén entero, por el camino real: una página en Edge, el puente y Rust escribiendo en el disco.
//   SERVIR=<almacen/target/…/servir.exe> node pruebas/almacen/pagina.mjs
// (cargo build --release --example servir, en src-tauri/comun)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirNavegador, politica } from '../navegador.mjs';

const SERVIR = process.env.SERVIR;
const base = mkdtempSync(path.join(os.tmpdir(), 'frame-almacen-'));
const [dist, datos] = ['dist', 'datos'].map((d) => path.join(base, d));
mkdirSync(dist);
// La primera línea de la app: ya tiene que estar todo.
writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><head><script>window.alPrincipio = localStorage.getItem("tema"); window.avisos = []; addEventListener("storage", (e) => avisos.push([e.key, e.newValue]));</script></head><body>Frame</body></html>');
writeFileSync(path.join(dist, 'vacio.txt'), 'nada');

let fallos = 0;
const mirar = (que, bien, detalle = '') => { console.log(`${bien ? '  bien ' : '✗ MAL  '} ${que}${detalle ? ` — ${detalle}` : ''}`); if (!bien) fallos++; };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
let puerto = 0;
// Siempre en la misma puerta: el almacén del motor web es de una dirección.
async function servidor() {
  const p = spawn(SERVIR, [dist, datos, ...(puerto ? [String(puerto)] : [])], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, POLITICA: politica(dist, fileURLToPath(new URL('../../src-tauri/tauri.conf.json', import.meta.url))) } });
  puerto = await new Promise((ok) => p.stdout.once('data', (d) => ok(+String(d))));
  return p;
}
const archivos = (d) => (existsSync(d) ? readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : []);
const enElDisco = (texto) => archivos(datos).filter((f) => !f.endsWith('candado') && readFileSync(f, 'utf8').includes(texto)).map((f) => path.relative(datos, f));

const ANA = '11111111-2222-4333-8444-555555555555';
let s = await servidor();
const nav = await abrirNavegador();
try {
  // --- La mudanza ---
  let p = await nav.pagina(`http://127.0.0.1:${puerto}/vacio.txt`);
  await p.ev(`(() => { const c = { tema: 'oscuro', 'tareas_${ANA}': JSON.stringify([{ n: 'Leer 😀 «cap. 3»' }]), 'tareas_${ANA}__bak': '[]', 'rota_${ANA}': '{"a":', 'rota_${ANA}__bak': '[1]', 'aether-auth': 'la-llave', 'notas_123456789012': 'del invitado', suelto: 'a\\ud83db' };
    for (const k in c) localStorage.setItem(k, c[k]); })()`);
  await p.ir(`http://127.0.0.1:${puerto}/`);
  mirar('la primera línea de la app ya ve lo que había', (await p.ev('alPrincipio')) === 'oscuro');
  const trasMudar = await p.ev('({ ...localStorage })');
  mirar('está todo, con emojis', trasMudar[`tareas_${ANA}`] === '[{"n":"Leer 😀 «cap. 3»"}]' && trasMudar.notas_123456789012 === 'del invitado' && trasMudar.suelto === 'a\ufffdb');
  mirar('una lista rota se rehace de su copia, y las copias no se mudan', trasMudar[`rota_${ANA}`] === '[1]' && !Object.keys(trasMudar).some((k) => k.endsWith('__bak')));
  mirar('cada cosa en la carpeta de su dueño', JSON.stringify(readdirSync(datos).sort()) === JSON.stringify([ANA, '123456789012', 'candado', 'equipo', 'llaves', 'mando', 'mudado'].sort()), readdirSync(datos).join(' '));
  mirar('la sesión, solo en su sitio', JSON.stringify(enElDisco('la-llave')) === JSON.stringify([path.join('llaves', 'foto')]), enElDisco('la-llave').join(' '));

  // --- Tiene la forma de localStorage ---
  const forma = await p.ev(`(() => { localStorage.setItem('a', 1); localStorage.b = 2; delete localStorage.tema; const n = localStorage.length;
    const r = [localStorage.getItem('a'), localStorage.a, localStorage['b'], localStorage.getItem('tema'), localStorage.tema === undefined, 'a' in localStorage, Object.keys(localStorage).length === n, Array.from({ length: n }, (_, i) => localStorage.key(i)).every((k) => localStorage.getItem(k) !== null), localStorage.key(n), localStorage.getItem('no'), JSON.stringify(Object.entries(localStorage)).includes('invitado')];
    localStorage.removeItem('a'); localStorage.removeItem('b'); return JSON.stringify(r); })()`);
  mirar('se usa igual que el de siempre', forma === JSON.stringify(['1', '1', '2', null, true, true, true, true, null, null, true]), forma);

  // --- Miles de cambios en textos grandes, contra un modelo ---
  const azar = await p.ev(`(() => { let x = 88172645463325252n; const azar = (m) => { x ^= (x << 13n) & 0xffffffffffffffffn; x ^= x >> 7n; x ^= (x << 17n) & 0xffffffffffffffffn; return Number(x % BigInt(m)); };
    const L = [...'aáñ😀漢"\\\\\\n'].concat('{"id":"tarea-', '","hecha":true}'); const t = (n) => { let s = ''; for (let i = 0; i < n; i++) s += L[azar(L.length)]; return s; };
    const k = (i) => 'lista' + i + '_${ANA}'; window.modelo = {}; for (let i = 0; i < 4; i++) localStorage.setItem(k(i), (modelo[k(i)] = t(60000)));
    const t0 = performance.now(); let mal = 0;
    for (let v = 0; v < 600; v++) { const c = k(azar(4)); const s = modelo[c]; const i = azar(s.length); const f = azar(200) ? s.slice(0, i) + t(azar(9)) + s.slice(i + azar(9)) : t(60000); modelo[c] = f.toWellFormed(); localStorage.setItem(c, f); if (!__almacen.confirmar()) mal++; }
    return { ms: (performance.now() - t0) / 600, mal }; })()`);
  mirar('600 cambios en listas de 60 000 letras, cada uno confirmado', azar.mal === 0, `${azar.ms.toFixed(2)} ms cada uno`);
  const modelo = await p.ev('modelo');
  s.kill('SIGKILL'); await espera(300); s = await servidor(); // un cierre brusco, justo después de confirmar
  p = await nav.pagina(`http://127.0.0.1:${puerto}/`);
  const vuelve = await p.ev(`Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('lista')).map((k) => [k, localStorage.getItem(k)]))`);
  mirar('se mata el programa y al abrir está todo, letra por letra', JSON.stringify(vuelve) === JSON.stringify(modelo), `${Object.values(vuelve).join('').length} letras`);

  // --- Lo que cuesta ---
  const coste = await p.ev(`(() => { const uno = (n) => { const s = JSON.stringify(Array.from({ length: n / 100 }, (_, i) => ({ id: i, nombre: 'x'.repeat(80) }))); localStorage.setItem('peso_${ANA}', s); __almacen.confirmar(); const t0 = performance.now(); for (let i = 0; i < 20; i++) { localStorage.setItem('peso_${ANA}', s.replace('"id":' + (i + 5), '"id":' + (i + 5) + '0')); __almacen.confirmar(); } return (performance.now() - t0) / 20; }; return [10_000, 200_000, 2_000_000].map((n) => uno(n).toFixed(2)); })()`);
  console.log(`         guardar un cambio en una lista de 10 000 · 200 000 · 2 000 000 de letras: ${coste.join(' · ')} ms`);
  const mucho = await p.ev(`(() => { const s = 'y'.repeat(12_000_000); localStorage.setItem('enorme_${ANA}', s); return __almacen.confirmar() && localStorage.getItem('enorme_${ANA}').length; })()`);
  mirar('doce millones de letras: ya no hay tope de cinco', mucho === 12_000_000);
  await p.ev(`localStorage.removeItem('enorme_${ANA}')`);

  // --- Averías ---
  const averia = (cual) => p.ev(`fetch('/__falla?${cual}').then(() => 1)`);
  await averia('espacio:llaves');
  const cajas = await p.ev(`(() => { const oidas = []; addEventListener('frame:cambio', (e) => oidas.push(e.detail)); localStorage.setItem('aether-auth', 'otra-llave'); __almacen.confirmar(); localStorage.setItem('tareas_${ANA}', '[55]'); return [oidas, __almacen.confirmar(['tareas_${ANA}']), __almacen.confirmar(), __almacen.fallo()]; })()`);
  mirar('que no quepa la sesión no impide guardar una tarea, y cada cambio se oye en el acto', JSON.stringify(cajas) === JSON.stringify([['aether-auth', `tareas_${ANA}`], true, false, 'espacio']) && enElDisco('[55]').length > 0, JSON.stringify(cajas));
  await averia('');
  mirar('y en cuanto cabe, entra', (await p.ev('__almacen.confirmar()')) && enElDisco('otra-llave').length === 1);
  // Un antivirus tiene cogido un archivo de Ana: ni se abre como si estuviera vacío, ni se escribe encima.
  if (process.platform === 'win32') {
    const suyo = path.join(datos, ANA, 'diario');
    const coge = spawn('powershell', ['-NoProfile', '-Command', `$f = [IO.File]::Open('${suyo}', 'Open', 'Read', 'None'); 'ya'; [Console]::In.ReadLine() | Out-Null; $f.Close()`], { stdio: ['pipe', 'pipe', 'ignore'] });
    s.kill('SIGKILL'); await espera(300);
    await new Promise((ok) => coge.stdout.once('data', ok));
    s = await servidor(); await p.ir(`http://127.0.0.1:${puerto}/`);
    const cogido = await p.ev(`({ sinLeer: __almacen.sinLeer, releer: __almacen.releer(), escribe: (localStorage.setItem('tareas_${ANA}', '[]'), __almacen.confirmar(['tareas_${ANA}'])) })`);
    mirar('lo que otro programa tiene cogido no parece vacío ni se pisa', JSON.stringify(cogido) === JSON.stringify({ sinLeer: [ANA], releer: false, escribe: false }), JSON.stringify(cogido));
    coge.stdin.write('\n'); await new Promise((ok) => coge.once('exit', ok));
    mirar('y cuando lo suelta, se sabe', await p.ev('__almacen.releer()'));
    await p.ir(`http://127.0.0.1:${puerto}/`);
    mirar('al volver a cargar está todo', (await p.ev(`localStorage.getItem('tareas_${ANA}')`)) === '[55]' && (await p.ev('__almacen.sinLeer.length')) === 0);
  }
  // Lo hace, pero la respuesta no llega: la página no sabe si está. Lo deshace y sigue; al abrir tiene que estar lo que se ve.
  await p.ev(`(() => { localStorage.setItem('duda_${ANA}', 'z'.repeat(3000)); __almacen.confirmar(); })()`);
  await averia('mudo');
  const duda = await p.ev(`(() => { const k = 'duda_${ANA}'; const antes = localStorage.getItem(k); localStorage.setItem(k, antes.slice(0, 1500) + 'NUEVO' + antes.slice(1500)); const llego = __almacen.confirmar([k]); localStorage.setItem(k, antes); return [llego, __almacen.confirmar([k])]; })()`);
  await averia('');
  mirar('sin respuesta no se da por guardado, ni por deshecho', JSON.stringify(duda) === '[false,false]', JSON.stringify(duda));
  await p.ev(`(() => { const k = 'duda_${ANA}'; const s = localStorage.getItem(k); localStorage.setItem(k, s.slice(0, 100) + 'FIN' + s.slice(100)); return __almacen.confirmar(); })()`);
  const conDuda = await p.ev(`localStorage.getItem('duda_${ANA}')`);
  s.kill('SIGKILL'); await espera(300); s = await servidor(); await p.ir(`http://127.0.0.1:${puerto}/`);
  mirar('y al abrir está lo que se veía', (await p.ev(`localStorage.getItem('duda_${ANA}')`)) === conDuda && conDuda.length === 3003);

  // --- Se reinstaló una versión de antes, se trabajó con ella y se volvió ---
  const w = await nav.pagina(`http://127.0.0.1:${puerto}/vacio.txt`);
  mirar('lo de antes de mudarse se conserva, sin sus copias ni la sesión', await w.ev(`localStorage.length > 0 && !Object.keys(localStorage).some((k) => /__bak$|^aether-auth/.test(k))`));
  await w.ev(`(() => { localStorage.setItem('deviceDataScoped', '1'); localStorage.setItem('tareas_123456789012', '[{"id":"de-antes"}]'); })()`);
  await p.ir(`http://127.0.0.1:${puerto}/`);
  mirar('se sabe, y se puede recoger', (await p.ev(`__almacen.deAntes?.getItem('tareas_123456789012')`)) === '[{"id":"de-antes"}]');
  await p.ev('__almacen.yaEsta()'); await p.ir(`http://127.0.0.1:${puerto}/`);
  mirar('una sola vez', (await p.ev('__almacen.deAntes')) === null);

  // --- Dos ventanas ---
  const q = await nav.pagina(`http://127.0.0.1:${puerto}/?ventana=2`);
  const oir = `(async () => { let n = +(await (await fetch('/__otras?999999', { signal: AbortSignal.timeout(300) }).catch(() => null))?.json().length) || 0; for (;;) { const l = await (await fetch('/__otras?' + n)).json(); n += l.length; l.forEach(([a, b]) => (typeof a === 'string' ? __almacen.oye(a, b) : __almacen.llega(a, b))); } })()`;
  void q.ev(`void ${oir}`); void p.ev(`void ${oir}`); await espera(700);
  await p.ev(`localStorage.setItem('compartida_${ANA}', 'x'.repeat(5000) + 'MEDIO' + 'y'.repeat(5000))`); await espera(400);
  mirar('lo que guarda una ventana llega a la otra, y avisa', (await q.ev(`localStorage.getItem('compartida_${ANA}')?.length`)) === 10005 && (await q.ev(`avisos.some(([k]) => k === 'compartida_${ANA}')`)));
  // Las dos escriben a la vez lo mismo, cien veces: al final dicen lo mismo, y es lo que hay en el disco.
  await Promise.all([p, q].map((v, i) => v.ev(`(async () => { for (let i = 0; i < 100; i++) { const k = 'compartida_${ANA}'; const s = localStorage.getItem(k); const c = 100 * i + ${i * 37}; localStorage.setItem(k, s.slice(0, c) + '${i ? 'Q' : 'P'}' + i + s.slice(c)); if (i % ${3 + i}) await fetch('/vacio.txt'); } })()`)));
  await espera(900);
  const [vp, vq] = await Promise.all([p, q].map((v) => v.ev(`localStorage.getItem('compartida_${ANA}')`)));
  const r = await nav.pagina(`http://127.0.0.1:${puerto}/`);
  const vd = await r.ev(`localStorage.getItem('compartida_${ANA}')`);
  mirar('dos ventanas escribiendo a la vez acaban iguales, y así está en el disco', vp === vq && vq === vd, `${vp.length} · ${vq.length} · ${vd.length} letras`);

  // --- Eliminar la cuenta ---
  await r.ev(`(() => { Object.keys(localStorage).filter((k) => k.includes('${ANA}')).forEach((k) => localStorage.removeItem(k)); return __almacen.olvidar('${ANA}'); })()`);
  await w.ir(`http://127.0.0.1:${puerto}/vacio.txt`);
  mirar('tampoco en lo que quedaba de antes de mudarse', await w.ev(`!Object.keys(localStorage).some((k) => k.includes('${ANA}'))`));
  mirar('eliminar a una persona se lleva su carpeta y deja las demás', !existsSync(path.join(datos, ANA)) && (await r.ev(`localStorage.getItem('notas_123456789012')`)) === 'del invitado');
  await r.ev(`localStorage.clear()`);
  mirar('vaciar no deja rastro en el disco', !enElDisco('invitado').length && !enElDisco('la-llave').length && (await r.ev('localStorage.length')) === 0);
  await r.ev(`localStorage.setItem('idioma', 'es')`); await r.ir(`http://127.0.0.1:${puerto}/`);
  mirar('y al abrir no vuelve lo de antes', JSON.stringify(await r.ev('({ ...localStorage })')) === '{"idioma":"es"}');

  // --- Nadie más puede escribir ---
  const intruso = await r.ev(`fetch('/__almacen/guardar', { method: 'POST', body: '{"equipo":[["idioma","xx"]]}' }).then((x) => x.text())`);
  mirar('sin la llave de la página no se escribe', intruso === 'llave' && !(await r.ev(`document.documentElement.outerHTML`)).includes('llave-de-pruebas'));
} finally {
  await nav.cerrar(); s.kill('SIGKILL'); await espera(300);
  try { rmSync(base, { recursive: true, force: true }); } catch { /* lo borrará el sistema */ }
}
console.log(fallos ? `\n${fallos} cosa(s) mal` : '\nTodo en su sitio');
process.exit(fallos ? 1 : 0);
