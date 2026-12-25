import { IS_ANDROID } from '@/lib/platform';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { Mic, Pause, Play, Square, LoaderCircle, Clock, Settings, Trash2, EyeOff } from 'lucide-react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import SubjectPicker from '@/components/courses/SubjectPicker';
import EchoWord from '@/components/shared/EchoWord';
import RecordingLimitPicker from '@/components/recordings/RecordingLimitPicker';
import { clampLimit, loadRecordingLimit, sanitizeRecordingLimit } from '@/components/recordings/recording-limit';
import { useCourse } from '@/context/CourseContext';
import { deleteRecordingAudio, saveRecordingAudio } from '@/lib/music-db';
import { QUICK_RECORDING_EVENT } from '@/lib/quick-recording';
import { blobToBase64 } from '@/lib/file-save';
import { draftWriter, takeRescue, type DraftWriter } from '@/lib/recording-draft';
import { useToast } from '@/hooks/use-toast';
import type { Recording, RecordingImportance, RecordingKind } from '@/types';
import { ImportancePicker, KindPicker } from '@/components/recordings/RecordingPickers';
import NoteEditor from '@/components/temporizador/NoteEditor';
import { isRichNoteEmpty } from '@/lib/rich-note';
import { cn } from '@/lib/utils';
import {
  DEFAULT_RECORDING_SETTINGS,
  formatDuration,
  minutesLabel,
  saveRecordingSettings,
  setRecorderBusy,
  setRecorderFinisher,
  type RecordingSettings,
} from '@/lib/recordings';
import { dateLocale, tr, useLang } from '@/lib/i18n';

type Phase = 'confirm' | 'recording' | 'form' | 'saving';

const TIMESLICE_MS = 1000;
const TICK_MS = 250;
/** Una parte más corta que esto no llega a ser audio útil: se descarta. */
const MIN_PART_MS = 1000;

type StopReason = 'user' | 'max' | 'error';
type SegmentReason = StopReason | 'rotate' | 'rotate-fallback';

/** Contexto privado de cada grabadora: evita carreras entre el cierre de una
 *  parte y el arranque de la siguiente. */
interface SegmentCtx {
  /** El id que tendrán su audio y su ficha. */
  id: string;
  /** La copia que se va guardando en el equipo (sin perfil, no la hay). */
  draft: DraftWriter | null;
  startedAt: string;
  durationMs: number;
  reason: SegmentReason;
}

interface ActiveRecorder {
  recorder: MediaRecorder;
  ctx: SegmentCtx;
}

/** Parte ya cerrada, pendiente de convertirse en Recording. */
interface SegmentDraft {
  id: string;
  blob: Blob;
  /** Inicio real de esta parte concreta. */
  recordedAt: string;
  durationSec: number;
  audioPersisted: boolean;
  /** Pre-guardado en curso: descartar espera a que termine para no dejar restos. */
  persisting?: Promise<void>;
  /** Quita la copia de seguridad: ya se guardó o se descartó. */
  drop?: () => Promise<void>;
  saved: boolean;
}

interface PartSummary {
  id: string;
  recordedAt: string;
  durationSec: number;
}

// El MediaRecorder de WebView2 (Chromium) graba AAC en MP4 (.m4a, se abre en
// cualquier reproductor) y, si no puede, Opus en WebM. Frame guarda el archivo
// tal cual: no hace falta convertir nada.
const pickMimeType = (): string => {
  // Android prefiere Opus: guarda el archivo tal cual, y la voz pesa un tercio.
  const candidates = IS_ANDROID
    ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
    : ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c)) return c;
  }
  return '';
};

// Voz, no música: con estas tasas, 4 h de audio (el techo) pesan unos 170 MB en AAC y 115 MB en Opus. 96 kb/s es lo mínimo
// que acepta el codificador AAC de Windows. En Android, Opus a 32 kb/s ya es voz nítida (58 MB): el archivo viaja a Rust en
// base64, porque su puente no admite bytes en crudo, y esa copia ocupa otro tanto en memoria al guardar.
const audioBitsFor = (mime: string): number => (mime.startsWith('audio/mp4') ? 96_000 : IS_ANDROID ? 32_000 : 64_000);

/** Las cabeceras HTTP solo llevan ASCII: el nombre viaja como cadena JSON con
 *  todo lo que no sea ASCII imprimible (de « » a «~») escapado como \uXXXX, y
 *  Rust la lee tal cual. */
const asciiJson = (text: string): string =>
  JSON.stringify(text).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const autoNameFor = (iso: string) => {
  const date = iso ? new Date(iso) : new Date();
  return tr('Grabación {p}', { p: format(Number.isNaN(date.getTime()) ? new Date() : date, tr('d MMM HH:mm'), { locale: dateLocale() }) });
};

/** Rueda de la esquina superior izquierda del diálogo: el límite de la
 *  grabación, en horas y minutos. Las medidas del botón son exactas para que
 *  el icono quede simétrico a la X de cierre, que DialogContent pinta en
 *  `absolute right-4 top-4`. */
function RecordingSettingsPopover({
  settings,
  onChange,
  floor,
}: {
  settings: RecordingSettings;
  onChange: (patch: Partial<RecordingSettings>) => void;
  /** Grabando, el límite se puede alargar o acortar, pero nunca por debajo
   *  de lo ya grabado: cortaría en el acto. */
  floor?: number;
}) {
  // Grabando, acortar el límite pasa por valores de paso (bajar las horas
  // antes de subir los minutos) que el suelo dejaría a segundos del corte.
  // Por eso lo que acorta espera en borrador y rige al cerrar este ajuste;
  // lo que alarga rige al momento.
  const [draft, setDraft] = useState<number | null>(null);
  const latest = useRef({ draft, floor, onChange });
  latest.current = { draft, floor, onChange };

  const commit = useCallback(() => {
    const { draft: pending, floor: low, onChange: apply } = latest.current;
    if (pending === null) return;
    latest.current.draft = null;
    setDraft(null);
    apply({ maxMinutes: clampLimit(pending, low) });
  }, []);

  // Si el recuadro se cierra (o la grabación acaba) con el ajuste abierto,
  // lo pendiente no se pierde.
  useEffect(() => commit, [commit]);

  const change = (maxMinutes: number) => {
    if (floor !== undefined && maxMinutes < settings.maxMinutes) {
      setDraft(maxMinutes);
      return;
    }
    latest.current.draft = null;
    setDraft(null);
    onChange({ maxMinutes });
  };

  return (
    <Popover onOpenChange={(next) => !next && commit()}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={tr('Límite de grabación')}
          title={tr('Límite de grabación')}
          // Con el dedo, la zona que responde crece alrededor de la rueda sin
          // moverla del espejo de la X.
          className="absolute left-[13px] top-[13px] h-[22px] w-[22px] rounded-sm text-muted-foreground opacity-70 transition-opacity hover:bg-primary/10 hover:text-primary hover:opacity-100 [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-3"
        >
          <Settings className="h-4 w-4" />
        </Button>
      </PopoverTrigger>

      <PopoverContent align="start" side="bottom" sideOffset={8} className="w-72 space-y-3 p-4">
        <RecordingLimitPicker value={draft ?? settings.maxMinutes} floor={floor} onChange={change} />
        <p className="text-center text-[11px] text-muted-foreground">
          {draft !== null ? tr('El nuevo límite rige al cerrar este ajuste') : tr('Se detiene sola al llegar al límite')}
        </p>
      </PopoverContent>
    </Popover>
  );
}

/** Línea al pie de una cabecera a sangre: con margen a ambos lados, nunca de
 *  borde a borde del recuadro. */
function HeaderRule() {
  return <span aria-hidden className="pointer-events-none absolute inset-x-6 bottom-0 h-px bg-border" />;
}

/**
 * Grabadora de voz global (botón "Grabación" de la barra superior y atajo
 * Ctrl+Shift+F). Flujo: confirmación (Enter inicia) → recuadro mediano
 * centrado grabando automáticamente (pausar/reanudar/terminar) → formulario
 * con nombre, descripción, importancia y asignatura. Cerrar con la X en el
 * formulario guarda igual con el nombre automático: nada se pierde.
 *
 * En modo segmentado la sesión se parte en varias grabaciones correlativas:
 * cada corte abre la grabadora siguiente ANTES de cerrar la anterior, de modo
 * que la costura entre partes no deja hueco de audio.
 */
/**
 * Lo que hace la grabadora, para quien no ve su recuadro: la barra superior
 * lo usa para que el micrófono siga delatando una grabación en curso aunque
 * el recuadro esté cerrado.
 */
export type RecorderState = 'idle' | 'recording' | 'paused';

export default function RecordingDialog({
  open,
  onOpenChange,
  onStateChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStateChange?: (state: RecorderState) => void;
}) {
  const { courses, addRecording, userProfile } = useCourse();
  const { toast } = useToast();

  const [phase, setPhase] = useState<Phase>('confirm');
  const [elapsed, setElapsed] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [parts, setParts] = useState<PartSummary[]>([]);
  const [totalDuration, setTotalDuration] = useState(0);
  const [saveProgress, setSaveProgress] = useState<{ current: number; total: number } | null>(null);
  const [settings, setSettings] = useState<RecordingSettings>(DEFAULT_RECORDING_SETTINGS);

  // Formulario post-grabación
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [importance, setImportance] = useState<RecordingImportance>('media');
  const [kind, setKind] = useState<RecordingKind>('explicacion');
  const [courseId, setCourseId] = useState<string>('none');

  const settingsRef = useRef(settings);
  const streamRef = useRef<MediaStream | null>(null);
  const activeRef = useRef<ActiveRecorder | null>(null);
  const mimeRef = useRef<string>('audio/webm');
  const segmentsRef = useRef<SegmentDraft[]>([]);
  const sessionStartedAtRef = useRef<string>('');

  // Cronómetro: solo cuenta el tiempo realmente grabado.
  const clockStartRef = useRef(0);
  const segAccumMsRef = useRef(0);
  const closedMsRef = useRef(0);

  // Guardas de concurrencia.
  const rotatingRef = useRef(false);
  const stoppingRef = useRef(false);
  const stopReasonRef = useRef<StopReason>('user');
  const finishedRef = useRef(false);
  const unmountedRef = useRef(false);
  const savingRef = useRef(false);

  // Único setTimeout del componente (aviso efímero de corte).
  const rotationNoticeRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Indirecciones para romper los ciclos entre callbacks del motor.
  const beginSegmentRef = useRef<() => void>(() => {});
  const finalizeSegmentRef = useRef<(chunks: Blob[], ctx: SegmentCtx) => void>(() => {});
  const stopSessionRef = useRef<(reason: StopReason) => void>(() => {});

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const uidRef = useRef(userProfile?.id);
  uidRef.current = userProfile?.id;
  /** Alguien (la despedida de Frame) espera a que se guarde. */
  const finishRef = useRef<((saved: boolean) => void) | null>(null);

  // Los ajustes se recargan al abrir un recuadro nuevo. Sin perfil (invitado)
  // se conservan en memoria: no hay dónde persistirlos. Reabrirlo con una
  // grabación en curso no relee nada: el límite que rige es el de memoria,
  // que puede llevar un cambio hecho en vivo que el disco no llegó a guardar.
  useEffect(() => {
    if (!open || !userProfile?.id || phaseRef.current !== 'confirm') return;
    const stored = loadRecordingLimit(userProfile.id);
    settingsRef.current = stored;
    setSettings(stored);
  }, [open, userProfile?.id]);

  // Cualquier minuto entre 1 y 4 h vale. El tick lee settingsRef en cada
  // vuelta, así que un cambio en plena grabación rige desde ese instante.
  const updateSettings = useCallback(
    (patch: Partial<RecordingSettings>) => {
      const next = sanitizeRecordingLimit({ ...settingsRef.current, ...patch });
      settingsRef.current = next;
      saveRecordingSettings(userProfile?.id, next);
      setSettings(next);
    },
    [userProfile?.id]
  );

  const clearRotationNotice = useCallback(() => {
    if (rotationNoticeRef.current) {
      clearTimeout(rotationNoticeRef.current);
      rotationNoticeRef.current = null;
    }
  }, []);

  const releaseStream = useCallback(() => {
    const active = activeRef.current;
    if (active) active.recorder.ondataavailable = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    activeRef.current = null;
  }, []);

  const resetAll = useCallback(() => {
    clearRotationNotice();
    setPhase('confirm');
    setElapsed(0);
    setIsPaused(false);
    setParts([]);
    setTotalDuration(0);
    setSaveProgress(null);
    setName('');
    setDescription('');
    setImportance('media');
    setKind('explicacion');
    setCourseId('none');
    segmentsRef.current = [];
    closedMsRef.current = 0;
    segAccumMsRef.current = 0;
    rotatingRef.current = false;
    stoppingRef.current = false;
    finishedRef.current = false;
    savingRef.current = false;
  }, [clearRotationNotice]);

  // Cierre de la sesión completa: el micrófono se suelta AQUÍ, nunca antes de
  // que el último onstop haya volcado sus bytes.
  const finishSession = useCallback(
    (reason: StopReason) => {
      if (finishedRef.current) return;
      finishedRef.current = true;

      releaseStream();
      clearRotationNotice();
      stoppingRef.current = false;
      rotatingRef.current = false;
      segAccumMsRef.current = 0;

      const segments = segmentsRef.current;
      if (segments.length === 0) {
        toast({
          variant: 'destructive',
          title: tr('Grabación vacía'),
          description: tr('No se capturó audio suficiente. Inténtalo de nuevo.'),
        });
        onOpenChange(false);
        resetAll();
        return;
      }

      setParts(segments.map((s) => ({ id: s.id, recordedAt: s.recordedAt, durationSec: s.durationSec })));
      setTotalDuration(segments.reduce((acc, s) => acc + s.durationSec, 0));
      setName((prev) => prev || autoNameFor(sessionStartedAtRef.current));
      setPhase('form');

      if (reason === 'max') {
        toast({
          title: tr('Límite de grabación alcanzado'),
          description: tr('Se detuvo al llegar a {minutesLabel}. Ya puedes guardarla.', { minutesLabel: minutesLabel(settingsRef.current.maxMinutes) }),
        });
      } else if (reason === 'error') {
        toast({
          variant: 'destructive',
          title: tr('La grabación se interrumpió'),
          description: tr('Se conserva todo lo grabado hasta el fallo.'),
        });
      }
    },
    [clearRotationNotice, onOpenChange, releaseStream, resetAll, toast]
  );

  const finalizeSegment = useCallback(
    (chunks: Blob[], ctx: SegmentCtx) => {
      const blob = new Blob(chunks, { type: mimeRef.current });

      // Parada imprevista: la duración sale del reloj del segmento, que sigue
      // siendo válido porque nadie lo ha reiniciado todavía.
      if (ctx.durationMs === 0 && blob.size > 0) {
        const live = clockStartRef.current > 0 ? Date.now() - clockStartRef.current : 0;
        ctx.durationMs = Math.max(0, segAccumMsRef.current + live);
        if (ctx.reason === 'user') ctx.reason = 'error';
      }

      if (blob.size > 0 && ctx.durationMs >= MIN_PART_MS) {
        const segment: SegmentDraft = {
          id: ctx.id,
          blob,
          recordedAt: ctx.startedAt,
          durationSec: Math.max(1, Math.round(ctx.durationMs / 1000)),
          audioPersisted: false,
          drop: ctx.draft?.drop,
          saved: false,
        };
        segmentsRef.current.push(segment);
        // Los bytes quedan a salvo en IndexedDB en cuanto la parte cierra, sin
        // esperar al formulario (put es idempotente con el guardado final).
        // Con el audio entero dentro sobran los trozos; si no cupo, se quedan.
        ctx.draft?.flush(ctx.durationMs);
        segment.persisting = saveRecordingAudio(segment.id, segment.blob)
          .then(() => {
            segment.audioPersisted = true;
            void ctx.draft?.complete(ctx.durationMs);
          })
          .catch((e) => console.error('No se pudo pre-guardar la parte', e));
      } else {
        void ctx.draft?.drop();
        // Parte descartada: sus ms no deben seguir contando en el cronómetro.
        closedMsRef.current = Math.max(0, closedMsRef.current - ctx.durationMs);
      }

      if (unmountedRef.current) return;

      if (ctx.reason === 'rotate') return; // la parte siguiente ya está grabando
      if (ctx.reason === 'rotate-fallback') {
        if (stoppingRef.current) finishSession(stopReasonRef.current);
        else beginSegmentRef.current();
        return;
      }
      finishSession(ctx.reason);
    },
    [finishSession]
  );

  // Cada parte necesita su PROPIA grabadora con chunks privados: en webm solo
  // el primer chunk lleva la cabecera EBML, así que trocear un array común
  // produciría partes irreproducibles.
  const buildRecorder = useCallback((stream: MediaStream): ActiveRecorder => {
    const mime = pickMimeType();
    const audioBitsPerSecond = audioBitsFor(mime);
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond } : { audioBitsPerSecond });
    mimeRef.current = recorder.mimeType || 'audio/webm';

    const chunks: Blob[] = [];
    const ctx: SegmentCtx = { id: crypto.randomUUID(), draft: null, startedAt: new Date().toISOString(), durationMs: 0, reason: 'user' };
    const uid = uidRef.current;
    if (uid) ctx.draft = draftWriter({ id: ctx.id, uid, mime: mimeRef.current, recordedAt: ctx.startedAt });

    recorder.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      chunks.push(e.data);
      const live = recorder.state === 'recording' ? Date.now() - clockStartRef.current : 0;
      ctx.draft?.add(e.data, segAccumMsRef.current + live);
    };
    recorder.onerror = (e) => {
      console.error('Error del MediaRecorder', e);
      stopSessionRef.current('error');
    };
    recorder.onstop = () => finalizeSegmentRef.current(chunks, ctx);

    return { recorder, ctx };
  }, []);

  const adoptRecorder = useCallback((active: ActiveRecorder) => {
    activeRef.current = active;
    segAccumMsRef.current = 0;
    clockStartRef.current = Date.now();
    rotatingRef.current = false;
    setIsPaused(false);
  }, []);

  const beginSegment = useCallback(() => {
    if (unmountedRef.current) return;
    const stream = streamRef.current;
    if (!stream) {
      finishSession('error');
      return;
    }
    try {
      const active = buildRecorder(stream);
      active.recorder.start(TIMESLICE_MS);
      adoptRecorder(active);
    } catch (e) {
      console.error('No se pudo abrir una nueva parte', e);
      finishSession('error');
    }
  }, [adoptRecorder, buildRecorder, finishSession]);


  const stopSession = useCallback(
    (reason: StopReason) => {
      if (stoppingRef.current || finishedRef.current) return;
      stoppingRef.current = true;
      stopReasonRef.current = reason;

      const active = activeRef.current;
      if (!active || active.recorder.state === 'inactive') {
        // Con una rotación secuencial en vuelo, el onstop pendiente cerrará la
        // sesión en vez de abrir otra parte.
        if (!rotatingRef.current) finishSession(reason);
        return;
      }

      const live = active.recorder.state === 'recording' ? Date.now() - clockStartRef.current : 0;
      active.ctx.durationMs = segAccumMsRef.current + live;
      closedMsRef.current += active.ctx.durationMs;
      active.ctx.reason = reason;
      try {
        active.recorder.stop();
      } catch (e) {
        console.error('No se pudo detener la grabación', e);
        finishSession(reason);
      }
    },
    [finishSession]
  );

  useEffect(() => {
    beginSegmentRef.current = beginSegment;
  }, [beginSegment]);
  useEffect(() => {
    finalizeSegmentRef.current = finalizeSegment;
  }, [finalizeSegment]);
  useEffect(() => {
    stopSessionRef.current = stopSession;
  }, [stopSession]);

  // Tick único: cronómetro + los dos cortes automáticos. Se evalúan sobre el
  // tiempo REALMENTE grabado, así la pausa no necesita reprogramar nada y no
  // quedan temporizadores sueltos que limpiar.
  useEffect(() => {
    if (phase !== 'recording') return;
    const id = setInterval(() => {
      const active = activeRef.current;
      const live = active?.recorder.state === 'recording' ? Date.now() - clockStartRef.current : 0;
      const segMs = segAccumMsRef.current + live;
      // Al cortar, los ms de la parte cerrada ya están en closedMsRef: hasta
      // que la parte siguiente se adopta, el tramo vivo no se vuelve a sumar.
      const cutting = rotatingRef.current || stoppingRef.current;
      const totalMs = closedMsRef.current + (cutting ? 0 : segMs);

      setElapsed(Math.floor(totalMs / 1000));

      if (cutting) return;
      const s = settingsRef.current;
      if (totalMs >= s.maxMinutes * 60_000) {
        stopSessionRef.current('max');
        return;
      }
    }, TICK_MS);
    return () => clearInterval(id);
  }, [phase]);

  // Al desmontar: ni micrófono abierto, ni temporizadores, ni handlers zombis.
  useEffect(() => {
    // En React.StrictMode el efecto se monta, desmonta y vuelve a montar: si
    // la guarda no se rearma, el segundo montaje nace ya marcado como muerto.
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (rotationNoticeRef.current) {
        clearTimeout(rotationNoticeRef.current);
        rotationNoticeRef.current = null;
      }
      const active = activeRef.current;
      try {
        if (active && active.recorder.state !== 'inactive') active.recorder.stop();
      } catch (e) {
        console.error('No se pudo detener la grabación al desmontar', e);
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      activeRef.current = null;
    };
  }, []);

  const startingRef = useRef(false);
  const startRecording = useCallback(async () => {
    if (startingRef.current || streamRef.current) return;
    startingRef.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: true },
      });
      startingRef.current = false;
      if (streamRef.current) {
        // Llegó un segundo permiso mientras ya se grababa: se suelta sin usar.
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      // Micrófono desenchufado a media clase: se cierra conservando lo grabado.
      stream.getAudioTracks().forEach((track) => {
        track.onended = () => stopSessionRef.current('error');
      });
      streamRef.current = stream;
      segmentsRef.current = [];
      closedMsRef.current = 0;
      segAccumMsRef.current = 0;
      rotatingRef.current = false;
      stoppingRef.current = false;
      finishedRef.current = false;
      sessionStartedAtRef.current = new Date().toISOString();
      setElapsed(0);
      setParts([]);
      setTotalDuration(0);
      setIsPaused(false);
      setPhase('recording');
      beginSegment();
    } catch (e) {
      startingRef.current = false;
      console.error('No se pudo iniciar la grabación', e);
      toast({
        variant: 'destructive',
        title: tr('Micrófono no disponible'),
        description: tr(IS_ANDROID ? 'Frame no pudo acceder al micrófono. Revísalo en Ajustes de Android → Aplicaciones → Frame → Permisos.' : 'Frame no pudo acceder al micrófono de tu laptop. Revisa los permisos de Windows.'),
      });
      onOpenChange(false);
    }
  }, [beginSegment, onOpenChange, toast]);

  // Atajo Ctrl+Shift+F: la cabecera abre el diálogo y pide empezar YA, sin
  // pasar por la confirmación. Si ya se está grabando, no hace nada.
  useEffect(() => {
    const handleQuick = () => {
      if (phaseRef.current === 'confirm') void startRecording();
    };
    window.addEventListener(QUICK_RECORDING_EVENT, handleQuick);
    return () => window.removeEventListener(QUICK_RECORDING_EVENT, handleQuick);
  }, [startRecording]);

  // El estado real se lee del propio recorder, nunca de isPaused: así el tick
  // no depende del estado de React y el intervalo no se recrea al pausar.
  const togglePause = useCallback(() => {
    const active = activeRef.current;
    if (!active || rotatingRef.current || stoppingRef.current) return;
    if (active.recorder.state === 'recording') {
      active.recorder.pause();
      segAccumMsRef.current += Date.now() - clockStartRef.current;
      setIsPaused(true);
    } else if (active.recorder.state === 'paused') {
      active.recorder.resume();
      clockStartRef.current = Date.now();
      setIsPaused(false);
    }
  }, []);

  const doSave = useCallback(async () => {
    const segments = segmentsRef.current;
    if (segments.length === 0 || savingRef.current) return;
    savingRef.current = true;
    setPhase('saving');

    const total = segments.length;
    const sessionId = crypto.randomUUID();
    const base = name.trim() || autoNameFor(sessionStartedAtRef.current);

    try {
      // En serie a propósito: cada parte escribe su archivo en disco y en
      // paralelo competirían por él.
      for (let i = 0; i < total; i++) {
        const segment = segments[i];
        setSaveProgress({ current: i + 1, total });
        if (segment.saved) continue; // reintento tras un fallo: no duplicar

        const finalName = total > 1 ? tr('{base} (Parte {p})', { base, p: i + 1 }) : base;
        const recording: Recording = {
          id: segment.id,
          name: finalName,
          description: isRichNoteEmpty(description) ? undefined : description.trim(),
          importance,
          kind,
          recordedAt: segment.recordedAt,
          courseId: courseId === 'none' ? null : courseId,
          durationSec: segment.durationSec,
          mimeType: mimeRef.current,
          ...(total > 1 ? { sessionId, partIndex: i + 1, partCount: total } : {}),
        };

        // 1) Audio dentro de la app (IndexedDB). Si no cabe, aún queda el archivo.
        await segment.persisting;
        if (!segment.audioPersisted) {
          segment.audioPersisted = await saveRecordingAudio(segment.id, segment.blob).then(() => true, () => false);
        }

        // 2) Archivo permanente en disco (Documentos\Frame\Grabaciones).
        if (isTauri()) {
          try {
            // Los bytes van en crudo: con 4 h de audio, la cadena en base64 y sus copias para el IPC duplicaban la
            // memoria. El puente de Android no los transporta, y allí no queda otra.
            const saved = await (IS_ANDROID
              ? invoke<{ path: string; format: string }>('save_recording', { fileName: finalName, dataBase64: await blobToBase64(segment.blob) })
              : invoke<{ path: string; format: string }>('save_recording', await segment.blob.arrayBuffer(), {
                  headers: {
                    'Frame-File-Name': asciiJson(finalName),
                    'Frame-Ext': mimeRef.current.startsWith('audio/mp4') ? 'm4a' : 'webm',
                  },
                }));
            recording.filePath = saved.path;
            recording.fileFormat = saved.format;
          } catch (e) {
            console.error('save_recording falló', e);
            // Antes solo iba a la consola: el estudiante creía tener el archivo en su
            // carpeta de Grabaciones y no estaba.
            if (segment.audioPersisted) toast({
              variant: 'destructive',
              title: tr('No se pudo guardar el archivo en el disco'),
              description: tr('La grabación está a salvo dentro de Frame. Puedes descargarla desde su ficha.'),
              duration: 10000,
            });
          }
        }

        // Ni dentro ni fuera: sin ficha. El audio sigue en memoria y el recuadro, abierto.
        if (!segment.audioPersisted && !recording.filePath) throw new Error('sin espacio');

        if (!addRecording(recording)) throw new Error('sin espacio');
        segment.saved = true;
        void segment.drop?.();
      }

      const courseName = courseId !== 'none' ? courses.find((c) => c.id === courseId)?.name : null;
      toast({
        title: total > 1 ? tr('Grabación guardada en {total} partes', { total }) : tr('Grabación guardada'),
        description: courseName ? tr('"{base}" quedó en {courseName}.', { base, courseName }) : tr('"{base}" quedó en Inicio.', { base }),
      });
      onOpenChange(false);
      resetAll();
    } catch (e) {
      console.error('No se pudo guardar la grabación', e);
      savingRef.current = false;
      setSaveProgress(null);
      finishRef.current?.(false); // quien esperaba para cerrar, que no cierre
      finishRef.current = null;
      setPhase('form');
      toast({
        variant: 'destructive',
        title: tr('Error al guardar'),
        description: tr('No se pudo guardar el audio. Inténtalo de nuevo.'),
      });
    }
  }, [addRecording, courseId, courses, description, importance, kind, name, onOpenChange, resetAll, toast]);

  // Descartar: el audio ya estaba pre-guardado en IndexedDB (por si la app se
  // cerraba de golpe), así que descartarlo es BORRARLO también de ahí. Nada en
  // disco todavía: el archivo solo se escribe al guardar.
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discardRecording = useCallback(async () => {
    const segments = segmentsRef.current;
    await Promise.all(
      segments.map(async (segment) => {
        await segment.persisting?.catch(() => undefined);
        await deleteRecordingAudio(segment.id).catch((e) => console.error('No se pudo borrar el audio descartado', e));
        await segment.drop?.();
      })
    );
    setConfirmDiscard(false);
    toast({ title: tr('Grabación descartada'), description: tr(IS_ANDROID ? 'El audio se eliminó definitivamente del dispositivo.' : 'El audio se eliminó definitivamente de tu equipo.') });
    onOpenChange(false);
    resetAll();
  }, [onOpenChange, resetAll, toast]);

  // El estado de la grabadora, hacia fuera (el micrófono de la barra).
  useEffect(() => {
    onStateChange?.(phase === 'recording' ? (isPaused ? 'paused' : 'recording') : 'idle');
  }, [isPaused, onStateChange, phase]);

  // Y hacia el actualizador: con una grabación a medias no se reinicia. Cuenta
  // también el formulario: hasta guardarla, la grabación no figura en ninguna
  // parte de Frame.
  useEffect(() => {
    setRecorderBusy(phase !== 'confirm');
  }, [phase]);
  useEffect(() => () => setRecorderBusy(false), []);

  // Si la grabación termina sola (el tope de duración) mientras el recuadro
  // está cerrado, el formulario de guardar se abre sin esperar: el audio no
  // puede quedar pendiente sin que el usuario se entere.
  useEffect(() => {
    if (phase === 'form' && !open && !finishRef.current) onOpenChange(true);
  }, [onOpenChange, open, phase]);

  // «Guardar y cerrar» desde la despedida de Frame: termina, guarda y contesta.
  const doSaveRef = useRef(doSave);
  doSaveRef.current = doSave;
  useEffect(() => {
    setRecorderFinisher(
      () =>
        new Promise<boolean>((resolve) => {
          if (phaseRef.current === 'confirm') return resolve(true);
          finishRef.current = resolve;
          if (phaseRef.current === 'recording') stopSessionRef.current('user');
          else if (phaseRef.current === 'form') void doSaveRef.current();
        })
    );
    return () => setRecorderFinisher(null);
  }, []);
  useEffect(() => {
    if (!finishRef.current) return;
    if (phase === 'form') void doSaveRef.current();
    else if (phase === 'confirm') {
      finishRef.current(true);
      finishRef.current = null;
    }
  }, [phase]);

  // Lo que se quedó sin guardar la última vez vuelve al mismo formulario.
  useEffect(() => {
    const uid = userProfile?.id;
    if (!uid) return;
    let alive = true;
    void takeRescue(uid)
      .then((found) => {
        if (!alive || !found || phaseRef.current !== 'confirm') return;
        const durationSec = Math.max(1, Math.round(found.durationMs / 1000));
        mimeRef.current = found.mime;
        sessionStartedAtRef.current = found.recordedAt;
        finishedRef.current = true;
        segmentsRef.current = [{ id: found.id, blob: found.blob, recordedAt: found.recordedAt, durationSec, audioPersisted: true, drop: found.drop, saved: false }];
        setParts([{ id: found.id, recordedAt: found.recordedAt, durationSec }]);
        setTotalDuration(durationSec);
        setName(autoNameFor(found.recordedAt));
        setPhase('form');
        toast({ title: tr('Hay una grabación sin guardar'), description: tr('Frame se cerró antes de guardarla. Ponle nombre y guárdala, o descártala.') });
      })
      .catch((e) => console.error('No se pudo mirar si quedó una grabación sin guardar', e));
    return () => {
      alive = false;
    };
  }, [toast, userProfile?.id]);

  // Cerrar el recuadro ya no corta nada:
  //  · grabando → el recuadro se oculta y la grabación SIGUE; el micrófono
  //    de la barra superior avisa de que está en curso y la reabre;
  //  · en el formulario → guarda con lo que haya (nombre automático incluido).
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        // Reabrir durante una grabación (o con el formulario pendiente)
        // vuelve a ella; solo un recuadro nuevo empieza de cero.
        if (phase === 'confirm') resetAll();
        onOpenChange(true);
        return;
      }
      if (phase === 'recording') {
        onOpenChange(false);
        return;
      }
      if (phase === 'form') {
        void doSave();
        return; // doSave cierra al terminar
      }
      if (phase === 'saving') return; // no interrumpir la escritura
      onOpenChange(false);
      resetAll();
    },
    [doSave, onOpenChange, phase, resetAll, stopSession]
  );

  const lang = useLang();
  const recordedAtLabel = useMemo(() => {
    if (!sessionStartedAtRef.current || phase === 'confirm') return '';
    const date = new Date(sessionStartedAtRef.current);
    return Number.isNaN(date.getTime())
      ? ''
      : format(date, tr('EEEE d \'de\' MMMM · HH:mm'), { locale: dateLocale() });
    // `lang` no se lee dentro: renueva la fecha al cambiar de idioma.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, lang]);

  const isMultiPart = parts.length > 1;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {/* El formulario de guardar necesita más ancho que el de grabar: los
          mini-recuadros de asignaturas van en rejilla. */}
      <DialogContent
        className={cn(
          phase === 'form' || phase === 'saving' ? 'overflow-hidden sm:max-w-2xl' : 'sm:max-w-md'
        )}
      >
        {phase === 'confirm' && (
          <>
            <div className="relative -mx-6 -mt-6 mb-2 overflow-hidden px-6 pb-4 pt-6">
              <EchoWord word={tr('Grabar')} />
              <DialogHeader className="relative">
                <DialogTitle className="text-center text-xl font-bold text-primary">{tr('Grabación')}</DialogTitle>
                <DialogDescription className="text-center text-xs">{tr(IS_ANDROID ? 'Micrófono del dispositivo' : 'Micrófono del equipo')}</DialogDescription>
              </DialogHeader>
              <HeaderRule />
            </div>
            <div className="flex flex-col items-center gap-2 py-2">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 border border-primary/40">
                <Mic className="h-7 w-7 text-primary" />
              </div>
              <p className="text-center text-[10px] text-muted-foreground">
                {tr('Máximo')}{' '}{minutesLabel(settings.maxMinutes)}
              </p>
            </div>
            <DialogFooter className="sm:justify-center gap-2">
              <Button variant="gris" onClick={() => handleOpenChange(false)}>
                {tr('Cancelar')}
              </Button>
              {/* autoFocus: con Ctrl+Shift+F basta presionar Enter para empezar */}
              <Button autoFocus onClick={() => void startRecording()}>
                <Mic className="mr-2 h-4 w-4" />
                {tr('Iniciar grabación')}
              </Button>
            </DialogFooter>
          </>
        )}

        {phase === 'recording' && (
          <>
            <DialogHeader>
              <DialogTitle className="text-center text-xl font-bold text-primary">
                {isPaused ? tr('Grabación en pausa') : tr('Grabando…')}
              </DialogTitle>
            </DialogHeader>
            <div className="flex flex-col items-center gap-4 py-3">
              <div className="relative flex h-20 w-20 items-center justify-center">
                {!isPaused && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500/30 motion-reduce:animate-none" />
                )}
                <div
                  className={cn(
                    'flex h-16 w-16 items-center justify-center rounded-full border',
                    isPaused
                      ? 'bg-muted border-border text-muted-foreground'
                      : 'bg-red-500/15 border-red-500/50 text-red-500'
                  )}
                >
                  <Mic className="h-7 w-7" />
                </div>
              </div>
              <p className="font-headline text-4xl font-bold tabular-nums text-foreground">
                {formatDuration(elapsed)}
              </p>


              <div className="flex gap-3">
                <Button variant="fantasma" className="w-32" onClick={togglePause}>
                  {isPaused ? <Play className="mr-2 h-4 w-4" /> : <Pause className="mr-2 h-4 w-4" />}
                  {isPaused ? tr('Reanudar') : tr('Pausar')}
                </Button>
                <Button
                  className="w-32 bg-red-600 text-white hover:bg-red-700"
                  onClick={() => stopSession('user')}
                >
                  <Square className="mr-2 h-4 w-4" />
                  {tr('Terminar')}
                </Button>
              </div>
              <p className="text-[10px] text-muted-foreground">
                {tr('Máximo')}{' '}{minutesLabel(settings.maxMinutes)}
              </p>
              <p className="flex items-center gap-1.5 rounded-full bg-muted/60 px-3 py-1 text-[10px] text-muted-foreground">
                <EyeOff className="h-3 w-3" />
                {tr('Puedes cerrar este recuadro: la grabación sigue.')}
              </p>
            </div>
          </>
        )}

        {(phase === 'form' || phase === 'saving') && (
          <>
            {/* Cabecera: qué se grabó, cuándo y cuánto dura. Sin degradado: el
                eco basta para darle vida. */}
            <div className="relative -mx-6 -mt-6 mb-1 overflow-hidden rounded-t-lg px-6 pb-5 pt-6">
              <EchoWord word={tr('Guardar')} />
              {/* Icono · título · hueco · X. La duración va centrada en el hueco
                  que queda entre el final de «Guardar grabación» y la X. */}
              <div className="relative flex items-center">
                <div className="mr-4 flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-primary/40 bg-primary/15 text-primary">
                  <Mic className="h-7 w-7" />
                </div>
                <DialogHeader className="shrink-0 space-y-0.5 text-left">
                  <DialogTitle className="whitespace-nowrap text-xl font-bold">{tr('Guardar grabación')}</DialogTitle>
                  {/* Ancho cero y mínimo del 100 %: la fecha y las partes no
                      ensanchan la columna, que mide justo lo que el título, y
                      el hueco empieza donde acaba él. En pantallas estrechas
                      cuentan, para que nada se monte sobre la duración. */}
                  <div className="space-y-0.5 sm:w-0 sm:min-w-full">
                    <DialogDescription className="flex items-center gap-1.5 whitespace-nowrap text-xs">
                      <Clock className="h-3.5 w-3.5 shrink-0" />
                      <span className="first-letter:uppercase">{recordedAtLabel}</span>
                    </DialogDescription>
                    {isMultiPart && (
                      <p className="whitespace-nowrap text-[11px] font-semibold text-primary">
                        {parts.length}{' '}{tr('partes de la misma grabación')}
                      </p>
                    )}
                  </div>
                </DialogHeader>
                <div className="flex min-w-0 flex-1 justify-center px-2">
                  <div className="text-center">
                    <p className="font-headline text-3xl font-bold leading-none tabular-nums text-foreground">
                      {formatDuration(totalDuration)}
                    </p>
                    <p className="mt-1 text-[10px] font-semibold text-muted-foreground">
                      {tr('duración')}
                    </p>
                  </div>
                </div>
                {/* La X ocupa de 16 a 32 px del borde derecho y el relleno es de
                    24: estos 8 px llevan el hueco justo hasta su borde izquierdo. */}
                <span aria-hidden className="w-2 shrink-0" />
              </div>
              <HeaderRule />
            </div>

            <div className="space-y-4 py-2">
              {/* Nombre (mitad del ancho), importancia y tipo (un cuarto cada uno). */}
              <div className="grid gap-4 sm:grid-cols-4">
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="recName" className="text-xs">{tr('Nombre')}</Label>
                  <Input
                    id="recName"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="h-10 border-primary bg-card"
                    disabled={phase === 'saving'}
                  />
                </div>
                <div className="space-y-2">
                  <Label className="text-xs">{tr('Importancia')}</Label>
                  <ImportancePicker value={importance} onChange={setImportance} disabled={phase === 'saving'} />
                </div>
                <div className="space-y-2">
                  <Label className="text-xs">{tr('Tipo')}</Label>
                  <KindPicker value={kind} onChange={setKind} disabled={phase === 'saving'} />
                </div>
              </div>
              {isMultiPart && (
                <p className="-mt-2 text-[10px] text-muted-foreground">
                  {tr('Cada parte se guardará como «{name} (Parte N)».', { name: name.trim() || autoNameFor(sessionStartedAtRef.current) })}
                </p>
              )}
              {isMultiPart && (
                <div className="max-h-24 space-y-1 overflow-y-auto rounded-md border border-border/60 bg-secondary/40 p-2">
                  {parts.map((part, i) => (
                    <div
                      key={part.id}
                      className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground"
                    >
                      <span className="truncate">{tr('Parte')}{' '}{i + 1}</span>
                      <span className="shrink-0 tabular-nums">
                        {format(new Date(part.recordedAt), 'HH:mm', { locale: dateLocale() })} ·{' '}
                        {formatDuration(part.durationSec)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="recDesc" className="text-xs">{tr('Descripción (opcional)')}</Label>
                {/* Botones de formato (como en Word) apilados y, separado, el recuadro. */}
                <div className={cn(phase === 'saving' && 'pointer-events-none opacity-60')}>
                  <NoteEditor
                    id="recDesc"
                    value={description}
                    onChange={setDescription}
                    placeholder={tr('¿De qué trata este audio?')}
                    ariaLabel={tr('Descripción de la grabación')}
                    rows={3}
                    toolbarSide
                  />
                </div>
              </div>

              {/* Asignatura: las mismas tarjetas de colecciones y asignaturas
                  que el «+» de la barra, escritas directamente sobre el
                  recuadro. Sin tarjeta «Sin asignatura»: no elegir ninguna
                  basta para que vaya a Inicio, y pulsar otra vez la elegida
                  la desmarca. El relleno de 4 px deja ver el anillo de foco
                  y el de la tarjeta elegida, que el desplazamiento recortaría. */}
              <div
                className={cn(
                  '-mx-1 max-h-[17rem] overflow-y-auto p-1',
                  phase === 'saving' && 'pointer-events-none opacity-60'
                )}
              >
                <SubjectPicker
                  value={courseId === 'none' ? null : courseId}
                  onChange={(id) => setCourseId((prev) => (id === null || id === prev ? 'none' : id))}
                />
              </div>

            </div>
            <DialogFooter className="gap-2 sm:justify-center">
              <Button
                type="button"
                variant="gris"
                onClick={() => setConfirmDiscard(true)}
                disabled={phase === 'saving'}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                {tr('Descartar audio')}
              </Button>
              <Button onClick={() => void doSave()} disabled={phase === 'saving'} className="w-44">
                {phase === 'saving' ? (
                  <>
                    <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />
                    {saveProgress && saveProgress.total > 1
                      ? tr('Guardando parte {current} de {total}…', { current: saveProgress.current, total: saveProgress.total })
                      : tr('Guardando…')}
                  </>
                ) : isMultiPart ? (
                  tr('Guardar {length} partes', { length: parts.length })
                ) : (
                  tr('Guardar')
                )}
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Último hijo a propósito: así "Iniciar grabación" (autoFocus) sigue
            siendo el primer tabbable y Enter arranca la grabación. */}
        {(phase === 'confirm' || phase === 'recording') && (
          <RecordingSettingsPopover
            settings={settings}
            onChange={updateSettings}
            floor={phase === 'recording' ? Math.floor(elapsed / 60) + 1 : undefined}
          />
        )}

        <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{tr('¿Descartar esta grabación?')}</AlertDialogTitle>
              <AlertDialogDescription>
                {tr('El audio de')}{' '}{formatDuration(totalDuration)}{' '}{tr(IS_ANDROID ? 'se eliminará definitivamente del dispositivo y no podrá recuperarse.' : 'se eliminará definitivamente de tu equipo y no podrá recuperarse.')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{tr('Conservar')}</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => void discardRecording()}
              >
                {tr('Sí, descartar')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
