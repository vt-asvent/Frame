import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { HardDrive, Mic, PauseCircle } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useActiveSessionSeconds } from '@/context/CourseContext';
import { study } from '@/data/study-clock';
import { useRouter } from '@/lib/navigation';
import { formatHMS } from '@/lib/duration';
import { finishRecorder, isRecorderBusy } from '@/lib/recordings';
import { settle } from '@/lib/safe-storage';
import { tr } from '@/lib/i18n';

/**
 * Despedida de Frame.
 *
 * Cerrar la app la cierra de verdad: no queda nada corriendo en la bandeja.
 * Lo único que se interpone es una sesión de estudio en curso, porque salir
 * sin más tiraría el tiempo estudiado. En ese caso se pregunta, y el usuario
 * decide entre aparcarla (y retomarla al volver), registrarla ya o quedarse.
 *
 * Rust manda `main-close-requested` y espera; si la interfaz no contestara,
 * una segunda pulsación de la X cierra igualmente.
 */
export default function AppCloseGuard() {
  const activeSessionSeconds = useActiveSessionSeconds();
  const router = useRouter();
  const [askOpen, setAskOpen] = useState(false);
  const [recorderOpen, setRecorderOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  /** Algo no llegó al disco: cerrar lo perdería. */
  const [unsaved, setUnsaved] = useState(false);

  const leave = () => void invoke('quit_app').catch(() => window.close());
  const quit = useCallback(() => {
    if (settle()) leave();
    else setUnsaved(true);
  }, []);

  // `activeSessionSeconds` cambia CADA SEGUNDO con el temporizador en marcha.
  // Si el efecto dependiera de él, la suscripción se destruiría y recrearía a
  // ese ritmo, y un evento de cierre que cayera en el hueco se perdería. Se
  // registra una sola vez y el valor se consulta por referencia.
  const secondsRef = useRef(activeSessionSeconds);
  secondsRef.current = activeSessionSeconds;

  /** Lo que sigue cuando la grabadora no estorba: la sesión en curso, o cerrar. */
  const goOn = useCallback(() => {
    if (secondsRef.current > 0) setAskOpen(true);
    else quit();
  }, [quit]);

  useEffect(() => {
    if (!isTauri()) return;
    // Solo mientras esto escucha se le pregunta: en la pantalla de acceso, la X cierra a la primera.
    void invoke('close_guard', { on: true }).catch(() => undefined);
    const unlisten = listen('main-close-requested', () => {
      if (isRecorderBusy()) setRecorderOpen(true);
      else goOn();
    });
    return () => {
      void invoke('close_guard', { on: false }).catch(() => undefined);
      void unlisten.then((off) => off());
    };
  }, [goOn]);

  const handleSaveRecording = async () => {
    setSaving(true);
    const saved = await finishRecorder();
    setSaving(false);
    setRecorderOpen(false);
    if (saved) goOn();
    else void invoke('cancel_quit').catch(() => {}); // la grabadora ya dijo por qué y sigue abierta
  };

  const handleKeepRecording = () => {
    setRecorderOpen(false);
    void invoke('cancel_quit').catch(() => {});
  };

  const handleKeepOpen = () => {
    setUnsaved(false);
    void invoke('cancel_quit').catch(() => {});
  };

  const handleSuspend = () => {
    setAskOpen(false);
    study.suspend(); // si no se pudo guardar, lo dice `quit`
    quit();
  };

  const handleRegisterNow = () => {
    setAskOpen(false);
    void invoke('cancel_quit').catch(() => {});
    router.push('/temporizador');
    study.askFinish();
  };

  const handleStay = () => {
    setAskOpen(false);
    void invoke('cancel_quit').catch(() => {});
  };

  return (
    <>
    <AlertDialog open={unsaved} onOpenChange={(open) => !open && handleKeepOpen()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader className="items-center text-center">
          <span className="mb-1 rounded-full bg-destructive/15 p-3">
            <HardDrive className="h-7 w-7 text-destructive" />
          </span>
          <AlertDialogTitle>{tr('Hay cambios sin guardar')}</AlertDialogTitle>
          <AlertDialogDescription>{tr('El disco está lleno o no deja escribir. Si cierras Frame ahora, lo último se pierde.')}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-2 pt-2">
          <Button onClick={handleKeepOpen}>{tr('No cerrar')}</Button>
          <Button variant="ghost" onClick={leave}>
            {tr('Cerrar de todos modos')}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={recorderOpen} onOpenChange={(open) => !open && !saving && handleKeepRecording()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader className="items-center text-center">
          <span className="mb-1 rounded-full bg-primary/15 p-3">
            <Mic className="h-7 w-7 text-primary" />
          </span>
          <AlertDialogTitle>{tr('Hay una grabación sin guardar')}</AlertDialogTitle>
          <AlertDialogDescription>{tr('Guárdala antes de cerrar Frame. Podrás cambiarle el nombre después.')}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-2 pt-2">
          <Button onClick={() => void handleSaveRecording()} disabled={saving}>
            {saving ? tr('Guardando…') : tr('Guardar y cerrar')}
          </Button>
          <Button variant="ghost" onClick={handleKeepRecording} disabled={saving}>
            {tr('No cerrar')}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={askOpen} onOpenChange={(open) => !open && handleStay()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader className="items-center text-center">
          <span className="mb-1 rounded-full bg-primary/15 p-3">
            <PauseCircle className="h-7 w-7 text-primary" />
          </span>
          <AlertDialogTitle>{tr('Tienes una sesión de estudio en curso')}</AlertDialogTitle>
          <AlertDialogDescription>
            {tr('Llevas')}{' '}
            <span className="font-semibold tabular-nums text-primary">
              {formatHMS(activeSessionSeconds)}
            </span>{' '}
            {tr('estudiando. Si cierras Frame ahora, ese tiempo se pierde salvo que lo dejes en suspenso o lo registres.')}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex flex-col gap-2 pt-2">
          <Button onClick={handleSuspend}>{tr('Pausar la sesión y cerrar')}</Button>
          <Button variant="outline" onClick={handleRegisterNow}>
            {tr('Registrar la sesión ahora')}
          </Button>
          <Button variant="ghost" onClick={handleStay}>
            {tr('Seguir estudiando')}
          </Button>
        </div>

        <p className="text-center text-[11px] text-muted-foreground">
          {tr('Si la suspendes, al volver a abrir Frame hoy podrás retomarla justo donde la dejaste, registrarla o descartarla.')}
        </p>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
