import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { tr } from '@/lib/i18n';

// ============================================================
// De dónde sale la versión nueva de Frame y quién la instala (Windows).
//
// La parte nativa (actualizar.rs) lee `latest.json` del release, baja el instalador,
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

/** La versión nueva, o `null` si esta es la última. */
export async function findRelease(): Promise<Release | null> {
  // `frame`: lo que añade scripts/publicar.mjs al índice.
  const index = await invoke<{ version: string; frame?: { size?: unknown; minimum?: unknown } } | null>('update_find');
  if (!index) return null;
  const { size, minimum } = index.frame ?? {};
  return {
    version: index.version.replace(/^v/, ''),
    size: typeof size === 'number' && size > 0 ? size : null,
    minimum: typeof minimum === 'string' ? minimum : null,
  };
}

/** Baja la versión encontrada y comprueba su firma. */
export async function downloadRelease(_release: Release, events: DownloadEvents): Promise<void> {
  const progress = new Channel<[done: number, total: number | null]>();
  let started = false;
  progress.onmessage = ([done, total]) => {
    if (!started) events.onStart(total);
    started = true;
    events.onBytes(done, total);
    if (done === total) events.onVerify();
  };
  await invoke('update_download', { avance: progress });
}

/** Entrega lo bajado al instalador, que cierra Frame. Si vuelve, es que no se pudo. */
export async function installRelease(): Promise<'handed' | 'permission'> {
  await invoke('update_install');
  return 'handed';
}

/** Solo Android pide permiso para instalar. */
export const installAllowed = async (): Promise<boolean> => true;

/** Lo bajado no es lo publicado: no es un problema de red, y conviene decirlo. */
export const isTampered = (error: unknown): boolean => /signature|firma|minisign/i.test(String(error));
export const tamperedText = (): string => tr('La firma de la descarga no es la de Frame: no se instaló nada.');
