import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useLocalEventReminders } from '@/components/calendar/useEventReminders';
import { useMiniTimer } from '@/context/use-mini-timer';
import { useMusic } from '@/context/use-music';
import { useTaskReminders } from '@/context/use-task-reminders';
import { plannerFor } from '@/data/planner';
import { edit, stored, useStored } from '@/data/stored';
import { study, studied, useStudy } from '@/data/study-clock';
import { useTodayKey } from '@/hooks/use-today';
import { usePathname } from '@/lib/navigation';
import { syncTelemetry, telemetryDue } from '@/lib/telemetry';
import { useTimerTime } from '@/lib/timer-clock';
import type { StreakGoal, UserProfile } from '@/types';

// ============================================================
// Lo que comparten todas las pantallas: los datos de la persona, lo que se puede
// hacer con ellos, la sesión de estudio y la música.
//
// Aquí solo se junta. Los datos y sus operaciones, en src/data; la música, en
// use-music.ts; la sesión, en data/study-clock.ts. Cada pantalla pide lo que usa
// (`const { tasks, addTask } = useCourse()`) y solo se repinta si cambia eso.
// ============================================================

/** Un trocito del estado de este equipo que se recuerda (`1` o nada). */
function useFlag(key: string): [boolean, () => void] {
  const [on, setOn] = useState(() => localStorage.getItem(key) === '1');
  const toggle = useCallback(() => {
    setOn((now) => {
      localStorage.setItem(key, now ? '0' : '1');
      return !now;
    });
  }, [key]);
  return [on, toggle];
}

/** Los datos de la persona, al día, y lo que se deduce de ellos. */
function usePlannerData(uid: string) {
  const courses = useStored(uid, 'courses');
  const pending = useStored(uid, 'tasks');
  const archivedTasks = useStored(uid, 'archivedTasks');
  const incompleteTasks = useStored(uid, 'incompleteTasks');
  const studySessions = useStored(uid, 'studySessions');
  const dailyPerformances = useStored(uid, 'dailyPerformances');
  const storedStreakGoal = useStored(uid, 'streakGoal');
  const storedSelectionMode = useStored(uid, 'selectionMode');
  const chosen = useStored(uid, 'advancedMode');
  const counted = useStored(uid, 'completedTasksByCourse');

  // Culminada en un equipo y editada después en otro que aún no lo sabía: llega a estar en las dos listas. Está hecha.
  const twice = useMemo(() => {
    const done = new Set([...archivedTasks, ...incompleteTasks].map((t) => t.id));
    return new Set(pending.filter((t) => done.has(t.id)).map((t) => t.id));
  }, [pending, archivedTasks, incompleteTasks]);
  const tasks = useMemo(() => (twice.size > 0 ? pending.filter((t) => !twice.has(t.id)) : pending), [pending, twice]);
  useEffect(() => {
    if (twice.size > 0) edit(uid, 'tasks', (list) => list.filter((t) => !twice.has(t.id)));
  }, [uid, twice]);

  // Modo Avanzado (1.7.3). Si nunca se eligió, se deduce del uso: quien ya tiene sesiones en modo Rendimiento, notas del
  // día o tareas con dificultad, importancia o tiempo propios lo tiene activado y no pierde nada de vista. Sale de datos que
  // viajan, así que da lo mismo en todos sus equipos.
  const derived = useMemo(
    () =>
      studySessions.some((s) => s.mode === 'rendimiento') || dailyPerformances.length > 0 ||
      [...tasks, ...archivedTasks].some((t) => (t.estimatedMinutes ?? 0) > 0 || (t.difficulty && t.difficulty !== 'Media') || (t.priority && t.priority !== 'Media')),
    [studySessions, dailyPerformances, tasks, archivedTasks]
  );
  const advancedMode = chosen ?? derived;
  // Sin él la app trabaja en modo Tiempo: la sesión se cierra sin enfoque y la racha cuenta minutos. Lo guardado no se toca.
  const streakGoal = useMemo<StreakGoal>(() => (advancedMode ? storedStreakGoal : { ...storedStreakGoal, mode: 'tiempo' }), [advancedMode, storedStreakGoal]);

  // Las culminadas de cada asignatura salen de su archivo. El contador guardado (que con dos equipos se quedaba corto) solo
  // manda si es mayor: hubo un tiempo en que se contaban sin archivarse.
  const completedTasksByCourse = useMemo(() => {
    const each: Record<string, number> = {};
    for (const t of archivedTasks) each[t.courseId] = (each[t.courseId] ?? 0) + 1;
    for (const [id, n] of Object.entries(counted)) each[id] = Math.max(each[id] ?? 0, n || 0);
    return each;
  }, [archivedTasks, counted]);

  return {
    courses, tasks, archivedTasks, incompleteTasks, studySessions, dailyPerformances, completedTasksByCourse,
    notes: useStored(uid, 'notes'), archivedNotes: useStored(uid, 'archivedNotes'), localEvents: useStored(uid, 'localEvents'), dayColors: useStored(uid, 'dayColors'),
    recordings: useStored(uid, 'recordings'), habits: useStored(uid, 'habits'), sessionNotes: useStored(uid, 'sessionNotes'), spaces: useStored(uid, 'spaces'),
    studyGoals: useStored(uid, 'studyGoals'), isPlayerVisible: useStored(uid, 'isPlayerVisible'),
    storedStreakGoal, streakGoal, storedSelectionMode, selectionMode: advancedMode ? storedSelectionMode : ('tiempo' as const),
    advancedMode, advancedModeChosen: chosen !== null,
  };
}

/** Indicadores de uso agregados y anónimos (telemetry.ts), cada seis horas y con lo que haya guardado en ese momento. */
function useUsageReport(profile: UserProfile, songs: number, ready: boolean): void {
  const live = useRef(songs);
  live.current = songs;
  useEffect(() => {
    if (!ready) return;
    const uid = profile.id;
    const report = () => {
      if (!telemetryDue(uid)) return;
      const habits = stored(uid, 'habits');
      void syncTelemetry({
        userId: uid, studySessions: stored(uid, 'studySessions'), archivedTasks: stored(uid, 'archivedTasks'),
        totalTasksCompleted: stored(uid, 'completedTasks'), totalSongs: live.current, totalCourses: stored(uid, 'courses').length,
        totalPlaylists: stored(uid, 'playlists').length, totalHabits: habits.length, habits, isGuest: profile.isGuest === true,
      });
    };
    const first = setTimeout(report, 10_000);
    const each = setInterval(report, 3_600_000);
    window.addEventListener('online', report);
    return () => {
      clearTimeout(first);
      clearInterval(each);
      window.removeEventListener('online', report);
    };
  }, [profile.id, profile.isGuest, ready]);
}

function useEverything(userProfile: UserProfile) {
  const uid = userProfile.id;
  const planner = useMemo(() => plannerFor(uid), [uid]);
  const data = usePlannerData(uid);
  const music = useMusic(uid);
  const session = useStudy();
  const mini = useMiniTimer(planner.addSessionNote);

  useEffect(() => study.setSelection(data.selectionMode), [data.selectionMode]);
  // Las notas de los días cerrados: al abrir, al cambiar de día y si cambian las sesiones (también las que llegan de otro equipo).
  const today = useTodayKey();
  useEffect(() => planner.settleGrades(), [planner, today, data.studySessions, data.studyGoals, data.dailyPerformances]);
  // El despertador del sistema: con la ventana oculta, el motor web estrangula los temporizadores de la página.
  useEffect(() => {
    if (!isTauri()) return;
    const off = listen('frame-wake', () => window.dispatchEvent(new Event('frame:clock-sync')));
    return () => void off.then((f) => f());
  }, []);
  useLocalEventReminders(data.localEvents, `localEvents_${uid}`);
  useTaskReminders(uid, data.tasks);
  useUsageReport(userProfile, music.songs.length, !music.areSongsLoading);

  const pathname = usePathname();
  const [isSidebarCollapsed, toggleSidebarCollapsed] = useFlag('sidebarCollapsed');
  const [isCreateCourseOpen, setCreateCourseOpen] = useState(false);
  const [newCourseName, setNewCourseName] = useState('');
  const [newTeacherName, setNewTeacherName] = useState('');
  const [isCreatePlaylistOpen, setCreatePlaylistOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');

  return {
    userProfile: userProfile as UserProfile | null,
    ...planner, ...data, ...music, ...mini,
    // La sesión en curso. Lo que se hace con ella, en `study` (data/study-clock.ts).
    timerMode: session.mode, isTimerActive: session.running, hasSession: session.open, sessionGoal: session.goal, sessionFinish: session.finish,
    /** Hay una sesión en marcha y no se está en Estudio: el menú lo enseña. */
    showAlert: session.open && (pathname.replace(/\/index\.html$/, '').replace(/\/$/, '') || '/') !== '/temporizador',
    isSidebarCollapsed, toggleSidebarCollapsed,
    isCreateCourseOpen, setCreateCourseOpen, newCourseName, setNewCourseName, newTeacherName, setNewTeacherName,
    isCreatePlaylistOpen, setCreatePlaylistOpen, newPlaylistName, setNewPlaylistName,
  };
}

export type CourseContextType = ReturnType<typeof useEverything>;

/** Lo último de todo, y quién quiere saber que cambió. */
interface Hub {
  now: CourseContextType;
  listeners: Set<() => void>;
}
const HubContext = createContext<Hub | null>(null);

export function CourseProvider({ children, userProfile }: { children: ReactNode; userProfile: UserProfile }) {
  const now = useEverything(userProfile);
  const hub = useRef<Hub>(null as unknown as Hub);
  hub.current ??= { now, listeners: new Set() };
  useLayoutEffect(() => {
    hub.current.now = now;
    for (const listener of [...hub.current.listeners]) listener();
  });
  return <HubContext.Provider value={hub.current}>{children}</HubContext.Provider>;
}

/**
 * Lo compartido. Quien lo usa se repinta solo si cambia algo de lo que leyó: se apunta qué se lee y se compara eso. Con un
 * contexto normal, marcar un hábito repintaba las setenta pantallas y piezas que lo usan.
 */
export function useCourse(): CourseContextType {
  const hub = useContext(HubContext);
  if (!hub) throw new Error('useCourse fuera de CourseProvider');
  /** Lo que se leyó en el último repintado, y qué decía. */
  const read = useRef(new Map<keyof CourseContextType, unknown>()).current;
  const view = useRef<CourseContextType | null>(null);
  return useSyncExternalStore(
    useCallback((listener) => {
      hub.listeners.add(listener);
      return () => hub.listeners.delete(listener);
    }, [hub]),
    () => {
      if (view.current && [...read].every(([key, was]) => Object.is(was, hub.now[key]))) return view.current;
      read.clear();
      view.current = new Proxy(hub.now, {
        get: (_all, key: keyof CourseContextType) => {
          const value = hub.now[key];
          read.set(key, value);
          return value;
        },
      });
      return view.current;
    }
  );
}

/** Segundos ya estudiados en la sesión en curso (0 si no hay ninguna). Se suscribe al segundero: solo donde se pinta. */
export function useActiveSessionSeconds(): number {
  useTimerTime();
  return studied();
}

