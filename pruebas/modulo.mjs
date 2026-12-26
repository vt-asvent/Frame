// Módulos sueltos de Frame, los de verdad, con un navegador mínimo alrededor. Lo que tocaría la red o el programa se
// cambia por uno de mentira.
import { build } from 'esbuild';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Lo guardado en el navegador de mentira. */
export const guardado = new Map();

/** El navegador que esperan los módulos al cargarse. `hash`: la pantalla abierta. */
export function navegador({ hash = '#/' } = {}) {
  process.env.TZ = 'America/Lima';
  const oyentes = { addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true };
  Object.assign(globalThis, oyentes, {
    Storage: class {},
    localStorage: { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => void guardado.set(k, String(v)), removeItem: (k) => void guardado.delete(k), key: (i) => [...guardado.keys()][i] ?? null, get length() { return guardado.size; } },
    document: { ...oyentes, visibilityState: 'visible', documentElement: { dataset: {}, setAttribute() {} } },
    location: { hash, pathname: '/', origin: 'http://tauri.localhost' },
  });
  globalThis.window = globalThis;
  globalThis.sessionStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, userAgent: 'Windows NT 10.0', language: 'es' }, configurable: true });
}

/**
 * Carga lo que exporte `entrada` (código que importa de «@/…»). `falsos`: { '@/lib/x': código } en lugar de ese módulo.
 * `capas`: carpetas donde buscar, la primera manda (Frame Movil va encima de Frame).
 */
export async function cargar(entrada, { falsos = {}, define = {}, capas = [path.join(raiz, 'src')] } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'frame-modulo-'));
  const hallar = (pide) => capas.flatMap((c) => ['.ts', '.tsx', '/index.ts'].map((fin) => path.join(c, pide + fin))).find(existsSync);
  const rutas = new Map(Object.keys(falsos).filter((id) => id.startsWith('@/')).map((id) => [hallar(id.slice(2)), id]));
  const falso = (id) => ({ path: id, namespace: 'falso' });
  try {
    await build({
      stdin: { contents: entrada, resolveDir: raiz, loader: 'ts' }, outfile: path.join(dir, 'm.mjs'), bundle: true, format: 'esm', platform: 'browser', logLevel: 'error', jsx: 'automatic', nodePaths: [path.join(raiz, 'node_modules')],
      define: { __ANDROID__: 'false', __APP_VERSION__: '"9.9.9"', __BUILD_DATE__: '""', 'import.meta.env': '{}', ...define },
      plugins: [{ name: 'capas', setup(b) {
        b.onResolve({ filter: /.*/ }, ({ path: pide, resolveDir }) => {
          if (pide in falsos) return falso(pide);
          const ruta = pide.startsWith('@/') ? hallar(pide.slice(2)) : pide.startsWith('.') ? ['.ts', '.tsx'].map((fin) => path.resolve(resolveDir, pide + fin)).find(existsSync) : undefined;
          return rutas.has(ruta) ? falso(rutas.get(ruta)) : ruta && { path: ruta };
        });
        b.onLoad({ filter: /.*/, namespace: 'falso' }, ({ path: id }) => ({ contents: falsos[id], loader: 'js' }));
      } }],
    });
    return await import(pathToFileURL(path.join(dir, 'm.mjs')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
