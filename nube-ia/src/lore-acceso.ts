// AK Lore → Biblioteca: quién puede abrirla (Frame 1.9.3).
//
// La Biblioteca es para estudiantes del colegio, pero casi ninguno entra a
// Frame con su correo institucional. Por eso se activa aparte, en dos pasos:
//   1. POST /app/lore/codigo { email } → si el correo es del colegio, esta nube
//      le envía un código de 6 dígitos (vale 10 minutos);
//   2. POST /app/lore/activar { code } → con el código, la Biblioteca queda
//      activada para ESA cuenta de Frame, entre con el correo que entre.
// GET /app/lore/acceso dice si la cuenta ya la tiene. Una cuenta cuyo propio
// correo, comprobado, es del colegio la tiene sin código (como en la 1.9.2).
//
// El dominio del colegio se compara por su resumen SHA-256 (el código público
// no lo nombra). Del correo institucional solo se guarda una huella con clave
// (no se puede leer ni adivinar probando correos sin la clave de esta nube),
// para contar cuántas cuentas activó: como mucho ACCOUNTS_PER_EMAIL. La
// activación dura un año (`hastaCuando`). Hace falta una cuenta de Frame con correo: un
// invitado no puede activarla.
//
// El código lo envía un Apps Script de la cuenta de Asvent (LORE_MAIL_URL, con
// su clave LORE_MAIL_KEY): solo acepta códigos de 6 dígitos hacia el dominio
// del colegio, y su cuenta gratuita envía 100 correos al día.
//
// Errores: 403 `account` (invitado) · 400 `email` (no es del colegio) · 409
// `taken` (ese correo ya activó sus cuentas) · 429 `wait` (demasiados envíos
// en una hora) o `daily` (tope de correos del día) · 503 `mail-off` (sin
// remitente) o `mail` (no salió) · 400 `code` (código incorrecto, con `left`)
// · 410 `expired` · 429 `attempts`.
import { type AppUser } from './supabase';
import { type Env, hoy, json, pedir, sha256 } from './util';

/** SHA-256 del dominio del colegio: el mismo que lleva la app (catalog.ts). */
export const SCHOOL_DOMAIN_HASH = '0c072257f310f7ab180aa97e5d30aa09faff66bb44510472c3826a59ebc3c8de';
export const CODE_MINUTES = 10;
export const CODE_ATTEMPTS = 5;
export const SENDS_PER_HOUR = 3;
/** El remitente envía 100 al día: se deja margen. */
export const SENDS_PER_DAY = 90;
export const ACCOUNTS_PER_EMAIL = 2;
export const ACCESS_DAYS = 365;

/** Un año. Si acabara en plena convocatoria de exámenes (de mediados de octubre a noviembre), hasta que termine. */
export function hastaCuando(now: number): number {
  const fin = new Date(now + ACCESS_DAYS * 86_400_000);
  const [mes, dia] = [fin.getUTCMonth(), fin.getUTCDate()];
  return mes === 10 || (mes === 9 && dia >= 15) ? Date.UTC(fin.getUTCFullYear(), 11, 1, 5) : fin.getTime();
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** ¿Es un correo del colegio? Cuenta lo que sigue a la ÚLTIMA arroba: el dominio que de verdad recibe el correo. */
async function isSchoolEmail(env: Env, email: string): Promise<boolean> {
  const domain = email.slice(email.lastIndexOf('@') + 1).trim().toLowerCase();
  if (!domain || !email.includes('@')) return false;
  return (await sha256Hex(domain)) === (env.LORE_DOMAIN_HASH || SCHOOL_DOMAIN_HASH);
}

/** La cuenta entra a Frame con su correo del colegio, comprobado. */
export async function isSchoolAccount(env: Env, user: AppUser): Promise<boolean> {
  return !!user.email && user.confirmed && (await isSchoolEmail(env, user.email));
}

/** Las activaciones ya vistas: por diez minutos no se vuelve a preguntar, ni hace falta que la base responda. */
const vistas = new Map<string, { until: number; hasta: number }>();

/** Hasta cuándo vale la activación por código de esta cuenta, o null. */
async function activatedUntil(env: Env, owner: string): Promise<number | null> {
  const now = Date.now();
  const vista = vistas.get(owner);
  if (vista && vista.hasta > now && vista.until > now) return vista.until;
  const fila = await env.DB.prepare('SELECT expires, retirada FROM lore_accesos WHERE owner = ?').bind(owner).first<{ expires: number; retirada: number | null }>();
  if (!fila || fila.expires <= now) return null;
  const until = fila.expires;
  // La retiró en un equipo y la usa en otro (o cambió de idea): sigue.
  if (fila.retirada) await env.DB.prepare('UPDATE lore_accesos SET retirada = NULL WHERE owner = ?').bind(owner).run();
  if (vistas.size > 500) vistas.clear();
  vistas.set(owner, { until, hasta: now + 600_000 });
  return until;
}

/** ¿Puede esta cuenta abrir la Biblioteca? */
export async function hasLoreAccess(env: Env, user: AppUser): Promise<boolean> {
  return (await isSchoolAccount(env, user)) || (await activatedUntil(env, user.owner)) !== null;
}

export async function loreAccess(env: Env, user: AppUser): Promise<Response> {
  if (await isSchoolAccount(env, user)) return json({ active: true });
  const until = await activatedUntil(env, user.owner);
  return json(until ? { active: true, until } : { active: false });
}

/** Apagó o desinstaló la Biblioteca: retira su permiso. Se borra al mes (cuenta.ts, `limpiar`) si nada suyo la vuelve a pedir. */
export async function loreRetire(env: Env, owner: string): Promise<Response> {
  vistas.delete(owner);
  await env.DB.prepare('UPDATE lore_accesos SET retirada = ? WHERE owner = ?').bind(Date.now(), owner).run();
  return json({ ok: true });
}
export const RETIRADA_MS = 30 * 86_400_000;

const emailMark = (env: Env, email: string) => sha256(`${env.FRAME_IA_KEY}:lore-correo:${email}`);
const codeMark = (env: Env, owner: string, code: string) => sha256(`${env.FRAME_IA_KEY}:lore-codigo:${owner}:${code}`);

/** Seis dígitos al azar, todos igual de probables. */
function sixDigits(): string {
  const box = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(box);
    // 4 294 000 000 es múltiplo de un millón: lo que cae por encima se repite.
    const value = box[0] ?? 0xffffffff;
    if (value < 4_294_000_000) return String(value % 1_000_000).padStart(6, '0');
  }
}

const takenBy = (env: Env, mark: string, owner: string) =>
  env.DB.prepare('SELECT COUNT(*) AS n FROM lore_accesos WHERE correo = ? AND owner <> ? AND expires > ?').bind(mark, owner, Date.now()).first<number>('n');

/** Aparta un envío y dice cuántos van con él: una sola orden, así dos pedidos a la vez no se cuelan los dos. */
const reserveSend = (env: Env, key: string, span: string) =>
  env.DB.prepare('INSERT INTO lore_envios (clave, tramo, n) VALUES (?, ?, 1) ON CONFLICT (clave, tramo) DO UPDATE SET n = n + 1 RETURNING n').bind(key, span).first<number>('n');
const releaseSend = (env: Env, key: string, span: string) => env.DB.prepare('UPDATE lore_envios SET n = n - 1 WHERE clave = ? AND tramo = ? AND n > 0').bind(key, span);

/**
 * Pide al remitente que envíe el código. `null`: no contestó a tiempo, y pudo haber salido igual: el código se deja
 * vivo, porque borrarlo haría inútil el que acaba de llegar.
 */
async function sendCode(env: Env, to: string, code: string): Promise<boolean | null> {
  const r = await pedir(env.LORE_MAIL_URL!, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: env.LORE_MAIL_KEY, to, code, minutes: CODE_MINUTES }) }, 25_000);
  if (!r) return null;
  const out = r.ok ? ((await r.json().catch(() => null)) as { ok?: unknown; error?: unknown } | null) : null;
  // Nunca el correo ni el código en el registro: solo qué falló.
  if (out?.ok !== true) console.error('lore correo', r.status, typeof out?.error === 'string' ? out.error.slice(0, 80) : '');
  return out?.ok === true;
}

export async function loreSendCode(req: Request, env: Env, user: AppUser): Promise<Response> {
  if (!user.email || !user.confirmed) return json({ error: 'account' }, 403);
  const body = (await req.json().catch(() => null)) as { email?: unknown } | null;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  // Sin «+»: «alumno+1@…» y «alumno+2@…» son el mismo buzón, pero tendrían huellas distintas y saltarían los topes.
  if (email.length > 120 || !/^[a-z0-9._%-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || !(await isSchoolEmail(env, email))) return json({ error: 'email' }, 400);
  if (!env.LORE_MAIL_URL || !env.LORE_MAIL_KEY) return json({ error: 'mail-off' }, 503);

  const mark = await emailMark(env, email);
  if (((await takenBy(env, mark, user.owner)) ?? 0) >= ACCOUNTS_PER_EMAIL) return json({ error: 'taken' }, 409);

  const now = Date.now();
  const hour = new Date(now).toISOString().slice(0, 13);
  const day = hour.slice(0, 10);
  // El envío se aparta antes de enviar (y se devuelve si al final no sale o no cabe).
  const slots: [key: string, span: string, limit: number][] = [
    [`o:${user.owner}`, hour, SENDS_PER_HOUR],
    [`c:${mark}`, hour, SENDS_PER_HOUR],
    ['todos', day, SENDS_PER_DAY],
  ];
  const held: [string, string][] = [];
  const release = () => env.DB.batch(held.map(([key, span]) => releaseSend(env, key, span)));
  for (const [key, span, limit] of slots) {
    const n = await reserveSend(env, key, span);
    held.push([key, span]);
    if ((n ?? 1) > limit) {
      await release();
      return json({ error: key === 'todos' ? 'daily' : 'wait' }, 429);
    }
  }

  const code = sixDigits();
  await env.DB.prepare(
    'INSERT INTO lore_codigos (owner, correo, codigo, expires, intentos) VALUES (?, ?, ?, ?, 0) ON CONFLICT (owner) DO UPDATE SET correo = excluded.correo, codigo = excluded.codigo, expires = excluded.expires, intentos = 0',
  )
    .bind(user.owner, mark, await codeMark(env, user.owner, code), now + CODE_MINUTES * 60_000)
    .run();
  if ((await sendCode(env, email, code)) === false) {
    await env.DB.batch([env.DB.prepare('DELETE FROM lore_codigos WHERE owner = ?').bind(user.owner), ...held.map(([key, span]) => releaseSend(env, key, span))]);
    return json({ error: 'mail' }, 503);
  }
  return json({ ok: true, minutes: CODE_MINUTES });
}

export async function loreActivate(req: Request, env: Env, user: AppUser): Promise<Response> {
  if (!user.email || !user.confirmed) return json({ error: 'account' }, 403);
  const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
  const given = (typeof body?.code === 'string' || typeof body?.code === 'number' ? String(body.code) : '').replace(/\D/g, '').slice(0, 12);
  const now = Date.now();
  // El intento se gasta ANTES de comparar, en una sola orden: muchos pedidos a
  // la vez no prueban más códigos que los permitidos.
  const row = await env.DB.prepare('UPDATE lore_codigos SET intentos = intentos + 1 WHERE owner = ? AND expires > ? AND intentos < ? RETURNING correo, codigo, intentos')
    .bind(user.owner, now, CODE_ATTEMPTS)
    .first<{ correo: string; codigo: string; intentos: number }>();
  if (!row) {
    // Sin código vivo, o ya sin intentos: se dice cuál de las dos.
    const left = await env.DB.prepare('SELECT expires FROM lore_codigos WHERE owner = ?').bind(user.owner).first<number>('expires');
    if (left && left > now) return json({ error: 'attempts' }, 429);
    if (left) await env.DB.prepare('DELETE FROM lore_codigos WHERE owner = ? AND expires <= ?').bind(user.owner, now).run();
    return json({ error: 'expired' }, 410);
  }
  if (given.length !== 6 || (await codeMark(env, user.owner, given)) !== row.codigo) {
    const left = CODE_ATTEMPTS - row.intentos;
    return left > 0 ? json({ error: 'code', left }, 400) : json({ error: 'attempts' }, 429);
  }
  // El código vale una vez: quien lo borra es quien activa.
  const used = await env.DB.prepare('DELETE FROM lore_codigos WHERE owner = ? AND codigo = ? RETURNING owner').bind(user.owner, row.codigo).first<string>('owner');
  if (!used) return json({ error: 'expired' }, 410);
  const until = hastaCuando(now);
  // El tope de cuentas por correo va dentro de la misma orden: dos activaciones a la vez no se cuelan las dos.
  const done = await env.DB.prepare(
    `INSERT INTO lore_accesos (owner, correo, since, expires)
     SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM lore_accesos WHERE correo = ?2 AND owner <> ?1 AND expires > ?3) < ${ACCOUNTS_PER_EMAIL}
     ON CONFLICT (owner) DO UPDATE SET correo = excluded.correo, since = excluded.since, expires = excluded.expires, retirada = NULL RETURNING owner`,
  )
    .bind(user.owner, row.correo, now, until)
    .first<string>('owner');
  if (!done) return json({ error: 'taken' }, 409);
  vistas.delete(user.owner);
  return json({ active: true, until });
}

