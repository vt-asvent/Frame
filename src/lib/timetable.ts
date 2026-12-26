import { useCallback, useEffect, useMemo, useState } from 'react';
import { deleteImage, saveImage } from '@/data/images';
import { scheduleImageKey } from '@/lib/profile-scope';
import { safeWrite } from '@/lib/safe-storage';
import { CLOUD_APPLIED_EVENT, hasTombstone } from '@/lib/sync-merge';
import { useTodayKey } from '@/hooks/use-today';
import { intlLocale } from '@/lib/i18n';

// ============================================================
// Horario de Inicio (1.9.0, Diego).
//
// Cada horario es la foto que el usuario sube para un MES («Noviembre»; si
// hay varios en el mismo mes, «Noviembre 1», «Noviembre 2»…) y las clases que
// Frame lee de ella (timetable-read.ts). Viaja entre dispositivos: las fichas
// en el respaldo (`timetables`, colección por id) y la foto con image-sync
// (`timetableImage_<id>`). La foto única de antes (`scheduleImage`) pasa a ser
// el primer horario, sin copiarla: su ficha la nombra.
//
// Qué horario se ve es cosa de cada dispositivo (`timetableSelected_<uid>`).
// ============================================================

export interface TimetableClass {
  /** 1 = lunes … 7 = domingo. */
  day: number;
  /** «HH:MM», 24 h. */
  start: string;
  end: string;
  subject: string;
  room?: string;
  teacher?: string;
}

export type ReadState = 'pending' | 'done' | 'failed';

export interface Timetable {
  id: string;
  /** «YYYY-MM» */
  month: string;
  createdAt: number;
  /** Clave lógica de la foto: 'scheduleImage' (la de antes) o `timetableImage_<id>`. */
  image: string;
  classes: TimetableClass[];
  /** pending: aún sin leer; failed: no se pudo (se puede reintentar). */
  read: ReadState;
  /** Por qué no se pudo leer: qué pasó (timetable-read.ts lo dice en el idioma de quien lo mira) y, para las versiones hasta la
   *  2.0.4, el texto en el de quien lo intentó. */
  why?: string;
  error?: string;
}

export const TIMETABLES_CHANGED = 'frame:timetables-changed';
const LEGACY_ID = 'horario-anterior';
const listKey = (uid: string) => `timetables_${uid}`;
const selectedKey = (uid: string) => `timetableSelected_${uid}`;
export const timetableImageKey = (id: string) => `timetableImage_${id}`;

/** Clave en el almacén local de la foto de un horario: sale del id, nunca de
 *  lo guardado (un respaldo manipulado no puede apuntar a otra imagen). */
export const localImageKey = (uid: string, timetable: Pick<Timetable, 'id' | 'image'>) =>
  timetable.image === 'scheduleImage' ? scheduleImageKey(uid) : timetableImageKey(timetable.id);

// ------------------------------------------------------------
// Horas
// ------------------------------------------------------------

const TIME = /^(\d{1,2}):(\d{2})$/;

/** «8:05» → 485 (minutos desde medianoche), o null. */
export function minutesOf(time: string): number | null {
  const match = TIME.exec(time.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return minutes < 60 && hours * 60 + minutes <= 1440 ? hours * 60 + minutes : null;
}

export const timeOf = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
const padTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

// ------------------------------------------------------------
// Lectura y escritura
// ------------------------------------------------------------

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Una clase válida, con sus horas normalizadas, o null. */
export function cleanClass(raw: unknown): TimetableClass | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const day = Number(value.day);
  const start = minutesOf(String(value.start ?? ''));
  const end = minutesOf(String(value.end ?? ''));
  const subject = text(value.subject, 80);
  if (!Number.isInteger(day) || day < 1 || day > 7 || start == null || end == null || end <= start || !subject) return null;
  const room = text(value.room, 40);
  const teacher = text(value.teacher, 60);
  return { day, start: padTime(start), end: padTime(end), subject, ...(room ? { room } : {}), ...(teacher ? { teacher } : {}) };
}

const sameSubject = (a: string, b: string) => normalize(a) === normalize(b);

interface Word {
  text: string;
  /** Venía con punto («Mat.», «Ed.»): una abreviatura. */
  short: boolean;
}

/** Las palabras de un nombre, sin tildes ni mayúsculas, y cuáles son abreviaturas. */
function wordsOf(value: string): Word[] {
  const flat = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return [...flat.matchAll(/([\p{L}\p{N}]+)(\.?)/gu)].map((match) => ({ text: match[1], short: match[2] === '.' }));
}

/** Una sola errata de diferencia: una letra cambiada, de más, de menos o dos cruzadas. */
function oneSlipApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const restA = endA - start + 1;
  const restB = endB - start + 1;
  if (restA <= 1 && restB <= 1) return true;
  return restA === 2 && restB === 2 && a[start] === b[start + 1] && a[start + 1] === b[start];
}

/**
 * La misma palabra: igual, su plural («matemática» y «matemáticas», «arte» y
 * «artes»), su abreviatura con punto («Mat.», «Ed.») o con una errata de las
 * que deja la lectura de una foto («Historla»). La errata solo cuenta en
 * palabras de cinco letras o más: en las cortas, una letra cambia de palabra.
 */
const sameWord = (a: Word, b: Word) => {
  if (a.text === b.text) return true;
  if (a.short && a.text.length >= 2 && b.text.startsWith(a.text)) return true;
  if (b.short && b.text.length >= 2 && a.text.startsWith(b.text)) return true;
  const [short, long] = a.text.length <= b.text.length ? [a.text, b.text] : [b.text, a.text];
  if (short.length >= 4 && long.length - short.length <= 2 && long.startsWith(short)) return true;
  return short.length >= 5 && oneSlipApart(short, long);
};

/**
 * La asignatura de Frame que corresponde a una clase leída del horario
 * (1.9.2). De más a menos seguro:
 *   · el mismo nombre al normalizar;
 *   · una dentro de la otra por PALABRAS enteras y empezando igual («Física» y
 *     «Física NM», «Historia» e «Historia del Perú»), donde una palabra vale
 *     también por su plural, su abreviatura con punto o con una errata;
 *   · una abreviatura de una palabra («Mat», «Comu») o unas siglas («TdC»,
 *     «CAS»), si solo una asignatura empieza así o tiene esas iniciales.
 * Si dos encajan igual, ninguna: la tarjeta lleva la imagen, el profesor y
 * las tareas de la asignatura, y es peor enseñar los de otra que ninguno. Por
 * eso tampoco vale el parecido letra a letra: «Educación Física» no es
 * «Física», ni «Aritmética» es «Ética».
 */
export function courseForSubject<T extends { name: string }>(courses: readonly T[], subject: string): T | null {
  const wanted = wordsOf(subject);
  if (wanted.length === 0) return null;
  const named = courses.map((course) => ({ course, words: wordsOf(course.name) })).filter((c) => c.words.length > 0);
  const joined = (words: Word[]) => words.map((word) => word.text).join(' ');
  const key = joined(wanted);
  const exact = named.find((c) => joined(c.words) === key);
  if (exact) return exact.course;
  const within = named.filter((c) => {
    if (!sameWord(c.words[0], wanted[0])) return false;
    const [short, long] = c.words.length <= wanted.length ? [c.words, wanted] : [wanted, c.words];
    return short.every((word) => long.some((other) => sameWord(word, other)));
  });
  if (within.length > 0) return within.length === 1 ? within[0].course : null;
  if (wanted.length > 1) return null;
  const short = wanted[0].text;
  // Una abreviatura («Mat», «Comu»): el comienzo del nombre de una sola asignatura.
  const starting = short.length >= 3 ? named.filter((c) => c.words[0].text.startsWith(short)) : [];
  // Unas siglas («TdC», «CAS», «DPCC»): las iniciales de una sola asignatura, con o sin sus «de», «del» e «y».
  const initials = (words: Word[]) => words.map((word) => word.text[0]).join('');
  const spelled = short.length >= 2 ? named.filter((c) => c.words.length >= 2 && (initials(c.words) === short || initials(c.words.filter((word) => word.text.length > 3)) === short)) : [];
  const candidates = new Set([...starting, ...spelled]);
  return candidates.size === 1 ? [...candidates][0].course : null;
}

/**
 * Normaliza para comparar nombres («Matemática» ≈ «matematica»). Con letras
 * de cualquier alfabeto: quedándose solo con a–z, «Математика» y «数学» se
 * volvían la cadena vacía y todas las asignaturas en ruso o japonés eran «la
 * misma».
 */
export function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Ordena y une los bloques seguidos de la misma asignatura (cuatro horas de
 * Historia desde las 8 son UNA tarjeta de 8:00 a 12:00). Un hueco de hasta
 * 5 minutos (el cambio de aula) no las separa; otro docente, sí.
 */
export function tidyClasses(classes: TimetableClass[]): TimetableClass[] {
  const sorted = classes
    .map(cleanClass)
    .filter((item): item is TimetableClass => item !== null)
    .sort((a, b) => a.day - b.day || minutesOf(a.start)! - minutesOf(b.start)!);
  const out: TimetableClass[] = [];
  for (const item of sorted) {
    const last = out[out.length - 1];
    if (
      last &&
      last.day === item.day &&
      sameSubject(last.subject, item.subject) &&
      (last.room ?? '') === (item.room ?? '') &&
      (!last.teacher || !item.teacher || sameSubject(last.teacher, item.teacher)) &&
      minutesOf(item.start)! - minutesOf(last.end)! <= 5 &&
      minutesOf(item.start)! >= minutesOf(last.start)!
    ) {
      if (minutesOf(item.end)! > minutesOf(last.end)!) last.end = item.end;
      if (item.teacher) last.teacher ??= item.teacher;
      continue;
    }
    out.push({ ...item });
  }
  return out;
}

function sanitize(raw: unknown): Timetable | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const id = text(value.id, 64);
  const month = typeof value.month === 'string' && /^\d{4}-\d{2}$/.test(value.month) ? value.month : '';
  if (!id || !month) return null;
  // Solo la foto de antes o la propia del horario: nada de otras claves.
  const image = value.image === 'scheduleImage' ? 'scheduleImage' : timetableImageKey(id);
  const read: ReadState = value.read === 'done' || value.read === 'failed' ? value.read : 'pending';
  return {
    id,
    month,
    createdAt: Number(value.createdAt) || 0,
    image,
    classes: Array.isArray(value.classes) ? value.classes.map(cleanClass).filter((item): item is TimetableClass => item !== null) : [],
    read,
    ...(read === 'failed' && typeof value.error === 'string' ? { error: value.error.slice(0, 200) } : {}),
    ...(read === 'failed' && typeof value.why === 'string' ? { why: value.why.slice(0, 40) } : {}),
  };
}

/** La lista tal como está guardada, sin tocarla. */
function storedList(uid: string): unknown[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(listKey(uid)) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function readTimetables(uid: string): Timetable[] {
  return storedList(uid)
    .map(sanitize)
    .filter((item): item is Timetable => item !== null);
}

/**
 * Las fichas que no cambian se guardan TAL CUAL estaban. Postgres devuelve los
 * campos en otro orden y la sincronización reconoce «editado» por el texto
 * (sync-merge.ts, printOf): reescribirlas todas con el orden de `sanitize` las
 * hacía parecer editadas ahora, y le ganaban a lo que otro equipo había
 * cambiado antes en otro mes. Las que cambian conservan los campos que esta
 * versión no conoce: los puso una más nueva.
 */
function writeTimetables(uid: string, list: Timetable[]): void {
  const stored = new Map(storedList(uid).map((raw) => [sanitize(raw)?.id, raw as object]));
  const written = list.map((item) => {
    const raw = stored.get(item.id);
    return raw && JSON.stringify(sanitize(raw)) === JSON.stringify(item) ? raw : { ...raw, error: undefined, why: undefined, ...item };
  });
  safeWrite(listKey(uid), written);
  changed();
}

/** Avisa a Inicio y al vigilante del vistazo del borde izquierdo (layout.tsx). */
function changed(): void {
  window.dispatchEvent(new Event(TIMETABLES_CHANGED));
  window.dispatchEvent(new Event('scheduleImageUpdated'));
}

export function updateTimetable(uid: string, id: string, patch: Partial<Omit<Timetable, 'id'>>): void {
  writeTimetables(
    uid,
    readTimetables(uid).map((item) => {
      if (item.id !== id) return item;
      const next = { ...item, ...patch };
      if (next.read !== 'failed') {
        delete next.error;
        delete next.why;
      }
      return next;
    })
  );
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);

/** Guarda la foto y la ficha de un horario nuevo (sin leer aún). */
export async function addTimetable(uid: string, month: string, dataUrl: string): Promise<Timetable> {
  const id = newId();
  const timetable: Timetable = { id, month, createdAt: Date.now(), image: timetableImageKey(id), classes: [], read: 'pending' };
  // La ficha antes que la foto: image-sync solo sube la foto de un horario que ya es de este perfil.
  writeTimetables(uid, [...readTimetables(uid), timetable]);
  try {
    await saveImage(timetable.image, dataUrl, { who: uid });
  } catch (error) {
    writeTimetables(uid, readTimetables(uid).filter((item) => item.id !== id));
    throw error;
  }
  // El de un mes que aún no llega no se queda en el sitio del que toca hoy.
  if (month === monthKey(new Date())) selectTimetable(uid, id);
  return timetable;
}

export async function removeTimetable(uid: string, id: string): Promise<void> {
  const list = readTimetables(uid);
  const gone = list.find((item) => item.id === id);
  if (!gone) return;
  writeTimetables(
    uid,
    list.filter((item) => item.id !== id)
  );
  // La foto de antes de la 1.9.0 la sigue usando el vistazo del borde
  // izquierdo de Frame con su clave de siempre: se borra igual, es la misma.
  await deleteImage(localImageKey(uid, gone), { who: uid }).catch(() => undefined);
}

/** La elección lleva el mes en que se hizo: con el siguiente, manda su horario. */
export function selectTimetable(uid: string, id: string): void {
  try {
    localStorage.setItem(selectedKey(uid), `${id}@${monthKey(new Date())}`);
  } catch {
    /* sin almacenamiento: se queda el de por defecto */
  }
  changed();
}

/**
 * La foto única de antes (1.6.7–1.8.x) pasa a ser el primer horario, con el
 * mes en que se subió. Id fijo: si dos dispositivos la convierten a la vez,
 * la fusión las junta en una sola ficha.
 */
export function migrateLegacySchedule(uid: string, imageAt: number | null): void {
  const list = readTimetables(uid);
  if (imageAt == null || list.some((item) => item.id === LEGACY_ID || item.image === 'scheduleImage')) return;
  // Quitado en otro dispositivo: su foto aún no se borró aquí, pero no vuelve.
  if (hasTombstone(uid, 'timetables', LEGACY_ID)) return;
  const when = new Date(imageAt > 0 ? imageAt : Date.now());
  writeTimetables(uid, [
    ...list,
    { id: LEGACY_ID, month: monthKey(when), createdAt: imageAt > 0 ? imageAt : Date.now(), image: 'scheduleImage', classes: [], read: 'pending' },
  ]);
}

// ------------------------------------------------------------
// Meses y nombres
// ------------------------------------------------------------

export const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

export function monthName(month: string, withYear = false): string {
  const [year, number] = month.split('-').map(Number);
  const name = new Intl.DateTimeFormat(intlLocale(), withYear ? { month: 'long', year: 'numeric' } : { month: 'long' }).format(new Date(year, number - 1, 1));
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Orden: por mes y, dentro de cada mes, por fecha de subida. */
export const byMonth = (a: Timetable, b: Timetable) => a.month.localeCompare(b.month) || a.createdAt - b.createdAt || a.id.localeCompare(b.id);

/** «Noviembre», o «Noviembre 1», «Noviembre 2»… si el mes tiene varios. Con año si no es el actual. */
export function timetableLabels(list: Timetable[], now = new Date()): Map<string, string> {
  const labels = new Map<string, string>();
  const thisYear = String(now.getFullYear());
  const groups = new Map<string, Timetable[]>();
  for (const item of [...list].sort(byMonth)) groups.set(item.month, [...(groups.get(item.month) ?? []), item]);
  for (const [month, items] of groups) {
    const name = monthName(month, !month.startsWith(thisYear));
    items.forEach((item, index) => labels.set(item.id, items.length > 1 ? `${name} ${index + 1}` : name));
  }
  return labels;
}

/** El que se ve si el usuario no eligió otro: el último del mes en curso, o el del último mes anterior. */
export function defaultTimetable(list: Timetable[], now = new Date()): Timetable | null {
  if (list.length === 0) return null;
  const current = monthKey(now);
  const sorted = [...list].sort(byMonth);
  const upToNow = sorted.filter((item) => item.month <= current);
  return upToNow[upToNow.length - 1] ?? sorted[0];
}

/** El que se ve: el elegido (este mes, o mientras el mes en curso no tenga el suyo) o el que toca. */
function shownTimetable(uid: string, list: Timetable[]): Timetable | null {
  const current = monthKey(new Date());
  let kept = '';
  try {
    kept = localStorage.getItem(selectedKey(uid)) ?? '';
  } catch {
    /* sin almacenamiento */
  }
  const [id, when] = kept.split('@');
  const chosen = list.find((item) => item.id === id);
  return chosen && (when === current || chosen.month === current || !list.some((item) => item.month === current)) ? chosen : defaultTimetable(list);
}

/** La foto del horario que se ve: la del vistazo del borde izquierdo. Sin horarios, la de antes. */
export function currentTimetableImageKey(uid: string): string {
  const chosen = shownTimetable(uid, readTimetables(uid));
  return chosen ? localImageKey(uid, chosen) : scheduleImageKey(uid);
}

// ------------------------------------------------------------
// Hook
// ------------------------------------------------------------

export function useTimetables(uid: string | null) {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((value) => value + 1);
    window.addEventListener(TIMETABLES_CHANGED, bump);
    window.addEventListener(CLOUD_APPLIED_EVENT, bump);
    window.addEventListener('storage', bump);
    return () => {
      window.removeEventListener(TIMETABLES_CHANGED, bump);
      window.removeEventListener(CLOUD_APPLIED_EVENT, bump);
      window.removeEventListener('storage', bump);
    };
  }, []);

  const list = useMemo(() => (uid ? readTimetables(uid).sort(byMonth) : []), [uid, version]);
  const today = useTodayKey(); // con el mes nuevo, su horario
  const selected = useMemo(() => (uid ? shownTimetable(uid, list) : null), [uid, version, list, today]);
  const labels = useMemo(() => timetableLabels(list), [list]);
  const select = useCallback((id: string) => uid && selectTimetable(uid, id), [uid]);
  return { list, selected, labels, select };
}

// ------------------------------------------------------------
// La línea de tiempo de Inicio
// ------------------------------------------------------------

/** La hora, al día cada `stepMs`. */
export function useNow(stepMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), stepMs);
    return () => window.clearInterval(timer);
  }, [stepMs]);
  return now;
}

export const startOfDay = (ms: number) => {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

export const minutesOfDay = (ms: number) => {
  const date = new Date(ms);
  return date.getHours() * 60 + date.getMinutes();
};

export interface Occurrence {
  key: string;
  item: TimetableClass;
  /** Inicio y fin, en ms. */
  start: number;
  end: number;
}

/** Las clases de `days` días seguidos desde `from` (a medianoche), en orden. */
export function occurrences(classes: TimetableClass[], from: Date, days: number): Occurrence[] {
  const out: Occurrence[] = [];
  const base = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  for (let offset = 0; offset < days; offset++) {
    const date = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    const weekday = ((date.getDay() + 6) % 7) + 1;
    for (const item of classes) {
      if (item.day !== weekday) continue;
      const start = minutesOf(item.start)!;
      const end = minutesOf(item.end)!;
      out.push({
        key: `${date.toDateString()}-${item.start}-${item.subject}`,
        item,
        // Por reloj, no sumando minutos a la medianoche: el día del cambio de hora saldría corrido.
        start: new Date(date).setHours(0, start),
        end: new Date(date).setHours(0, end),
      });
    }
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Dónde cae `now` en una pista de tarjetas de ancho `card` separadas por
 * `gap`: dentro de una clase, en proporción a lo que va de ella (a las 9, en
 * una de 8 a 12, a un cuarto de la tarjeta); en un descanso, en proporción
 * dentro del hueco.
 */
export function trackPosition(list: Occurrence[], now: number, card: number, gap: number): number {
  if (list.length === 0) return 0;
  const step = card + gap;
  if (now <= list[0].start) return 0;
  for (let i = 0; i < list.length; i++) {
    const current = list[i];
    const next = list[i + 1];
    const left = i * step;
    if (now < current.end && (!next || now < next.start)) {
      const span = Math.max(1, current.end - current.start);
      return left + card * Math.min(1, Math.max(0, (now - current.start) / span));
    }
    if (!next) return left + card;
    if (now < next.start) {
      const span = Math.max(1, next.start - current.end);
      return left + card + gap * Math.min(1, Math.max(0, (now - current.end) / span));
    }
  }
  return (list.length - 1) * step + card;
}

/** Días de la semana que muestra la vista semanal: de lunes al último con clase (al menos hasta el viernes). */
export function weekDays(classes: TimetableClass[]): number[] {
  const last = Math.max(5, ...classes.map((item) => item.day));
  return Array.from({ length: last }, (_, index) => index + 1);
}

/** Color estable de una asignatura (misma asignatura, mismo color en todo Frame). */
const PALETTE = ['#4F7DF3', '#E5735B', '#3BAA7E', '#B562D6', '#E3A33B', '#2FA6B8', '#D9578A', '#7C8C3A', '#6C6FE0', '#C7743C'];
export function subjectColor(subject: string): string {
  let hash = 0;
  for (const char of normalize(subject)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}
