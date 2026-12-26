import type { Habit, HabitSpan } from '@/types';
import { localDayKey } from '@/lib/dates';
import { tr } from '@/lib/i18n';
import { dayInitial } from '@/lib/day-names';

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

export const WEEKDAY_INITIAL: Record<number, string> = {
  get 1() { return dayInitial(0); },
  get 2() { return dayInitial(1); },
  get 3() { return dayInitial(2); },
  get 4() { return dayInitial(3); },
  get 5() { return dayInitial(4); },
  get 6() { return dayInitial(5); },
  get 0() { return dayInitial(6); },
};

/** Nombre del día en singular, para las listas («lunes, sábado y domingo»). */
const WEEKDAY_NAME: Record<number, string> = {
  get 1() { return tr('lunes'); },
  get 2() { return tr('martes'); },
  get 3() { return tr('miércoles'); },
  get 4() { return tr('jueves'); },
  get 5() { return tr('viernes'); },
  get 6() { return tr('sábado'); },
  get 0() { return tr('domingo'); },
};

/** En plural, para «Solo los …». Los cinco primeros no cambian. */
const WEEKDAY_PLURAL: Record<number, string> = { ...WEEKDAY_NAME, get 6() { return tr('sábados'); }, get 0() { return tr('domingos'); } };

/** ¿Tiene días concretos? Sin lista (o con los siete) es un hábito diario. */
export const hasSchedule = (habit: Pick<Habit, 'days'>): boolean =>
  Array.isArray(habit.days) && habit.days.length > 0 && habit.days.length < 7;

type Rule = Pick<Habit, 'days' | 'isArchived' | 'spans' | 'completedOn'>;

/** Lo que rige ahora. */
const ruleNow = (habit: Pick<Habit, 'days' | 'isArchived'>): Omit<HabitSpan, 'from'> => (habit.isArchived ? { off: true } : habit.days?.length ? { days: habit.days } : {});

/** Lo que rigió. De los que se archivaron sin que constara cuándo (hasta la 2.0.4), hasta su última marca. */
function spansOf(habit: Rule): HabitSpan[] {
  if (habit.spans?.length) return habit.spans;
  if (!habit.isArchived) return [{ from: '', ...ruleNow(habit) }];
  const last = habit.completedOn.reduce((a, b) => (b > a ? b : a), '');
  return last ? [{ from: '', ...ruleNow({ days: habit.days }) }, { from: localDayKey(Date.parse(`${last}T12:00:00`) + 86_400_000), off: true }] : [{ from: '', off: true }];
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
  if (days.length === 1) return tr('Solo los {p}', { p: WEEKDAY_PLURAL[days[0]] });
  const names = days.map((day) => WEEKDAY_NAME[day]);
  const text = tr('{list} y {last}', { list: names.slice(0, -1).join(', '), last: names[names.length - 1] });
  return text.charAt(0).toUpperCase() + text.slice(1);
}
