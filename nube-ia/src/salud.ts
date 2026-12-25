// GET /salud: si esta nube está bien, para la revisión de cada noche y para
// quien quiera mirarla. No dice nada de nadie: solo si lo que corre solo sigue
// corriendo y cuánto lleva gastado del cupo del día.
import { type Env, esCupo, json, medianoche } from './util';

/** Una Biblioteca que lleva más que esto sin leerse entera es que algo falla, aunque nadie lo haya anotado. */
const LEIDA_MS = 12 * 3_600_000;

let ultima: { hasta: number; cuerpo: Record<string, unknown> } | null = null;

export async function salud(env: Env): Promise<Response> {
  const now = Date.now();
  if (!ultima || ultima.hasta < now) ultima = { hasta: now + 60_000, cuerpo: await mirar(env, now) };
  return json(ultima.cuerpo, ultima.cuerpo.bien ? 200 : 503);
}

async function mirar(env: Env, now: number): Promise<Record<string, unknown>> {
  try {
    const { results } = await env.DB.prepare("SELECT k, v FROM lore_estado WHERE k IN ('actualizado', 'releida', 'gasto') OR k GLOB 'fallo:*'").all<{ k: string; v: string }>();
    const e = Object.fromEntries(results.map((r) => [r.k, r.v]));
    const fallos = Object.entries(e)
      .filter(([k]) => k.startsWith('fallo:'))
      .map(([k, v]) => ({ que: k.slice(6), ...(JSON.parse(v) as { desde: string; error: string }) }));
    const leida = Number(e.releida ?? 0);
    if (now - leida > LEIDA_MS) fallos.push({ que: 'biblioteca', desde: new Date(leida).toISOString(), error: 'la carpeta lleva horas sin leerse' });
    return { bien: fallos.length === 0, fallos, biblioteca: { indice: e.actualizado ?? null, leida: new Date(leida).toISOString() }, gasto: JSON.parse(e.gasto ?? 'null') };
  } catch (e) {
    const cupo = esCupo(e);
    return { bien: false, fallos: [{ que: 'base', error: cupo ? 'cupo del día agotado' : 'no responde' }], ...(cupo ? { vuelve: medianoche(now) } : {}) };
  }
}
