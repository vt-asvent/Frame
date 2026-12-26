import type { Habit, HabitSpan } from '@/types';
import { localDayKey } from '@/lib/dates';
import { listText, tr } from '@/lib/i18n';
import { dayInitial, dayName, dayWeekly, fromSunday } from '@/lib/day-names';

// ============================================================
// Qué días toca cada hábito.
//
// Un hábito es «cada día» o «cada cierto tiempo»: en el segundo caso guarda
// los días de la semana en que se repite (`days`, con 0 = domingo … 6 =
// sábado, como `Date.getDay()`). Un día que no le toca NO es un día fallado:
// no aparece como casilla en la tabla, no entra en los porcentajes ni corta
// las rachas. Todas las cuentas de cumplimiento de Frame pasan por aquí.
//
// Cambiar la frecuencia, o archivarlo un mes, no reescribe el pasado: el hábito
// recuerda qué regía desde cada día (`spans`), y cada día se juzga con lo suyo.
// ============================================================

/** Días de la semana en el orden en que se muestran: de lunes a domingo. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

/** `getDay()` → su inicial. */
export const weekdayInitial = (day: number): string => dayInitial(fromSunday(day));

/** ¿Tiene días concretos? Sin lista (o con los siete) es un hábito diario. */
export const hasSchedule = (habit: Pick<Habit, 'days'>): boolean =>
  Array.isArray(habit.days) && habit.days.length > 0 && habit.days.length < 7;

type Rule = Pick<Habit, 'days' | 'isArchived' | 'spans' | 'completedOn'>;

/** Lo que rige ahora. */
const ruleNow = (habit: Pick<Habit, 'days' | 'isArchived'>): Omit<HabitSpan, 'from'> => (habit.isArchived ? { off: true } : habit.days?.length ? { days: habit.days } : {});

/**
 * Lo que rigió, y desde cuándo. Si lo último no es lo que rige ahora, lo cambió una versión anterior a la 2.0.5, o dos equipos a la vez,
 * y no consta el día: archivado, desde su última marca; recuperado, desde la primera que volvió a llevar.
 */
function spansOf(habit: Rule): HabitSpan[] {
  const now = ruleNow(habit);
  const spans: HabitSpan[] = habit.spans?.length ? [...habit.spans].sort((a, b) => (a.from < b.from ? -1 : 1)) : [{ from: '', ...ruleNow({ days: habit.days }) }];
  const last = spans[spans.length - 1];
  if (!last.off === !now.off && String(last.days ?? '') === String(now.days ?? '')) return spans;
  let { from } = last;
  if (now.off) {
    const mark = habit.completedOn.reduce((a, b) => (b > a ? b : a), '');
    if (mark && mark >= from) from = localDayKey(Date.parse(`${mark}T12:00:00`) + 86_400_000);
  } else if (last.off) from = habit.completedOn.reduce((a, b) => (b > from && b < a ? b : a), localDayKey(new Date()));
  return [...spans.filter((span) => span.from < from), { from, ...now }];
}

/** ¿Le toca esta fecha? (Con el día y el de hoy ya sabidos, para los bucles largos.) */
export function isScheduled(habit: Rule, date: Date, key = localDayKey(date), today = localDayKey(new Date())): boolean {
  let rule: Omit<HabitSpan, 'from'> = ruleNow(habit);
  if (key < today) for (const span of spansOf(habit)) if (span.from <= key) rule = span;
  return !rule.off && (!hasSchedule(rule) || rule.days!.includes(date.getDay()));
}

/** Lo que hay que guardar al cambiar un hábito para que el pasado se siga juzgando con lo que regía entonces. */
export function withHistory(habit: Habit, updates: Partial<Habit>): Partial<Habit> {
  const next = { ...habit, ...updates };
  if (JSON.stringify(ruleNow(habit)) === JSON.stringify(ruleNow(next))) return updates;
  const today = localDayKey(new Date());
  // Dos cambios el mismo día: solo vale el último.
  return { ...updates, spans: [...spansOf(habit).filter((s) => s.from < today), { from: today, ...ruleNow(next) }] };
}

/** «Cada día», «Lunes, miércoles y viernes», «Solo los sábados». */
export function describeSchedule(habit: Pick<Habit, 'days'>): string {
  if (!hasSchedule(habit)) return tr('Cada día');
  const days = WEEK_ORDER.filter((day) => (habit.days as number[]).includes(day));
  if (days.length === 1) return tr('Solo {day}', { day: dayWeekly(fromSunday(days[0])) });
  const text = listText(days.map((day) => dayName(fromSunday(day))));
  return text.charAt(0).toUpperCase() + text.slice(1);
}
