// Antes de cada push: ¿va algún secreto o dato personal en lo que se añade? Lo llama scripts/ganchos/pre-push.
//   node scripts/secretos.mjs <repo> <desde> <hasta>
// Lo sospechoso para el push. Si se miró y no lo es: SECRETOS=vistos git push
import { execFileSync } from 'node:child_process';
const [repo, desde, hasta] = process.argv.slice(2);
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 29 });
const REGLAS = [
  ['clave privada', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['JWT', /eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/],
  ['token de servicio', /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[A-Za-z0-9_-]{20,}|sbp_[a-f0-9]{20,}|sb_secret_\w+|AKIA[A-Z0-9]{12,}|AIza[\w-]{30,}|GOCSPX-[\w-]{20,}|ya29\.[\w-]{20,}|1\/\/0[\w-]{30,}|re_[A-Za-z0-9]{8,}_[A-Za-z0-9]{10,})/],
  ['clave escrita', /(password|passwd|contraseña|secret|api[_-]?key|service_role)\s*[:=]\s*['"`][^'"`\s$]{10,}['"`]/i],
  ['conexión con clave', /\b(postgres(ql)?|mysql|https?):\/\/[^\s:/@'"`]+:[^\s@/'"`{$]{4,}@/],
  ['correo', /(?<![\w.+-])(?!vt\.asvent@)[\w.+-]+@(?!users\.noreply\.github\.com|anthropic\.com|example\.|ejemplo\.|prueba|localhost|frame\.|asvent\.)[a-z0-9-]+\.[a-z.]{2,}\b/i],
  ['teléfono de Perú', /(?<![\d.])(\+?51[ -]?)?9\d{2}[ -]?\d{3}[ -]?\d{3}(?![\d.])/],
  ['ruta con usuario de la laptop', /C:[\\/]+Users[\\/]+(?!(\$|%|<|TU|USUARIO|Public|ana\b|\*))\w+/i],
  ['id de carpeta de Drive', /['"`/=](1[A-Za-z0-9_-]{32}|0A[A-Za-z0-9_-]{17})['"`?\s]/],
  ['dirección IP de casa', /\b(192\.168|10\.\d+)\.\d+\.\d+\b/],
];
/** La llave pública de Supabase va dentro de cada instalador: no es un secreto. */
const publica = (texto) => { try { return JSON.parse(Buffer.from(texto.split('.')[1], 'base64url')).role === 'anon'; } catch { return false; } };
const diff = git('diff', '--unified=0', `${desde}..${hasta}`);
let archivo = ''; let linea = 0; const visto = new Map();
for (const l of diff.split('\n')) {
  if (l.startsWith('+++ ')) { archivo = l.slice(6); continue; }
  const h = /^@@ -\S+ \+(\d+)/.exec(l); if (h) { linea = +h[1]; continue; }
  if (!l.startsWith('+')) continue;
  for (const [que, re] of REGLAS) { const m = re.exec(l.slice(1)); if (m && !publica(m[0])) { const k = `${que}|${archivo}`; if (!visto.has(k)) visto.set(k, []); visto.get(k).push(`${linea}: …${m[0].slice(0, 12)}…(${m[0].length})`); } }
  linea++;
}
// También los mensajes y autores de los commits, y los archivos que nunca deben ir.
for (const c of git('log', '--format=%h|%ae|%ce|%s %b', `${desde}..${hasta}`).split('\n').filter(Boolean)) { const m = /[\w.+-]+@(?!users\.noreply\.github\.com|anthropic\.com)[\w-]+\.\w+/.exec(c); if (m) visto.set(`correo en un commit|${c.slice(0, 9)}`, ['']); }
const nombres = git('diff', '--name-only', '--diff-filter=A', `${desde}..${hasta}`).split('\n').filter((f) => /(^|\/)(keys|respaldos)\/|\.(pem|key|jks|keystore|p12|env|dump|sqlite|db)$|(^|\/)\.env/.test(f));
if (nombres.length) visto.set('archivo que no debe ir|', nombres);
for (const [k, v] of visto) console.log(k.replace('|', ' · '), '·', v.slice(0, 6).join('  '), v.length > 6 ? `(+${v.length - 6})` : '');
if (!visto.size) console.log('Sin secretos ni datos personales.');
else if (process.env.SECRETOS !== 'vistos') {
  console.error('\n✗ No se sube nada. Quítalo o, si ya lo miraste y no es nada, repite con SECRETOS=vistos.');
  process.exit(1);
}
