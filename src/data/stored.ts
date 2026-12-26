import { useMemo, useSyncExternalStore } from 'react';
import { byOrder } from '@/data/order';
import { onKeyChanged, onStored, safeRead, safeReadArray, safeWrite } from '@/lib/safe-storage';
import { CLOUD_APPLIED_EVENT } from '@/lib/sync-merge';
import type {
  ArchivedNote, ArchivedTask, CalendarDayColor, Course, DailyPerformance, Habit, LocalCalendarEvent, Note, Playlist, Recording,
  SessionNote, Space, StoredSong, StreakGoal, StudyGoals, StudySession, Task,
} from '@/types';

// ============================================================
// Lo de una persona: qué hay, cómo se lee y cómo se cambia.
//
// La pantalla no guarda copia: lo que enseña es lo que hay en el almacén. Un
// cambio, venga de un clic, de la IA o de otro equipo, parte siempre de lo que
// hay ahora mismo y se ve en cuanto está guardado; si no se pudo guardar, no se
// ve. Antes cada lista vivía dos veces (en la pantalla y en el disco) y la que
// se quedaba atrás borraba lo que la otra acababa de recibir.
// ============================================================

/** Toda sesión vive en SEGUNDOS; `duration` queda como minutos derivados. Las antiguas (solo minutos) se completan. Sin
 *  hora de inicio no sirve para nada (todo se agrupa por día) y haría reventar al primero que la leyera: no se lee. */
const completeSession = (s: StudySession): StudySession | null => {
  if (typeof s.startTime !== 'string' || !s.startTime) return null;
  const seconds = typeof s.durationSec === 'number' && Number.isFinite(s.durationSec) ? s.durationSec : (s.duration || 0) * 60;
  const durationSec = Math.max(0, Math.round(seconds));
  return s.durationSec === durationSec && s.duration === durationSec / 60 ? s : { ...s, durationSec, duration: durationSec / 60 };
};

/** Lo que le falta a un hábito de una versión vieja. */
const completeHabit = (h: Habit, index: number): Habit =>
  h.completedOn && h.isArchived !== undefined && h.order !== undefined
    ? h
    : { ...h, completedOn: h.completedOn ?? [], isArchived: h.isArchived ?? false, order: h.order ?? index };

export const DEFAULT_STUDY_GOALS: StudyGoals = { monday: 240, tuesday: 90, wednesday: 240, thursday: 90, friday: 240, saturday: 120, sunday: 360 };
const DEFAULT_STREAK_GOAL: StreakGoal = { mode: 'rendimiento', grade: 'A', minutes: 60 };

const list = <T,>(complete?: (item: T, index: number) => T | null) => (key: string): T[] => {
  const all = safeReadArray<T>(key);
  return complete ? all.map(complete).filter((item): item is NonNullable<typeof item> => item !== null) as T[] : all;
};
const value = <T,>(fallback: T) => (key: string): T => safeRead(key, fallback);

/** Todo lo de una persona que se guarda como una lista o un valor (`<nombre>_<id>`), y cómo se completa lo que venga viejo. */
const READ = {
  courses: list<Course>(),
  tasks: list<Task>(),
  notes: list<Note>(),
  archivedTasks: list<ArchivedTask>(),
  incompleteTasks: list<ArchivedTask>(),
  archivedNotes: list<ArchivedNote>(),
  localEvents: list<LocalCalendarEvent>(),
  dayColors: list<CalendarDayColor>(),
  recordings: list<Recording>(),
  habits: list<Habit>(completeHabit),
  studySessions: list<StudySession>(completeSession),
  dailyPerformances: list<DailyPerformance>((p) => (p.id ? p : null)),
  sessionNotes: list<SessionNote>(),
  /** Las que dejó vacías una versión anterior ya no son nada (data/planner.ts). */
  spaces: list<Space>((s) => (s.courseIds?.length ? s : null)),
  playlists: (key: string) => byOrder(safeReadArray<Playlist>(key)),
  /** Su música en este equipo. No viaja. */
  songs: list<StoredSong>(),
  studyGoals: value<StudyGoals>(DEFAULT_STUDY_GOALS),
  streakGoal: (key: string): StreakGoal => ({ ...DEFAULT_STREAK_GOAL, ...safeRead(key, DEFAULT_STREAK_GOAL) }),
  selectionMode: value<'rendimiento' | 'tiempo'>('rendimiento'),
  advancedMode: (key: string): boolean | null => {
    const chosen = safeRead<unknown>(key, null);
    return typeof chosen === 'boolean' ? chosen : null;
  },
  completedTasks: value<number>(0),
  completedTasksByCourse: value<Record<string, number>>({}),
  isPlayerVisible: value<boolean>(true),
  /** Días que se cerraron sin meta de estudio (data/grades.ts). No viaja. */
  gradeSkips: value<Record<string, string>>({}),
};

export type StoredName = keyof typeof READ;
type Stored<K extends StoredName> = ReturnType<(typeof READ)[K]>;

export const keyOf = (uid: string, name: StoredName): string => `${name}_${uid}`;

/** Lo último que se leyó de cada clave: mientras su texto no cambie, es el mismo objeto (y React no repinta). */
const read = new Map<string, { raw: string | null; value: unknown }>();

/** Lo que hay guardado ahora mismo. */
export function stored<K extends StoredName>(uid: string, name: K): Stored<K> {
  const key = keyOf(uid, name);
  const raw = localStorage.getItem(key);
  const last = read.get(key);
  if (last && last.raw === raw) return last.value as Stored<K>;
  const fresh = READ[name](key) as Stored<K>;
  read.set(key, { raw, value: fresh });
  return fresh;
}

/**
 * Cambia algo guardado partiendo de lo que hay AHORA. `false`: no cabía, no
 * cambió nada y ya se avisó. Varios cambios que van juntos, dentro de `together`.
 */
export function edit<K extends StoredName>(uid: string, name: K, change: (now: Stored<K>) => Stored<K>): boolean {
  const now = stored(uid, name);
  const next = change(now);
  if (Object.is(next, now)) return true;
  const saved = safeWrite(keyOf(uid, name), next);
  // Lo recién escrito ya se tiene leído: no hace falta volver a interpretarlo.
  const key = keyOf(uid, name);
  if (saved && name !== 'playlists') read.set(key, { raw: localStorage.getItem(key), value: next });
  return saved;
}

// --- La pantalla, al día ---

const listeners = new Map<string, Set<() => void>>();
const tell = (keys: Iterable<string>): void => {
  for (const key of keys) for (const listener of listeners.get(key) ?? []) listener();
};
/** Las claves escritas sin pasar por aquí (la sincronización, un módulo suelto), juntas y al acabar la vuelta. */
let loose: Set<string> | null = null;
const tellSoon = (key: string): void => {
  if (loose) return void loose.add(key);
  loose = new Set([key]);
  queueMicrotask(() => {
    const keys = loose!;
    loose = null;
    tell(keys);
  });
};
onStored(tell);
if (typeof window !== 'undefined') {
  onKeyChanged(tellSoon);
  window.addEventListener('storage', (event) => (event.key === null ? tell(listeners.keys()) : tellSoon(event.key)));
  window.addEventListener(CLOUD_APPLIED_EVENT, () => tell(listeners.keys()));
}

/** Algo guardado, siempre al día en la pantalla. */
export function useStored<K extends StoredName>(uid: string, name: K): Stored<K> {
  const { subscribe, now } = useMemo(() => {
    const key = keyOf(uid, name);
    return {
      now: () => stored(uid, name),
      subscribe: (listener: () => void) => {
        const mine = listeners.get(key) ?? new Set();
        listeners.set(key, mine.add(listener));
        return () => void mine.delete(listener);
      },
    };
  }, [uid, name]);
  return useSyncExternalStore(subscribe, now);
}
