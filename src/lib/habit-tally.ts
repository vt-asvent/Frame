import { subDays } from 'date-fns';
import { localDayKey } from '@/lib/dates';
import { phaseStarted } from '@/lib/habit-phases';
import { isScheduled } from '@/lib/habit-schedule';
import type { Habit } from '@/types';

// ============================================================
// Cómo le fue a un hábito un día. Lo preguntan la tabla, los anillos, el mapa,
// Estudio y las métricas, y cada uno tenía su cuenta: con la semana perfecta, la
// misma pantalla decía 100 %, 57 % y 20 %.
// ============================================================

/**
 * `done`: tocaba y se marcó · `missed`: tocaba y no · `pending`: aún no se sabe (un día que no ha llegado, u hoy antes de que
 * empiece su fase) · `off`: no cuenta (otro día de la semana, antes de su alta, archivado).
 */
export type HabitDay = 'done' | 'missed' | 'pending' | 'off';

/** Un hábito listo para preguntarle por muchos días. */
export interface HabitView {
  habit: Habit;
  marks: ReadonlySet<string>;
  since: string;
}

export const habitView = (habit: Habit): HabitView => ({ habit, marks: new Set(habit.completedOn), since: localDayKey(habit.createdAt ?? '') });
export const habitViews = (habits: Habit[]): HabitView[] => habits.map(habitView);

export function habitDay({ habit, marks, since }: HabitView, date: Date, now = new Date(), key = localDayKey(date), today = localDayKey(now)): HabitDay {
  if (!isScheduled(habit, date, key, today)) return 'off';
  // Una marca cuenta aunque sea de antes del alta: se puede corregir el pasado cercano.
  if (marks.has(key)) return 'done';
  if (since && key < since) return 'off';
  return key > today || (key === today && !phaseStarted(habit.phase, now)) ? 'pending' : 'missed';
}

export interface DayTally {
  due: number;
  done: number;
  /** Tocan hoy, pero más tarde. */
  pending: number;
}

/** Lo que ya tocaba un día entre todos, y lo que se cumplió. */
export function tallyDay(views: HabitView[], date: Date, now = new Date()): DayTally {
  const tally = { due: 0, done: 0, pending: 0 };
  const [key, today] = [localDayKey(date), localDayKey(now)];
  for (const view of views) {
    const day = habitDay(view, date, now, key, today);
    if (day === 'pending') tally.pending += 1;
    if (day !== 'done' && day !== 'missed') continue;
    tally.due += 1;
    if (day === 'done') tally.done += 1;
  }
  return tally;
}

/** Días seguidos cumpliéndolo hasta esa fecha. Los que no tocaban no la cortan; hoy, solo si ya se le pasó. */
export function habitStreak(view: HabitView, until: Date, now = new Date()): number {
  let first = view.since;
  for (const day of view.marks) if (!first || day < first) first = day;
  let streak = 0;
  for (let date = until; first && localDayKey(date) >= first; date = subDays(date, 1)) {
    const day = habitDay(view, date, now);
    if (day === 'missed' && localDayKey(date) !== localDayKey(now)) break;
    if (day === 'done') streak += 1;
  }
  return streak;
}
