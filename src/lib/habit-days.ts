import { cloudNow } from '@/lib/cloud-clock';
import type { Habit } from '@/types';

// ============================================================
// Los días de un hábito se deciden uno a uno (2.0.3).
//
// La sincronización elige la ficha ENTERA más reciente: marcar el lunes en un
// equipo y el martes en otro, sin verse, dejaba solo uno. Ahora la ficha lleva,
// además de `completedOn` (que leen todas las pantallas y todas las versiones),
// la hora de cada cambio reciente en `dayAt`, y al fundir dos fichas gana en
// cada día el último que lo tocó.
//
// Versiones sin `dayAt` (hasta la 2.0.2): cambian `completedOn` y conservan
// `dayAt` sin entenderlo. Un día en que los dos no casan lo cambió una de
// ellas, y su hora es la de la ficha.
// ============================================================

/** La hora de cada día se guarda lo que vive una lápida (sync-merge.ts). */
const KEEP_SECONDS = 60 * 24 * 60 * 60;

/** Marca o desmarca un día. Devuelve lo que hay que pasar a `updateHabit`. */
export function markHabitDay(habit: Habit, day: string, done: boolean, now = cloudNow()): Pick<Habit, 'completedOn' | 'dayAt'> {
  const at = Math.floor(now / 1000);
  const dayAt = Object.fromEntries(Object.entries(habit.dayAt ?? {}).filter(([, value]) => at - Math.abs(value) < KEEP_SECONDS));
  // Nunca anterior a lo que ya había: un equipo con el reloj atrasado también manda.
  dayAt[day] = Math.max(at, Math.abs(habit.dayAt?.[day] ?? 0) + 1) * (done ? 1 : -1);
  const rest = habit.completedOn.filter((d) => d !== day);
  return { completedOn: done ? [...rest, day] : rest, dayAt };
}

/** Lo que una ficha sabe de cada día: cuándo se marcó (+) o se desmarcó (−). */
function known(habit: Habit, done: Set<string>, recordAt: string | undefined): Map<string, number> {
  const at = Math.floor(Date.parse(recordAt ?? '') / 1000) || 1;
  return new Map(
    Object.entries(habit.dayAt ?? {}).map(([day, value]) => [day, value > 0 === done.has(day) ? value : done.has(day) ? at : -at])
  );
}

/**
 * Funde los días de dos versiones de la misma ficha. `win` es la más reciente y
 * decide todo lo demás. Devuelve `win` tal cual si la otra no aporta nada.
 */
export function joinHabit(win: Habit, lose: Habit, winAt: string | undefined, loseAt: string | undefined): Habit {
  const winDone = new Set(win.completedOn ?? []);
  const loseDone = new Set(lose.completedOn ?? []);
  const a = known(win, winDone, winAt);
  const b = known(lose, loseDone, loseAt);
  const dayAt: Record<string, number> = { ...win.dayAt };
  const done = new Set(winDone);
  for (const day of new Set([...a.keys(), ...b.keys(), ...loseDone])) {
    const x = a.get(day);
    const y = b.get(day);
    // Solo la otra la tiene marcada y nadie sabe cuándo: si `win` ya lleva horas y no dice nada
    // de ese día, es que no lo vio; si no las lleva, decide `win`, como hasta ahora.
    const pick = x === undefined && y === undefined
      ? loseDone.has(day) && !winDone.has(day) && win.dayAt ? Math.floor(Date.parse(loseAt ?? '') / 1000) || 1 : undefined
      : x === undefined || (y !== undefined && Math.abs(y) > Math.abs(x)) ? y : x;
    if (pick === undefined) continue;
    dayAt[day] = pick;
    if (pick > 0) done.add(day);
    else done.delete(day);
  }
  const sameDays = done.size === winDone.size && [...done].every((day) => winDone.has(day));
  const sameTimes = JSON.stringify(Object.entries(dayAt).sort()) === JSON.stringify(Object.entries(win.dayAt ?? {}).sort());
  if (sameDays && sameTimes) return win;
  return { ...win, completedOn: [...done].sort(), dayAt: Object.fromEntries(Object.entries(dayAt).sort()) };
}
