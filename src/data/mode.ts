import { stored } from '@/data/stored';
import type { ArchivedTask, DailyPerformance, StreakGoal, StudySession, Task } from '@/types';

/**
 * El modo Avanzado de quien nunca lo eligió (1.7.3): se deduce del uso. Quien ya tiene sesiones en modo Rendimiento, notas del
 * día o tareas con dificultad, importancia o tiempo propios lo tiene encendido y no pierde nada de vista. Sale de datos que
 * viajan, así que da lo mismo en todos sus equipos.
 */
export const usesAdvanced = (data: { studySessions: StudySession[]; dailyPerformances: DailyPerformance[]; tasks: Task[]; archivedTasks: ArchivedTask[] }): boolean =>
  data.studySessions.some((s) => s.mode === 'rendimiento') || data.dailyPerformances.length > 0 ||
  [...data.tasks, ...data.archivedTasks].some((t) => (t.estimatedMinutes ?? 0) > 0 || (t.difficulty && t.difficulty !== 'Media') || (t.priority && t.priority !== 'Media'));

/** Sin modo Avanzado la app trabaja en modo Tiempo: la racha cuenta minutos. Lo guardado no se toca. */
export const goalInMode = (goal: StreakGoal, advanced: boolean): StreakGoal => (advanced ? goal : { ...goal, mode: 'tiempo' });

/** La meta de racha que de verdad se le aplica ahora a esta persona. */
export const streakGoalOf = (uid: string): StreakGoal =>
  goalInMode(
    stored(uid, 'streakGoal'),
    stored(uid, 'advancedMode') ??
      usesAdvanced({ studySessions: stored(uid, 'studySessions'), dailyPerformances: stored(uid, 'dailyPerformances'), tasks: stored(uid, 'tasks'), archivedTasks: stored(uid, 'archivedTasks') })
  );
