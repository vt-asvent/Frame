import { fingerprint } from '@/lib/sync-merge';
import type {
  ArchivedNote, ArchivedTask, CalendarDayColor, Course, DailyPerformance, Habit, LocalCalendarEvent, Note, Playlist, Recording,
  SessionNote, Space, StoredSong, StudySession, Task,
} from '@/types';

// ============================================================
// Qué forma tiene cada cosa guardada.
//
// Lo de una persona llega de sitios que esta versión no controla: una versión
// vieja, otro equipo, la IA, un archivo a medio escribir. Una ficha sin un campo,
// o con un número donde iba un texto, tumbaba la pantalla entera; si era Inicio,
// Frame no abría. Aquí se completa al leerla (data/stored.ts), y las pantallas
// se fían de su tipo. En el disco no cambia nada hasta que se edita, y un campo
// que esta versión no conoce se respeta.
// ============================================================

const isText = (v: unknown): boolean => typeof v === 'string';
const isNumber = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
const isFields = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);

interface Rule {
  fits: (value: unknown) => boolean;
  /** De una lista: lo que tiene que ser cada cosa. Lo que no, se quita. */
  each?: (item: unknown) => boolean;
  /** Lo que se pone si falta. Sin él, puede faltar. */
  or?: unknown;
}
const text = (or?: string): Rule => ({ fits: isText, or });
const number = (or?: number): Rule => ({ fits: isNumber, or });
const flag = (or?: boolean): Rule => ({ fits: (v) => typeof v === 'boolean', or });
const fields = (): Rule => ({ fits: isFields });
/** Un día o un instante de verdad: con otro texto, darle formato revienta. */
const date = (or?: string): Rule => ({ fits: (v) => isText(v) && !Number.isNaN(Date.parse(v as string)), or });
const listOf = (each: (item: unknown) => boolean) => (or?: 'vacía'): Rule => ({ fits: (v) => Array.isArray(v) && v.every(each), each, or: or && [] });
const [texts, numbers, items] = [listOf(isText), listOf(isNumber), listOf(isFields)];
const LONG_AGO = '1970-01-01T00:00:00.000Z';

/** Todos los campos, uno a uno: si a un tipo se le añade uno, esto no compila hasta decir cómo es. */
type Shape<T> = { [F in keyof Omit<T, 'id'>]-?: Rule };

const reminder = { reminderEnabled: flag(), reminderTime: text(), reminderDays: numbers(), reminderRepeatMinutes: number() };
const task: Shape<Task> = {
  name: text(''), courseId: text(''), courseName: text(''), description: text(''), dueDate: date(), priority: text('Media'), kind: text(), difficulty: text(),
  progress: number(0), order: number(), estimatedMinutes: number(), attachments: items(), ...reminder, reminderFrequencyHours: number(), classKey: text(), uid: text(),
};
const closed: Shape<ArchivedTask> = { ...task, archivedAt: date(LONG_AGO), outcome: text() };
const note: Shape<Note> = {
  courseId: text(''), content: text(''), createdAt: date(LONG_AGO), kind: text(), url: text(), fileName: text(), fileMime: text(), order: number(), classKey: text(),
};

export const SHAPES = {
  courses: { name: text(''), teacherName: text() } satisfies Shape<Course>,
  tasks: task,
  archivedTasks: closed,
  incompleteTasks: closed,
  notes: note,
  archivedNotes: { ...note, archivedAt: date(LONG_AGO) } satisfies Shape<ArchivedNote>,
  localEvents: {
    title: text(''), date: date('1970-01-01'), endDate: date(), kind: text('evento'), color: text('#9ca3af'), display: text(), description: text(), time: text(),
    remindBefore: number(), ...reminder, kindLabel: text(), attachments: items(),
  } satisfies Shape<LocalCalendarEvent>,
  dayColors: { color: text('') } satisfies Shape<CalendarDayColor>,
  recordings: {
    name: text(''), description: text(), importance: text('media'), kind: text(), recordedAt: date(LONG_AGO), courseId: text(), durationSec: number(0), mimeType: text(''),
    filePath: text(), fileFormat: text(), sessionId: text(), partIndex: number(), partCount: number(),
  } satisfies Shape<Recording>,
  habits: {
    name: text(''), phase: text(), days: numbers(), completedOn: texts('vacía'), dayAt: fields(), createdAt: date(), isArchived: flag(false), spans: items(), order: number(),
  } satisfies Shape<Habit>,
  studySessions: {
    startTime: date(), endTime: date(), duration: number(), durationSec: number(), sessionType: text('Temporizador'), perception: number(0), subjects: texts('vacía'),
    subjectIds: texts(), mode: text(), taskIds: texts(), taskProgress: items(), notes: text(), progressNotes: items(), registeredAt: date(),
  } satisfies Shape<StudySession>,
  dailyPerformances: { date: date(), score: number(0), grade: text('C'), subjects: texts('vacía'), goal: number(), of: text() } satisfies Shape<DailyPerformance>,
  sessionNotes: {
    text: text(''), at: date(LONG_AGO), elapsedSec: number(0), courseId: text(), courseName: text(), taskId: text(), taskName: text(), focus: number(),
  } satisfies Shape<SessionNote>,
  spaces: { name: text(''), courseIds: texts('vacía') } satisfies Shape<Space>,
  playlists: { name: text(''), songIds: texts('vacía'), order: number() } satisfies Shape<Playlist>,
  songs: {
    title: text(''), artist: text(''), album: text(''), fileName: text(''), isFavorite: flag(), seq: number(), duration: number(), owner: text(),
  } satisfies Shape<StoredSong>,
};

/** La ficha con todo lo que tiene que tener. La misma, si no le faltaba nada; `null`, si ni siquiera es una ficha. */
export function shaped<T extends { id: string }>(name: keyof typeof SHAPES, item: T): T | null {
  if (!isFields(item)) return null;
  let fixed: Record<string, unknown> | null = null;
  const put = (field: string, value: unknown): void => {
    fixed ??= { ...item };
    if (value === undefined) delete fixed[field];
    else fixed[field] = Array.isArray(value) ? [...value] : value;
  };
  if (item.id === undefined || item.id === null) put('id', fingerprint(JSON.stringify(item)));
  for (const [field, { fits, each, or }] of Object.entries(SHAPES[name] as Record<string, Rule>)) {
    const value = (item as Record<string, unknown>)[field];
    if (value === undefined || value === null) {
      if (or !== undefined) put(field, or);
    } else if (!fits(value)) put(field, each && Array.isArray(value) ? value.filter(each) : or);
  }
  return (fixed ?? item) as T;
}
