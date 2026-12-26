// Lo que esta nube guarda de una cuenta, y cómo se va con ella.
//
// Al eliminar la cuenta, la app lo pide antes de irse (POST /app/cuenta/borrar).
// Pero puede no hacerlo —una versión vieja, el celular sin red, un equipo sin
// la extensión—, así que cada noche esta nube le pregunta a Supabase qué cuentas
// de las que tiene ya se fueron, y las limpia. Eliminar la cuenta basta.
import { RETIRADA_MS } from './lore-acceso';
import { type Env, hoy, nada, pedir, relayOf } from './util';

/** Las tablas que llevan el id de la cuenta en `owner`. */
const CON_DUENO = ['pairings', 'lecturas', 'traducciones', 'lore_codigos', 'lore_accesos', 'lore_descargas', 'lore_abiertos', 'cuentas'];
const POR_VUELTA = 500;

/** Todo lo de una cuenta, sin dejar nada. */
export async function olvidar(env: Env, owner: string): Promise<void> {
  await relayOf(env, owner).forget();
  await env.DB.batch([...CON_DUENO.map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE owner = ?`).bind(owner)), env.DB.prepare('DELETE FROM lore_envios WHERE clave = ?').bind(`o:${owner}`)]);
}

/** Cada noche: las cuentas que ya no existen. Devuelve cuántas se limpiaron. */
export async function reconciliar(env: Env): Promise<number> {
  const { results } = await env.DB.prepare('SELECT owner FROM lore_accesos UNION SELECT owner FROM cuentas ORDER BY owner').all<{ owner: string }>();
  const duenos = results.map((r) => r.owner).filter((o) => /^[0-9a-f-]{36}$/.test(o));
  let limpias = 0;
  // La pregunta va aunque no haya a quién buscar: de paso, Supabase ve actividad y no pausa el proyecto.
  for (let i = 0; i === 0 || i < duenos.length; i += POR_VUELTA) {
    const r = await pedir(`${env.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/accounts_gone`, {
      method: 'POST',
      headers: { apikey: env.SUPABASE_ANON_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ p_ids: duenos.slice(i, i + POR_VUELTA) }),
    });
    const idas = r?.ok ? ((await r.json().catch(() => null)) as unknown) : null;
    if (!Array.isArray(idas)) throw new Error(`cuentas: ${r?.status ?? 'red'}`);
    for (const owner of idas.filter((o): o is string => duenos.includes(o as string)).slice(0, 20)) {
      await olvidar(env, owner);
      limpias++;
    }
  }
  return limpias;
}

/** Cada día: lo caducado y las cuentas de días pasados. */
export async function limpiar(env: Env, now = Date.now()): Promise<void> {
  const { DB } = env;
  const dia = hoy(now);
  await DB.batch([
    ...['pairings', 'lore_codigos', 'lore_accesos'].map((t) => DB.prepare(`DELETE FROM ${t} WHERE expires < ?`).bind(now)),
    ...['lecturas', 'traducciones', 'neuronas', 'lore_descargas', 'lore_abiertos'].map((t) => DB.prepare(`DELETE FROM ${t} WHERE day < ?`).bind(dia)),
    DB.prepare('DELETE FROM lore_accesos WHERE retirada < ?').bind(now - RETIRADA_MS),
    DB.prepare('DELETE FROM lore_envios WHERE tramo < ?').bind(dia),
    DB.prepare("DELETE FROM lore_estado WHERE k GLOB 'lote:*' AND k < ?").bind(`lote:${dia}`),
  ]);
}

/** Anota que algo de lo que corre solo falla, desde cuándo y qué, para que alguien se entere (salud.ts); y que volvió. */
export async function anotarFallo(env: Env, que: string, error: string | null): Promise<void> {
  const k = `fallo:${que}`;
  if (error) console.error(que, error.slice(0, 200));
  await (error
    ? env.DB.prepare("INSERT INTO lore_estado (k, v) VALUES (?1, json_object('desde', ?2, 'error', ?3)) ON CONFLICT (k) DO UPDATE SET v = json_set(v, '$.error', ?3) WHERE json_extract(v, '$.error') IS NOT ?3").bind(k, new Date().toISOString(), error.slice(0, 160))
    : env.DB.prepare('DELETE FROM lore_estado WHERE k = ?').bind(k)
  )
    .run()
    .then(nada, nada);
}
