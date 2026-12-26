import { startOfToday } from 'date-fns';
import { parseIsoSafe } from '@/lib/dates';
import type { Task } from '@/types';

/**
 * Las que tienen fecha, por lo que más corre: primero las de hoy en adelante, la más cercana antes; detrás, las vencidas, la más
 * reciente antes. Así una vencida de noviembre no tapa la de mañana, y nadie dice «todo en orden» si solo quedan vencidas.
 */
export function byUrgency(tasks: Task[], today = startOfToday().getTime()): Task[] {
  const at = (task: Task) => parseIsoSafe(task.dueDate)?.getTime() ?? NaN;
  const dated = tasks.filter((task) => !Number.isNaN(at(task)));
  return [...dated.filter((t) => at(t) >= today).sort((a, b) => at(a) - at(b)), ...dated.filter((t) => at(t) < today).sort((a, b) => at(b) - at(a))];
}

/** ¿Pasó ya su día? */
export const isOverdue = (task: Pick<Task, 'dueDate'>, today = startOfToday().getTime()): boolean => (parseIsoSafe(task.dueDate)?.getTime() ?? Infinity) < today;
