import type { LocalCalendarEvent } from '@/types';
import { richNoteToLine } from '@/lib/rich-note';
import { tr } from '@/lib/i18n';
import { eventWhenLabel, toKey } from './calendar-model';

// Qué dice y cuándo toca el aviso de un evento: el mismo si lo da Frame (useEventReminders.ts) o si se le encarga al
// sistema (event-alarms.ts, Android).

const clock = (date: Date) =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

function whenText(at: Date, now: Date): string {
  const minutes = Math.round((at.getTime() - now.getTime()) / 60_000);
  if (minutes <= 1) return tr('Ahora · {clock}', { clock: clock(at) });
  if (minutes < 60) return tr('En {minutes} min · a las {clock}', { minutes, clock: clock(at) });
  if (toKey(at) === toKey(now)) return tr('Hoy a las {clock}', { clock: clock(at) });
  return tr('Mañana a las {clock}', { clock: clock(at) });
}

/** Título y texto del aviso de `event` para su hora `at`, visto en `now`.
 *  Sin emoji desde la 1.6.7 (como en la laptop); la nota, en una línea. */
export function reminderContent(event: LocalCalendarEvent, at: Date, now: Date): { title: string; body: string } {
  const note = event.description ? richNoteToLine(event.description) : '';
  return { title: event.title, body: `${whenText(at, now)}${note ? ` — ${note}` : ''}` };
}

/** Hora del evento en `day` y momento del aviso, o null si no avisa. */
export function reminderTimes(event: LocalCalendarEvent, day: string): { at: Date; fireAt: number } | null {
  if (!event.time || typeof event.remindBefore !== 'number' || event.remindBefore < 0) return null;
  const [h, m] = event.time.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  const [y, mo, d] = day.split('-').map(Number);
  const at = new Date(y, mo - 1, d, h, m);
  return { at, fireAt: at.getTime() - event.remindBefore * 60_000 };
}

/** Clave de un aviso: un evento avisa una vez por día de su rango. */
export const reminderMark = (event: LocalCalendarEvent, day: string) => `${event.id}#${day}`;

/** Título y texto de un aviso del recordatorio nuevo (1.6.8) en `day`. */
export function slotContent(event: LocalCalendarEvent, day: string): { title: string; body: string } {
  const note = event.description ? richNoteToLine(event.description) : '';
  return { title: event.title, body: `${eventWhenLabel(event, day)}${note ? ` — ${note}` : ''}` };
}
