/**
 * El programa está, pero no contestó en su plazo (una búsqueda lenta, YouTube
 * que no responde). No es lo mismo que no estar: eso es un `TypeError` de `fetch`.
 */
export class EngineTimeout extends Error {
  constructor() {
    super('timeout');
    this.name = 'EngineTimeout';
  }
}

/** Con plazo hasta la respuesta ENTERA: si el programa se cuelga mientras contesta, también corta. */
export async function timed<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ms);
  try {
    return await work(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw new EngineTimeout();
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}
