// La cuota gratuita de Workers AI: 10 000 neuronas al día para todo Frame. Lo
// que se va a gastar se aparta antes de llamar al modelo y se corrige después
// con lo que de verdad gastó: así una clase entera leyendo su horario a la vez
// no ve la cuenta en cero ni agota el día.
//
// Son topes para cuidar la cuota, no permisos: si la base no responde, se sigue
// (con el modelo barato) y la cuenta de cada quien se lleva en memoria.
import { type Env, hoy, nada } from './util';

/** Aparta `n` neuronas y dice cuántas van hoy con ellas; `null`, si la base no responde. */
export const apartar = (env: Env, n: number): Promise<number | null> =>
  env.DB.prepare('INSERT INTO neuronas (day, n) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET n = n + excluded.n RETURNING n')
    .bind(hoy(), n)
    .first<number>('n')
    .catch(() => null);

/** Corrige lo apartado. Nadie pierde su respuesta porque esto falle. */
export const ajustar = (env: Env, n: number): Promise<void> =>
  n === 0 ? Promise.resolve() : env.DB.prepare('UPDATE neuronas SET n = MAX(0, n + ?) WHERE day = ?').bind(n, hoy()).run().then(nada, nada);

/** Las neuronas que dice la respuesta, o `porDefecto` si no lo dice. */
export function gastadas(out: unknown, porDefecto: number): number {
  const n = Number((out as { usage?: { neurons?: unknown } } | null)?.usage?.neurons);
  return Number.isFinite(n) && n > 0 ? n : porDefecto;
}

/** La cuota de Cloudflare se agotó: ningún modelo llega a trabajar hasta medianoche (UTC). */
export const sinCuota = (e: unknown) => /neuron|allocation|3036|4006/i.test(String(e));

const enMemoria = new Map<string, number>();

/** Cuántas lecturas o traducciones lleva hoy la cuenta, con esta. */
export async function contar(env: Env, tabla: 'lecturas' | 'traducciones', owner: string): Promise<number> {
  const dia = hoy();
  try {
    const n = await env.DB.prepare(`INSERT INTO ${tabla} (owner, day, n) VALUES (?, ?, 1) ON CONFLICT (owner, day) DO UPDATE SET n = n + 1 RETURNING n`).bind(owner, dia).first<number>('n');
    return n ?? 1;
  } catch {
    const k = `${tabla}:${dia}:${owner}`;
    if (enMemoria.size > 1000) enMemoria.clear();
    enMemoria.set(k, (enMemoria.get(k) ?? 0) + 1);
    return enMemoria.get(k)!;
  }
}

/** Devuelve la que se contó: el modelo no llegó a trabajar. */
export const descontar = (env: Env, tabla: 'lecturas' | 'traducciones', owner: string): Promise<void> =>
  env.DB.prepare(`UPDATE ${tabla} SET n = n - 1 WHERE owner = ? AND day = ? AND n > 0`).bind(owner, hoy()).run().then(nada, nada);
