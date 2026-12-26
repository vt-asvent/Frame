import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { Mic, Pause, Play, Square, LoaderCircle, Clock, Settings, Trash2, EyeOff } from 'lucide-react';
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
import {
  cancelAsking, discardRecording, leaveRecording, onRecorder, recordedMs, rescueRecording, saveRecording, setRecordingLimit, startRecording, stopRecording, togglePause,
  useRecorder, type RecorderNotice,
} from '@/data/recorder';
import { useToast } from '@/hooks/use-toast';
import type { RecordingImportance, RecordingKind } from '@/types';
import { ImportancePicker, KindPicker } from '@/components/recordings/RecordingPickers';
import NoteEditor from '@/components/temporizador/NoteEditor';
import { isRichNoteEmpty } from '@/lib/rich-note';
import { cn } from '@/lib/utils';
import { DEFAULT_RECORDING_SETTINGS, formatDuration, minutesLabel, saveRecordingSettings, setRecorderFinisher, type RecordingSettings } from '@/lib/recordings';
import { IS_ANDROID } from '@/lib/platform';
import { QUICK_RECORDING_EVENT } from '@/lib/quick-recording';
import { dateLocale, tr, useLang } from '@/lib/i18n';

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
 * Grabadora de voz global (botón «Grabación» de la barra superior y atajo
 * Ctrl+Shift+F). Flujo: confirmación (Enter inicia) → recuadro mediano
 * centrado grabando automáticamente (pausar/reanudar/terminar) → formulario
 * con nombre, descripción, importancia y asignatura. Cerrar con la X en el
 * formulario guarda igual con el nombre automático: nada se pierde.
 *
 * Aquí solo se ve: quien graba es data/recorder.ts, y sigue con esto cerrado.
 */
export default function RecordingDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { courses, userProfile } = useCourse();
  const uid = userProfile?.id ?? null;
  const { toast } = useToast();
  const { phase, recordedAt } = useRecorder();
  const before = phase === 'idle' || phase === 'asking';
  const live = phase === 'recording' || phase === 'paused' || phase === 'stopping';
  const paused = phase === 'paused';
  const saving = phase === 'saving';
  const form = phase === 'ready' || saving;

  const [elapsed, setElapsed] = useState(0);
  const [settings, setSettings] = useState<RecordingSettings>(DEFAULT_RECORDING_SETTINGS);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [importance, setImportance] = useState<RecordingImportance>('media');
  const [kind, setKind] = useState<RecordingKind>('explicacion');
  const [courseId, setCourseId] = useState<string>('none');
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    const read = () => setElapsed(form ? Math.max(1, Math.round(recordedMs() / 1000)) : Math.floor(recordedMs() / 1000));
    read();
    if (phase !== 'recording') return;
    const timer = setInterval(read, 250);
    return () => clearInterval(timer);
  }, [phase, form]);

  // Un recuadro nuevo empieza de cero. Con una grabación en curso, el límite que rige es el suyo.
  useEffect(() => {
    if (before) setSettings(loadRecordingLimit(uid));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, uid]);
  // Cerró la sesión con el micrófono abierto: lo suyo se queda con ella.
  useEffect(() => () => void leaveRecording(), [uid]);
  // Cualquier minuto entre 1 y 4 h vale, y un cambio en plena grabación rige desde ese instante.
  const updateSettings = (patch: Partial<RecordingSettings>) => {
    const next = sanitizeRecordingLimit({ ...settings, ...patch });
    saveRecordingSettings(uid, next);
    setSettings(next);
    setRecordingLimit(next.maxMinutes);
  };

  const clearForm = () => {
    setName('');
    setDescription('');
    setImportance('media');
    setKind('explicacion');
    setCourseId('none');
  };

  // Lo que pasa en la grabadora mientras nadie la mira.
  const notice = useRef<(n: RecorderNotice) => void>(() => undefined);
  notice.current = ({ what, reason, recordedAt: at }) => {
    if (what === 'ready' || what === 'rescued') {
      // Terminó: el formulario se abre solo, aunque el recuadro estuviera cerrado. El audio no puede quedar pendiente sin que
      // la persona se entere.
      clearForm();
      setName(autoNameFor(at ?? ''));
      onOpenChange(true);
    } else onOpenChange(false);
    if (what === 'rescued') toast({ title: tr('Hay una grabación sin guardar'), description: tr('Frame se cerró antes de guardarla. Ponle nombre y guárdala, o descártala.') });
    else if (what === 'empty') toast({ variant: 'destructive', title: tr('Grabación vacía'), description: tr('No se capturó audio suficiente. Inténtalo de nuevo.') });
    else if (what === 'microphone')
      toast({
        variant: 'destructive',
        title: tr('Micrófono no disponible'),
        description: tr(IS_ANDROID ? 'Frame no pudo acceder al micrófono. Revísalo en Ajustes de Android → Aplicaciones → Frame → Permisos.' : 'Frame no pudo acceder al micrófono de tu laptop. Revisa los permisos de Windows.'),
      });
    else if (reason === 'max')
      toast({ title: tr('Límite de grabación alcanzado'), description: tr('Se detuvo al llegar a {minutesLabel}. Ya puedes guardarla.', { minutesLabel: minutesLabel(settings.maxMinutes) }) });
    else if (reason === 'error') toast({ variant: 'destructive', title: tr('La grabación se interrumpió'), description: tr('Se conserva todo lo grabado hasta el fallo.') });
  };
  useEffect(() => {
    onRecorder((n) => notice.current(n));
    return () => onRecorder(null);
  }, []);

  const begin = () => void startRecording(uid, loadRecordingLimit(uid).maxMinutes);
  // Atajo Ctrl+Shift+F: la cabecera abre el recuadro y pide empezar YA. Si ya se está grabando, no hace nada.
  const beginRef = useRef(begin);
  beginRef.current = begin;
  useEffect(() => {
    const quick = () => beginRef.current();
    window.addEventListener(QUICK_RECORDING_EVENT, quick);
    return () => window.removeEventListener(QUICK_RECORDING_EVENT, quick);
  }, []);

  /** Guarda con lo que haya en el formulario. `false`: no se pudo, y sigue abierto. */
  const save = useCallback(async (): Promise<boolean> => {
    const base = name.trim() || autoNameFor(recordedAt);
    const result = await saveRecording({
      name: base,
      description: isRichNoteEmpty(description) ? undefined : description.trim(),
      importance,
      kind,
      courseId: courseId === 'none' ? null : courseId,
    });
    if (result === 'failed') {
      toast({ variant: 'destructive', title: tr('Error al guardar'), description: tr('No se pudo guardar el audio. Inténtalo de nuevo.') });
      return false;
    }
    const courseName = courseId !== 'none' ? courses.find((c) => c.id === courseId)?.name : null;
    toast({
      title: tr('Grabación guardada'),
      description: courseName ? tr('"{base}" quedó en {courseName}.', { base, courseName }) : tr('"{base}" quedó en Inicio.', { base }),
    });
    if (result === 'inside')
      toast({
        variant: 'destructive',
        title: tr('No se pudo guardar el archivo en el disco'),
        description: tr('La grabación está a salvo dentro de Frame. Al abrir el archivo desde su ficha, se crea otra vez.'),
        duration: 10000,
      });
    onOpenChange(false);
    clearForm();
    return true;
  }, [courseId, courses, description, importance, kind, name, onOpenChange, recordedAt, toast]);

  const discard = async () => {
    await discardRecording();
    setConfirmDiscard(false);
    toast({ title: tr('Grabación descartada'), description: tr(IS_ANDROID ? 'El audio se eliminó definitivamente del dispositivo.' : 'El audio se eliminó definitivamente de tu equipo.') });
    onOpenChange(false);
    clearForm();
  };

  // «Guardar y cerrar» desde la despedida de Frame: termina, guarda y contesta.
  const waiting = useRef<((saved: boolean) => void) | null>(null);
  const latest = useRef({ phase, save });
  latest.current = { phase, save };
  useEffect(() => {
    setRecorderFinisher(
      () =>
        new Promise<boolean>((resolve) => {
          const { phase: at, save: saveNow } = latest.current;
          if (at === 'idle' || at === 'asking') return resolve(true);
          if (at === 'ready') return void saveNow().then(resolve);
          waiting.current = resolve;
          stopRecording('user');
        })
    );
    return () => setRecorderFinisher(null);
  }, []);
  useEffect(() => {
    const answer = waiting.current;
    if (!answer || (phase !== 'ready' && phase !== 'idle')) return;
    waiting.current = null;
    if (phase === 'idle') answer(true); // no llegó a oírse nada: no hay qué guardar
    else void latest.current.save().then(answer);
  }, [phase]);

  // Lo que se quedó sin guardar la última vez vuelve al mismo formulario.
  useEffect(() => {
    if (uid) void rescueRecording(uid).catch((e) => console.error('No se pudo mirar si quedó una grabación sin guardar', e));
  }, [uid]);

  // Cerrar el recuadro no corta nada:
  //  · grabando → se oculta y la grabación SIGUE; el micrófono de la barra superior avisa y la reabre;
  //  · en el formulario → guarda con lo que haya (nombre automático incluido).
  const handleOpenChange = (next: boolean) => {
    if (next) return onOpenChange(true);
    if (saving) return; // no interrumpir la escritura
    if (phase === 'ready') return void save(); // cierra al terminar
    cancelAsking();
    onOpenChange(false);
  };

  const lang = useLang();
  const recordedAtLabel = useMemo(() => {
    const date = new Date(recordedAt);
    return Number.isNaN(date.getTime()) ? '' : format(date, tr('EEEE d \'de\' MMMM · HH:mm'), { locale: dateLocale() });
    // `lang` no se lee dentro: renueva la fecha al cambiar de idioma.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordedAt, lang]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {/* El formulario de guardar necesita más ancho que el de grabar: los
          mini-recuadros de asignaturas van en rejilla. */}
      <DialogContent
        className={cn(
          form ? 'overflow-hidden sm:max-w-2xl' : 'sm:max-w-md'
        )}
      >
        {before && (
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
              <Button autoFocus onClick={begin}>
                <Mic className="mr-2 h-4 w-4" />
                {tr('Iniciar grabación')}
              </Button>
            </DialogFooter>
          </>
        )}

        {live && (
          <>
            <DialogHeader>
              <DialogTitle className="text-center text-xl font-bold text-primary">
                {paused ? tr('Grabación en pausa') : tr('Grabando…')}
              </DialogTitle>
            </DialogHeader>
            <div className="flex flex-col items-center gap-4 py-3">
              <div className="relative flex h-20 w-20 items-center justify-center">
                {!paused && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500/30 motion-reduce:animate-none" />
                )}
                <div
                  className={cn(
                    'flex h-16 w-16 items-center justify-center rounded-full border',
                    paused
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
                  {paused ? <Play className="mr-2 h-4 w-4" /> : <Pause className="mr-2 h-4 w-4" />}
                  {paused ? tr('Reanudar') : tr('Pausar')}
                </Button>
                <Button
                  className="w-32 bg-red-600 text-white hover:bg-red-700"
                  onClick={() => stopRecording('user')}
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

        {form && (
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
                  </div>
                </DialogHeader>
                <div className="flex min-w-0 flex-1 justify-center px-2">
                  <div className="text-center">
                    <p className="font-headline text-3xl font-bold leading-none tabular-nums text-foreground">
                      {formatDuration(elapsed)}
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
                    disabled={saving}
                  />
                </div>
                <div className="space-y-2">
                  <Label className="text-xs">{tr('Importancia')}</Label>
                  <ImportancePicker value={importance} onChange={setImportance} disabled={saving} />
                </div>
                <div className="space-y-2">
                  <Label className="text-xs">{tr('Tipo')}</Label>
                  <KindPicker value={kind} onChange={setKind} disabled={saving} />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="recDesc" className="text-xs">{tr('Descripción (opcional)')}</Label>
                {/* Botones de formato (como en Word) apilados y, separado, el recuadro. */}
                <div className={cn(saving && 'pointer-events-none opacity-60')}>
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
                  saving && 'pointer-events-none opacity-60'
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
                disabled={saving}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                {tr('Descartar audio')}
              </Button>
              <Button onClick={() => void save()} disabled={saving} className="w-44">
                {saving ? (
                  <>
                    <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />
                    {tr('Guardando…')}
                  </>
                ) : (
                  tr('Guardar')
                )}
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Último hijo a propósito: así "Iniciar grabación" (autoFocus) sigue
            siendo el primer tabbable y Enter arranca la grabación. */}
        {(before || live) && (
          <RecordingSettingsPopover
            settings={settings}
            onChange={updateSettings}
            floor={live ? Math.floor(elapsed / 60) + 1 : undefined}
          />
        )}

        <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{tr('¿Descartar esta grabación?')}</AlertDialogTitle>
              <AlertDialogDescription>
                {tr('El audio de')}{' '}{formatDuration(elapsed)}{' '}{tr(IS_ANDROID ? 'se eliminará definitivamente del dispositivo y no podrá recuperarse.' : 'se eliminará definitivamente de tu equipo y no podrá recuperarse.')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{tr('Conservar')}</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => void discard()}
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
