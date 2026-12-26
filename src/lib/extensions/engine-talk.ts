import { timed } from '@/lib/extensions/engine-timeout';

// Cómo le habla Frame al programa de las descargas: en Windows, una petición normal dentro del propio equipo. En Android
// cualquier app puede ocupar ese puerto, y va firmada y cifrada (su versión de este archivo).

export interface EngineReply {
  ok: boolean;
  status: number;
  bytes: ArrayBuffer;
}

/** `_size`: lo que el programa dijo que pesa. Lo usa Android, que pone tope a lo que recibe. */
export const talk = (page: string, path: string, body: unknown, timeoutMs: number, _size?: number | null): Promise<EngineReply> =>
  timed(timeoutMs, async (signal) => {
    const reply = await fetch(new URL(path, page), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal });
    return { ok: reply.ok, status: reply.status, bytes: await reply.arrayBuffer() };
  });
