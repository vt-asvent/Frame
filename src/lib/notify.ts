// Los avisos de Frame: los del sistema, con su sonido propio. Funcionan aunque la
// ventana esté oculta en la bandeja, porque el motor web sigue vivo.
import { invoke } from '@tauri-apps/api/core';
import { getNotificationPrefs, logNotification, type LogKind } from '@/lib/notification-log';
import { inBothLangs } from '@/lib/i18n';
import { IS_ANDROID } from '@/lib/platform';

let audioEl: HTMLAudioElement | null = null;

function playChime() {
  try {
    if (!audioEl) {
      audioEl = new Audio('/sounds/notification.ogg');
      audioEl.volume = 0.65;
    }
    audioEl.currentTime = 0;
    audioEl.play()?.catch(() => undefined);
  } catch {
    /* sin audio disponible */
  }
}

/** El timbre de Frame, para lo que ya avisa el sistema: con Frame delante suena aunque el teléfono esté en silencio. */
export function chimeIfSeen(): void {
  const prefs = getNotificationPrefs();
  if (document.visibilityState === 'visible' && prefs.enabled && prefs.sound) playChime();
}

/** ¿Puede Frame dar avisos? Windows no pide permiso; Android sí, y con `ask` se lo pregunta a la persona si aún no puede. */
export const mayNotify = async (ask: boolean): Promise<boolean> => !IS_ANDROID || invoke<boolean>('may_notify', { ask });

interface NotifyOptions {
  /** El texto se construye aquí dentro para guardarlo en los dos idiomas. */
  text: () => { title: string; body: string };
  /** reproduce el chime de Frame (por defecto true) */
  sound?: boolean;
  /** Cómo se anota en la campana (por defecto, «aviso»). */
  kind?: LogKind;
  /** Interfaz a la que lleva desde la campana. */
  route?: string;
}

export async function notify({ text, sound = true, kind = 'aviso', route }: NotifyOptions): Promise<void> {
  const { title, body } = text();
  // Todo queda en el registro de la campana, aunque las notificaciones estén
  // desactivadas: así se puede repasar lo que pasó.
  const both = inBothLangs(text);
  const texts = Object.fromEntries(Object.entries(both).map(([lang, t]) => [lang, { title: t!.title, detail: t!.body }]));
  logNotification({ kind, title, detail: body, route, texts });
  const prefs = getNotificationPrefs();
  if (!prefs.enabled) return;
  if (!prefs.sound) sound = false;
  // El sonido, PRIMERO y por su cuenta: si el permiso falla, el fin de la sesión de enfoque no se queda mudo.
  if (sound) playChime();
  try {
    if (await mayNotify(true)) await invoke('show_notice', { title, body });
  } catch (e) {
    console.warn('No se pudo mostrar la notificación', e);
  }
}
