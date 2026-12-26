import { isTauri } from '@tauri-apps/api/core';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { tr } from '@/lib/i18n';

// ============================================================
// De dónde sale la versión nueva de Frame y quién la instala (Windows).
//
// El complemento de Tauri lee `latest.json` del release, baja el instalador,
// comprueba su firma y lo lanza en silencio: Frame se cierra y vuelve sola.
// Android tiene el suyo en su capa, con la misma forma. Todo lo demás (cuándo
// se mira, cuánto falta, qué ve la persona) es igual en las dos: updater.ts.
// ============================================================

/** Los pasos que ve el usuario, en orden. */
export type UpdateStep = 'download' | 'verify' | 'install' | 'restart';
export const UPDATE_STEPS: UpdateStep[] = ['download', 'verify', 'install', 'restart'];

/**
 * ¿Esta copia de Frame se actualiza por aquí? No en un navegador, ni la de
 * Microsoft Store (scripts/empaquetar-msix.ps1): esa la actualiza la Store.
 */
export const UPDATES_HERE = isTauri() && import.meta.env.VITE_STORE_BUILD !== '1';

/** Con lo que se estima cuando aún no hay medidas: ~7 MB y unos 10 s entre instalar y reiniciar. */
export const TYPICAL = { size: 7.3 * 1024 * 1024, verifyMs: 400, installMs: 7000, bootMs: 3000 };

export interface Release {
  version: string;
  /** Peso exacto (bytes), si se publica. */
  size: number | null;
  /** Versión mínima que se puede seguir usando, si se publica. */
  minimum: string | null;
}

export interface DownloadEvents {
  onStart: (total: number | null) => void;
  onBytes: (done: number, total: number | null) => void;
  /** Bajó entera; queda comprobar que es la publicada. */
  onVerify: () => void;
}

/** El complemento da un asa por consulta; se suelta al dejar de hacer falta. */
let handle: Update | null = null;

export function dropRelease(): void {
  const old = handle;
  handle = null;
  void old?.close().catch(() => undefined);
}

/** La versión nueva, o `null` si esta es la última. */
export async function findRelease(): Promise<Release | null> {
  // Con límite de tiempo: si el servidor no responde, el sondeo se quedaba
  // colgado y ni los siguientes ni el botón de actualizar volvían a funcionar.
  const update = await check({ timeout: 20_000 });
  dropRelease();
  handle = update;
  if (!update) return null;
  // `frame` es nuestro (scripts/publicar.mjs): el complemento no mira ahí.
  const frame = update.rawJson?.frame as { size?: unknown; minimum?: unknown } | undefined;
  return {
    version: update.version,
    size: typeof frame?.size === 'number' && frame.size > 0 ? frame.size : null,
    minimum: typeof frame?.minimum === 'string' ? frame.minimum : null,
  };
}

/** Baja la versión encontrada y comprueba su firma. */
export async function downloadRelease(_release: Release, events: DownloadEvents): Promise<void> {
  if (!handle) throw new Error('No hay versión que bajar');
  let done = 0;
  let total: number | null = null;
  await handle.download((event) => {
    if (event.event === 'Started') {
      total = event.data.contentLength ?? null;
      events.onStart(total);
    } else if (event.event === 'Progress') {
      done += event.data.chunkLength;
      events.onBytes(done, total);
    } else {
      events.onVerify();
    }
  });
}

/** Entrega lo bajado al instalador. Si vuelve, es que Frame no se cerró. */
export async function installRelease(): Promise<'handed' | 'permission'> {
  await handle?.install();
  await relaunch(); // el instalador ya cierra la app; esto, por si siguiera viva
  return 'handed';
}

/** Solo Android pide permiso para instalar. */
export const installAllowed = async (): Promise<boolean> => true;

/** Lo bajado no es lo publicado: no es un problema de red, y conviene decirlo. */
export const isTampered = (error: unknown): boolean => /signature|firma|minisign/i.test(String(error));
export const tamperedText = (): string => tr('La firma de la descarga no es la de Frame: no se instaló nada.');
