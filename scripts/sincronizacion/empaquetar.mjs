// El motor de sincronización de una versión publicada, en un solo archivo: con él se prueba que la de ahora convive con ella.
//   node scripts/sincronizacion/empaquetar.mjs                       (nada: lo usa probar-sincronizacion.mjs)
//   node scripts/sincronizacion/empaquetar.mjs <commit> <versión>    (deja motores/<versión>.js)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const escapar = (texto) => texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** El motor de `base` (una carpeta con `src` y `scripts/sincronizacion`), con la nube de mentira y sin diccionarios. */
export function empaquetar(base = raiz, mas = {}) {
  const dir = path.join(base, 'scripts', 'sincronizacion');
  const falso = path.join(dir, 'cliente-falso.ts');
  const cambios = {
    '@/lib/supabase/client': falso,
    './client': falso,
    '@/lib/error-report': path.join(dir, 'registro-falso.ts'),
    // El vigía de la sesión (1.9.5) trae consigo auth.ts; aquí no hay sesiones: lo prueba probar-sesion.mjs.
    '@/lib/supabase/session-guard': path.join(raiz, 'scripts', 'sincronizacion', 'vigia-falso.ts'),
  };
  return esbuild.build({
    entryPoints: [path.join(dir, 'dispositivo.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    // `import.meta.env`: el verificador mira cómo van los archivos (sync-files.ts), que trae consigo el acceso de Google y sus
    // variables de entorno; aquí no hay ninguna (sin encender, que es lo que se prueba).
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}', __ANDROID__: 'false', __APP_VERSION__: '"0.0.0"', __BUILD_DATE__: '""' },
    logLevel: 'error',
    plugins: [{
      name: 'de-mentira',
      setup(build) {
        build.onResolve({ filter: new RegExp(`^(${Object.keys(cambios).map(escapar).join('|')})$`) }, ({ path: que, resolveDir }) =>
          // './client' solo es el cliente de Supabase desde su carpeta.
          que.startsWith('./') && !/[\\/]supabase$/.test(resolveDir) ? undefined : { path: cambios[que] });
        build.onResolve({ filter: /^\.\/i18n-[a-z]{2}$/ }, ({ path: que }) => ({ path: que, namespace: 'sin-textos' }));
        build.onLoad({ filter: /./, namespace: 'sin-textos' }, () => ({ contents: 'export default {};' }));
      },
    }],
    ...mas,
  });
}

const [, este, commit, version] = process.argv;
if (commit && import.meta.url === pathToFileURL(este).href) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'frame-motor-'));
  try {
    execFileSync('git', ['-C', raiz, 'archive', '-o', path.join(dir, 'x.tar'), commit, 'src', 'scripts/sincronizacion', 'tsconfig.json'], { stdio: 'inherit' });
    execFileSync('tar', ['-xf', 'x.tar'], { cwd: dir, stdio: 'inherit' });
    await empaquetar(dir, { write: true, minify: true, charset: 'utf8', nodePaths: [path.join(raiz, 'node_modules')], outfile: path.join(raiz, 'scripts', 'sincronizacion', 'motores', `${version}.js`) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
