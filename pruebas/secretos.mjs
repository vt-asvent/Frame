// El guardián de los push (scripts/secretos.mjs): ve cada secreto de una línea, también detrás de la llave pública, y los de
// los mensajes de los commits. Los de mentira se fabrican aquí para que el propio guardián no los confunda con unos de verdad.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const guion = new URL('../scripts/secretos.mjs', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1').replaceAll('%20', ' ');
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
const jwt = (role, ref = 'egshmkkmvtsrgrfwpzog') => [b64({ alg: 'HS256', typ: 'JWT' }), b64({ iss: 'supabase', ref, role }), 'x'.repeat(43)].join('.');
const publica = jwt('anon');
const token = ['ghp', 'a'.repeat(36)].join('_');

const repo = mkdtempSync(path.join(tmpdir(), 'frame-secretos-'));
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
let mal = 0;
try {
  git('init', '-q');
  git('config', 'user.name', 'prueba');
  git('config', 'user.email', 'prueba@users.noreply.github.com');
  git('config', 'core.hooksPath', '.no');
  git('commit', '-q', '--allow-empty', '-m', 'inicio');
  const caso = (nombre, texto, pasa, mensaje = 'algo') => {
    const desde = git('rev-parse', 'HEAD');
    writeFileSync(path.join(repo, 'a.txt'), texto + '\n');
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', mensaje);
    const { status } = spawnSync(process.execPath, [guion, repo, desde, 'HEAD'], { env: { ...process.env, SECRETOS: '' } });
    const bien = (status === 0) === pasa;
    console.log(`  ${bien ? '✓' : '✗'} ${nombre}`);
    if (!bien) mal++;
  };
  caso('un texto cualquiera pasa', 'hola', true);
  caso('la llave pública de Frame pasa', `const llave = "${publica}"`, true);
  caso('la pública de otro proyecto, no', jwt('anon', 'otroproyectocualquie'), false);
  caso('la de servicio, no', jwt('service_role'), false);
  caso('detrás de la pública, en la misma línea, tampoco', `${publica} ${jwt('service_role')}`, false);
  caso('ni un token detrás de la pública', `${publica} ${token}`, false);
  caso('ni en el mensaje de un commit', 'adiós', false, `arreglo ${token}`);
} finally {
  rmSync(repo, { recursive: true, force: true });
}
if (mal) { console.error(`\n${mal} MAL`); process.exit(1); }
