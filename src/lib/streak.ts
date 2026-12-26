import { subDays } from 'date-fns';
import { goalOf } from '@/data/goals';
import { focusByDay, gradeDay } from '@/data/grades';
import { localDayKey } from '@/lib/dates';
import type { DailyPerformance, StreakGoal, StudyGoals, StudySession } from '@/types';

// ============================================================
// La racha: días seguidos cumpliendo la meta de racha de Ajustes (una nota
// mínima en modo Rendimiento o unos minutos mínimos en modo Tiempo).
//
// Una sola regla para «Días de racha» de Inicio, la frase de la barra
// superior y «Tu racha» de Ajustes: cada sitio tenía la suya y, en la misma
// pantalla, salían cifras distintas (Ajustes no contaba nunca el día de hoy
// en modo Rendimiento, porque la nota de hoy no se guarda hasta mañana).
//
// Los días pasados se juzgan con lo guardado (minutos o la nota del día); hoy,
// en vivo. Hoy sin cumplir no cuenta, pero tampoco rompe: la racha se rompe
// por un día PASADO sin cumplir. Ni rompe un día de descanso, el que tiene la
// meta de estudio en 0: con los domingos libres nunca pasaba de seis.
// ============================================================

const GRADE_VALUE: Record<DailyPerformance['grade'], number> = { C: 0, B: 1, A: 2, AD: 3 };

interface StreakData {
  now: Date;
  streakGoal: StreakGoal;
  studySessions: StudySession[];
  dailyPerformances: DailyPerformance[];
  studyGoals: StudyGoals | null | undefined;
}

/** La regla de un día (`yyyy-MM-dd`): ¿cumplió la meta de racha? Y si no, ¿era de descanso? */
export function streakJudge({ now, streakGoal, studySessions, dailyPerformances, studyGoals }: StreakData): { met: (key: string) => boolean; rest: (key: string) => boolean; first: string } {
  const todayKey = localDayKey(now);
  const perfMap = new Map(dailyPerformances.map((p) => [p.date, p]));
  const minutesByDay = new Map<string, number>();
  for (const session of studySessions) {
    const key = localDayKey(session.startTime);
    if (!key) continue;
    minutesByDay.set(key, (minutesByDay.get(key) || 0) + session.duration);
  }

  // Hoy aún no tiene nota guardada: se calcula en vivo con sus sesiones.
  const live = gradeDay(todayKey, focusByDay(studySessions).get(todayKey), goalOf(studyGoals, now));

  return {
    met: (key) => {
      if (streakGoal.mode === 'tiempo') return (minutesByDay.get(key) || 0) >= streakGoal.minutes;
      const perf = key === todayKey ? live : perfMap.get(key);
      return Boolean(perf && GRADE_VALUE[perf.grade] >= GRADE_VALUE[streakGoal.grade]);
    },
    rest: (key) => {
      const day = new Date(`${key}T12:00:00`);
      // (Con todas en 0 no es que descanse siempre: es que no usa metas.)
      return goalOf(studyGoals, day) === 0 && Array.from({ length: 6 }, (_, i) => goalOf(studyGoals, subDays(day, i + 1))).some((goal) => goal > 0);
    },
    first: [...minutesByDay.keys(), ...perfMap.keys()].reduce((a, b) => (b < a ? b : a), todayKey),
  };
}

/** Días seguidos que se cumple la meta de racha, contando hoy si ya se cumplió. */
export function currentStreak(data: StreakData): number {
  const { met, rest, first } = streakJudge(data);
  let streak = 0;
  const today = localDayKey(data.now);
  for (let day = data.now, key = today; key >= first; day = subDays(day, 1), key = localDayKey(day)) {
    if (met(key)) streak++;
    else if (key !== today && !rest(key)) break;
  }
  return streak;
}
