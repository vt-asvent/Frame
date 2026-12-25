// OAuth 2.1 para los chats: registro dinámico, PKCE y un código de
// emparejamiento que muestra Frame (así no hace falta otra cuenta ni otra
// contraseña).
//
// Casi nada de esto se guarda. El registro de un chat, su autorización y sus
// llaves van firmados y dicen ellos mismos lo que son: registrarse no escribe
// en la base, no caduca al día siguiente y nadie puede llenarla. Qué chats
// tienen permiso lo sabe el relé de la cuenta (relay.ts), y retirarlo es allí
// una sola operación. En la base solo está el código de Frame, que vive diez
// minutos, porque es lo único que hay que buscar sin saber de quién es.
import { LOGO } from './logo';
import { CHAT_MS } from './relay';
import { type Env, esCupo, huella, json, random, relayOf, sha256, signToken, verifyToken } from './util';

const ACCESS_SECONDS = 3600;
const CODE_MS = 5 * 60_000;
const PAIR_MS = 10 * 60_000;
/** Códigos vivos por cuenta: pedir otro anula los más viejos. */
const PAIRS_PER_OWNER = 3;
/**
 * Fallos cada diez minutos: por dirección (una clase entera sale por una sola) y entre todas. Hay 31⁸ códigos: con
 * estos topes, acertar uno ajeno es cosa de una vez en millones de años, y equivocarse no estropea el de nadie.
 */
const TRIES_PER_IP = 100;
const TRIES_ALL = 3000;
const MAX_REGISTER = 8_192;
const MAX_REDIRECTS = 5;

/** Acceso de un chat: cuenta, chat, su nombre, generación de permisos y caducidad. */
export interface Access {
  p: 'a';
  o: string;
  k: string;
  n: string;
  g: number;
  e: number;
}

/** El registro de un chat: él mismo es su `client_id`. */
interface Client {
  p: 'c';
  /** Cómo se llama y adónde se le puede devolver la autorización. */
  m: string;
  r: string[];
  /** Pidió tener secreto. */
  s?: 1;
  e: number;
}

/** La autorización que se cambia por las llaves: vale una vez y solo para quien la pidió. */
interface Grant {
  p: 'g';
  o: string;
  g: number;
  /** Huella del registro, dirección de vuelta, reto PKCE y su número de un solo uso. */
  c: string;
  r: string;
  h: string;
  u: string;
  e: number;
}

/** La llave de refresco: la número `v` del chat `k`. */
interface Refresh {
  p: 'r';
  o: string;
  g: number;
  c: string;
  k: string;
  v: number;
  e: number;
}

export function metadata(origin: string) {
  return {
    resource: {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      scopes_supported: ['frame'],
      resource_name: 'Frame',
    },
    server: {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      registration_endpoint: `${origin}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['frame'],
    },
  };
}

/** Los chats que pueden recibir el acceso; más las herramientas locales (localhost). */
const CHAT_HOSTS = ['claude.ai', 'claude.com', 'chatgpt.com', 'chat.openai.com'];

export function allowedRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (uri.length > 300) return false;
    if (u.protocol === 'https:') return CHAT_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

const secretOf = (env: Env, id: string) => huella(env, 'secreto', id);

export async function register(req: Request, env: Env): Promise<Response> {
  const raw = Number(req.headers.get('content-length') ?? 0) > MAX_REGISTER ? '' : await req.text();
  let body: { client_name?: unknown; redirect_uris?: unknown; token_endpoint_auth_method?: unknown } | null = null;
  try {
    if (raw.length <= MAX_REGISTER) body = JSON.parse(raw);
  } catch {
    /* no es JSON: sin direcciones, se rechaza abajo */
  }
  const redirects = Array.isArray(body?.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
  if (!redirects.length || redirects.length > MAX_REDIRECTS || !redirects.every(allowedRedirect)) return json({ error: 'invalid_redirect_uri' }, 400);
  const name = typeof body?.client_name === 'string' ? body.client_name.trim().slice(0, 40) : '';
  const asked = body?.token_endpoint_auth_method;
  const method = asked === 'client_secret_post' || asked === 'client_secret_basic' ? asked : 'none';
  const id = await signToken(env, { p: 'c', m: name, r: redirects, ...(method === 'none' ? {} : { s: 1 }), e: Date.now() + 10 * 365 * 86_400_000 });
  return json(
    {
      client_id: id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(method === 'none' ? {} : { client_secret: await secretOf(env, id), client_secret_expires_at: 0 }),
      client_name: name,
      redirect_uris: redirects,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: method,
    },
    201,
  );
}

const ES = {
  title: 'Conectar con Frame',
  lead: 'quiere usar tu Frame: leer y cambiar tus tareas, asignaturas, hábitos, calendario, sesiones de estudio, recursos y música.',
  hint: 'Abre Frame en tu equipo, ve a Extensiones › Conexiones con IA y escribe aquí el código que aparece.',
  warn: 'Escribe el código solo si tú mismo estás conectando Frame a este chat. Al autorizar volverás a',
  code: 'Código de Frame',
  go: 'Autorizar',
  chat: 'Un chat',
  wrong: 'Ese código no es válido o ya caducó. Pide uno nuevo en Frame.',
  wait: 'Demasiados intentos. Espera diez minutos y pide un código nuevo en Frame.',
  later: 'No se pudo comprobar el código ahora. Vuelve a intentarlo más tarde.',
  broken: 'Esta conexión no es válida. Vuelve al chat, quita el conector de Frame y añádelo otra vez.',
};

const TEXTS: Record<string, typeof ES> = {
  es: ES,
  en: {
    title: 'Connect to Frame',
    lead: 'wants to use your Frame: reading and changing your tasks, subjects, habits, calendar, study sessions, resources and music.',
    hint: 'Open Frame on your computer, go to Extensions › AI connections and enter the code shown there.',
    warn: 'Only enter the code if you are connecting Frame to this chat yourself. After authorizing you will return to',
    code: 'Frame code',
    go: 'Authorize',
    chat: 'A chat',
    wrong: 'That code is invalid or has expired. Get a new one in Frame.',
    wait: 'Too many attempts. Wait ten minutes and get a new code in Frame.',
    later: 'The code could not be checked right now. Try again later.',
    broken: 'This connection is not valid. Go back to the chat, remove the Frame connector and add it again.',
  },
  de: {
    title: 'Mit Frame verbinden',
    lead: 'möchte dein Frame nutzen: deine Aufgaben, Fächer, Gewohnheiten, Termine, Lerneinheiten, Materialien und Musik lesen und ändern.',
    hint: 'Öffne Frame auf deinem Gerät, gehe zu Erweiterungen › KI-Verbindungen und gib hier den angezeigten Code ein.',
    warn: 'Gib den Code nur ein, wenn du Frame gerade selbst mit diesem Chat verbindest. Danach kehrst du zurück zu',
    code: 'Frame-Code',
    go: 'Autorisieren',
    chat: 'Ein Chat',
    wrong: 'Dieser Code ist ungültig oder abgelaufen. Fordere in Frame einen neuen an.',
    wait: 'Zu viele Versuche. Warte zehn Minuten und fordere in Frame einen neuen Code an.',
    later: 'Der Code konnte gerade nicht geprüft werden. Versuche es später noch einmal.',
    broken: 'Diese Verbindung ist ungültig. Geh zurück zum Chat, entferne den Frame-Konnektor und füge ihn neu hinzu.',
  },
  fr: {
    title: 'Se connecter à Frame',
    lead: 'souhaite utiliser ton Frame : lire et modifier tes tâches, matières, habitudes, calendrier, séances d’étude, ressources et musique.',
    hint: 'Ouvre Frame sur ton appareil, va dans Extensions › Connexions IA et saisis ici le code affiché.',
    warn: 'Ne saisis le code que si c’est toi qui connectes Frame à ce chat. Après l’autorisation, tu reviendras à',
    code: 'Code de Frame',
    go: 'Autoriser',
    chat: 'Un chat',
    wrong: 'Ce code n’est pas valide ou a expiré. Demandes-en un nouveau dans Frame.',
    wait: 'Trop de tentatives. Attends dix minutes et demande un nouveau code dans Frame.',
    later: 'Impossible de vérifier le code pour le moment. Réessaie plus tard.',
    broken: 'Cette connexion n’est pas valide. Retourne au chat, retire le connecteur Frame et ajoute-le à nouveau.',
  },
  it: {
    title: 'Collega a Frame',
    lead: 'vuole usare il tuo Frame: leggere e modificare attività, materie, abitudini, calendario, sessioni di studio, risorse e musica.',
    hint: 'Apri Frame sul tuo dispositivo, vai in Estensioni › Connessioni IA e scrivi qui il codice che appare.',
    warn: 'Scrivi il codice solo se sei tu a collegare Frame a questa chat. Dopo l’autorizzazione tornerai a',
    code: 'Codice di Frame',
    go: 'Autorizza',
    chat: 'Una chat',
    wrong: 'Il codice non è valido o è scaduto. Chiedine uno nuovo in Frame.',
    wait: 'Troppi tentativi. Aspetta dieci minuti e chiedi un nuovo codice in Frame.',
    later: 'Non è stato possibile verificare il codice ora. Riprova più tardi.',
    broken: 'Questa connessione non è valida. Torna alla chat, rimuovi il connettore di Frame e aggiungilo di nuovo.',
  },
  ja: {
    title: 'Frame に接続',
    lead: 'があなたの Frame の利用を求めています。課題、科目、習慣、カレンダー、学習セッション、リソース、音楽の閲覧と変更ができます。',
    hint: '端末で Frame を開き、「拡張機能」›「AI 連携」に表示されるコードをここに入力してください。',
    warn: 'このチャットに Frame を接続しているのが自分自身のときだけ、コードを入力してください。許可した後の戻り先：',
    code: 'Frame のコード',
    go: '許可する',
    chat: 'チャット',
    wrong: 'このコードは無効か、期限が切れています。Frame で新しいコードを発行してください。',
    wait: '試行回数が多すぎます。10 分待ってから、Frame で新しいコードを発行してください。',
    later: '今はコードを確認できませんでした。後でもう一度お試しください。',
    broken: 'この接続は無効です。チャットに戻り、Frame のコネクタを削除してからもう一度追加してください。',
  },
  pt: {
    title: 'Conectar ao Frame',
    lead: 'quer usar o seu Frame: ler e alterar suas tarefas, matérias, hábitos, calendário, sessões de estudo, recursos e música.',
    hint: 'Abra o Frame no seu dispositivo, vá em Extensões › Conexões com IA e digite aqui o código que aparece.',
    warn: 'Digite o código somente se é você quem está conectando o Frame a este chat. Ao autorizar, você voltará para',
    code: 'Código do Frame',
    go: 'Autorizar',
    chat: 'Um chat',
    wrong: 'Esse código não é válido ou já expirou. Peça um novo no Frame.',
    wait: 'Muitas tentativas. Espere dez minutos e peça um novo código no Frame.',
    later: 'Não foi possível verificar o código agora. Tente de novo mais tarde.',
    broken: 'Esta conexão não é válida. Volte ao chat, remova o conector do Frame e adicione-o de novo.',
  },
  ru: {
    title: 'Подключение к Frame',
    lead: 'хочет использовать твой Frame: читать и менять задачи, предметы, привычки, календарь, учебные сессии, материалы и музыку.',
    hint: 'Открой Frame на своём устройстве, перейди в «Расширения» › «Подключения ИИ» и введи здесь показанный код.',
    warn: 'Вводи код, только если ты сам подключаешь Frame к этому чату. После разрешения ты вернёшься на',
    code: 'Код Frame',
    go: 'Разрешить',
    chat: 'Чат',
    wrong: 'Этот код недействителен или истёк. Запроси новый в Frame.',
    wait: 'Слишком много попыток. Подожди десять минут и запроси новый код в Frame.',
    later: 'Сейчас не удалось проверить код. Попробуй позже.',
    broken: 'Это подключение недействительно. Вернись в чат, удали коннектор Frame и добавь его снова.',
  },
};

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const FORM_ACTION =
  "'self' https://claude.ai https://*.claude.ai https://claude.com https://*.claude.com https://chatgpt.com https://*.chatgpt.com https://chat.openai.com http://localhost:* http://127.0.0.1:* http://[::1]:*";

type Problem = 'wrong' | 'wait' | 'later' | 'broken';

/** La página donde se escribe el código. Con `broken`, solo dice qué hacer: no hay a quién autorizar. */
function page(req: Request, name: string, fields: Record<string, string>, problem?: Problem): Response {
  const asked = (req.headers.get('accept-language') ?? 'es').toLowerCase().split(',').map((l) => l.trim().slice(0, 2));
  const lang = asked.find((l) => TEXTS[l]) ?? 'en';
  const t = TEXTS[lang]!;
  const alert = problem ? `<p class="e" role="alert">${t[problem]}</p>` : '';
  let body = alert;
  if (problem !== 'broken') {
    const hidden = Object.entries(fields)
      .map(([k, v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`)
      .join('');
    body = `<p><b>${escape(name || t.chat)}</b> ${t.lead}</p><p>${t.hint}</p><p class="w">${t.warn} <b>${escape(new URL(fields.redirect_uri ?? '').host)}</b>.</p>${alert}
<form method="post" action="/authorize">${hidden}<label for="c">${t.code}</label><input id="c" name="code" required autofocus autocomplete="one-time-code" maxlength="12" spellcheck="false"><button>${t.go}</button></form>`;
  }
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${t.title}</title>
<style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:#0f1420;color:#f4f6fb;font:15px/1.5 system-ui,'Segoe UI',sans-serif}
main{width:100%;max-width:400px;background:#171e2e;border:1px solid #263049;border-radius:16px;padding:28px}img{display:block;margin:0 auto 14px}h1{margin:0 0 12px;font-size:20px;text-align:center}
p{margin:0 0 14px;color:#a7b0c4;font-size:14px}p b{color:#f4f6fb}.w{font-size:13px;padding:10px 12px;border-radius:10px;background:#1f2a40;color:#c9d2e6}
label{display:block;margin:0 0 6px;font-size:13px;color:#a7b0c4}
input[name=code]{width:100%;height:48px;padding:0 12px;border-radius:10px;border:1px solid #33405e;background:#0f1420;color:#f4f6fb;font-size:21px;letter-spacing:.16em;text-align:center;text-transform:uppercase}
input[name=code]:focus{outline:2px solid #3fd2c7;outline-offset:1px}button{width:100%;height:46px;margin-top:14px;border:0;border-radius:10px;background:linear-gradient(90deg,#2f7cf6,#3fd2c7);color:#06101c;font-weight:650;font-size:15px;cursor:pointer}
.e{color:#ff9b8f}</style></head><body><main><img src="${LOGO}" width="56" height="56" alt=""><h1>${t.title}</h1>
${body}</main></body></html>`;
  return new Response(html, {
    status: !problem ? 200 : problem === 'later' ? 503 : problem === 'wait' ? 429 : 400,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action ${FORM_ACTION}`,
    },
  });
}

const FIELDS = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource', 'response_type'];

export async function authorize(req: Request, env: Env): Promise<Response> {
  const from = req.method === 'POST' ? await req.formData() : new URL(req.url).searchParams;
  const fields = Object.fromEntries(FIELDS.map((k) => [k, String(from.get(k) ?? '')])) as Record<string, string>;
  const redirect = fields.redirect_uri ?? '';
  const client = await verifyToken<Client>(env, fields.client_id ?? '', 'c');
  if (!client?.r.includes(redirect) || fields.response_type !== 'code' || fields.code_challenge_method !== 'S256' || !fields.code_challenge) return page(req, '', {}, 'broken');
  if (req.method !== 'POST') return page(req, client.m, fields);

  const pairing = await spendPairing(env, String(from.get('code') ?? ''), req.headers.get('cf-connecting-ip') ?? '').catch((e): 'later' => {
    console.error('código', esCupo(e) ? 'sin cupo' : String(e).slice(0, 120));
    return 'later';
  });
  if (typeof pairing === 'string') return page(req, client.m, fields, pairing);
  const grant = { p: 'g', o: pairing.owner, g: pairing.gen, c: await sha256(fields.client_id ?? ''), r: redirect, h: fields.code_challenge, u: random(12), e: Date.now() + CODE_MS } satisfies Grant;
  const back = new URL(redirect);
  back.searchParams.set('code', await signToken(env, grant));
  if (fields.state) back.searchParams.set('state', fields.state);
  return Response.redirect(back.toString(), 302);
}

/** El código se normaliza: da igual mayúsculas o guiones. */
export const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Gasta el código de una vez. Los fallos se cuentan por dirección (solo su huella, y un día como mucho) y entre
 * todas: quien prueba códigos se queda esperando, y los de los demás siguen valiendo.
 */
export async function spendPairing(env: Env, code: string, ip: string): Promise<{ owner: string; gen: number } | 'wrong' | 'wait'> {
  const now = Date.now();
  const slot = new Date(now).toISOString().slice(0, 15);
  const keys = [`codigo:${await huella(env, 'ip', ip)}`, 'codigo:todos'];
  const { results } = await env.DB.prepare('SELECT clave, n FROM lore_envios WHERE clave IN (?, ?) AND tramo = ?').bind(...keys, slot).all<{ clave: string; n: number }>();
  if (results.some((r) => r.n >= (r.clave === keys[1] ? TRIES_ALL : TRIES_PER_IP))) return 'wait';
  const row = await env.DB.prepare('DELETE FROM pairings WHERE code=?1 AND expires>=?2 RETURNING owner, gen').bind(await sha256(normalizeCode(code)), now).first<{ owner: string; gen: number }>();
  if (row) return row;
  const count = env.DB.prepare('INSERT INTO lore_envios (clave, tramo, n) VALUES (?, ?, 1) ON CONFLICT (clave, tramo) DO UPDATE SET n = n + 1');
  await env.DB.batch(keys.map((k) => count.bind(k, slot)));
  return 'wrong';
}

/** Las llaves de un chat: un acceso de una hora y el refresco que lo renueva. */
async function issue(env: Env, name: string, base: Pick<Refresh, 'o' | 'g' | 'c' | 'k' | 'v'>): Promise<Response> {
  const now = Date.now();
  const { o, g, k } = base;
  return json({
    access_token: await signToken(env, { p: 'a', o, k, n: name, g, e: now + ACCESS_SECONDS * 1000 } satisfies Access & Record<string, unknown>),
    token_type: 'Bearer',
    expires_in: ACCESS_SECONDS,
    refresh_token: await signToken(env, { p: 'r', ...base, e: now + CHAT_MS }),
    scope: 'frame',
  });
}

export async function token(req: Request, env: Env): Promise<Response> {
  const form = new URLSearchParams(await req.text());
  let id = form.get('client_id') ?? '';
  let secret = form.get('client_secret') ?? '';
  const basic = req.headers.get('authorization');
  if (basic?.startsWith('Basic ')) {
    try {
      const [user, pass] = atob(basic.slice(6)).split(':');
      id = decodeURIComponent(user ?? '');
      secret = decodeURIComponent(pass ?? '');
    } catch {
      return json({ error: 'invalid_client' }, 401);
    }
  }
  const client = await verifyToken<Client>(env, id, 'c');
  if (!client || (client.s && secret !== (await secretOf(env, id)))) return json({ error: 'invalid_client' }, 401);
  const c = await sha256(id);

  const type = form.get('grant_type');
  if (type === 'authorization_code') {
    const grant = await verifyToken<Grant>(env, form.get('code') ?? '', 'g');
    if (!grant || grant.c !== c || grant.r !== form.get('redirect_uri')) return json({ error: 'invalid_grant' }, 400);
    const pkce = (await sha256(form.get('code_verifier') ?? '')) === grant.h;
    // Se gasta aunque el verificador esté mal: no se puede ir probando.
    const chat = await relayOf(env, grant.o).openChat(grant.u, grant.e, grant.g, pkce ? client.m : null);
    if (!chat) return json({ error: 'invalid_grant', ...(pkce ? {} : { error_description: 'PKCE failed.' }) }, 400);
    await recordar(env, grant.o);
    return issue(env, client.m, { o: grant.o, g: grant.g, c, k: chat.k, v: chat.n });
  }
  if (type === 'refresh_token') {
    const key = await verifyToken<Refresh>(env, form.get('refresh_token') ?? '', 'r');
    const v = key?.c === c ? await relayOf(env, key.o).renewChat(key.k, key.v, key.g) : null;
    if (!key || v === null) return json({ error: 'invalid_grant' }, 400);
    return issue(env, client.m, { o: key.o, g: key.g, c, k: key.k, v });
  }
  return json({ error: 'unsupported_grant_type' }, 400);
}

/** Que esta cuenta tiene algo en su relé: si algún día se elimina, la revisión de cada noche lo limpia (cuenta.ts). */
const recordar = (env: Env, owner: string) =>
  env.DB.prepare('INSERT OR IGNORE INTO cuentas (owner) VALUES (?)')
    .bind(owner)
    .run()
    .catch((e) => console.error('cuentas', String(e).slice(0, 120)));

/** El acceso con el que un chat llama a /mcp. */
export async function accessFrom(env: Env, header: string | null): Promise<Access | null> {
  if (!header?.startsWith('Bearer ')) return null;
  return verifyToken<Access>(env, header.slice(7).trim(), 'a');
}

/** Código de 8 letras y cifras sin las que se confunden, todas igual de probables. */
export function newPairingCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let out = '';
  while (out.length < 8) for (const n of crypto.getRandomValues(new Uint8Array(16))) if (n < 248 && out.length < 8) out += alphabet[n % 31];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/** Código nuevo para la cuenta; los más viejos dejan de valer. */
export async function newPairing(env: Env, owner: string): Promise<{ code: string; expires: number }> {
  const code = newPairingCode();
  const expires = Date.now() + PAIR_MS;
  const gen = await relayOf(env, owner).generation();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM pairings WHERE owner=?1 AND code NOT IN (SELECT code FROM pairings WHERE owner=?1 ORDER BY expires DESC LIMIT ?2)').bind(owner, PAIRS_PER_OWNER - 1),
    env.DB.prepare('INSERT INTO pairings(code, owner, expires, gen) VALUES(?,?,?,?)').bind(await sha256(normalizeCode(code)), owner, expires, gen),
  ]);
  return { code, expires };
}

/** Los chats con permiso vigente y las Frame abiertas ahora. */
export async function ownerStatus(env: Env, owner: string) {
  const relay = relayOf(env, owner);
  const [chats, devices] = await Promise.all([relay.chats(), relay.devices()]);
  return { chats, devices };
}
