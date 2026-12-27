// ============================================================
// Entrar con Google (flujo «installed app»: PKCE y vuelta por 127.0.0.1, que recoge el núcleo).
//
// · En Windows, la pantalla de Google se abre en una ventana de Frame: entrar a la app no debería
//   sacarte de la app. Si esa ventana no se puede abrir, o Google no la admite para esa cuenta, se
//   sigue en el navegador con la misma escucha.
// · En Android se abre en el navegador, así que el código llega con Frame DETRÁS, y en ese momento
//   Android (más aún las capas de ahorro de Samsung) le recorta la red. El canje espera a que Frame
//   vuelva al frente y se repite hasta que Google conteste. Un código sirve una sola vez: si se gastó
//   por el camino, se pide otro solo.
//
// Solo se pide la identidad; para Wire, además, los archivos que Frame cree en Drive.
// ============================================================
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { publicFetch } from '@/lib/capped-fetch';
import { getLang, tr } from '@/lib/i18n';
import { IS_ANDROID, openOutside } from '@/lib/platform';

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;
// Para clientes OAuth de tipo "Desktop app" Google emite un client_secret que
// NO se considera confidencial (documentación oficial de installed apps).
const CLIENT_SECRET = import.meta.env.VITE_GOOGLE_CLIENT_SECRET as string | undefined;

export const isGoogleConfigured = Boolean(CLIENT_ID);

const IDENTITY_SCOPES = ['openid', 'email', 'profile'];
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

interface GoogleTokens {
  accessToken: string;
  /** Solo con `offline` (Wire). */
  refreshToken?: string;
  /** epoch ms en el que expira accessToken */
  expiresAt: number;
  /** Los permisos que la persona dejó marcados. */
  scope: string;
  idToken?: string;
}

interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
  givenName?: string;
  familyName?: string;
  picture?: string;
}

/** Hasta la 1.6.9 (1.1.5 en Android) se guardaban aquí los tokens de cada cuenta, en claro y sin que nada los leyera. */
const STORED_PREFIXES = ['googleAccounts', 'googleIntegrationAccounts', 'googleIdentity', 'googleTokens'];

/** Borra cualquier token o cuenta de Google guardada por una versión anterior (de cualquier perfil). */
export function disconnectGoogle(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && STORED_PREFIXES.some((prefix) => key === prefix || key.startsWith(`${prefix}_`))) localStorage.removeItem(key);
    }
  } catch {
    /* sin almacenamiento: no hay nada que borrar */
  }
}

// --- En qué va, para que la interfaz lo cuente ---

/** Las etapas, en el orden en que ocurren. */
export type GoogleAuthStage =
  | 'browser' // la pantalla de Google está abierta en el navegador
  | 'returning' // Google ya respondió: se espera a que Frame vuelva al frente
  | 'exchanging' // se canjea el código por la sesión
  | 'retrying' // la red falló y se reintenta solo
  | 'finishing'; // se entra en la cuenta de Frame

type GoogleAuthProgress = (stage: GoogleAuthStage, detail?: { attempt?: number }) => void;

/** Los botones «Cancelar» y «Volver a abrir Google» del acceso en curso. */
let activeAuth: { cancel: () => void; reopen: () => void } | null = null;
export const cancelGoogleAuth = (): void => activeAuth?.cancel();
export const reopenGoogleAuth = (): void => activeAuth?.reopen();

/** Los mensajes que este módulo redacta para la persona, ya en su idioma: `describeAuthError` los muestra tal cual. */
const userMessages = new Set<string>();
const forUser = (message: string): string => {
  userMessages.add(message);
  return message;
};
export const isGoogleAuthMessage = (message: string): boolean => userMessages.has(message);

/** La persona cerró la ventana de Google, pulsó «Cancelar» o dijo que no. */
class AuthCancelled extends Error {}
/** El código se gastó por el camino: Google lo recibió, pero su respuesta se perdió. */
class CodeAlreadyUsed extends Error {}
/** Google respondió, y dijo que no: repetir no cambiará la respuesta. */
class TokenRejected extends Error {
  constructor(readonly code: string, description: string) {
    super(`${code}: ${description}`);
  }
}

// --- ¿Está Frame al frente? (Android) ---
//
// Tres señales lo dicen: la visibilidad de la página, el foco de la ventana
// nativa (en Android, el de la actividad) y, la más segura, que alguien toque
// Frame: el sistema solo entrega toques y teclas a la app que está delante. Si
// una no llegara nunca, mandan las otras.

let windowFocused: boolean | null = null; // null: aún no se sabe
let watchingFocus = false;
function watchWindowFocus(): void {
  if (watchingFocus) return;
  watchingFocus = true;
  const watch = (event: string, focused: boolean) => void listen(event, () => (windowFocused = focused), { target: { kind: 'Window', label: 'main' } }).catch(() => undefined);
  watch('tauri://focus', true);
  watch('tauri://blur', false);
}

// Con el foco, la actividad está delante aunque la visibilidad tarde en enterarse.
const isForeground = (): boolean => windowFocused === true || (document.visibilityState === 'visible' && windowFocused !== false);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Espera a que Frame esté al frente y le da a Android un instante para devolverle la red. */
async function waitForForeground(signal?: AbortSignal): Promise<void> {
  if (!IS_ANDROID || isForeground()) return;
  await new Promise<void>((resolve, reject) => {
    const over = new AbortController();
    const done = () => (over.abort(), resolve());
    let visibleSince = 0;
    const look = () => {
      if (document.visibilityState !== 'visible') return void (visibleSince = 0);
      visibleSince ||= Date.now();
      // Visible pero sin foco (pantalla dividida con el navegador): pasados unos
      // segundos se sigue, porque Frame se ve y tiene red.
      if (windowFocused !== false || Date.now() - visibleSince > 4000) done();
    };
    const timer = setInterval(() => (isForeground() ? done() : look()), 400);
    over.signal.addEventListener('abort', () => clearInterval(timer));
    const listening = { signal: over.signal, capture: true };
    document.addEventListener('visibilitychange', look, listening);
    window.addEventListener('focus', look, listening);
    document.addEventListener('pointerdown', done, listening);
    document.addEventListener('keydown', done, listening);
    signal?.addEventListener('abort', () => (over.abort(), reject(new AuthCancelled())), listening);
  });
  await sleep(900);
}

/** Si el sistema dice que no hay conexión, espera un poco a que vuelva. */
async function waitForOnline(): Promise<void> {
  if (navigator.onLine !== false) return;
  await Promise.race([sleep(IS_ANDROID ? 15_000 : 3000), new Promise((resolve) => window.addEventListener('online', resolve, { once: true }))]);
}

// --- Canje de tokens ---

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  id_token?: string;
}

/** Esperas entre intentos, y hasta cuándo se insiste con Frame al frente: después se informa, en vez de dejar el círculo girando. */
const RETRY_DELAYS = [0, 1000, 2000, 3500, 5000, 8000];
const RETRY_UNTIL_MS = IS_ANDROID ? 150_000 : 10_000;

/** La promesa, o la cancelación en cuanto llegue: lo que ya iba en vuelo termina por su cuenta y se descarta. */
const orCancel = <T,>(promise: Promise<T>, signal?: AbortSignal): Promise<T> =>
  signal ? Promise.race([promise, new Promise<never>((_, reject) => (signal.aborted ? reject(new AuthCancelled()) : signal.addEventListener('abort', () => reject(new AuthCancelled()), { once: true })))]) : promise;

/** Pide tokens a Google hasta que conteste. El tiempo que Frame pase detrás no gasta intentos. */
async function requestTokens(fields: Record<string, string>, { signal, onRetry }: { signal?: AbortSignal; onRetry?: (attempt: number) => void } = {}): Promise<TokenResponse> {
  const body = new URLSearchParams({ client_id: CLIENT_ID!, ...(CLIENT_SECRET && { client_secret: CLIENT_SECRET }), ...fields });
  let until = Date.now() + RETRY_UNTIL_MS;
  let mayHaveArrived = false;
  let lastFailure = '';
  for (let attempt = 0; ; attempt++) {
    const delay = RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)];
    if (attempt > 0 && Date.now() + delay > until) break;
    if (delay) await orCancel(sleep(delay), signal);
    const behindSince = Date.now();
    await waitForForeground(signal);
    until += Date.now() - behindSince;
    await waitForOnline();
    if (signal?.aborted) throw new AuthCancelled();
    if (attempt > 0) onRetry?.(attempt);
    try {
      const resp = await orCancel(publicFetch('https://oauth2.googleapis.com/token', { method: 'POST', body, cache: 'no-store', credentials: 'omit' }), signal);
      const json = await resp.json().catch(() => null);
      if (resp.ok && json?.access_token) return json;
      if (resp.status < 500) {
        // «invalid_grant» tras un intento que pudo llegar: el código ya se canjeó y la respuesta se perdió.
        if (fields.code && json?.error === 'invalid_grant' && mayHaveArrived) throw new CodeAlreadyUsed();
        throw new TokenRejected(json?.error ?? `http_${resp.status}`, json?.error_description ?? '');
      }
      lastFailure = `HTTP ${resp.status}`; // fallo pasajero de Google: el código no se ha canjeado
    } catch (e: any) {
      if (e instanceof AuthCancelled || e instanceof CodeAlreadyUsed || e instanceof TokenRejected) throw e;
      mayHaveArrived = true; // no se sabe si llegó a salir
      lastFailure = String(e?.message ?? e);
    }
    console.warn('[Frame] Google no respondió:', lastFailure);
  }
  throw new Error(
    forUser(tr('No se pudo contactar con Google tras varios intentos. Revisa tu conexión a internet y vuelve a intentarlo. (Detalle técnico: {detail})', { detail: lastFailure || tr('sin respuesta') }))
  );
}

/** Lo que se le dice a la persona cuando Google rechaza el canje. */
function describeRejection({ code, message }: TokenRejected): string {
  switch (code) {
    case 'invalid_grant':
      return tr('El código de Google caducó antes de poder usarlo. Vuelve a intentarlo.');
    case 'invalid_client':
    case 'unauthorized_client':
      return tr('La configuración de Google de Frame no es válida ({code}). Avisa al responsable de Frame.', { code });
    case 'redirect_uri_mismatch':
      return tr('Google no aceptó la vuelta a Frame (redirect_uri_mismatch). Avisa al responsable de Frame.');
    default:
      return tr('Google rechazó el acceso: {message}', { message });
  }
}

// --- Flujo de autorización ---

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const random = (length: number) => base64Url(crypto.getRandomValues(new Uint8Array(length)));

/** Abre la pantalla de Google donde se pueda. Devuelve cómo cerrarla. */
async function openGoogle(url: string, cancel: () => void, onProgress?: GoogleAuthProgress): Promise<() => void> {
  const inBrowser = async () => {
    // En el navegador no hay X que lo cancele: lo dice y lo ofrece el recuadro de acceso.
    activeAuth!.reopen = () => void openOutside(url).catch(() => undefined);
    await openOutside(url);
    onProgress?.('browser');
  };
  if (IS_ANDROID) {
    await inBrowser();
    return () => undefined;
  }
  let inApp = true;
  const closeWindow = () => void invoke('close_auth_window').catch(() => undefined);
  const watching = await Promise.all([
    listen('auth-window-closed', () => inApp && cancel()),
    // Google no admite la ventana de una app para esa cuenta: se sigue en el navegador, con la misma escucha.
    listen('auth-window-refused', () => {
      if (!inApp) return;
      inApp = false;
      void inBrowser();
      closeWindow();
    }),
  ]).catch(() => []);
  try {
    await invoke('open_auth_window', { url });
  } catch {
    inApp = false;
    await inBrowser();
  }
  return () => {
    watching.forEach((stop) => stop());
    if (inApp) closeWindow();
    inApp = false;
  };
}

interface AuthorizeOptions {
  scopes: string[];
  /** Pantallas a forzar: «select_account», el selector de cuentas; «consent», la de permisos (sin ella no hay token de renovación). */
  prompt: string;
  /** Al volver a conectar una cuenta (ReconnectDialog), Google la trae ya elegida. */
  loginHint?: string;
  /** Pide también el token de renovación. Solo Wire. */
  offline?: boolean;
}

async function authorizeOnce({ scopes, prompt, loginHint, offline }: AuthorizeOptions, onProgress?: GoogleAuthProgress): Promise<GoogleTokens> {
  if (!isTauri()) throw new Error(tr('Las integraciones de Google requieren la app de Frame instalada.'));
  if (!CLIENT_ID) throw new Error(tr('Falta VITE_GOOGLE_CLIENT_ID en el archivo .env.'));
  if (IS_ANDROID) watchWindowFocus();

  const verifier = random(32);
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = random(16);

  // Hasta 3 intentos por si el puerto elegido está ocupado.
  let lastError = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = 49152 + Math.floor(Math.random() * 16000);
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      hl: getLang(), // la pantalla de Google, en el idioma de Frame
      prompt,
      ...(loginHint && { login_hint: loginHint }),
      ...(offline && { access_type: 'offline' }),
    });

    // La escucha, ANTES de abrir nada. Quince minutos: crear una cuenta de Google nueva lleva su tiempo.
    const waiter = invoke<Record<string, string>>('oauth_wait_callback', { port, state, timeoutSecs: 900 });
    const busy = await Promise.race([waiter.then(() => null, String), sleep(250).then(() => null)]);
    if (busy) {
      lastError = busy;
      continue;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () => controller.abort();
    activeAuth = { cancel, reopen: () => undefined };
    let closeGoogle = () => undefined as void;
    try {
      closeGoogle = await openGoogle(`https://accounts.google.com/o/oauth2/v2/auth?${params}`, cancel, onProgress);
      const reply = await orCancel(waiter, signal);
      closeGoogle();
      activeAuth.reopen = () => undefined;
      if (reply.error === 'access_denied') throw new AuthCancelled(); // una decisión, no un fallo
      if (reply.error) throw new Error(forUser(tr('Google rechazó la autorización: {error}', { error: reply.error })));
      if (reply.state !== state) throw new Error(tr('Estado OAuth inválido (posible intento de suplantación).'));
      if (!reply.code) throw new Error(tr('Google no devolvió un código de autorización.'));

      if (IS_ANDROID) onProgress?.('returning');
      await waitForForeground(signal);
      if (IS_ANDROID) onProgress?.('exchanging');
      const json = await requestTokens(
        { code: reply.code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri },
        { signal, onRetry: (n) => onProgress?.('retrying', { attempt: n }) }
      );
      return {
        accessToken: json.access_token,
        refreshToken: json.refresh_token,
        expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 - 60_000,
        scope: json.scope ?? scopes.join(' '),
        idToken: json.id_token,
      };
    } catch (e) {
      if (e instanceof AuthCancelled) {
        void invoke('oauth_cancel_wait', { port }).catch(() => undefined);
        throw new Error(tr('Inicio de sesión cancelado.'));
      }
      if (e instanceof TokenRejected) throw new Error(forUser(describeRejection(e)));
      throw e;
    } finally {
      closeGoogle();
      activeAuth = null;
    }
  }
  throw new Error(lastError || tr('No se pudo iniciar la escucha OAuth local.'));
}

const authorize: typeof authorizeOnce = (options, onProgress) =>
  authorizeOnce(options, onProgress).catch((e) => {
    // Google ya recuerda el consentimiento, así que la segunda vez basta con elegir la cuenta.
    if (e instanceof CodeAlreadyUsed) return authorizeOnce(options, onProgress);
    throw e;
  });

/** De quién es el permiso. Viene dentro del id_token que acaba de entregar Google por TLS; si no, se le pregunta. */
async function identityOf({ idToken, accessToken }: GoogleTokens): Promise<GoogleIdentity> {
  const from = (claims: any): GoogleIdentity => ({
    sub: claims.sub,
    email: claims.email,
    name: claims.name ?? claims.email,
    givenName: claims.given_name,
    familyName: claims.family_name,
    picture: claims.picture,
  });
  try {
    const part = idToken!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
    if ([claims.aud].flat().includes(CLIENT_ID) && claims.sub && claims.email) return from(claims);
  } catch {
    /* sin id_token legible */
  }
  let lastError = '';
  for (const delay of [0, 1000, 2500, 5000]) {
    if (delay) await sleep(delay);
    await waitForForeground();
    try {
      const resp = await publicFetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
      if (resp.ok) return from(await resp.json());
      lastError = `HTTP ${resp.status}`;
      if (resp.status < 500) break;
    } catch (e: any) {
      lastError = String(e?.message ?? e);
    }
  }
  throw new Error(tr('No se pudo obtener el perfil de Google.{p}', { p: ` (${lastError})` }));
}

/** Inicio de sesión con Google: el perfil y el id_token para abrir la sesión de Supabase. Nada se guarda en el equipo. */
export async function googleSignIn(onProgress?: GoogleAuthProgress, { loginHint }: { loginHint?: string } = {}): Promise<GoogleIdentity & { idToken?: string }> {
  const tokens = await authorize({ scopes: IDENTITY_SCOPES, prompt: 'select_account', loginHint }, onProgress);
  return { ...(await identityOf(tokens)), idToken: tokens.idToken };
}

// --- Google Drive para Wire ---
//
// Excepción a «nada se guarda», con permiso expreso al conectar Wire: el relevo trabaja en segundo
// plano y necesita el token de RENOVACIÓN. No va a localStorage: el núcleo lo guarda cifrado (con DPAPI
// en Windows, con el Keystore en Android) y se borra al desconectar.

/** Elige la cuenta de Google cuyo Drive hará de relevo. */
export async function authorizeDrive(onProgress?: GoogleAuthProgress): Promise<{ email: string; accessToken: string; refreshToken: string; expiresAt: number }> {
  const tokens = await authorize({ scopes: ['openid', 'email', DRIVE_SCOPE], prompt: 'select_account consent', offline: true }, onProgress);
  const { accessToken, refreshToken, expiresAt, scope } = tokens;
  // En su pantalla, Google deja desmarcar cada permiso: sin el de Drive no hay relevo.
  if (!scope.split(/\s+/).includes(DRIVE_SCOPE)) throw new Error(forUser(tr('Falta el permiso de Google Drive. Vuelve a conectar y deja marcada su casilla.')));
  if (!refreshToken) throw new Error(forUser(tr('Google no dio acceso sin conexión. Vuelve a intentarlo.')));
  return { email: (await identityOf(tokens)).email, accessToken, refreshToken, expiresAt };
}

/** Token de acceso nuevo a partir del de renovación. Si ese permiso ya no vale, el error lleva `invalid_grant`: el relevo lo reconoce y pide volver a conectar. */
export async function refreshGoogleAccess(refreshToken: string): Promise<{ accessToken: string; expiresAt: number }> {
  if (!CLIENT_ID) throw new Error(tr('Falta VITE_GOOGLE_CLIENT_ID en el archivo .env.'));
  const json = await requestTokens({ refresh_token: refreshToken, grant_type: 'refresh_token' });
  return { accessToken: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
}

/** Retira el permiso en Google (lo mejor posible: si falla, la llave igual se borra aquí). */
export async function revokeGoogleToken(token: string): Promise<void> {
  await publicFetch('https://oauth2.googleapis.com/revoke', { method: 'POST', mode: 'no-cors', body: new URLSearchParams({ token }) }).catch(() => undefined);
}
