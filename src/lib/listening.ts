import { useEffect, useState } from 'react';
import { addDays, endOfMonth, endOfWeek, endOfYear, format, startOfMonth, startOfWeek, startOfYear } from 'date-fns';
import type { Song } from '@/types';
import { formatHoursMinutes } from '@/lib/duration';
import { intlLocale, tr } from '@/lib/i18n';
import { dropFile, filesHere, readFile, saveFile } from '@/data/files';
import { WHOLE_NAMES } from '@/lib/artist-names';
import { UNKNOWN_ARTIST } from '@/lib/enum-labels';
import { songTitle } from '@/lib/music-search';
import { safeRead, safeRemove, safeWrite, together } from '@/lib/safe-storage';
import { songKey } from '@/lib/song-keys';

// ============================================================
// Escucha (1.8.0): cuánto suena de verdad cada canción, playlist y artista.
//
// El reproductor avisa en cada `timeupdate` (unas 4 veces por segundo) y
// aquí se acredita SOLO lo que avanzó la canción en tiempo real:
//   · el salto entre dos avisos se compara con el reloj del sistema; si la
//     canción avanzó más de lo que pasó (el usuario la adelantó) o retrocedió,
//     ese tramo no cuenta;
//   · en pausa no corre nada, y con la ventana oculta (avisos más espaciados)
//     se acredita igual, porque el reloj del sistema sí avanzó.
// Una reproducción cuenta a los 30 s escuchados (a la mitad, si la canción
// dura menos de un minuto) y una sola vez por escucha; repetirla cuenta otra.
//
// Se guarda por perfil y por día LOCAL: cada día lleva sus canciones (por su
// clave de título y artista, la misma en todos los dispositivos), sus playlists
// y sus artistas. El mes en curso está a mano; los que se cierran pasan a un
// archivo cada uno. Nada sale del equipo: no viaja ni va a la telemetría.
// ============================================================

/** Aviso a las vistas cuando hay datos nuevos guardados. */
export const LISTENING_EVENT = 'frame:listening';
/** Cada cuánto se guarda mientras suena (además de al pausar o cambiar). */
const FLUSH_EVERY_MS = 15_000;
const PLAY_SECONDS = 30;
/** Holgura entre lo que avanzó la canción y lo que pasó en el reloj. */
const SLACK_SECONDS = 1;

export interface SongTally {
  t: string;
  a: string;
  s: number;
  p: number;
}

export interface NamedTally {
  n: string;
  s: number;
  p: number;
}

export interface DayRecord {
  /** AAAA-MM-DD local. */
  day: string;
  s: number;
  p: number;
  songs: Record<string, SongTally>;
  lists: Record<string, NamedTally>;
  artists: Record<string, NamedTally>;
}

const emptyRecord = (day: string): DayRecord => ({ day, s: 0, p: 0, songs: {}, lists: {}, artists: {} });

export const dayKeyOf = (date: Date): string => format(date, 'yyyy-MM-dd');

// ------------------------------------------------------------
// Artistas
// ------------------------------------------------------------

/** (La coma de «10,000 Maniacs» es de un número.) */
const ARTIST_SPLIT = /\s*(?:;|\/|,(?!\d{3}\b)|\s+(?:feat\.?|ft\.?|featuring)\s+|\s+x\s+)\s*/;

/** Los artistas de una canción por su nombre: «A, B feat. C» son tres. */
export function splitArtists(raw: string | null | undefined): string[] {
  let value = (raw ?? '').trim();
  if (!value || value === UNKNOWN_ARTIST) return [];
  // Los que llevan coma o barra en su propio nombre se apartan antes de partir.
  const whole: string[] = [];
  for (const name of WHOLE_NAMES) {
    const at = value.toLowerCase().indexOf(name);
    if (at < 0) continue;
    whole.push(value.slice(at, at + name.length));
    value = `${value.slice(0, at)};${value.slice(at + name.length)}`;
  }
  const parts = value.split(ARTIST_SPLIT).map((p) => p.trim()).filter(Boolean);
  const out: string[] = whole;
  for (const part of parts) {
    // «Tyler, The Creator»: lo que empieza por «The» tras una coma es del mismo nombre.
    if (out.length && /^the\s/i.test(part) && value.includes(`, ${part}`)) out[out.length - 1] += `, ${part}`;
    else out.push(part);
  }
  return [...new Set(out)];
}

const foldName = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

// ------------------------------------------------------------
// Dónde está
// ------------------------------------------------------------

type Days = Record<string, DayRecord>;
/** En el archivo de un mes, de qué invitados ya se sumó: repetirlo tras un corte no cuenta nada dos veces. */
const JOINED = '+';
const monthOf = (day: string): string => day.slice(0, 7);
const keyOf = (owner: string) => `listening_${owner}`;
/** Los días del mes en curso. */
const recent = (owner: string): Days => safeRead<Days>(keyOf(owner), {});

async function readMonth(owner: string, month: string): Promise<Days> {
  const file = await readFile('escucha', month, owner);
  return file ? (JSON.parse(await file.text()) as Days) : {};
}

const saveMonth = (owner: string, month: string, days: Days): Promise<void> =>
  saveFile('escucha', month, new Blob([JSON.stringify(days)], { type: 'application/json' }), { who: owner });

/** Los meses que ya se cerraron dejan sitio al que corre. Primero entran en su archivo; si algo se corta, siguen aquí. */
async function closeMonths(owner: string): Promise<void> {
  const current = monthOf(dayKeyOf(new Date()));
  const past = Object.values(recent(owner)).filter((day) => monthOf(day.day) < current);
  if (past.length === 0) return;
  for (const month of new Set(past.map((day) => monthOf(day.day)))) {
    const list = past.filter((day) => monthOf(day.day) === month);
    // Cada día se pone, no se suma: repetirlo tras un corte no cuenta nada dos veces.
    await saveMonth(owner, month, { ...(await readMonth(owner, month)), ...Object.fromEntries(list.map((day) => [day.day, day])) });
    const left = recent(owner);
    for (const day of list) delete left[day.day];
    safeWrite(keyOf(owner), left);
  }
}

async function readRange(owner: string, from: string, to: string): Promise<DayRecord[]> {
  const months = filesHere('escucha', owner).filter((month) => month >= monthOf(from) && month <= monthOf(to));
  const all = [...(await Promise.all(months.map((month) => readMonth(owner, month).catch(() => ({}) as Days)))), recent(owner)];
  return all.flatMap((days) => Object.values(days)).filter((day) => day.day >= from && day.day <= to); // (`JOINED` no es un día)
}

/** Suma a un mes cerrado lo que había en otro sitio. De cada perfil, una sola vez: el propio archivo dice de quién lleva ya lo suyo. */
async function joinMonth(owner: string, month: string, from: string, more: Days): Promise<void> {
  const days = await readMonth(owner, month);
  const joined = (days[JOINED] as unknown as string[] | undefined) ?? [];
  if (joined.includes(from)) return;
  for (const [key, day] of Object.entries(more)) if (key !== JOINED) addInto((days[key] ??= emptyRecord(key)), day);
  days[JOINED] = [...joined, from] as unknown as DayRecord;
  await saveMonth(owner, month, days);
}

/** Un invitado pasa a su cuenta: su escucha se suma a la de la cuenta. */
export async function moveListening(fromOwner: string, toOwner: string): Promise<void> {
  if (!fromOwner || !toOwner || fromOwner === toOwner) return;
  await flushListening();
  const now = recent(toOwner);
  for (const day of Object.values(recent(fromOwner))) addInto((now[day.day] ??= emptyRecord(day.day)), day);
  together(() => {
    safeWrite(keyOf(toOwner), now);
    safeRemove(keyOf(fromOwner));
  });
  for (const month of filesHere('escucha', fromOwner)) {
    await joinMonth(toOwner, month, fromOwner, await readMonth(fromOwner, month));
    await dropFile('escucha', month, fromOwner);
  }
  window.dispatchEvent(new Event(LISTENING_EVENT));
}

/** Lo que `from` (él mismo, o un invitado suyo) tenía antes de la 2.0.4 en una base del motor web. `done` se anota a la vez que
 *  entra el mes en curso: no se suma dos veces. */
export async function adoptOldListening(owner: string, from: string, records: DayRecord[], done: () => void): Promise<void> {
  const old: Days = {};
  for (const record of records) if (record.day !== '*') addInto((old[record.day] ??= emptyRecord(record.day)), record);
  const current = monthOf(dayKeyOf(new Date()));
  for (const month of new Set(Object.keys(old).map(monthOf))) {
    if (month < current) await joinMonth(owner, month, from, Object.fromEntries(Object.entries(old).filter(([key]) => monthOf(key) === month)));
  }
  const now = recent(owner);
  for (const [key, day] of Object.entries(old)) if (monthOf(key) >= current) addInto((now[key] ??= emptyRecord(key)), day);
  together(() => {
    safeWrite(keyOf(owner), now);
    done();
  });
  window.dispatchEvent(new Event(LISTENING_EVENT));
}

// ------------------------------------------------------------
// Lo pendiente de guardar (por perfil y día)
// ------------------------------------------------------------

const pending = new Map<string, Map<string, DayRecord>>();

function bucket(owner: string, day: string): DayRecord {
  let days = pending.get(owner);
  if (!days) {
    days = new Map();
    pending.set(owner, days);
  }
  let record = days.get(day);
  if (!record) {
    record = emptyRecord(day);
    days.set(day, record);
  }
  return record;
}

function addInto(target: DayRecord, delta: DayRecord): void {
  target.s += delta.s;
  target.p += delta.p;
  for (const [key, v] of Object.entries(delta.songs)) {
    const cur = target.songs[key] ?? (target.songs[key] = { t: v.t, a: v.a, s: 0, p: 0 });
    cur.t = v.t || cur.t;
    cur.a = v.a || cur.a;
    cur.s += v.s;
    cur.p += v.p;
  }
  for (const field of ['lists', 'artists'] as const) {
    for (const [key, v] of Object.entries(delta[field])) {
      const cur = target[field][key] ?? (target[field][key] = { n: v.n, s: 0, p: 0 });
      cur.n = v.n || cur.n;
      cur.s += v.s;
      cur.p += v.p;
    }
  }
}

/** Guarda lo pendiente, sumado a lo que haya. */
export async function flushListening(): Promise<void> {
  if (pending.size === 0) return;
  const batch = [...pending.entries()];
  pending.clear();
  for (const [owner, days] of batch) {
    const now = recent(owner);
    for (const delta of days.values()) addInto((now[delta.day] ??= emptyRecord(delta.day)), delta);
    safeWrite(keyOf(owner), now);
    void closeMonths(owner).catch((error) => console.error('No se pudo cerrar el mes de escucha', error));
  }
  window.dispatchEvent(new Event(LISTENING_EVENT));
}

// ------------------------------------------------------------
// El seguimiento de lo que suena
// ------------------------------------------------------------

export interface PlaybackSample {
  owner: string | null | undefined;
  song: Pick<Song, 'id' | 'title' | 'artist' | 'fileName'>;
  /** Playlist desde la que suena, si es una. */
  list: { id: string; name: string } | null;
  time: number;
  duration: number;
  rate?: number;
}

interface Listen {
  owner: string;
  songId: string;
  key: string;
  title: string;
  artists: { key: string; name: string }[];
  artistLabel: string;
  list: { id: string; name: string } | null;
  listened: number;
  counted: boolean;
  lastMedia: number;
  /** Reloj del sistema en el último aviso; null tras una pausa. */
  lastWall: number | null;
}

let current: Listen | null = null;
let lastFlush = 0;

function startListen(sample: PlaybackSample & { owner: string }): Listen {
  const artists = splitArtists(sample.song.artist).map((name) => ({ key: foldName(name), name }));
  return {
    owner: sample.owner,
    songId: sample.song.id,
    key: songKey(sample.song),
    title: songTitle(sample.song as Song),
    artists,
    artistLabel: sample.song.artist && sample.song.artist !== UNKNOWN_ARTIST ? sample.song.artist : '',
    list: sample.list,
    listened: 0,
    counted: false,
    lastMedia: sample.time,
    lastWall: null,
  };
}

function credit(listen: Listen, seconds: number, plays: number): void {
  const record = bucket(listen.owner, dayKeyOf(new Date()));
  record.s += seconds;
  record.p += plays;
  const song = record.songs[listen.key] ?? (record.songs[listen.key] = { t: listen.title, a: listen.artistLabel, s: 0, p: 0 });
  song.s += seconds;
  song.p += plays;
  if (listen.list) {
    const list = record.lists[listen.list.id] ?? (record.lists[listen.list.id] = { n: listen.list.name, s: 0, p: 0 });
    list.n = listen.list.name || list.n;
    list.s += seconds;
    list.p += plays;
  }
  for (const artist of listen.artists) {
    const tally = record.artists[artist.key] ?? (record.artists[artist.key] = { n: artist.name, s: 0, p: 0 });
    tally.s += seconds;
    tally.p += plays;
  }
}

const TAKEN_KEY = 'frameEscuchaTanda';

/** Umbral de una reproducción: 30 s, o la mitad de una canción de menos de un minuto. */
export const playThreshold = (duration: number): number => (duration > 0 && duration < 60 ? Math.max(1, duration / 2) : PLAY_SECONDS);

export const listening = {
  /** En cada `timeupdate` del reproductor mientras suena. */
  tick(sample: PlaybackSample): void {
    const owner = sample.owner;
    if (!owner || !Number.isFinite(sample.time)) return;
    const now = performance.now();
    if (!current || current.songId !== sample.song.id || current.owner !== owner) {
      if (current) void flushListening();
      current = startListen({ ...sample, owner });
    }
    if (sample.list?.id !== current.list?.id) current.list = sample.list;
    const listen = current;
    if (listen.lastWall !== null) {
      const media = sample.time - listen.lastMedia;
      const wall = ((now - listen.lastWall) / 1000) * Math.max(0.25, sample.rate ?? 1);
      // Hacia atrás o más rápido que el reloj: el usuario movió la barra.
      if (media > 0 && media <= wall + SLACK_SECONDS) {
        listen.listened += media;
        let plays = 0;
        if (!listen.counted && listen.listened >= playThreshold(sample.duration)) {
          listen.counted = true;
          plays = 1;
        }
        credit(listen, media, plays);
      }
    }
    listen.lastMedia = sample.time;
    listen.lastWall = now;
    if (Date.now() - lastFlush > FLUSH_EVERY_MS) {
      lastFlush = Date.now();
      void flushListening();
    }
  },

  /** Android entrega lo que sonó sin la página por tandas, y repite la que no se le confirmó. ¿Es nueva? Queda apuntada. */
  taking(batch: string): boolean {
    if (safeRead<string>(TAKEN_KEY, '') === batch) return false;
    safeWrite(TAKEN_KEY, batch);
    return true;
  },

  /**
   * Lo que sonó sin que el reproductor avisara (Android con Frame cerrada u oculta: lo apunta el motor de
   * música y llega al volver). Se acredita de una vez; si es la canción que sigue sonando, es la misma escucha.
   */
  heard(sample: Omit<PlaybackSample, 'time' | 'rate'>, seconds: number, done: boolean): void {
    const owner = sample.owner;
    if (!owner || !(seconds > 0)) return;
    if (!current || current.songId !== sample.song.id || current.owner !== owner) current = startListen({ ...sample, owner, time: 0 });
    const listen = current;
    listen.listened += seconds;
    const plays = !listen.counted && listen.listened >= playThreshold(sample.duration) ? 1 : 0;
    if (plays) listen.counted = true;
    credit(listen, seconds, plays);
    // Terminó: la próxima es otra escucha. Si sigue sonando, el reproductor continúa desde donde vaya.
    if (done) current = null;
    else listen.lastWall = null;
    void flushListening();
  },

  /** Pausa (o el audio se detuvo): lo que pase hasta reanudar no cuenta. */
  pause(): void {
    if (current) current.lastWall = null;
    void flushListening();
  },

  /** La canción terminó: la próxima vez que suene (aunque sea ella) es otra escucha. */
  ended(): void {
    current = null;
    void flushListening();
  },
};

let guardsInstalled = false;
/** Guarda al ocultarse o cerrarse la ventana. */
export function installListeningGuards(): void {
  if (guardsInstalled || typeof window === 'undefined') return;
  guardsInstalled = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushListening();
  });
  window.addEventListener('pagehide', () => void flushListening());
}

// ------------------------------------------------------------
// Lectura: periodos y resúmenes
// ------------------------------------------------------------

export type ListeningPeriod = 'semana' | 'mes' | 'anio';

export function periodRange(period: ListeningPeriod, ref: Date): { from: Date; to: Date } {
  if (period === 'semana') return { from: startOfWeek(ref, { weekStartsOn: 1 }), to: endOfWeek(ref, { weekStartsOn: 1 }) };
  if (period === 'mes') return { from: startOfMonth(ref), to: endOfMonth(ref) };
  return { from: startOfYear(ref), to: endOfYear(ref) };
}

export interface RankedSong {
  key: string;
  title: string;
  artist: string;
  seconds: number;
  plays: number;
}

export interface RankedName {
  id: string;
  name: string;
  seconds: number;
  plays: number;
}

export interface ListeningSummary {
  seconds: number;
  plays: number;
  songs: RankedSong[];
  artists: RankedName[];
  lists: RankedName[];
  /** Por día (AAAA-MM-DD → segundos), con los días sin escucha incluidos. */
  days: { day: string; seconds: number; plays: number }[];
}

const bySeconds = <T extends { seconds: number; plays: number }>(a: T, b: T) => b.seconds - a.seconds || b.plays - a.plays;

export function summarizeRecords(records: DayRecord[], from?: Date, to?: Date): ListeningSummary {
  const merged = emptyRecord('');
  for (const record of records) addInto(merged, record);
  const days: ListeningSummary['days'] = [];
  if (from && to) {
    const byDay = new Map(records.map((r) => [r.day, r]));
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const key = dayKeyOf(d);
      const record = byDay.get(key);
      days.push({ day: key, seconds: record?.s ?? 0, plays: record?.p ?? 0 });
    }
  }
  return {
    seconds: merged.s,
    plays: merged.p,
    songs: Object.entries(merged.songs).map(([key, v]) => ({ key, title: v.t, artist: v.a, seconds: v.s, plays: v.p })).sort(bySeconds),
    artists: Object.entries(merged.artists).map(([id, v]) => ({ id, name: v.n, seconds: v.s, plays: v.p })).sort(bySeconds),
    lists: Object.entries(merged.lists).map(([id, v]) => ({ id, name: v.n, seconds: v.s, plays: v.p })).sort(bySeconds),
    days,
  };
}

/** Lo escuchado entre dos fechas (ambas incluidas), con lo pendiente ya guardado. */
export async function listeningBetween(owner: string, from: Date, to: Date): Promise<ListeningSummary> {
  await flushListening();
  const records = await readRange(owner, dayKeyOf(from), dayKeyOf(to));
  return summarizeRecords(records, from, to);
}

/** Desde que Frame lo mide (1.8.0). */
export async function listeningAllTime(owner: string): Promise<ListeningSummary> {
  await flushListening();
  return summarizeRecords(await readRange(owner, '0000', '9999'));
}

/**
 * Vuelve a leer cuando se guarda algo nuevo (con un respiro para no leer en
 * ráfaga). Sin perfil (p. ej. una ventana cerrada que pasa `null`) no lee ni
 * escucha, y conserva lo último para que el cierre no parpadee.
 */
export function useListening<T>(owner: string | null | undefined, read: (owner: string) => Promise<T>, deps: unknown[]): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    if (!owner) return;
    let alive = true;
    let timer: number | undefined;
    const load = () => {
      void read(owner)
        .then((v) => alive && setValue(v))
        .catch(() => undefined);
    };
    const onChange = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 400);
    };
    load();
    window.addEventListener(LISTENING_EVENT, onChange);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.removeEventListener(LISTENING_EVENT, onChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, ...deps]);
  return value;
}

/** La playlist más escuchada de los últimos `days` días (hoy incluido). */
export async function topPlaylist(owner: string, days = 7): Promise<RankedName | null> {
  const to = new Date();
  const summary = await listeningBetween(owner, addDays(to, -(days - 1)), to);
  return summary.lists[0] ?? null;
}

/** Id de la playlist de una ruta de reproducción («/playlists?id=…»). */
export function playlistIdFromHref(href: string | null | undefined): string | null {
  if (!href || !href.startsWith('/playlists')) return null;
  const query = href.split('?')[1] ?? '';
  return new URLSearchParams(query).get('id');
}

/** «1 reproducción», «12 reproducciones». */
export const playsText = (n: number): string => (n === 1 ? tr('1 reproducción') : tr('{n} reproducciones', { n: n.toLocaleString(intlLocale()) }));

/** «1 h 5 min», «12 min», «< 1 min» (el mismo formato que la duración de las playlists). */
export function formatListened(seconds: number): string {
  if (seconds > 0 && seconds < 60) return '< 1 min';
  return formatHoursMinutes(seconds / 60);
}
