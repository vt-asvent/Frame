import { useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { fileOf, saveFile } from '@/data/files';
import { edit } from '@/data/stored';
import { tr } from '@/lib/i18n';
import { IS_ANDROID } from '@/lib/platform';
import { draftSaved, draftWriter, dropDraft, takeRescue, type DraftWriter } from '@/lib/recording-draft';
import type { Recording } from '@/types';

// ============================================================
// La grabadora de voz: una sola, y fuera de las pantallas.
//
// El recuadro solo la enseña: cerrarlo no corta nada. El audio va llegando a su
// archivo mientras se graba (recording-draft.ts); al terminar ya está guardado y
// solo falta su ficha.
//
// Lo grabado se cuenta por el audio que llega, no por la hora: si la laptop se
// duerme a media clase, la noche no es grabación.
// ============================================================

export type StopReason = 'user' | 'max' | 'error';
type Phase = 'idle' | 'asking' | 'recording' | 'paused' | 'stopping' | 'ready' | 'saving';

/** Cada cuánto entrega audio el motor web. */
const TIMESLICE_MS = 1000;
/** Un silencio así entre dos entregas es el equipo dormido. */
const ASLEEP_MS = 10_000;
/** Más corta que esto no llega a ser audio útil. */
const MIN_MS = 1000;

interface Take {
  uid: string | null;
  id: string;
  mime: string;
  recordedAt: string;
  /** Lo grabado hasta la última entrega, y cuándo fue (`null`: en pausa o acabada). */
  ms: number;
  since: number | null;
  chunks: Blob[];
  writer: DraftWriter | null;
  /** El audio entero en su archivo. */
  stored: Promise<boolean>;
}

interface Snapshot {
  phase: Phase;
  recordedAt: string;
}

let now: Snapshot = { phase: 'idle', recordedAt: '' };
let take: Take | null = null;
let media: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let limitMs = Infinity;
let ticker = 0;
let closing = 0;
let why: StopReason = 'user';

const listeners = new Set<() => void>();
const set = (phase: Phase): void => {
  now = { phase, recordedAt: take?.recordedAt ?? '' };
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useRecorder = (): Snapshot => useSyncExternalStore(subscribe, () => now);

/** ¿Hay una grabación que se perdería al cerrar? (grabando, en pausa o sin su ficha todavía) */
export const isRecorderBusy = (): boolean => now.phase !== 'idle' && now.phase !== 'asking';
export const subscribeRecorder = subscribe;

/** Lo que se cuenta a quien enseña la grabadora. */
export interface RecorderNotice {
  /** `ready`: terminó y espera su ficha. `empty`: no se llegó a oír nada. `microphone`: no dieron el micrófono. */
  what: 'ready' | 'empty' | 'microphone' | 'rescued';
  reason?: StopReason;
  recordedAt?: string;
}
let tell: ((notice: RecorderNotice) => void) | null = null;
export const onRecorder = (listener: typeof tell): void => void (tell = listener);

/** Por dónde empieza el audio en cada formato: MP4 (AAC) se abre en cualquier reproductor; en Android, Opus pesa un tercio. */
function pickMime(): string {
  const wanted = IS_ANDROID
    ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
    : ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
  return wanted.find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) ?? '';
}
/** Voz, no música. 96 kb/s es lo mínimo que acepta el codificador AAC de Windows; Opus es nítido a 32. */
const bitsFor = (mime: string): number => (mime.startsWith('audio/mp4') ? 96_000 : IS_ANDROID ? 32_000 : 64_000);

/** Suma lo que pasó desde la última entrega. */
function count(t: Take): void {
  if (t.since === null) return;
  const gap = performance.now() - t.since;
  t.ms += gap > ASLEEP_MS ? TIMESLICE_MS : gap;
  t.since = performance.now();
}
/** Lo grabado hasta este instante (ms). */
export function recordedMs(): number {
  if (!take) return 0;
  return take.ms + (take.since === null ? 0 : Math.min(performance.now() - take.since, 2 * TIMESLICE_MS));
}

function release(): void {
  clearInterval(ticker);
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  media = null;
  // Android corta el micrófono a quien no está delante, salvo con su aviso puesto (RecordingService.kt).
  if (IS_ANDROID) void invoke('recording_guard', { on: false }).catch(() => undefined);
}

function finished(t: Take): void {
  clearTimeout(closing);
  if (take !== t || !['recording', 'paused', 'stopping'].includes(now.phase)) return; // ya se dio por terminada
  if (now.phase !== 'stopping') why = 'error'; // se paró sola
  t.since = null;
  release();
  if (t.chunks.length === 0 || t.ms < MIN_MS) {
    take = null;
    if (t.uid) void dropDraft(t.uid, t.id).catch((error) => console.error('No se pudo quitar una grabación vacía', error));
    set('idle');
    return tell?.({ what: 'empty' });
  }
  t.stored = (t.writer?.finish(t.ms) ?? Promise.reject(new Error('sin perfil'))).then(
    () => true,
    (error) => {
      console.error('La grabación no cabe todavía en el equipo', error);
      return false;
    }
  );
  set('ready');
  tell?.({ what: 'ready', reason: why, recordedAt: t.recordedAt });
}

/** Pide el micrófono y empieza. Si mientras tanto se cancela, el permiso que llegue tarde no graba nada. */
export async function startRecording(uid: string | null, maxMinutes: number): Promise<void> {
  if (now.phase !== 'idle') return;
  limitMs = maxMinutes * 60_000;
  why = 'user';
  set('asking');
  try {
    // El aviso de Android, antes que el micrófono: sin él, no lo daría en segundo plano.
    const got = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true } });
    if ((now.phase as Phase) !== 'asking') return got.getTracks().forEach((track) => track.stop());
    if (IS_ANDROID) await invoke('recording_guard', { on: true, title: tr('Grabando…') }).catch((error) => console.error('Sin aviso de grabación', error));
    stream = got;
    const mimeType = pickMime();
    const recorder = new MediaRecorder(got, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: bitsFor(mimeType) });
    const mime = recorder.mimeType || 'audio/webm';
    const t: Take = { uid, id: crypto.randomUUID(), mime, recordedAt: new Date().toISOString(), ms: 0, since: performance.now(), chunks: [], writer: null, stored: Promise.resolve(false) };
    if (uid) t.writer = draftWriter(uid, t);
    recorder.ondataavailable = ({ data }) => {
      count(t);
      if (!data?.size) return;
      t.chunks.push(data);
      t.writer?.add(data, t.ms); // también la última, que llega con la grabadora ya parada
    };
    recorder.onerror = (event) => {
      console.error('Error de la grabadora', event);
      stopRecording('error');
    };
    // Después de la última entrega. También si se para sola: lo grabado se conserva.
    recorder.onstop = () => finished(t);
    // Micrófono desenchufado a media clase.
    got.getAudioTracks().forEach((track) => (track.onended = () => stopRecording('error')));
    recorder.start(TIMESLICE_MS);
    take = t;
    media = recorder;
    ticker = window.setInterval(() => {
      if (recordedMs() >= limitMs) stopRecording('max');
      else if (now.phase === 'recording' && recorder.state === 'inactive') stopRecording('error');
    }, 500);
    set('recording');
  } catch (error) {
    console.error('No se pudo iniciar la grabación', error);
    release();
    take = null;
    if ((now.phase as Phase) !== 'asking') return;
    set('idle');
    tell?.({ what: 'microphone' });
  }
}

/** Cierra el recuadro antes de que den el micrófono: no se graba. */
export function cancelAsking(): void {
  if (now.phase === 'asking') set('idle');
}

export function togglePause(): void {
  if (!take || !media) return;
  if (media.state === 'recording') {
    count(take);
    take.since = null;
    media.pause();
    set('paused');
  } else if (media.state === 'paused') {
    media.resume();
    take.since = performance.now();
    set('recording');
  }
}

/** El tope se puede mover mientras se graba. */
export const setRecordingLimit = (minutes: number): void => void (limitMs = minutes * 60_000);

export function stopRecording(reason: StopReason): void {
  if (!take || !media || (now.phase !== 'recording' && now.phase !== 'paused')) return;
  why = reason;
  count(take);
  const t = take;
  set('stopping');
  // Con el micrófono desenchufado el motor ya la paró solo, y falta su última entrega: se la espera, pero no para siempre.
  closing = window.setTimeout(() => finished(t), 3000);
  if (media.state === 'inactive') return;
  try {
    media.stop();
  } catch (error) {
    console.error('No se pudo detener la grabación', error);
    finished(t);
  }
}

/**
 * Su dueño se va: cerró la sesión, o es un invitado que pasa a una cuenta. Deja de grabar y suelta el micrófono; lo grabado
 * queda como lo que se corta al cerrar Frame, y se le ofrece cuando vuelva.
 */
export async function leaveRecording(): Promise<void> {
  cancelAsking();
  const t = take;
  if (!t) return;
  stopRecording('user');
  while (take === t && now.phase === 'stopping') await new Promise((resolve) => setTimeout(resolve, 50));
  if (take !== t || now.phase !== 'ready') return; // no llegó a grabar nada, o se está guardando
  await t.stored;
  take = null;
  set('idle');
}

export type RecordingCard = Pick<Recording, 'name' | 'description' | 'importance' | 'kind' | 'courseId'>;

/** Una copia que la persona ve, en Documentos\Frame\Grabaciones. La hace el programa, de archivo a archivo. */
async function copyOut(uid: string, id: string, name: string): Promise<Pick<Recording, 'filePath' | 'fileFormat'>> {
  const copy = await invoke<{ path: string; format: string }>('save_recording', { from: `${uid}/${fileOf('grabacion', id, uid)?.path}`, fileName: name });
  return { filePath: copy.path, fileFormat: copy.format };
}

/** Abre esa copia, o su carpeta. Si no está (no cupo al guardar, llegó de otro equipo, la persona la movió), se hace otra vez. */
export async function openRecording(uid: string, recording: Recording, how: 'open_local_file' | 'reveal_recording'): Promise<void> {
  try {
    if (!recording.filePath) throw new Error('El archivo ya no está en el disco.');
    await invoke(how, { path: recording.filePath });
  } catch (error) {
    if (!/ya no está en el (disco|dispositivo)/.test(String(error)) || !fileOf('grabacion', recording.id, uid)) throw error;
    const copy = await copyOut(uid, recording.id, recording.name);
    edit(uid, 'recordings', (list) => list.map((r) => (r.id === recording.id ? { ...r, ...copy } : r)));
    await invoke(how, { path: copy.filePath });
  }
}

/** `saved`: está. `inside`: está dentro de Frame, pero no se pudo dejar el archivo en Documentos. `failed`: no cabe; sigue en memoria. */
export async function saveRecording(card: RecordingCard): Promise<'saved' | 'inside' | 'failed'> {
  const t = take;
  if (!t || now.phase !== 'ready' || !t.uid) return 'failed';
  set('saving');
  const { uid, id, mime } = t;
  let where: 'saved' | 'inside' | 'failed' = 'saved';
  // Lo escrito tiene que medir lo que se grabó. Si no, se guarda entero desde la memoria.
  const size = t.chunks.reduce((sum, chunk) => sum + chunk.size, 0);
  const whole =
    ((await t.stored) && (t.chunks.length === 0 || fileOf('grabacion', id, uid)?.size === size)) ||
    (await saveFile('grabacion', id, new Blob(t.chunks, { type: mime }), { who: uid }).then(
      () => true,
      () => false
    ));
  const recording: Recording = { ...card, id, recordedAt: t.recordedAt, durationSec: Math.max(1, Math.round(t.ms / 1000)), mimeType: mime };
  if (whole && isTauri()) {
    try {
      Object.assign(recording, await copyOut(uid, id, card.name));
    } catch (error) {
      console.error('La copia en Documentos no se pudo hacer', error);
      where = 'inside';
    }
  }
  if (!whole || !edit(uid, 'recordings', (list) => [...list, recording])) {
    set('ready');
    return 'failed';
  }
  draftSaved(uid, id);
  take = null;
  set('idle');
  return where;
}

/** La persona no la quiere: se va también del disco. */
export async function discardRecording(): Promise<void> {
  const t = take;
  if (!t || now.phase !== 'ready') return;
  await t.stored;
  if (t.uid) await dropDraft(t.uid, t.id);
  take = null;
  set('idle');
}

/** Al abrir Frame: lo que quedó sin guardar la última vez vuelve al mismo sitio. */
export async function rescueRecording(uid: string): Promise<void> {
  const draft = await takeRescue(uid);
  if (!draft || now.phase !== 'idle') return;
  take = { ...draft, uid, ms: Math.max(MIN_MS, draft.durationMs), since: null, chunks: [], writer: null, stored: Promise.resolve(true) };
  set('ready');
  tell?.({ what: 'rescued', recordedAt: draft.recordedAt });
}

// Una página nueva no está grabando. Si Android rehízo la pantalla a media grabación, su aviso se quedó puesto.
if (IS_ANDROID && isTauri()) void invoke('recording_guard', { on: false }).catch(() => undefined);
