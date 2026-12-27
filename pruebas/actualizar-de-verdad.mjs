// El camino entero de quien actualiza, con los instaladores publicados: instala la versión que ya tiene, trabaja, pulsa
// «Actualizar ahora» y el instalador hace lo suyo. Instala Frame de verdad: solo en una máquina desechable de GitHub.
//   node pruebas/actualizar-de-verdad.mjs <desde> <hasta>     <hasta> es la publicada
//   node pruebas/actualizar-de-verdad.mjs <hasta> <hasta>     su propio actualizador: se le ofrece una «9.9.9» que es ella misma
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import path from 'node:path';
import { espera, mirar, tarea, terminar, YO } from './app.mjs';
import { conversar, manejar } from './navegador.mjs';
import { deEntonces, sembrarBases } from './semilla-203.mjs';

const [desde, hasta] = process.argv.slice(2);
if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'win32') { console.error('Instala Frame de verdad: solo en una máquina de GitHub.'); process.exit(2); }

const casa = path.join(process.env.LOCALAPPDATA, 'Frame'), exe = path.join(casa, 'frame.exe'), datos = path.join(process.env.LOCALAPPDATA, 'com.frame.app');
const taller = process.env.RUNNER_TEMP, CASA = 'https://github.com/vt-asvent/frame-app/releases';
const ps = (guion) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', guion], { encoding: 'utf8' }).trim();
const bajar = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} en ${url}`); return Buffer.from(await r.arrayBuffer()); };
const version = () => (existsSync(exe) ? ps(`(Get-Item '${exe}').VersionInfo.FileVersion`) : 'no está');
const FICHA = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Frame';
const abiertas = () => ps(`@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'frame.exe' }).ProcessId -join ' '`).split(' ').filter(Boolean).map(Number);
const instaladores = () => ps(`@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -match 'Frame.*(installer|setup)[^\\\\]*\\.exe$' }).ProcessId -join ' '`);
const cuando = async (que, ms) => { for (const fin = Date.now() + ms; Date.now() < fin; await espera(500)) if (await que()) return true; return false; };

// Nada de esto llega a la nube de verdad: ni la sesión de prueba, ni su diagnóstico.
const hosts = 'C:/Windows/System32/drivers/etc/hosts';
appendFileSync(hosts, '\n127.0.0.1 egshmkkmvtsrgrfwpzog.supabase.co\n127.0.0.1 frame-ia.vtasvent.workers.dev\n');

// Las más viejas solo quedan en la primera casa.
const instalador = (casa) => bajar(`${casa}/download/v${desde}/Frame_${desde}_x64-setup.exe`);
const viejo = await instalador(CASA).catch(() => instalador(CASA.replace('vt-asvent', 'GasparRojasDiego')));
writeFileSync(path.join(taller, 'viejo.exe'), viejo);
if (desde === hasta) {
  // «github.com» pasa a ser esta máquina: ofrece la 9.9.9, con el instalador y la firma que de verdad se publicaron.
  const indice = JSON.parse(await bajar(`${CASA}/latest/download/latest.json`));
  const pieza = indice.platforms['windows-x86_64'];
  const oferta = JSON.stringify({ ...indice, version: '9.9.9', platforms: { 'windows-x86_64': { ...pieza, url: `${CASA}/download/v9.9.9/Frame_9.9.9_x64-setup.exe` } } });
  ps(`$c = New-SelfSignedCertificate -DnsName github.com -CertStoreLocation Cert:\\LocalMachine\\My; $k = ConvertTo-SecureString prueba -AsPlainText -Force; Export-PfxCertificate -Cert $c -FilePath '${taller}\\c.pfx' -Password $k | Out-Null; Import-PfxCertificate -FilePath '${taller}\\c.pfx' -CertStoreLocation Cert:\\LocalMachine\\Root -Password $k | Out-Null`);
  createServer({ pfx: readFileSync(path.join(taller, 'c.pfx')), passphrase: 'prueba' }, (q, r) => {
    console.log(`  le piden a «github.com»: ${q.method} ${q.url}`);
    const cuerpo = q.url.endsWith('latest.json') ? Buffer.from(oferta) : q.url.endsWith('.exe') ? viejo : null;
    r.writeHead(cuerpo ? 200 : 404, { 'content-length': cuerpo?.length ?? 0 }).end(cuerpo);
  }).listen(443, '127.0.0.1');
  appendFileSync(hosts, '127.0.0.1 github.com\n');
}

// Las máquinas de GitHub corren todo como administrador, y ahí el motor web solo atiende a la directiva de la máquina. Vale también
// para la Frame que abra el instalador.
ps(`$r = 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments'; New-Item -Force $r | Out-Null; foreach ($n in 'frame.exe', '*') { New-ItemProperty -Force $r -Name $n -Value '--remote-debugging-port=9333 --mute-audio' | Out-Null }`);

/** La Frame que esté abierta o, si no hay ninguna, una nueva. */
async function abrir() {
  const programa = abiertas().length ? null : spawn(exe, [], { stdio: 'ignore' });
  let pagina;
  await cuando(async () => {
    try { return pagina = (await (await fetch('http://127.0.0.1:9333/json')).json()).find((t) => /tauri\.localhost/.test(t.url) && t.type === 'page'); } catch { return false; }
  }, 90_000);
  if (!pagina) throw new Error(`Frame no abrió su ventana. En marcha: ${ps(`Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'frame|webview2' } | ForEach-Object { $_.CommandLine } | Out-String -Width 600`)}`);
  const p = await manejar(await conversar(pagina.webSocketDebuggerUrl));
  await p.hasta('document.body.innerText.length > 40', 60_000);
  return { p, cerrar: async () => { p.cerrar(); for (const id of abiertas()) try { process.kill(id, 'SIGKILL'); } catch { /* ya */ } await espera(3000); } };
}

ps(`Start-Process -Wait '${taller}\\viejo.exe' '/S'`);
mirar(`se instala la ${desde}`, version().startsWith(desde), version());
let f = await abrir();
const TAREAS = [...deEntonces.tasks, ...Array.from({ length: 60 }, (_, i) => tarea(`t${i + 2}`, `Matemática ${i}: ñandú, «prueba» 😀`, { order: i }))];
const claves = { appLanguage: 'es', userProfile: JSON.stringify({ id: YO, username: 'Prueba', isGuest: true, createdAt: '2026-08-01T12:00:00.000Z' }), termsAccepted: '{"version":"99","at":"2026-12-01T12:00:00.000Z"}' };
for (const [nombre, valor] of Object.entries({ ...deEntonces, tasks: TAREAS })) claves[`${nombre}_${YO}`] = JSON.stringify(valor);
await f.p.ev(`(async () => { const c = ${JSON.stringify(claves)}; for (const k in c) localStorage.setItem(k, c[k]); await window.__almacen?.confirmar?.(Object.keys(c)); })()`);
// Lo que pesa, donde lo guardaba cada versión: hasta la 2.0.3, en las bases del motor web; después, en la carpeta de la persona.
const nativa = await f.p.ev('!!window.__almacen');
const ARCHIVOS = nativa
  ? ['cancion/s1.mp3', 'grabacion/g1.weba', 'documento/n1/Ensayo.docx', 'adjunto/a1/Apuntes ñ.txt']
  : ['cancion/s1.wav', 'cancion/s6.wav', 'portada/s1.png', 'letra/s1.json', 'grabacion/g1.weba', 'imagen/courseImage_c1.png', 'documento/n1/Ensayo.docx', 'adjunto/a1/Apuntes ñ.txt', 'escucha/2026-10.json'];
if (!nativa) await f.p.ev(sembrarBases);
else await f.p.ev(`(() => { let s = ''; for (let i = 0; i < 50000; i++) s += String.fromCharCode((i * 7) & 255); for (const r of ${JSON.stringify(ARCHIVOS)}) { const e = window.__almacen.archivo('archivo', '${YO}/' + r + '\\n0 50000 1', btoa(s)); if (e) throw new Error(e); } })()`);
await espera(4000);
await f.p.recargar();
await f.p.hasta(`!!document.querySelector('header button')`, 40_000);

ps(`Set-ItemProperty '${FICHA}' DisplayVersion '0.0.0'`);
const antes = statSync(exe).mtimeMs, pid = abiertas()[0];
// El testigo junto al perfil o, si esa versión ya no se admite, el recuadro abierto solo.
await f.p.hasta(`(() => { const b = document.querySelector('button[aria-label^="Actualizar Frame a la versión"]'); b?.click(); return !!b || document.querySelector('[role=dialog]')?.innerText.includes('Actualizar ahora'); })()`, 120_000);
mirar('la ofrece', true);
await f.p.hasta(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim() === 'Actualizar ahora' && !x.disabled); b?.click(); return !!b; })()`, 20_000);
const seFue = await cuando(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 180_000);
mirar('la baja, comprueba su firma y se cierra para que la instalen', seFue, seFue ? '' : (await f.p.texto()).slice(-300));
const puesta = await cuando(() => version().startsWith(hasta) && !instaladores() && ps(`(Get-ItemProperty '${FICHA}').DisplayVersion`) === hasta, 180_000);
mirar(`el instalador deja la ${hasta}, y nadie tuvo que pulsar nada`, puesta, `programa ${version()} · ficha ${ps(`(Get-ItemProperty '${FICHA}').DisplayVersion`)} · instaladores en marcha: ${instaladores() || 'ninguno'} · tocado: ${existsSync(exe) && statSync(exe).mtimeMs !== antes}`);
const sola = await cuando(() => abiertas().length > 0, 60_000);
mirar('y Frame vuelve a abrirse sola', sola, `explorador en marcha: ${ps(`@(Get-Process explorer -ErrorAction SilentlyContinue).Count`)}`);

f = await abrir();
await f.p.hasta(`!!document.querySelector('header button')`, 40_000);
await espera(6000); // la mudanza de los archivos, si la hay
const hay = await f.p.ev(`JSON.parse(localStorage.getItem('tasks_${YO}') ?? '[]').map((t) => t.name).sort().join('|')`);
mirar('con todo su trabajo, letra por letra', hay === TAREAS.map((t) => t.name).sort().join('|'), `${hay.split('|').length} tareas · ${hay.slice(0, 80)}`);
const suyo = (r) => path.join(datos, 'datos', YO, 'archivos', r);
await cuando(() => ARCHIVOS.every((r) => existsSync(suyo(r))), 30_000);
mirar('y sus canciones, grabaciones, fotos y documentos', ARCHIVOS.every((r) => existsSync(suyo(r)) && statSync(suyo(r)).size > (nativa ? 49_999 : 10)), ARCHIVOS.map((r) => `${r} ${existsSync(suyo(r)) ? statSync(suyo(r)).size : 'no está'}`).join(' · '));
mirar('sin un solo error', f.p.errores.filter((e) => !/fetch|network|ERR_|supabase|WebSocket/i.test(e)).length === 0, f.p.errores.slice(0, 3).join(' ‖ '));
await f.cerrar();
terminar();
