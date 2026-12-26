import { invoke, isTauri } from '@tauri-apps/api/core';
import { differenceInCalendarDays } from 'date-fns';
import { changeGoals } from '@/data/goals';
import { settleGrades } from '@/data/grades';
import { nextOrder, restoreIds, restoreRecords, withOrder } from '@/data/order';
import { edit, stored, type StoredName } from '@/data/stored';
import { offerUndo, settleUndo } from '@/data/undo';
import { toast } from '@/hooks/use-toast';
import { tr } from '@/lib/i18n';
import { dropFile, saveFile } from '@/data/files';
import { withHistory } from '@/lib/habit-schedule';
import { cancelPurge, notePurge, runPurge, type Leftovers } from '@/lib/pending-purge';
import { IS_ANDROID } from '@/lib/platform';
import { reorderPlaylists } from '@/lib/playlist-order';
import { attachmentsOf } from '@/lib/profile-scope';
import { together } from '@/lib/safe-storage';
import { isSessionEditable } from '@/lib/session-edit';
import { trackEvent } from '@/lib/telemetry';
import type {
  ArchivedNote, ArchivedTask, Course, DailyPerformance, Habit, HabitPhase, LocalCalendarEvent, Note, NoteKind, Playlist, Recording,
  SessionNote, Space, StreakGoal, StudyGoals, StudySession, Task,
} from '@/types';

// ============================================================
// Todo lo que se puede hacer con lo de una persona (asignaturas, tareas,
// recursos, hábitos, sesiones, eventos, grabaciones, playlists).
//
// Cada operación parte de lo guardado ahora mismo (data/stored.ts) y lo que va
// junto se guarda junto: o todo o nada. Lo que borra algo valioso se puede
// deshacer (data/undo.ts), y lo que no tiene vuelta atrás (archivos, imágenes)
// espera a que ya no quepa.
// ============================================================

type Filed = { attachments?: { id: string; kind: string }[] };
type Extra = { kind?: NoteKind; url?: string; fileName?: string; fileMime?: string; file?: Blob };
/** Varios cambios del calendario a la vez. `forget`: días que se quedan sin color. */
export type EventChanges = {
  remove?: string[]; update?: { id: string; changes: Partial<Omit<LocalCalendarEvent, 'id'>> }[]; add?: Omit<LocalCalendarEvent, 'id'>[]; forget?: string[];
};
type NewSession = Omit<StudySession, 'id' | 'startTime' | 'endTime' | 'duration' | 'durationSec'> & { durationSec: number; endedAt?: string };
type SessionEdit = Pick<StudySession, 'perception' | 'subjects' | 'subjectIds' | 'notes'>;

const setProgress = (to: [id: string, progress: number][]) => (list: Task[]): Task[] => {
  const by = new Map(to);
  return list.map((t) => (by.has(t.id) ? { ...t, progress: by.get(t.id)! } : t));
};
/** Los archivos adjuntos de unas tareas o eventos. */
const filesOf = (list: Filed[]): string[] => list.flatMap((t) => (t.attachments ?? []).filter((a) => a.kind === 'file').map((a) => a.id));
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Lo que dice el aviso donde se deshace con el teclado. En Android lleva un botón. */
const undoKeys = () => (IS_ANDROID ? undefined : tr('Presiona Ctrl+Z para deshacer.'));

export function plannerFor(uid: string) {
  const all = <K extends StoredName>(name: K) => stored(uid, name);
  const change = <T extends { id: string }>(id: string, updates: Partial<T>) => (list: T[]) => list.map((item) => (item.id === id ? { ...item, ...updates } : item));
  const without = <T extends { id: string }>(id: string) => (list: T[]) => list.filter((item) => item.id !== id);

  const taken = (title: string, description: string): void => void toast({ variant: 'destructive', title, description });
  /** Deshacer un cambio. Solo dice que se deshizo si quedó guardado. */
  const back = (change: () => unknown, what: () => string) => (): boolean => {
    if (!together(() => void change())) return false;
    toast({ title: tr('Acción deshecha'), description: what() });
    return true;
  };
  /** Algo nuevo al final de una lista. Devuelve su id, o `null` si no se guardó (el aviso ya salió). */
  const add = <K extends 'tasks' | 'notes' | 'localEvents' | 'habits' | 'sessionNotes'>(name: K, item: ReturnType<typeof stored<K>>[number]): string | null =>
    edit(uid, name, (list) => [...(list as unknown[]), item] as typeof list) ? item.id : null;
  /** Una colección es la caja de sus asignaturas: la que se queda vacía deja de existir. */
  const editSpaces = (change: (list: Space[]) => Space[]): boolean => edit(uid, 'spaces', (list) => change(list).filter((s) => s.courseIds.length > 0));
  /** Vuelve a estar abierto lo que se cerró, tal como está ahora: otro equipo pudo escribir en ello entretanto. */
  const reopen = <T extends Task | Note>(open: 'tasks' | 'notes', closed: 'archivedTasks' | 'incompleteTasks' | 'archivedNotes', before: T[], item: T): void => {
    const { archivedAt: _at, outcome: _outcome, ...now } = (all(closed).find((entry) => entry.id === item.id) ?? item) as T & Partial<ArchivedTask>;
    edit(uid, open, (list) => restoreRecords(list as unknown as T[], before, [now as unknown as T]) as unknown as typeof list);
    edit(uid, closed, (list) => (list as { id: string }[]).filter((entry) => entry.id !== item.id) as typeof list);
  };
  /** Los archivos de algo que se fue, si ya no los nombra nadie: las dos mitades de un evento partido comparten el suyo. */
  const dropUnused = (files: string[]): void => {
    const used = attachmentsOf(uid);
    for (const id of files) if (!used.has(id)) void dropFile('adjunto', id, uid).catch((error) => console.error('No se pudo quitar un adjunto', id, error));
  };

  return {
    // --- Asignaturas y colecciones ---

    addCourse(name: string, teacherName?: string): Course | null {
      if (all('courses').some((c) => same(c.name, name))) {
        taken(tr('Asignatura duplicada'), tr('Ya existe una asignatura con este nombre.'));
        return null;
      }
      const course: Course = { id: crypto.randomUUID(), name: name.trim(), teacherName: teacherName || undefined };
      return edit(uid, 'courses', (list) => [...list, course]) ? course : null;
    },

    updateCourse(id: string, updates: Partial<Course>): void {
      const name = updates.name?.trim();
      if (name && all('courses').some((c) => c.id !== id && same(c.name, name))) {
        taken(tr('Nombre duplicado'), tr('Ya existe otra asignatura con este nombre.'));
        return;
      }
      const old = all('courses').find((c) => c.id === id)?.name;
      together(() => {
        edit(uid, 'courses', change<Course>(id, name ? { ...updates, name } : updates));
        if (!old || !name || old === name) return;
        // El nombre viaja escrito en las tareas (vivas, culminadas e incompletas), en las sesiones y en las notas del día.
        const inTasks = <T extends Task>(list: T[]) => (list.some((t) => t.courseId === id) ? list.map((t) => (t.courseId === id ? { ...t, courseName: name } : t)) : list);
        edit(uid, 'tasks', inTasks);
        edit(uid, 'archivedTasks', inTasks);
        edit(uid, 'incompleteTasks', inTasks);
        const rename = (names: string[] | undefined) => (names ?? []).map((n) => (n === old ? name : n));
        // Una sesión es de esta asignatura si lo dice su id o, en las antiguas sin ids, si lleva su nombre.
        const mine = (s: StudySession) => (s.subjects ?? []).includes(old) && (!s.subjectIds?.length || s.subjectIds.includes(id));
        edit(uid, 'studySessions', (list) => (list.some(mine) ? list.map((s) => (mine(s) ? { ...s, subjects: rename(s.subjects) } : s)) : list));
        const graded = (p: DailyPerformance) => (p.subjects ?? []).includes(old);
        edit(uid, 'dailyPerformances', (list) => (list.some(graded) ? list.map((p) => (graded(p) ? { ...p, subjects: rename(p.subjects) } : p)) : list));
      });
    },

    /**
     * Se va lo vivo de la asignatura: sus tareas pendientes, las que no se pudieron completar y sus recursos. Lo que ya
     * se culminó se queda (en Tareas → Archivadas y en los informes, con el nombre de la asignatura): es el registro de lo
     * hecho, y se promete que no se vacía. Sus grabaciones quedan sueltas.
     */
    deleteCourse(id: string): void {
      const names = ['courses', 'tasks', 'incompleteTasks', 'notes', 'archivedNotes', 'spaces', 'recordings'] as const;
      const before = Object.fromEntries(names.map((name) => [name, all(name)])) as unknown as {
        courses: Course[]; tasks: Task[]; incompleteTasks: ArchivedTask[]; notes: Note[]; archivedNotes: ArchivedNote[]; spaces: Space[]; recordings: Recording[];
      };
      const course = before.courses.find((c) => c.id === id);
      if (!course) return;
      const its = <T extends { courseId?: string | null }>(list: T[]) => list.filter((x) => x.courseId === id);
      const others = <T extends { courseId?: string | null }>(list: T[]) => list.filter((x) => x.courseId !== id);
      const left: Leftovers = {
        files: filesOf([...its(before.tasks), ...its(before.incompleteTasks)]),
        images: [`courseImage_${id}`, ...[...its(before.notes), ...its(before.archivedNotes)].filter((n) => n.kind === 'file').map((n) => `noteFile_${n.id}`)],
      };
      const gone = together(() => {
        edit(uid, 'courses', without<Course>(id));
        edit(uid, 'tasks', others);
        edit(uid, 'incompleteTasks', others);
        edit(uid, 'notes', others);
        edit(uid, 'archivedNotes', others);
        editSpaces((list) => list.map((s) => (s.courseIds.includes(id) ? { ...s, courseIds: s.courseIds.filter((c) => c !== id) } : s)));
        edit(uid, 'recordings', (list) => list.map((r) => (r.courseId === id ? { ...r, courseId: null } : r)));
        notePurge(uid, left);
      });
      if (!gone) return;
      const recorded = new Set(its(before.recordings).map((r) => r.id));
      offerUndo(tr('Asignatura eliminada'), undoKeys(), {
        undo: back(() => {
          cancelPurge(uid, left);
          edit(uid, 'courses', (list) => restoreRecords(list, before.courses, [course]));
          edit(uid, 'tasks', (list) => restoreRecords(list, before.tasks, its(before.tasks)));
          edit(uid, 'incompleteTasks', (list) => restoreRecords(list, before.incompleteTasks, its(before.incompleteTasks)));
          edit(uid, 'notes', (list) => restoreRecords(list, before.notes, its(before.notes)));
          edit(uid, 'archivedNotes', (list) => restoreRecords(list, before.archivedNotes, its(before.archivedNotes)));
          const boxes = before.spaces.filter((s) => s.courseIds.includes(id));
          editSpaces((list) => restoreRecords(list.map((s) => {
            const was = boxes.find((o) => o.id === s.id)?.courseIds;
            return was ? { ...s, courseIds: restoreIds(s.courseIds, was, [id]) } : s;
          }), before.spaces, boxes.map((s) => ({ ...s, courseIds: [id] }))));
          edit(uid, 'recordings', (list) => list.map((r) => (recorded.has(r.id) && !r.courseId ? { ...r, courseId: id } : r)));
        }, () => tr('La asignatura "{courseName}" ha sido restaurada.', { courseName: course.name })),
        commit: () => void runPurge(uid, left),
      });
    },

    addSpace(name: string, courseIds: string[]): string | null {
      if (all('spaces').some((s) => same(s.name, name))) {
        taken(tr('Colección duplicada'), tr('Ya existe una colección con este nombre.'));
        return null;
      }
      // Una asignatura está en una sola colección: sale de la que tuviera.
      const moved = new Set(courseIds);
      const id = crypto.randomUUID();
      const saved = editSpaces((list) => [
        ...list.map((s) => (s.courseIds.some((c) => moved.has(c)) ? { ...s, courseIds: s.courseIds.filter((c) => !moved.has(c)) } : s)),
        { id, name: name.trim(), courseIds },
      ]);
      return saved ? id : null;
    },

    updateSpace(id: string, updates: Partial<Space>): void {
      const name = updates.name?.trim();
      if (name && all('spaces').some((s) => s.id !== id && same(s.name, name))) {
        taken(tr('Nombre duplicado'), tr('Ya existe otra colección con este nombre.'));
        return;
      }
      editSpaces(change<Space>(id, name ? { ...updates, name } : updates));
    },

    // --- Tareas ---

    addTask(data: Omit<Task, 'id'> & { id?: string }): string | null {
      const task: Task = { ...data, id: data.id ?? crypto.randomUUID() };
      // Con id propio la misma tarea puede intentar entrar dos veces: la segunda no hace nada.
      if (all('tasks').some((t) => t.id === task.id)) return task.id;
      if (!add('tasks', task)) return null;
      // Sin contenido: solo la forma de la tarea, para saber qué se planifica.
      trackEvent('task_created', { priority: task.priority, kind: task.kind ?? 'Tarea', hasDue: Boolean(task.dueDate), hasEstimate: (task.estimatedMinutes ?? 0) > 0 });
      return task.id;
    },

    /** Muchas de una vez (importar): la lista se escribe una sola vez. */
    addTasks: (fresh: Omit<Task, 'id'>[]): boolean => edit(uid, 'tasks', (list) => [...list, ...fresh.map((t) => ({ ...t, id: crypto.randomUUID() }))]),
    updateTask: (id: string, updates: Partial<Task>): void => void edit(uid, 'tasks', change<Task>(id, updates)),
    updateTasksOrder: (ordered: Task[]): void => void edit(uid, 'tasks', (list) => withOrder(list, ordered)),

    /** Culminar: la tarea NO desaparece, pasa al archivo con su fecha y su hora. */
    deleteTask(id: string): void {
      const before = all('tasks');
      const task = before.find((t) => t.id === id);
      if (!task) return;
      const entry: ArchivedTask = { ...task, archivedAt: new Date().toISOString() };
      // Los contadores se siguen guardando para las versiones que aún los leen.
      const count = (by: 1 | -1) => {
        edit(uid, 'completedTasks', (n) => Math.max(0, n + by));
        edit(uid, 'completedTasksByCourse', (each) => ({ ...each, [task.courseId]: Math.max(0, (each[task.courseId] || 0) + by) }));
      };
      const done = together(() => {
        edit(uid, 'archivedTasks', (list) => [entry, ...list.filter((a) => a.id !== id)]);
        edit(uid, 'tasks', without<Task>(id));
        count(1);
      });
      if (!done) return;
      offerUndo(tr('Tarea culminada'), tr(IS_ANDROID ? 'Queda en tus tareas culminadas.' : 'Queda en tus tareas culminadas. Ctrl+Z para deshacer.'), {
        undo: back(() => {
          reopen('tasks', 'archivedTasks', before, task);
          count(-1);
        }, () => tr('Tarea "{taskName}" restaurada.', { taskName: task.name || tr('Tarea') })),
        // Se cuenta al CONFIRMAR, no al pulsar: una tarea deshecha no fue una tarea terminada.
        commit: () => {
          const due = task.dueDate ? new Date(task.dueDate) : null;
          // Por día natural: culminar el mismo día del plazo es llegar a tiempo.
          const daysEarly = due && !Number.isNaN(due.getTime()) ? differenceInCalendarDays(due, new Date(entry.archivedAt)) : null;
          trackEvent('task_completed', {
            priority: task.priority, kind: task.kind ?? 'Tarea', difficulty: task.difficulty ?? null, hasDue: daysEarly !== null,
            onTime: daysEarly === null ? null : daysEarly >= 0, daysEarly, estimate: task.estimatedMinutes ?? null,
          });
        },
      });
    },

    /** Eliminar SIN archivar: descartar una tarea sin que cuente como culminada ni quede en el archivo. */
    removeTask(id: string): void {
      const before = all('tasks');
      const task = before.find((t) => t.id === id);
      if (!task) return;
      const left: Leftovers = { files: filesOf([task]) };
      const gone = together(() => {
        edit(uid, 'tasks', without<Task>(id));
        notePurge(uid, left);
      });
      if (!gone) return;
      offerUndo(tr('Tarea eliminada'), tr(IS_ANDROID ? 'No se archivó.' : 'No se archivó. Ctrl+Z para deshacer.'), {
        undo: back(() => {
          cancelPurge(uid, left);
          edit(uid, 'tasks', (list) => restoreRecords(list, before, [task]));
        }, () => tr('Tarea "{name}" restaurada.', { name: task.name })),
        commit: () => void runPurge(uid, left),
      });
    },

    /** «No se pudo completar»: sale de pendientes SIN contar como culminada, a su propia lista. */
    markTaskIncomplete(id: string): void {
      const before = all('tasks');
      const task = before.find((t) => t.id === id);
      if (!task) return;
      const entry: ArchivedTask = { ...task, archivedAt: new Date().toISOString(), outcome: 'incomplete' };
      const moved = together(() => {
        edit(uid, 'incompleteTasks', (list) => [entry, ...list.filter((t) => t.id !== id)]);
        edit(uid, 'tasks', without<Task>(id));
      });
      if (!moved) return;
      offerUndo(tr('Marcada como incompleta'), tr(IS_ANDROID ? 'La encuentras en Tareas → Archivadas.' : 'La encuentras en Tareas → Archivadas. Ctrl+Z para deshacer.'), {
        undo: back(() => reopen('tasks', 'incompleteTasks', before, task), () => tr('Tarea "{name}" devuelta a pendientes.', { name: task.name })),
        commit: () => trackEvent('task_incomplete', { priority: task.priority, kind: task.kind ?? 'Tarea', progress: Math.round(task.progress ?? 0), hasDue: !!task.dueDate }),
      });
    },

    restoreIncompleteTask(id: string): void {
      const entry = all('incompleteTasks').find((t) => t.id === id);
      if (!entry) return;
      const { archivedAt: _at, outcome: _outcome, ...task } = entry;
      const back = together(() => {
        edit(uid, 'incompleteTasks', without<ArchivedTask>(id));
        edit(uid, 'tasks', (list) => (list.some((t) => t.id === id) ? list : [{ ...task, order: -Date.now() }, ...list]));
      });
      if (back) toast({ title: tr('Tarea retomada'), description: tr('"{name}" vuelve a tus pendientes.', { name: entry.name }) });
    },

    deleteIncompleteTask(id: string): void {
      settleUndo(); // si no, deshacer la devolvería sin sus adjuntos
      const files = filesOf(all('incompleteTasks').filter((t) => t.id === id));
      if (edit(uid, 'incompleteTasks', without<ArchivedTask>(id))) dropUnused(files);
    },

    updateIncompleteTask: (id: string, updates: Partial<Task>): void => void edit(uid, 'incompleteTasks', change<ArchivedTask>(id, updates)),

    /** Reparte los minutos de una sesión entre las tareas avanzadas: 60 min sobre una estimada en 120 son un 50 % más. */
    // --- Recursos ---

    /** Su archivo, si lo lleva, se guarda antes que su ficha: sin él, la ficha prometería algo que no está. */
    async addNote(courseId: string, content: string, extra?: Extra): Promise<string | null> {
      const note: Note = {
        id: crypto.randomUUID(), courseId, content, createdAt: new Date().toISOString(),
        order: -Date.now(), // arriba del todo
        kind: extra?.kind ?? 'text', url: extra?.url, fileName: extra?.fileName, fileMime: extra?.fileMime,
      };
      if (extra?.file && !(await saveFile('documento', note.id, extra.file, { who: uid, name: note.fileName }).then(() => true, () => false))) return null;
      const id = add('notes', note);
      if (!id && extra?.file) void dropFile('documento', note.id, uid).catch(() => undefined);
      return id;
    },

    updateNote: (id: string, updates: string | Partial<Pick<Note, 'content' | 'url' | 'fileName' | 'fileMime'>>): void =>
      void edit(uid, 'notes', change<Note>(id, typeof updates === 'string' ? { content: updates } : updates)),
    updateNotesOrder: (ordered: Note[]): void => void edit(uid, 'notes', (list) => withOrder(list, ordered)),

    /** El recurso NO se destruye: pasa al archivo de la asignatura, con su adjunto. */
    deleteNote(id: string): void {
      const before = all('notes');
      const note = before.find((n) => n.id === id);
      if (!note) return;
      const entry: ArchivedNote = { ...note, archivedAt: new Date().toISOString() };
      const moved = together(() => {
        edit(uid, 'archivedNotes', (list) => [entry, ...list.filter((a) => a.id !== id)]);
        edit(uid, 'notes', without<Note>(id));
      });
      if (!moved) return;
      offerUndo(tr('Recurso archivado'), undoKeys(), {
        undo: back(() => reopen('notes', 'archivedNotes', before, note), () => tr('Recurso restaurado.')),
      });
    },

    /** De Archivados y de verdad: el archivo de un apunte personal no puede ser para siempre. */
    deleteArchivedNote(id: string): void {
      const before = all('archivedNotes');
      const note = before.find((n) => n.id === id);
      if (!note) return;
      const left: Leftovers = { images: note.kind === 'file' ? [`noteFile_${id}`] : [] };
      const gone = together(() => {
        edit(uid, 'archivedNotes', without<ArchivedNote>(id));
        notePurge(uid, left);
      });
      if (!gone) return;
      offerUndo(tr('Recurso eliminado'), undoKeys(), {
        undo: back(() => {
          cancelPurge(uid, left);
          edit(uid, 'archivedNotes', (list) => restoreRecords(list, before, [note]));
        }, () => tr('Recurso restaurado.')),
        commit: () => void runPurge(uid, left),
      });
    },

    // --- Calendario ---

    addLocalEvent: (event: Omit<LocalCalendarEvent, 'id'>): string | null => add('localEvents', { ...event, id: crypto.randomUUID() }),
    updateLocalEvent: (id: string, updates: Partial<Omit<LocalCalendarEvent, 'id'>>): boolean => edit(uid, 'localEvents', change<LocalCalendarEvent>(id, updates)),
    changeEvents({ remove = [], update = [], add: more = [], forget = [] }: EventChanges): boolean {
      const files = filesOf(all('localEvents').filter((e) => remove.includes(e.id)) as Filed[]);
      const saved = together(() => {
        edit(uid, 'localEvents', (list) => [
          ...list.filter((e) => !remove.includes(e.id)).map((e) => ({ ...e, ...update.find((u) => u.id === e.id)?.changes })),
          ...more.map((e) => ({ ...e, id: crypto.randomUUID() })),
        ]);
        if (forget.length > 0) edit(uid, 'dayColors', (list) => list.filter((c) => !forget.includes(c.id)));
      });
      if (saved) dropUnused(files);
      return saved;
    },
    /** Un registro por día (su id ES el día): la sincronización los junta uno a uno y pintar en dos equipos no choca. */
    setDayColors(days: string[], color: string | null): void {
      const touched = new Set(days);
      if (days.length > 0) edit(uid, 'dayColors', (list) => [...list.filter((c) => !touched.has(c.id)), ...(color === null ? [] : days.map((id) => ({ id, color })))]);
    },

    // --- Grabaciones ---

    addRecording: (recording: Recording): boolean => edit(uid, 'recordings', (list) => [...list, recording]),
    updateRecording: (id: string, updates: Partial<Recording>): void => void edit(uid, 'recordings', change<Recording>(id, updates)),
    deleteRecording(id: string): void {
      const file = all('recordings').find((r) => r.id === id)?.filePath;
      if (!edit(uid, 'recordings', without<Recording>(id))) return;
      void dropFile('grabacion', id, uid).catch((e) => console.error('No se pudo quitar el audio', id, e));
      if (file && isTauri()) void invoke('delete_recording_file', { path: file }).catch(() => undefined);
    },

    // --- Hábitos ---

    addHabit(name: string, phase?: HabitPhase, days?: number[]): string | null {
      const habit: Habit = {
        id: crypto.randomUUID(), name, ...(phase ? { phase } : {}),
        // Solo se guardan los días si de verdad son unos pocos: los siete equivalen a «cada día».
        ...(days && days.length > 0 && days.length < 7 ? { days: [...days].sort() } : {}),
        completedOn: [], isArchived: false, order: Date.now(),
        createdAt: new Date().toISOString(), // los informes no cuentan como fallados los días anteriores
      };
      return add('habits', habit);
    },
    updateHabit(id: string, updates: Partial<Habit>): void {
      const habit = all('habits').find((h) => h.id === id);
      if (habit) edit(uid, 'habits', change<Habit>(id, withHistory(habit, updates)));
    },
    deleteHabit(id: string): void {
      const before = all('habits');
      const habit = before.find((h) => h.id === id);
      if (!habit || !edit(uid, 'habits', without<Habit>(id))) return;
      offerUndo(tr('Hábito eliminado'), undoKeys(), {
        undo: back(() => edit(uid, 'habits', (list) => restoreRecords(list, before, [habit])), () => tr('Hábito «{name}» restaurado.', { name: habit.name })),
      });
    },

    // --- Sesiones de estudio ---

    /** Lo que se anota durante la sesión en curso: se guarda en el acto y pasa a formar parte de ella al registrarla. */
    addSessionNote: (note: Omit<SessionNote, 'id' | 'at'>): string | null => add('sessionNotes', { ...note, id: crypto.randomUUID(), at: new Date().toISOString() }),
    deleteSessionNote: (id: string): void => void edit(uid, 'sessionNotes', without<SessionNote>(id)),
    clearSessionNotes: (): void => void edit(uid, 'sessionNotes', (list) => (list.length > 0 ? [] : list)),

    /**
     * LA SESIÓN PERTENECE AL DÍA EN QUE SE ESTUDIÓ: el fin es el real y el inicio se deduce restando lo estudiado (las
     * pausas lo alargarían, así que es el más tardío posible: nunca inventa tiempo). `false`: no se guardó y no se ha
     * tocado nada más; las anotaciones, el reloj y su rastro siguen, y se puede volver a registrar.
     */
    addStudySession(data: NewSession): boolean {
      const { endedAt, ...rest } = data;
      const durationSec = Math.max(0, Math.round(rest.durationSec));
      const said = endedAt ? Date.parse(endedAt) : NaN;
      const end = Number.isNaN(said) || said > Date.now() ? Date.now() : said;
      const notes = all('sessionNotes');
      // Las tareas marcadas avanzan en proporción directa: lo que les toca de la sesión entre su tiempo estimado.
      const marked = rest.taskIds ?? [];
      const share = durationSec / 60 / Math.max(1, marked.length);
      const given = all('tasks').flatMap(({ id, progress: from = 0, estimatedMinutes = 0 }) => {
        const to = marked.includes(id) && estimatedMinutes > 0 ? Math.min(100, Math.round(from + (share / estimatedMinutes) * 100)) : from;
        return to === from ? [] : [{ id, from, to }];
      });
      const session: StudySession = {
        ...rest, durationSec, duration: durationSec / 60, id: crypto.randomUUID(), taskProgress: given.length > 0 ? given : undefined,
        startTime: new Date(end - durationSec * 1000).toISOString(), endTime: new Date(end).toISOString(), registeredAt: new Date().toISOString(),
        progressNotes: notes.length > 0 ? notes : undefined,
      };
      const saved = together(() => {
        edit(uid, 'studySessions', (list) => [...list, session]);
        if (given.length > 0) edit(uid, 'tasks', setProgress(given.map((g) => [g.id, g.to])));
        if (notes.length > 0) edit(uid, 'sessionNotes', () => []);
      });
      if (!saved) return false;
      trackEvent('study_session_end', {
        minutes: Math.round(durationSec / 60), focus: session.mode === 'tiempo' ? null : (session.perception ?? null),
        hour: new Date(session.startTime).getHours(), mode: session.mode ?? 'tiempo', type: session.sessionType,
        subjects: session.subjects?.length ?? 0, tasks: session.taskIds?.length ?? 0, notes: notes.length + (session.notes ? 1 : 0),
      });
      return true;
    },

    /**
     * Corrige el enfoque, las asignaturas y la anotación, y solo el mismo día. La duración NO se toca: la mide el reloj y
     * es el único dato que no depende de la memoria de nadie. El candado se comprueba aquí además de en la interfaz.
     */
    updateStudySession(id: string, updates: SessionEdit): boolean {
      const session = all('studySessions').find((s) => s.id === id);
      if (!session) return false;
      if (!isSessionEditable(session)) {
        taken(tr('Esta sesión ya no se puede editar'), tr('Las sesiones solo se corrigen el mismo día en que se registraron.'));
        return false;
      }
      const notes = updates.notes?.trim() || undefined;
      const { perception, subjects, subjectIds } = updates;
      if (!edit(uid, 'studySessions', change<StudySession>(id, { perception, subjects, subjectIds, notes }))) return false;
      toast({ title: tr('Sesión actualizada'), description: tr('Los cambios ya cuentan en tus métricas de hoy.') });
      return true;
    },

    deleteStudySession(id: string): void {
      const session = all('studySessions').find((s) => s.id === id);
      if (!session) return;
      if (!isSessionEditable(session)) {
        taken(tr('Esta sesión ya no se puede eliminar'), tr('Las sesiones de días anteriores forman parte de tu registro.'));
        return;
      }
      // Con ella se va el avance que dio a sus tareas, salvo el de una que haya cambiado después.
      const given = session.taskProgress ?? [];
      const now = all('tasks');
      const back = given.filter((g) => now.find((t) => t.id === g.id)?.progress === g.to);
      const removed = together(() => {
        edit(uid, 'studySessions', without<StudySession>(id));
        if (back.length > 0) edit(uid, 'tasks', setProgress(back.map((g) => [g.id, g.from])));
      });
      if (!removed) return;
      toast({
        title: tr('Sesión eliminada'),
        description: back.length < given.length
          ? tr('La sesión de estudio se quitó del historial. El avance que dio a tus tareas se queda.')
          : given.length > 0 ? tr('La sesión de estudio se quitó del historial, con el avance que dio a tus tareas.') : tr('La sesión de estudio se quitó del historial.'),
      });
    },

    /** Pone al día las notas de los días cerrados (data/grades.ts). */
    settleGrades(): void {
      const { grades, skipped } = settleGrades(all('dailyPerformances'), all('studySessions'), all('studyGoals'), all('gradeSkips'));
      edit(uid, 'dailyPerformances', () => grades);
      edit(uid, 'gradeSkips', () => skipped);
    },

    updateStudyGoals: (goals: StudyGoals): void => void edit(uid, 'studyGoals', (old) => changeGoals(old, goals)),
    updateStreakGoal: (updates: Partial<StreakGoal>): void => void edit(uid, 'streakGoal', (goal) => ({ ...goal, ...updates })),
    setAdvancedMode: (on: boolean): void => void edit(uid, 'advancedMode', () => on),
    setSelectionMode: (mode: 'rendimiento' | 'tiempo'): void =>
      void together(() => {
        edit(uid, 'selectionMode', () => mode);
        edit(uid, 'streakGoal', (goal) => ({ ...goal, mode }));
      }),
    setPlayerVisible: (visible: boolean): void => void edit(uid, 'isPlayerVisible', () => visible),

    // --- Playlists ---

    /** Suma canciones a la playlist con ese nombre (la crea si no existe): lo usa «Importar» al traer una carpeta. */
    mergePlaylistSongs(name: string, songIds: string[]): void {
      if (songIds.length === 0) return;
      edit(uid, 'playlists', (list) => {
        const found = list.find((p) => same(p.name, name));
        if (!found) return [...list, { id: crypto.randomUUID(), name: name.trim(), songIds, order: nextOrder(list) }];
        const more = songIds.filter((id) => !found.songIds.includes(id));
        return more.length === 0 ? list : list.map((p) => (p === found ? { ...p, songIds: [...p.songIds, ...more] } : p));
      });
    },

    /** `false`: ese nombre ya es de otra, o no se pudo guardar (el aviso ya salió). */
    updatePlaylist(id: string, updates: Partial<Playlist>): boolean {
      const name = updates.name?.trim();
      if (name && all('playlists').some((p) => p.id !== id && same(p.name, name))) {
        taken(tr('Nombre duplicado'), tr('Ya existe otra playlist con este nombre.'));
        return false;
      }
      const before = all('playlists').find((p) => p.id === id)?.songIds ?? [];
      if (!edit(uid, 'playlists', change<Playlist>(id, name ? { ...updates, name } : updates))) return false;
      const kept = updates.songIds && new Set(updates.songIds);
      const removed = kept ? before.filter((song) => !kept.has(song)) : [];
      if (removed.length === 0 || (updates.songIds?.length ?? 0) >= before.length) return true;
      offerUndo(tr('Canción eliminada'), undoKeys(), {
        undo: back(() => edit(uid, 'playlists', (list) => list.map((p) => (p.id === id ? { ...p, songIds: restoreIds(p.songIds, before, removed) } : p))), () => tr('Canción restaurada a la playlist.')),
      });
      return true;
    },

    /** El orden va en cada playlist: solo así viaja. Se reescriben las que cambian de sitio, y ninguna más. */
    reorderPlaylists: (ids: string[]): void =>
      void edit(uid, 'playlists', (list) => {
        const next = reorderPlaylists(list, ids);
        return next.length === list.length && next.every((p, i) => p === list[i]) ? list : next;
      }),

    deletePlaylist(id: string): void {
      const before = all('playlists');
      const playlist = before.find((p) => p.id === id);
      if (!playlist) return;
      const left: Leftovers = { images: [`playlistImage_${id}`] };
      const gone = together(() => {
        edit(uid, 'playlists', without<Playlist>(id));
        notePurge(uid, left);
      });
      if (!gone) return;
      offerUndo(tr('Playlist eliminada'), undoKeys(), {
        undo: back(() => {
          cancelPurge(uid, left);
          edit(uid, 'playlists', (list) => restoreRecords(list, before, [playlist]));
        }, () => tr('Playlist "{playlistName}" restaurada.', { playlistName: playlist.name })),
        commit: () => void runPurge(uid, left),
      });
    },
  };
}

export type Planner = ReturnType<typeof plannerFor>;
