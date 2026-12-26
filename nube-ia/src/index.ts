// Frame · la nube de servicios: los chats con IA (MCP remoto para claude.ai, web,
// escritorio y celular, y los demás que admiten conectores), el lector de
// horarios y la Biblioteca. Aquí no viven los datos: cada llamada de un chat
// pasa, por el relé de la cuenta, a una Frame abierta, y la respuesta vuelve
// igual. Ver README.md.
import { bibliotecaArchivo, bibliotecaIndice, bibliotecaTarjetas, bibliotecaVista, sincronizar } from './biblioteca';
import { anotarFallo, limpiar, olvidar, reconciliar } from './cuenta';
import { readTimetable } from './horario';
import { translateLyrics } from './letras';
import { loreFile, loreIndex, loreView } from './lore';
import { hasLoreAccess, loreAccess, loreActivate, loreRetire, loreSendCode } from './lore-acceso';
import { accessFrom, authorize, metadata, newPairing, ownerStatus, register, token } from './oauth';
import { salud } from './salud';
import { callerFromApp } from './supabase';
import { cuentaDelPase, cuerpo, type Env, fallo, json, random, relayOf, signToken, verifyToken } from './util';

export { FrameRelay } from './relay';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, range, mcp-protocol-version, mcp-session-id',
  'access-control-expose-headers': 'www-authenticate, mcp-session-id, content-disposition, content-length, content-range, accept-ranges',
  'access-control-max-age': '7200',
};
const MAX_BODY = 1_000_000;
/** El cron de la Biblioteca (wrangler.toml). */
const CADA_5_MIN = '*/5 * * * *';
/** El pase de la app para abrir su WebSocket: un minuto y un solo uso. */
const PASS_MS = 60_000;

function withCors(r: Response): Response {
  // Las redirecciones de Response.redirect son inmutables.
  const out = new Response(r.body, r);
  for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
  return out;
}

async function mcp(req: Request, env: Env, origin: string): Promise<Response> {
  const denied = () => json({ error: 'unauthorized' }, 401, { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` });
  const access = await accessFrom(env, req.headers.get('authorization'));
  if (!access) return denied();
  if (req.method === 'DELETE') return new Response(null, { status: 204 });
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const raw = await cuerpo(req, MAX_BODY);
  if (raw === null) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }, 413);
  const out = await relayOf(env, access.o).mcp(raw, { gen: access.g, client: access.n, chat: access.k });
  if (out.status === 401) return denied();
  if (out.body === undefined) return new Response(null, { status: out.status });
  return new Response(out.body, { status: out.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

/** Lo que pide la app, con su sesión de Frame; la Biblioteca, también con su pase. */
async function app(req: Request, env: Env, path: string, url: URL, luego: (p: Promise<unknown>) => void): Promise<Response> {
  const biblioteca = /^\/app\/(biblioteca|lore)(?:\/(archivo|vista|tarjetas)\/(.+))?$/.exec(path);
  // El pase solo abre lo que hay dentro. El índice, que es quien da el siguiente, pide siempre la sesión: un pase no se renueva solo.
  let owner = biblioteca?.[1] === 'biblioteca' && biblioteca[2] && req.method === 'GET' ? await cuentaDelPase(env, req) : null;
  if (!owner) {
    const caller = await callerFromApp(env, req.headers.get('authorization'));
    // 401 solo si Supabase dijo que esa sesión no vale. Si no se le pudo preguntar, la sesión
    // puede estar intacta: 503, y la app reintenta en vez de mandar al usuario a entrar de nuevo.
    if (!caller.user) return caller.why === 'unavailable' ? json({ error: 'auth-unavailable' }, 503, { 'retry-after': '5' }) : json({ error: 'unauthorized' }, 401);
    const { user } = caller;
    owner = user.owner;
    switch (`${req.method} ${path}`) {
      case 'POST /app/pair':
        return json(await newPairing(env, owner));
      case 'POST /app/ticket':
        return json({ ticket: await signToken(env, { p: 'w', o: owner, n: random(12), e: Date.now() + PASS_MS }) });
      case 'GET /app/status':
        return json(await ownerStatus(env, owner));
      case 'POST /app/revoke':
        await relayOf(env, owner).revoke();
        return json({ ok: true });
      case 'POST /app/cuenta/borrar':
        await olvidar(env, owner);
        return json({ ok: true });
      case 'POST /app/horario':
        return readTimetable(req, env, owner);
      case 'POST /app/traducir':
        return translateLyrics(req, env, owner);
      case 'GET /app/lore/acceso':
        return loreAccess(env, user);
      case 'POST /app/lore/codigo':
        return loreSendCode(req, env, user);
      case 'POST /app/lore/activar':
        return loreActivate(req, env, user);
      case 'POST /app/lore/retirar':
        return loreRetire(env, owner);
    }
    if (!biblioteca || req.method !== 'GET') return json({ error: 'not_found' }, 404);
    if (!(await hasLoreAccess(env, user))) return json({ error: 'school' }, 403);
  }
  const [, cual, que, id = ''] = biblioteca ?? [];
  if (cual === 'lore') return que === 'archivo' ? loreFile(env, owner, id, luego) : que === 'vista' ? loreView(env, id) : que ? json({ error: 'not_found' }, 404) : loreIndex(env);
  if (que === 'archivo') return bibliotecaArchivo(req, env, owner, id, luego);
  if (que === 'vista') return bibliotecaVista(env, id);
  if (que === 'tarjetas') return bibliotecaTarjetas(env, id);
  return bibliotecaIndice(env, owner, url);
}

/** WebSocket de una Frame: va directo al relé de su cuenta (sin CORS: no es fetch). */
async function socket(req: Request, env: Env): Promise<Response> {
  if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'upgrade_required' }, 426);
  const pass = await verifyToken<{ p: 'w'; o: string; n: string; e: number }>(env, new URL(req.url).searchParams.get('ticket') ?? '', 'w');
  if (!pass?.n) return json({ error: 'unauthorized' }, 401);
  const headers = new Headers(req.headers);
  headers.set('x-frame-pase', pass.n);
  headers.set('x-frame-caduca', String(pass.e));
  return relayOf(env, pass.o).fetch(new Request(req.url, { headers }));
}

async function route(req: Request, env: Env, luego: (p: Promise<unknown>) => void): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path.startsWith('/app/')) return app(req, env, path, url, luego);
  switch (path) {
    case '/mcp':
      return mcp(req, env, url.origin);
    case '/authorize':
      return authorize(req, env);
    case '/salud':
      return salud(env);
    case '/':
      return json({ name: 'Frame', mcp: `${url.origin}/mcp` });
    case '/.well-known/oauth-protected-resource':
    case '/.well-known/oauth-protected-resource/mcp':
      return json(metadata(url.origin).resource);
    case '/.well-known/oauth-authorization-server':
    case '/.well-known/oauth-authorization-server/mcp':
    case '/.well-known/openid-configuration':
      return json(metadata(url.origin).server);
  }
  if (req.method === 'POST' && path === '/register') return register(req, env);
  if (req.method === 'POST' && path === '/token') return token(req, env);
  return json({ error: 'not_found' }, 404);
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      if (new URL(req.url).pathname === '/app/socket') return await socket(req, env);
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      return withCors(await route(req, env, (p) => ctx.waitUntil(p)));
    } catch (e) {
      return withCors(fallo(e));
    }
  },

  /** Cada 5 minutos, la Biblioteca. Cada día, la limpieza y las cuentas que ya no existen. Lo que falle queda dicho en /salud. */
  async scheduled(event: ScheduledController, env: Env): Promise<void> {
    if (event.cron === CADA_5_MIN) {
      const v = await sincronizar(env).catch((e) => ({ error: String(e) }) as Awaited<ReturnType<typeof sincronizar>>);
      if (v.error || !v.omitida) await anotarFallo(env, 'biblioteca', v.error ?? null);
      return;
    }
    for (const [que, tarea] of [['limpieza', limpiar], ['cuentas', reconciliar]] as const) {
      const error = await tarea(env).then(
        () => null,
        (e) => String(e),
      );
      await anotarFallo(env, que, error);
    }
  },
};
