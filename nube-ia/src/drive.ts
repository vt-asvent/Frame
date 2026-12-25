// El Drive de Asvent: la cuenta de servicio lectora (LORE_SA_JSON), con permiso
// de solo lectura sobre «AK Lore». Ve todo lo que hay en esa carpeta, lo suba
// quien lo suba, y nada más.
import { type Env, b64url, pedir } from './util';

interface CuentaDeServicio {
  client_email: string;
  private_key: string;
}

let lector: { token: string; until: number } | null = null;

/** El JWT firmado (RS256) que Google cambia por un token de la cuenta de servicio, de solo lectura. */
export async function firmarJwt(cuenta: CuentaDeServicio, ahora = Date.now()): Promise<string> {
  const enc = new TextEncoder();
  const s = Math.floor(ahora / 1000);
  const parte = (o: object) => b64url(enc.encode(JSON.stringify(o)));
  const cuerpo = `${parte({ alg: 'RS256', typ: 'JWT' })}.${parte({
    iss: cuenta.client_email,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: s,
    exp: s + 3600,
  })}`;
  const der = Uint8Array.from(atob(cuenta.private_key.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  const llave = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  return `${cuerpo}.${b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', llave, enc.encode(cuerpo)))}`;
}

async function tokenLector(env: Env): Promise<string | null> {
  if (lector && lector.until > Date.now()) return lector.token;
  if (!env.LORE_SA_JSON) return null;
  let assertion: string;
  try {
    assertion = await firmarJwt(JSON.parse(env.LORE_SA_JSON) as CuentaDeServicio);
  } catch {
    console.error('drive: la clave de la cuenta de servicio no es válida');
    return null;
  }
  const r = await pedir('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const out = r?.ok ? ((await r.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null) : null;
  if (!out?.access_token) {
    console.error('drive: token de la cuenta de servicio', r?.status ?? 'red');
    return null;
  }
  lector = { token: out.access_token, until: Date.now() + Math.max(60, (out.expires_in ?? 3600) - 300) * 1000 };
  return lector.token;
}

/** Una petición con el permiso de la cuenta lectora: una ruta de la API de Drive o una dirección entera de Google. `null`: no se pudo. */
export async function drive(env: Env, ruta: string, cabeceras: Record<string, string> = {}): Promise<Response | null> {
  const token = await tokenLector(env);
  if (!token) return null;
  const url = ruta.startsWith('https://') ? ruta : `https://www.googleapis.com/drive/v3/${ruta}`;
  const r = await pedir(url, { headers: { ...cabeceras, authorization: `Bearer ${token}` } }, 25_000);
  if (r?.status === 401) lector = null;
  return r;
}

/** Un archivo de Drive, como lo recibe la app: se pasa tal cual, sin guardarlo aquí. */
export async function pasarArchivo(env: Env, id: string, nombre: string, mime: string, rango?: string): Promise<{ r: Response; servido: boolean }> {
  const r = await drive(env, `files/${encodeURIComponent(id)}?alt=media`, rango ? { range: rango } : {});
  if (!r || !(r.status === 200 || r.status === 206) || !r.body) {
    console.error('drive archivo', r?.status ?? 'red');
    const falta = r?.status === 404;
    return { servido: false, r: new Response(JSON.stringify({ error: falta ? 'not_found' : 'drive' }), { status: falta ? 404 : 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }) };
  }
  const headers: Record<string, string> = {
    'content-type': mime,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(nombre.replace(/[\u0000-\u001f"\\/:*?<>|]+/g, ' ').trim())}`,
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-store',
  };
  for (const h of ['content-length', 'content-range']) {
    const valor = r.headers.get(h);
    if (valor) headers[h] = valor;
  }
  return { servido: true, r: new Response(r.body, { status: r.status, headers }) };
}
