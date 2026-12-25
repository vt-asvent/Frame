// Ayudas compartidas: entorno, firmas, plazos, cupos y respuestas.
import type { FrameRelay } from './relay';

export interface Env {
  DB: D1Database;
  RELAY: DurableObjectNamespace<FrameRelay>;
  /** 32 bytes en base64: firma los accesos de los chats y los pases de la app. */
  FRAME_IA_KEY: string;
  /** Proyecto de Supabase de Frame: de quién es la app que llama y qué cuentas ya no existen. */
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  /** Workers AI: el lector de horarios (horario.ts). */
  AI: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  /** Solo en las pruebas: otro dominio de colegio (su SHA-256). */
  LORE_DOMAIN_HASH?: string;
  /** Biblioteca (lore-acceso.ts): el Apps Script de Asvent que envía el código de activación, y su clave. */
  LORE_MAIL_URL?: string;
  LORE_MAIL_KEY?: string;
  /** Biblioteca (drive.ts): la clave JSON de la cuenta de servicio que lee «AK Lore». Sin ella, no hay Biblioteca. */
  LORE_SA_JSON?: string;
  /** Solo para mudar la Biblioteca a otra carpeta: su id. Si no, sigue en la que encontró la primera vez. */
  LORE_ROOT?: string;
}

const text = new TextEncoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64url(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

export const random = (bytes = 32): string => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

export const sha256 = async (s: string): Promise<string> => b64url(await crypto.subtle.digest('SHA-256', text.encode(s)));

// ------------------------------------------------------------
// Firmas
// ------------------------------------------------------------

let key: { source: string; hmac: CryptoKey } | null = null;

async function hmacKey(env: Env): Promise<CryptoKey> {
  if (key?.source === env.FRAME_IA_KEY) return key.hmac;
  const raw = await crypto.subtle.digest('SHA-256', text.encode(`${env.FRAME_IA_KEY}:hmac`));
  key = { source: env.FRAME_IA_KEY, hmac: await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']) };
  return key.hmac;
}

const mac = async (env: Env, data: Uint8Array) => new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), data as Uint8Array<ArrayBuffer>));

/** Una huella con clave: siempre la misma para lo mismo, y sin la clave de esta nube no dice nada ni se puede probar. */
export const huella = async (env: Env, ...partes: string[]): Promise<string> => b64url(await mac(env, text.encode(partes.join('\n')))).slice(0, 27);

/** Firmado y sin estado: `p` dice para qué sirve y `e`, hasta cuándo. */
export async function signToken(env: Env, payload: { p: string; e: number } & Record<string, unknown>): Promise<string> {
  const body = b64url(text.encode(JSON.stringify(payload)));
  return `${body}.${b64url(await mac(env, text.encode(body)))}`;
}

/** El contenido si la firma vale, es del tipo pedido y no caducó. */
export async function verifyToken<T extends { p: string; e: number }>(env: Env, token: string, purpose: string): Promise<T | null> {
  const [body, sign, extra] = token.split('.');
  if (!body || !sign || extra !== undefined) return null;
  try {
    if (!(await crypto.subtle.verify('HMAC', await hmacKey(env), unb64url(sign), text.encode(body)))) return null;
    const data = JSON.parse(new TextDecoder().decode(unb64url(body))) as T;
    return data.p === purpose && typeof data.e === 'number' && data.e > Date.now() ? data : null;
  } catch {
    return null;
  }
}

const PASE = text.encode('biblioteca');
const PASE_MS = 6 * 3_600_000;

/** Los 16 bytes de la firma de un pase: cuenta y caducidad, y solo para la Biblioteca. */
async function firmaDePase(env: Env, datos: Uint8Array): Promise<Uint8Array> {
  const todo = new Uint8Array(PASE.length + datos.length);
  todo.set(PASE);
  todo.set(datos, PASE.length);
  return (await mac(env, todo)).slice(0, 16);
}

/**
 * El pase de la Biblioteca: 48 letras que valen seis horas y solo sirven para leer su material. Con él, cada archivo
 * y cada portada es una petición y no dos (cabe en `accept`, que el navegador deja pasar sin pedir permiso antes),
 * y no hay que preguntarle nada a Supabase ni a la base, aunque no respondan.
 */
export async function nuevoPase(env: Env, owner: string): Promise<{ pase: string; hasta: number }> {
  const hasta = Math.floor((Date.now() + PASE_MS) / 1000);
  const datos = new Uint8Array(20);
  datos.set(Uint8Array.from(owner.replace(/-/g, '').match(/../g) ?? [], (h) => parseInt(h, 16)));
  new DataView(datos.buffer).setUint32(16, hasta);
  const pase = new Uint8Array(36);
  pase.set(datos);
  pase.set(await firmaDePase(env, datos), 20);
  return { pase: b64url(pase), hasta: hasta * 1000 };
}

/** La cuenta de un pase vigente que venga en `accept` (`…;pase=<48 letras>`). */
export async function cuentaDelPase(env: Env, req: Request): Promise<string | null> {
  const dado = /;pase=([\w-]{48})(?:$|[,;])/.exec(req.headers.get('accept') ?? '')?.[1];
  if (!dado) return null;
  const pase = unb64url(dado);
  const firma = await firmaDePase(env, pase.subarray(0, 20));
  let distinto = 0;
  for (let i = 0; i < 16; i++) distinto |= firma[i]! ^ pase[20 + i]!;
  if (distinto || new DataView(pase.buffer).getUint32(16) * 1000 <= Date.now()) return null;
  return [...pase.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

// ------------------------------------------------------------
// Plazos y cupos
// ------------------------------------------------------------

/** `fetch` con plazo para empezar a contestar; el cuerpo tarda lo que tarde. `null`: no contestó. */
export async function pedir(url: string, init: RequestInit = {}, ms = 12_000): Promise<Response | null> {
  const corte = new AbortController();
  const reloj = setTimeout(() => corte.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: corte.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(reloj);
  }
}

/** El cuerpo como texto; `null` si pasa de `max` letras: lo que sobra ni se lee. */
export async function cuerpo(req: Request, max: number): Promise<string | null> {
  const letras = new TextDecoder();
  let s = '';
  for await (const parte of (req.body ?? []) as AsyncIterable<Uint8Array>) {
    s += letras.decode(parte, { stream: true });
    if (s.length > max) return null;
  }
  return s + letras.decode();
}

/** Los topes del plan gratis son de toda la cuenta de Cloudflare y vuelven a medianoche UTC (las 19:00 en Perú). */
export const medianoche = (ahora = Date.now()) => Math.floor(ahora / 86_400_000 + 1) * 86_400_000;
export const hoy = (ahora = Date.now()) => new Date(ahora).toISOString().slice(0, 10);

/** ¿El fallo es un cupo del día agotado (el de la base o el del relé)? */
export const esCupo = (e: unknown) => /(daily|free tier).{0,120}(limit|exceed)|exceed.{0,120}(daily|free tier|allowed)/is.test(String(e));

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
}

/** Lo que se contesta cuando algo de esta nube falla: con el cupo agotado, también a qué hora vuelve. */
export function fallo(e: unknown): Response {
  // Nunca argumentos ni respuestas en el registro: solo qué falló.
  console.error('fallo', String(e).slice(0, 200));
  if (!esCupo(e)) return json({ error: 'server' }, 500);
  const vuelve = medianoche();
  return json({ error: 'cupo', vuelve }, 503, { 'retry-after': String(Math.ceil((vuelve - Date.now()) / 1000)) });
}

/** Para lo que se anota sin que nadie dependa de ello. */
export const nada = () => undefined;

/** El relé de una cuenta. */
export const relayOf = (env: Env, owner: string) => env.RELAY.get(env.RELAY.idFromName(owner));
