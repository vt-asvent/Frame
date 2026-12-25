import { differenceInCalendarDays } from 'date-fns';
import { addDays, eventEnd, eventReminderSlots, fromKey, toKey } from '@/components/calendar/calendar-model';
import { reminderContent, reminderMark, reminderTimes, slotContent } from '@/components/calendar/reminder-content';
import { stored } from '@/data/stored';
import { tr } from '@/lib/i18n';
import { safeRead, safeWrite } from '@/lib/safe-storage';

// ============================================================
// Los recordatorios de una persona: de sus tareas y de sus eventos.
//
// Aquí se decide CUÁLES hay y qué dicen; quién los da es otra cosa
// (lib/reminder-voice.ts): en Windows, Frame mientras está abierta; en Android,
// el sistema, aunque Frame esté cerrada. Cada uno lleva su marca y se da una
// sola vez, lo dé quien lo dé.
//
// Uno que se repite parte el día en tramos, y cada tramo es un aviso que vale
// hasta que empieza el siguiente: abrir Frame tarde da el pendiente, no una
// ráfaga.
// ============================================================

export interface Reminder {
  mark: string;
  /** Cuándo toca y hasta cuándo sirve darlo tarde (ms). */
  at: number;
  until: number;
  /** Lo que dice si se da en ese momento: «en 10 min» deja de ser verdad a los once. */
  text: (when: number) => { title: string; body: string };
  route: string;
}

/** El aviso «10 min antes» de un evento sirve hasta un cuarto de hora después de que empiece. */
const GRACE_MS = 15 * 60_000;
const KEEP_GIVEN_MS = 7 * 86_400_000;

interface Day {
  key: string;
  date: Date;
  end: number;
}
const dayOf = (key: string): Day => ({ key, date: fromKey(key), end: fromKey(addDays(key, 1)).getTime() - 1 });
const timeOn = (day: Day, time: string | undefined): number | null => {
  const [h, m] = (time ?? '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? new Date(day.date).setHours(h, m, 0, 0) : null;
};

/**
 * Los que aún sirven, por hora. `days`: hasta cuándo se mira el primero de cada día; `repeats`: hasta cuándo, sus
 * repeticiones (una tarea que avisa cada cuarto de hora son noventa y seis al día).
 */
export function remindersOf(uid: string, now = Date.now(), days = 60, repeats = 2): Reminder[] {
  const out: Reminder[] = [];
  const today = toKey(new Date(now));
  const span = Array.from({ length: days + 1 }, (_, i) => dayOf(addDays(today, i)));

  for (const task of stored(uid, 'tasks')) {
    if (task.reminderEnabled !== true || !task.reminderTime || (task.progress ?? 0) >= 100) continue;
    const every = Math.max(0, task.reminderRepeatMinutes ?? 0) * 60_000;
    for (let i = 0; i < days; i++) {
      const day = span[i];
      if (task.reminderDays?.length && !task.reminderDays.includes(day.date.getDay())) continue;
      const start = timeOn(day, task.reminderTime);
      if (start === null) break;
      const left = task.dueDate ? differenceInCalendarDays(new Date(task.dueDate), day.date) : null;
      const when = () => (left === null ? '' : left < 0 ? tr(' · vencida') : left === 0 ? tr(' · vence hoy') : left === 1 ? tr(' · vence mañana') : tr(' · en {diff} días', { diff: left }));
      const text = () => ({ title: tr('Recordatorio de tarea'), body: `${task.name}${task.courseName ? ` — ${task.courseName}` : ''}${when()}` });
      for (let slot = 0, at = start; at <= day.end && (slot === 0 || i < repeats); slot++, at += every) {
        out.push({ mark: `t#${task.id}#${day.key}#${slot}`, at, until: every > 0 ? Math.min(at + every - 1, day.end) : day.end, text, route: '/tareas' });
        if (every === 0) break;
      }
    }
  }

  for (const event of stored(uid, 'localEvents')) {
    const last = eventEnd(event);
    for (let i = 0; i < days; i++) {
      const day = span[i];
      if (day.key > last) break;
      // El recordatorio de ahora, el mismo de las tareas (1.6.8).
      const slots = eventReminderSlots(event, day.key);
      slots.forEach((slot, n) => {
        if (n > 0 && i >= repeats) return;
        out.push({
          mark: slot.mark,
          at: slot.at,
          until: slots[n + 1] ? slots[n + 1].at - 1 : ((day.key === last ? timeOn(day, event.time) : null) ?? day.end),
          text: () => slotContent(event, day.key),
          route: '/calendario',
        });
      });
    }
    // El de antes («10 min antes»), en los eventos que aún lo traen. Con su hora en la marca: si el evento se mueve, avisa otra vez.
    if (event.reminderEnabled) continue;
    for (let i = 0; i <= days; i++) {
      const day = span[i].key;
      if (day > last) break;
      const times = day < event.date ? null : reminderTimes(event, day);
      if (!times) continue;
      out.push({
        mark: `${reminderMark(event, day)}@${times.fireAt}`,
        at: times.fireAt,
        until: times.at.getTime() + GRACE_MS,
        text: (when) => reminderContent(event, times.at, new Date(when)),
        route: '/calendario',
      });
    }
  }
  return out.filter((r) => r.until >= now).sort((a, b) => a.at - b.at);
}

// --- Los que ya se dieron ---

const givenKey = (uid: string) => `remindersGiven_${uid}`;

/** Con lo que anotaban las versiones anteriores, para no repetir hoy lo que ya avisaron. */
function oldMarks(uid: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, slot] of Object.entries(safeRead<Record<string, string>>(`taskReminderLastSent_tasks_${uid}`, {}))) {
    const [, y, m, d, n] = /^(\d+)-(\d+)-(\d+)#(\d+)$/.exec(String(slot)) ?? [];
    if (y) out[`t#${id}#${toKey(new Date(+y, +m - 1, +d))}#${n}`] = Date.now();
  }
  for (const [mark, at] of Object.entries(safeRead<Record<string, number>>(`localEventReminderSent_localEvents_${uid}`, {}))) out[mark] = Number(at) || Date.now();
  return out;
}

export const givenReminders = (uid: string): Record<string, number> => {
  const given = safeRead<Record<string, number> | null>(givenKey(uid), null);
  return given ?? oldMarks(uid);
};
/** ¿Se dio ya? */
export const wasGiven = (given: Record<string, number>, r: Reminder): boolean => r.mark in given || given[r.mark.split('@')[0]] >= r.at;

export function noteGiven(uid: string, marks: Record<string, number>): void {
  const all = { ...givenReminders(uid), ...marks };
  const old = Date.now() - KEEP_GIVEN_MS;
  safeWrite(givenKey(uid), Object.fromEntries(Object.entries(all).filter(([, at]) => at > old)));
}
