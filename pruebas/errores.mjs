// Lo que Frame cuenta de un fallo (src/lib/error-report.ts): qué falló y dónde, y nada de la persona.
//   node pruebas/errores.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mirar, terminar } from './app.mjs';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(os.tmpdir(), 'frame-errores-'));
const NUBE = `export const isSupabaseConfigured = true; export const getSupabase = () => ({ from: () => ({ insert: async (lote) => (globalThis.enviado.push(...lote), { error: null, status: 201 }) }) });`;
await build({
  stdin: { contents: `export * from '@/lib/error-report'; export * from '@/lib/telemetry'; export { describeAuthError } from '@/lib/supabase/auth'; export { loadWeatherPlace } from '@/lib/weather';`, resolveDir: raiz, loader: 'ts' },
  outfile: path.join(dir, 'm.mjs'), bundle: true, format: 'esm', platform: 'browser', logLevel: 'error', jsx: 'automatic', nodePaths: [path.join(raiz, 'node_modules')],
  define: { __ANDROID__: 'false', __APP_VERSION__: '"2.0.5"', __BUILD_DATE__: '""', 'import.meta.env': '{}' },
  plugins: [{ name: 'nube', setup(b) {
    b.onResolve({ filter: /supabase\/client$|^\.\/client$/ }, () => ({ path: 'nube', namespace: 'falso' }));
    b.onResolve({ filter: /^@\// }, ({ path: p }) => b.resolve(`./src/${p.slice(2)}`, { resolveDir: raiz, kind: 'import-statement' }));
    b.onLoad({ filter: /.*/, namespace: 'falso' }, () => ({ contents: `${NUBE} export const getRecoveryClient = () => null;`, loader: 'js' }));
  } }],
});
const guardado = new Map();
globalThis.Storage = class {};
Object.assign(globalThis, {
  enviado: [],
  localStorage: { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => void guardado.set(k, String(v)), removeItem: (k) => void guardado.delete(k), key: (i) => [...guardado.keys()][i] ?? null, get length() { return guardado.size; } },
  document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, documentElement: { dataset: {}, setAttribute() {} } },
});
globalThis.window = Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { hash: '#/cursos/9f2c8a1b77', pathname: '/', origin: 'http://tauri.localhost' } });
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, userAgent: 'Windows NT 10.0', language: 'es' }, configurable: true });
const m = await import(pathToFileURL(path.join(dir, 'm.mjs')));
rmSync(dir, { recursive: true, force: true });

const queda = (que, sale, debe) => mirar(que, m.withoutContent(sale) === debe, m.withoutContent(sale));
queda('el texto que no se pudo leer', `Unexpected token 'A', "Ana le esc"... is not valid JSON`, 'Unexpected token …, …... is not valid JSON');
queda('la ruta con su nombre y el título', String.raw`No se pudo abrir C:\Users\ana.perez\Documents\Frame\Grabaciones\Terapia martes.m4a: acceso denegado`, 'No se pudo abrir …: acceso denegado');
queda('la de un celular', '/storage/emulated/0/Download/foto de mi hermana.jpg: ENOENT', '…: ENOENT');
queda('una dirección con su clave', 'Failed to fetch https://x.supabase.co/rest/v1/y?token=abc now', 'Failed to fetch x.supabase.co/… now');
queda('un título entre comillas', 'El archivo «Mi diario.docx» no está', 'El archivo … no está');
queda('un correo y un identificador', 'ana@colegio.pe ya está en 0a231109-8925-4853-aed1-4d351b31a9bb', '… ya está en :id');
queda('de quién es una clave', "Failed to execute 'setItem' on 'Storage': Setting the value of 'tasks_123456789012' exceeded the quota.", "Failed to execute 'setItem' on 'Storage': Setting the value of 'tasks_:id' exceeded the quota.");
queda('lo que sirve para arreglarlo, sigue', "Cannot read properties of undefined (reading 'map')", "Cannot read properties of undefined (reading 'map')");
queda('y un apóstrofo no es una comilla', "The user's session doesn't exist", "The user's session doesn't exist");

mirar('una contraseña mal escrita no es un fallo de Frame', !!m.describeAuthError('Invalid login credentials') && !guardado.size);
m.describeAuthError('Unacceptable audience in id_token: [secreto@correo.com]');
await m.flushEvents();
const [fallo] = enviado;
mirar('un fallo del acceso llega aunque nadie haya entrado', fallo?.event === 'error' && fallo.props.scope === 'access' && fallo.user_id === 'sin-perfil', JSON.stringify(fallo));
mirar('sin el correo', !JSON.stringify(enviado).includes('secreto'));
mirar('ni la ruta con identificadores', fallo?.props.route === '/cursos/:id', fallo?.props.route);
m.trackEvent('app_open');
mirar('lo demás, sin perfil, no se cuenta', ![...guardado.keys()].some((k) => k.startsWith('telemetryQueue')));

guardado.set('weatherPlace_sin-perfil', JSON.stringify({ name: 'Jauja', latitude: -11.775421, longitude: -75.499823, auto: true }));
const lugar = m.loadWeatherPlace();
mirar('la ubicación, con un kilómetro de margen', lugar?.latitude === -11.78 && lugar.longitude === -75.5, `${lugar?.latitude} ${lugar?.longitude}`);
terminar();
