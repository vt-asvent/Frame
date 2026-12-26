import { invoke } from '@tauri-apps/api/core';
import { getLang } from '@/lib/i18n';

/**
 * Una página pública que su sitio no deja pedir desde otra (CORS): la trae el núcleo, y solo de los
 * sitios de su lista (comun/src/red/ordenes.rs). Lo demás se pide con `fetch`.
 */
export async function webPage(url: string, body?: unknown): Promise<{ url: string; status: number; body: string }> {
  const [landed, status, text] = await invoke<[string, number, string]>('web_page', { url, lang: getLang(), body: body === undefined ? null : JSON.stringify(body) });
  return { url: landed, status, body: text };
}

/** Los datos con los que YouTube dibuja una página suya, o `null` si no los trae. */
export function youtubeData(page: string): any {
  try {
    return JSON.parse(page.match(/ytInitialData\s*=\s*(\{[\s\S]+?\});\s*<\/script>/)?.[1] ?? 'null');
  } catch {
    return null;
  }
}
