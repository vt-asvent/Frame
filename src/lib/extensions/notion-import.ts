import { parseCsv } from '@/lib/csv';
import { noonIso } from '@/lib/dates';
import { listZip, readZipEntry, readZipText } from '@/lib/zip-read';
import { LANGS, tr } from '@/lib/i18n';
import type { Course, TaskKind, TaskPriority } from '@/types';

// ============================================================
// Extensión «Notion»: importar tareas y fechas.
//
// Sin cuentas ni claves: se usa la exportación oficial de Notion
// (base de datos → ••• → Exportar → «Markdown y CSV»). Vale el .zip tal cual
// lo descarga Notion (también si trae otro .zip dentro) o el .csv suelto.
//
// De cada fila se reconoce, por el nombre de la columna (en las lenguas de
// Frame; lo que no acierte lo corrige la persona en el cuadro):
//   título · fecha (o rango: se toma el final, que es la entrega) · estado
//   (para no traer lo ya hecho) · asignatura / etiquetas (se casan con las
//   asignaturas de Frame) · prioridad · tipo · descripción.
// Las fechas se entienden en los formatos que usa Notion: «October 6, 2026»,
// «6 de octubre de 2026», 06/10/2026, 2026-10-06, con o sin hora.
//
// Extensión desde la 1.7.3 (Ajustes → Extensiones → Notion):
//   · el texto de cada página (los .md del .zip) entra como descripción
//     cuando la fila no trae una;
//   · cada fila deja una huella (título, fecha y asignatura) al importarse: al
//     volver a importar el mismo archivo, lo ya traído no se repite;
//   · si el archivo no sirve, se dice por qué (HTML, página suelta, .zip
//     dañado, tabla vacía) en vez de «no se encontró nada».
// ============================================================

/** Error con un mensaje para el usuario (ya traducido). */
export class NotionImportError extends Error {}

export interface NotionTable {
  /** Nombre de la base de datos (del archivo). */
  name: string;
  header: string[];
  rows: string[][];
  /** Texto de la página de cada fila (por título normalizado), de los .md del .zip. */
  pages?: Map<string, string>;
}

export interface NotionItem {
  key: string;
  title: string;
  /** Fecha local yyyy-MM-dd (la de entrega). */
  date: string | null;
  /** Inicio del rango, si la fecha era un rango. */
  startDate: string | null;
  time: string | null;
  /** La hora a la que empieza: la de un evento. */
  startTime: string | null;
  /** Lo que decía la fecha, si no se entendió. */
  oddDate: string | null;
  done: boolean;
  courseId: string | null;
  courseLabel: string | null;
  priority: TaskPriority | null;
  kind: TaskKind | null;
  description: string;
}

export interface NotionMapping {
  title: string;
  date: string | null;
  status: string | null;
  course: string | null;
  priority: string | null;
  kind: string | null;
  description: string | null;
}

// ------------------------------------------------------------
// Lectura de archivos
// ------------------------------------------------------------

const tableName = (fileName: string) =>
  fileName
    .split('/')
    .pop()!
    .replace(/\.csv$/i, '')
    .replace(/_all$/i, '')
    // Notion añade un identificador hexadecimal al nombre: fuera.
    .replace(/\s+[0-9a-f]{32}$/i, '')
    .trim();

function toTable(fileName: string, text: string): NotionTable | null {
  const rows = parseCsv(text.replace(/^﻿/, '')).filter((r) => r.some((c) => c.trim()));
  if (rows.length < 2) return null;
  const [header, ...body] = rows;
  return { name: tableName(fileName), header: header.map((h) => h.trim()), rows: body };
}

/** Páginas de un .zip: como mucho estas, y de este tamaño (texto, no adjuntos). */
const MAX_PAGES = 20_000;
const MAX_PAGE_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 1024 * 1024 * 1024;

interface ZipContents {
  csvs: { name: string; text: string }[];
  pages: { name: string; text: string }[];
  html: boolean;
}

async function tablesFromZip(file: Blob, label: string, depth = 0, acc: ZipContents = { csvs: [], pages: [], html: false }): Promise<ZipContents> {
  let entries;
  try {
    entries = await listZip(file);
  } catch {
    throw new NotionImportError(tr('No pude abrir «{name}»: el .zip está dañado o incompleto. Vuelve a descargarlo de Notion.', { name: label }));
  }
  for (const entry of entries) {
    if (/\.csv$/i.test(entry.name)) acc.csvs.push({ name: entry.name, text: await readZipText(file, entry) });
    else if (/\.md$/i.test(entry.name) && acc.pages.length < MAX_PAGES && entry.size <= MAX_PAGE_BYTES) {
      acc.pages.push({ name: entry.name, text: await readZipText(file, entry) });
    } else if (/\.html?$/i.test(entry.name)) acc.html = true;
    else if (/\.zip$/i.test(entry.name) && depth < 2) {
      const bytes = await readZipEntry(file, entry);
      const inner = new Blob([bytes.slice().buffer as ArrayBuffer]);
      await tablesFromZip(inner, label, depth + 1, acc);
    }
  }
  return acc;
}

/**
 * Texto de una página exportada: sin el título (# …) ni el bloque de
 * propiedades que Notion pone debajo («Estado: Hecho»…), que ya vienen en
 * las columnas. `columns`: cómo se llaman; una línea «Tema: …» que no sea de
 * ninguna es de la persona, y se queda.
 */
export function pageBody(markdown: string, columns: string[]): string {
  const names = new Set(columns.map(norm));
  const lines = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (lines[i]?.startsWith('# ')) i++;
  while (i < lines.length && !lines[i].trim()) i++;
  while (i < lines.length && names.has(norm(/^([^:\n]{1,60}):(?:\s|$)/.exec(lines[i])?.[1] ?? '\n'))) i++;
  return lines.slice(i).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
}

/** «Carpeta/Mi tarea 0123…abcd.md» → título normalizado. */
const pageTitle = (name: string) => norm(name.split('/').pop()!.replace(/\.md$/i, '').replace(/\s+[0-9a-f]{32}$/i, ''));
/** Carpeta de la página: la base de datos a la que pertenece. */
const pageFolder = (name: string) => tableName((name.split('/').slice(-2, -1)[0] ?? '') + '.csv');

export async function readNotionFiles(files: File[]): Promise<NotionTable[]> {
  const csvs: { name: string; text: string }[] = [];
  const pages: { name: string; text: string }[] = [];
  let html = false;
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) {
      throw new NotionImportError(tr('«{name}» pesa demasiado. Exporta solo la base de datos de tareas, sin «Incluir subpáginas» ni archivos adjuntos.', { name: file.name }));
    }
    if (/\.zip$/i.test(file.name)) {
      const found = await tablesFromZip(file, file.name);
      csvs.push(...found.csvs);
      pages.push(...found.pages);
      html ||= found.html;
    } else if (/\.csv$/i.test(file.name)) csvs.push({ name: file.name, text: await file.text() });
    else {
      throw new NotionImportError(
        tr('«{name}» no es una exportación de Notion. Elige el .zip que descarga Notion al exportar con «Markdown y CSV».', { name: file.name })
      );
    }
  }
  if (csvs.length === 0) {
    if (html) throw new NotionImportError(tr('Ese .zip se exportó en HTML. Vuelve a exportar desde Notion eligiendo el formato «Markdown y CSV».'));
    if (pages.length > 0) {
      throw new NotionImportError(tr('Ese .zip trae páginas sueltas, no una base de datos. En Notion, exporta la base de datos (la tabla con tus tareas).'));
    }
    return [];
  }
  // Notion exporta dos CSV por base: la vista y «_all» (todas las filas). Se
  // queda con «_all» cuando están los dos.
  const byName = new Map<string, { name: string; text: string }>();
  for (const csv of csvs) {
    const key = tableName(csv.name);
    const current = byName.get(key);
    if (!current || /_all\.csv$/i.test(csv.name)) byName.set(key, csv);
  }
  const tables = [...byName.values()].map((c) => toTable(c.name, c.text)).filter((t): t is NotionTable => !!t);
  if (tables.length === 0) throw new NotionImportError(tr('La base de datos está vacía: solo trae los nombres de las columnas.'));
  // El texto de cada página, con la tabla de su carpeta (o con todas, si no se sabe).
  for (const page of pages) {
    const folder = pageFolder(page.name);
    const own = tables.filter((t) => t.name === folder);
    const owners = own.length > 0 ? own : tables;
    const body = pageBody(page.text, owners.flatMap((t) => t.header));
    if (!body) continue;
    for (const table of owners) {
      table.pages ??= new Map();
      if (!table.pages.has(pageTitle(page.name))) table.pages.set(pageTitle(page.name), body);
    }
  }
  return tables;
}

// ------------------------------------------------------------
// Columnas
// ------------------------------------------------------------

const norm = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();

// Español, inglés, francés, alemán, italiano, portugués, ruso y japonés.
const COLUMN_HINTS: Record<keyof Omit<NotionMapping, 'title'> | 'titleName', RegExp> = {
  titleName: /^(name|nombre|titulo|title|tarea|task|pendiente|actividad|asunto|nom|titre|tache|titel|aufgabe|nome|titolo|attivita|compito|tarefa|название|имя|задача|задание|名前|タイトル|タスク|課題)$/,
  date: /(fecha|date|due|vence|vencimiento|entrega|deadline|plazo|limite|cuando|when|dia|echeance|datum|fallig|frist|abgabe|data|scadenza|consegna|prazo|дата|срок|日付|期限|締め?切|提出)/,
  status: /(estado|status|done|hecho|completad|terminad|listo|check|progreso|progress|statut|etat|stato|fatto|situacao|concluid|feito|erledigt|статус|состояние|готово|状態|ステータス|完了)/,
  course: /(asignatura|curso|materia|subject|course|clase|class|area|categoria|category|tags?|etiquetas?|proyecto|project|matiere|cours|fach|kurs|corso|disciplina|предмет|курс|科目|授業|教科)/,
  priority: /(prioridad|priority|importancia|urgencia|urgency|priorite|prioritat|priorita|importance|приоритет|важность|優先|重要)/,
  kind: /^(tipo|type|clase de tarea|kind|typ|art|тип|вид|種類|タイプ)$/,
  description: /(descripcion|description|notas?|notes?|detalle|comentario|resumen|beschreibung|notiz|descrizione|descricao|observa|описание|заметк|説明|メモ|備考)/,
};

export function guessMapping(table: NotionTable): NotionMapping {
  const used = new Set<string>();
  const pick = (re: RegExp) => {
    const hit = table.header.find((h) => !used.has(h) && re.test(norm(h)));
    if (hit) used.add(hit);
    return hit ?? null;
  };
  const title = pick(COLUMN_HINTS.titleName) ?? table.header[0];
  used.add(title);
  // La fecha: la primera columna que se llame así Y tenga valores con aspecto de fecha.
  let date: string | null = null;
  for (const h of table.header) {
    if (used.has(h) || !COLUMN_HINTS.date.test(norm(h))) continue;
    const index = table.header.indexOf(h);
    if (table.rows.some((r) => parseNotionDate(r[index] ?? '', 'dmy'))) {
      date = h;
      used.add(h);
      break;
    }
  }
  return {
    title,
    date,
    status: pick(COLUMN_HINTS.status),
    priority: pick(COLUMN_HINTS.priority),
    kind: pick(COLUMN_HINTS.kind),
    course: pick(COLUMN_HINTS.course),
    description: pick(COLUMN_HINTS.description),
  };
}

// ------------------------------------------------------------
// Fechas
// ------------------------------------------------------------

/** El nombre de cada mes en las lenguas de Frame, entero y abreviado, solo y con día («октябрь», «6 октября»). */
let monthNames: Map<string, number> | null = null;
function monthOf(name: string): number | undefined {
  if (!monthNames) {
    monthNames = new Map([['setiembre', 9], ['sept', 9], ['set', 9]]);
    for (const lang of LANGS) {
      for (const month of ['long', 'short'] as const) {
        for (const shape of [{ month }, { month, day: 'numeric' as const }]) {
          const format = new Intl.DateTimeFormat(lang, shape);
          for (let m = 0; m < 12; m++) {
            const part = format.formatToParts(new Date(2026, m, 6)).find((p) => p.type === 'month')?.value;
            if (part && !/^\d/.test(part)) monthNames.set(norm(part).replace(/\.$/, ''), m + 1);
          }
        }
      }
    }
  }
  return monthNames.get(name);
}

interface ParsedDate {
  date: string;
  time: string | null;
}

const pad = (n: number) => String(n).padStart(2, '0');

function valid(y: number, m: number, d: number): string | null {
  if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const probe = new Date(y, m - 1, d);
  if (probe.getMonth() !== m - 1) return null; // 31 de febrero
  return `${y}-${pad(m)}-${pad(d)}`;
}

function parseTime(text: string): string | null {
  const m = /(\d{1,2}):(\d{2})\s*(a\.?\s*m\.?|p\.?\s*m\.?|am|pm)?/i.exec(text);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const suffix = (m[3] ?? '').toLowerCase().replace(/[.\s]/g, '');
  if (suffix === 'pm' && h < 12) h += 12;
  if (suffix === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${pad(h)}:${pad(min)}`;
}

/** Una fecha suelta (sin rango). `order` resuelve 06/10/2026: día/mes o mes/día. */
export function parseNotionDate(raw: string, order: 'dmy' | 'mdy'): ParsedDate | null {
  const text = raw.trim();
  if (!text) return null;
  const time = parseTime(text);
  let m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (m) {
    const date = valid(Number(m[1]), Number(m[2]), Number(m[3]));
    return date ? { date, time } : null;
  }
  m = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(text);
  if (m) {
    let a = Number(m[1]);
    let b = Number(m[2]);
    const y = Number(m[3]);
    if (order === 'mdy' && b <= 12 && a <= 12) [a, b] = [b, a];
    else if (a <= 12 && b > 12) [a, b] = [b, a]; // tenía que ser mes/día
    const date = valid(y, b, a);
    return date ? { date, time } : null;
  }
  // «2026年10月6日»
  m = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(text);
  if (m) {
    const date = valid(Number(m[1]), Number(m[2]), Number(m[3]));
    return date ? { date, time } : null;
  }
  const lower = norm(text);
  // «October 6, 2026» / «Oct 6, 2026»
  m = /(\p{L}+)\.?\s+(\d{1,2}),?\s+(\d{4})/u.exec(lower);
  let month = m && monthOf(m[1]);
  if (m && month) {
    const date = valid(Number(m[3]), month, Number(m[2]));
    return date ? { date, time } : null;
  }
  // «6 de octubre de 2026» / «6 oct 2026» / «6. Oktober 2026» / «6 октября 2026 г.»
  m = /(\d{1,2})\.?\s+(?:de\s+)?(\p{L}+)\.?(?:\s+de)?\s+(\d{4})/u.exec(lower);
  month = m && monthOf(m[2]);
  if (m && month) {
    const date = valid(Number(m[3]), month, Number(m[1]));
    return date ? { date, time } : null;
  }
  return null;
}

/** Notion escribe los rangos como «A → B». Devuelve [inicio, fin]. */
function parseNotionRange(raw: string, order: 'dmy' | 'mdy'): [ParsedDate | null, ParsedDate | null] {
  const parts = raw.split(/\s*(?:→|->|–|—)\s*/);
  if (parts.length >= 2) {
    const start = parseNotionDate(parts[0], order);
    const end = parseNotionDate(parts[parts.length - 1], order);
    return [start, end ?? start];
  }
  const single = parseNotionDate(raw, order);
  return [single, single];
}

/** ¿Las fechas de la columna son día/mes o mes/día? Lo dicen los valores > 12; si no hay ninguno, la costumbre del equipo. */
function detectOrder(values: string[]): 'dmy' | 'mdy' {
  let dmy = 0;
  let mdy = 0;
  for (const v of values) {
    const m = /(\d{1,2})[/.-](\d{1,2})[/.-]\d{4}/.exec(v);
    if (!m) continue;
    if (Number(m[1]) > 12) dmy++;
    if (Number(m[2]) > 12) mdy++;
  }
  if (mdy !== dmy) return mdy > dmy ? 'mdy' : 'dmy';
  const [first] = new Intl.DateTimeFormat(navigator.language, { day: 'numeric', month: 'numeric' }).formatToParts(new Date());
  return first.type === 'month' ? 'mdy' : 'dmy';
}

// ------------------------------------------------------------
// Interpretación de filas
// ------------------------------------------------------------

const DONE = new Set(
  ('done complete completed finished yes true x listo lista hecho hecha terminado terminada completado completada finalizado finalizada entregado entregada archivado archivada archived cancelado cancelada canceled cancelled si ' +
    'termine terminee fait faite acheve achevee fini finie oui rendu rendue annule annulee erledigt fertig abgeschlossen beendet ja abgegeben abgebrochen fatto fatta completato completata finito finita consegnato consegnata annullato annullata ' +
    'concluido concluida feito feita entregue sim готово выполнено выполнена завершено завершена сделано сдано отменено да 完了 完了済み 済 済み 提出済み 提出済 中止 キャンセル はい').split(' ')
);
const NOT = new Set('no not sin por pas non nicht nao не 未'.split(' '));

/** ¿Está hecho? «Completada ✅», «100%» y «✓», sí; «Sin terminar» y «Not done», no. */
function isDone(value: string): boolean {
  const v = norm(value);
  if (/^100\s*%$/.test(v)) return true;
  const words = v.match(/[\p{L}\p{M}]+/gu) ?? [];
  if (words.length === 0) return /[✓✔✅☑]/u.test(v);
  return words.some((w) => DONE.has(w)) && !words.some((w) => NOT.has(w)) && !v.startsWith('未');
}

function mapPriority(value: string): TaskPriority | null {
  const v = norm(value);
  if (!v) return null;
  if (/(alta|high|urgente|urgent|critica|critical|importante|p1|haute|eleve|hoch|dringend|wichtig|высок|срочн|高|緊急)/.test(v)) return 'Alta';
  if (/(media|medium|normal|moderada|p2|moyenne|mittel|средн|中|普通)/.test(v)) return 'Media';
  if (/(baja|low|menor|p3|basse|faible|niedrig|gering|bassa|baixa|низк|低)/.test(v)) return 'Baja';
  return null;
}

function mapKind(value: string): TaskKind | null {
  const v = norm(value);
  if (!v) return null;
  if (/(examen|exam|prueba|test|evaluacion|quiz|parcial|prufung|klausur|esame|verifica|prova|экзамен|контрольн|тест|試験|テスト)/.test(v)) return 'Examen';
  if (/(proyecto|project|projet|projekt|progetto|projeto|проект|プロジェクト)/.test(v)) return 'Proyecto';
  if (/(actividad|activity|exposicion|laboratorio|lab|activite|aktivitat|attivita|atividade|занятие|活動)/.test(v)) return 'Actividad';
  if (/(personal|perso|privat|pessoal|личн|個人)/.test(v)) return 'Personal';
  if (/(tarea|homework|assignment|deber|trabajo|devoir|hausaufgabe|compit|tarefa|домашн|задани|宿題|課題)/.test(v)) return 'Tarea';
  return null;
}

function matchCourse(value: string, courses: Course[]): Course | null {
  const tags = value
    .split(/[,;]/)
    .map((t) => norm(t))
    .filter(Boolean);
  for (const tag of tags) {
    const exact = courses.find((c) => norm(c.name) === tag);
    if (exact) return exact;
  }
  // Por palabras enteras (o su principio, desde cuatro letras): «Historia del Perú» es Historia, y «Martes» no es Arte.
  const words = (text: string) => text.match(/[\p{L}\p{M}\d]+/gu) ?? [];
  const within = (few: string[], many: string[]) => few.length > 0 && few.every((w) => many.some((o) => o === w || (w.length >= 4 && o.startsWith(w)) || (o.length >= 4 && w.startsWith(o))));
  for (const tag of tags) {
    const mine = words(tag);
    const loose = courses.find((c) => within(mine, words(norm(c.name))) || within(words(norm(c.name)), mine));
    if (loose) return loose;
  }
  return null;
}

export function interpretTable(table: NotionTable, mapping: NotionMapping, courses: Course[]): NotionItem[] {
  const col = (name: string | null) => (name ? table.header.indexOf(name) : -1);
  const iTitle = col(mapping.title);
  const iDate = col(mapping.date);
  const iStatus = col(mapping.status);
  const iCourse = col(mapping.course);
  const iPriority = col(mapping.priority);
  const iKind = col(mapping.kind);
  const iDescription = col(mapping.description);
  const order = iDate >= 0 ? detectOrder(table.rows.map((r) => r[iDate] ?? '')) : 'dmy';

  const items: NotionItem[] = [];
  table.rows.forEach((row, index) => {
    const title = (row[iTitle] ?? '').trim();
    if (!title) return;
    const [start, end] = iDate >= 0 ? parseNotionRange(row[iDate] ?? '', order) : [null, null];
    const statusText = iStatus >= 0 ? (row[iStatus] ?? '').trim() : '';
    const courseText = iCourse >= 0 ? (row[iCourse] ?? '').trim() : '';
    const course = courseText ? matchCourse(courseText, courses) : null;
    items.push({
      key: `${index}`,
      title: title.slice(0, 200),
      date: end?.date ?? null,
      startDate: start && end && start.date !== end.date ? start.date : null,
      time: end?.time ?? null,
      startTime: start?.time ?? null,
      oddDate: !end && iDate >= 0 ? (row[iDate] ?? '').trim() || null : null,
      done: isDone(statusText),
      courseId: course?.id ?? null,
      courseLabel: course?.name ?? (courseText || null),
      priority: iPriority >= 0 ? mapPriority(row[iPriority] ?? '') : null,
      kind: iKind >= 0 ? mapKind(row[iKind] ?? '') : null,
      description: ((iDescription >= 0 ? (row[iDescription] ?? '').trim() : '') || table.pages?.get(norm(title)) || '').slice(0, 4000),
    });
  });
  return items;
}

/** Huella de una fila: qué se importó (tarea o fecha), con qué título, para qué día y de qué asignatura. */
export const notionFingerprint = (as: 'tasks' | 'events', title: string, date: string | null, course = '') => `${as === 'tasks' ? 't' : 'e'}|${norm(title)}|${date ?? ''}|${norm(course)}`;

export type Duplicate = 'frame' | 'moved' | 'file' | 'before' | null;

/**
 * Por qué no conviene importar una fila. `frame`: ya está. `moved`: ya está, con otra fecha (se cambió en Notion, o allí hay otra
 * igual). `file`: se repite en el archivo. `before`: ya se trajo, aunque luego se borrara. `here` y `before`, en huellas; las de
 * antes de la 2.0.5 no dicen la asignatura, y valen para cualquiera.
 */
export function findDuplicates(items: NotionItem[], as: 'tasks' | 'events', here: string[], before: string[]): Map<string, Duplicate> {
  const split = (print: string) => {
    const [kind, title, date, course = ''] = print.split('|');
    return { title: `${kind}|${title}`, exact: `${kind}|${title}|${date}`, course };
  };
  const byDay = (prints: string[]) => {
    const days = new Map<string, Set<string>>();
    for (const print of prints) {
      const { exact, course } = split(print);
      days.set(exact, (days.get(exact) ?? new Set()).add(course));
    }
    return ({ exact, course }: ReturnType<typeof split>) => {
      const courses = days.get(exact);
      return !!courses && (!course || courses.has('') || courses.has(course));
    };
  };
  const mine = items.map((item) => ({ key: item.key, ...split(notionFingerprint(as, item.title, item.date, item.courseLabel?.split(',')[0] ?? '')) }));
  const times = new Map<string, number>();
  for (const { title } of mine) times.set(title, (times.get(title) ?? 0) + 1);
  const titlesHere = new Set(here.map((print) => split(print).title));
  const [isHere, wasHere] = [byDay(here), byDay(before)];
  const seen = new Set<string>();
  const out = new Map<string, Duplicate>();
  for (const row of mine) {
    const print = `${row.exact}|${row.course}`;
    out.set(row.key, isHere(row) ? 'frame' : seen.has(print) ? 'file' : wasHere(row) ? 'before' : titlesHere.has(row.title) && times.get(row.title) === 1 ? 'moved' : null);
    seen.add(print);
  }
  return out;
}

/** yyyy-MM-dd → ISO del inicio de ese día local (como guarda Frame las entregas). */
export function dueIso(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return noonIso(new Date(y, m - 1, d));
}
