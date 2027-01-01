import { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { CircleCheck, CloudOff, LoaderCircle, RefreshCw, TriangleAlert, Wifi } from 'lucide-react';
import { DriveLogo } from '@/components/integrations/DriveIcon';
import { DevicesCard } from '@/components/settings/DevicesCard';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useDevices } from '@/lib/devices';
import { cancelGoogleAuth, isGoogleConfigured, reopenGoogleAuth, type GoogleAuthStage } from '@/lib/google/auth';
import { dateLocale, errorText, inBothLangs, tr } from '@/lib/i18n';
import { logNotification } from '@/lib/notification-log';
import { safeRead, safeWrite } from '@/lib/safe-storage';
import { hadDrive, isGmail, syncFilesNow, turnOffSyncFiles, turnOnSyncFiles, useSyncFiles, type SyncFiles } from '@/lib/sync-files';
import { deviceId } from '@/lib/sync-versions';
import { cn } from '@/lib/utils';
import type { UserProfile } from '@/types';

// ============================================================
// Ajustes → «Sincronizar datos» (2.0.9): la música, las fotos, los documentos y
// las grabaciones, iguales en todos los dispositivos de la cuenta, por el Google
// Drive de la persona (lib/sync-files.ts). Se enciende una vez en cada
// dispositivo; después no hay nada que hacer, y aquí se ve cómo va.
// ============================================================

/** Cómo va, en una línea. */
function summary(files: SyncFiles): { text: string; tone: string; Icon: typeof CircleCheck; spin?: boolean } {
  const left = files.down + files.wait + files.up;
  const bad = 'text-amber-500';
  switch (files.state) {
    case 'permission':
      return { text: tr('Google retiró el permiso. Vuelve a activarlo.'), tone: bad, Icon: TriangleAlert };
    case 'full':
      return { text: tr('Tu Google Drive está lleno. Haz sitio y sigue solo.'), tone: bad, Icon: TriangleAlert };
    case 'nospace':
      return { text: tr('No queda sitio en este dispositivo.'), tone: bad, Icon: TriangleAlert };
    case 'offline':
    case 'slow':
      return { text: tr('Sin conexión con Google Drive. Sigue solo cuando vuelva.'), tone: 'text-muted-foreground', Icon: CloudOff };
    case 'starting':
      return { text: tr('Empezando…'), tone: 'text-muted-foreground', Icon: LoaderCircle, spin: true };
  }
  if (left === 0) return { text: tr('Todo al día en este dispositivo'), tone: 'text-emerald-500', Icon: CircleCheck };
  if (files.wifi >= files.down + files.up && files.wifi > 0) return { text: tr('Esperando al wifi: {n}', { n: files.wifi }), tone: 'text-muted-foreground', Icon: Wifi };
  if (files.down + files.up > files.wifi) return { text: tr('Sincronizando: {n}', { n: left }), tone: 'text-primary', Icon: LoaderCircle, spin: true };
  return { text: tr('Por llegar de tus otros dispositivos: {n}', { n: files.wait }), tone: 'text-muted-foreground', Icon: RefreshCw };
}

const hasDrive = (profile: UserProfile | null): profile is UserProfile & { email: string } => !!profile?.email && !profile.isGuest && isGoogleConfigured;

export function SyncFilesCard({ userProfile }: { userProfile: UserProfile | null }) {
  const files = useSyncFiles();
  const [asking, setAsking] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [open, setOpen] = useState(false);
  if (!hasDrive(userProfile) || !files) return null;
  const now = files.on ? summary(files) : null;

  return (
    <div className="col-span-full flex items-center justify-between gap-4 rounded-lg border border-border/60 bg-card px-4 py-3 phone:max-sm:px-3">
      <div className="min-w-0">
        <label htmlFor="sync-files" className="cursor-pointer text-sm font-semibold text-foreground">
          {tr('Sincronizar datos')}
        </label>
        {now ? (
          <p className={cn('mt-0.5 flex items-center gap-1.5 text-xs', now.tone)}>
            <now.Icon className={cn('h-3.5 w-3.5 shrink-0', now.spin && 'animate-spin')} />
            <span className="min-w-0 truncate">{now.text}</span>
          </p>
        ) : (
          <p className="mt-0.5 text-xs text-muted-foreground">{tr('Tu música, fotos, documentos y grabaciones, iguales en todos tus dispositivos.')}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {files.on && files.state === 'permission' && (
          <Button size="sm" onClick={() => setAsking(true)}>
            {tr('Activar')}
          </Button>
        )}
        {files.on && (
          <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
            {tr('Ver')}
          </Button>
        )}
        <Switch id="sync-files" checked={files.on} onCheckedChange={(on) => (on ? setAsking(true) : setLeaving(true))} aria-label={tr('Sincronizar datos')} />
      </div>
      <TurnOnDialog userProfile={userProfile} open={asking} onClose={() => setAsking(false)} />
      <TurnOffDialog userProfile={userProfile} open={leaving} onClose={() => setLeaving(false)} />
      <Dialog open={open && files.on} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <HowItGoes files={files} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** «Ver»: qué tiene cada dispositivo. */
function HowItGoes({ files }: { files: SyncFiles }) {
  const now = summary(files);
  const ago = (minutes: number) => formatDistanceToNow(Date.now() - minutes * 60_000, { addSuffix: true, locale: dateLocale() });
  return (
    <>
      <DialogHeader>
        <DialogTitle>{tr('Sincronizar datos')}</DialogTitle>
        <DialogDescription>
          {files.email ? tr('Por el Google Drive de {email}.', { email: files.email }) : tr('Tu música, fotos, documentos y grabaciones, iguales en todos tus dispositivos.')}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={cn('flex items-center gap-2 text-sm font-semibold', now.tone)}>
          <now.Icon className={cn('h-4 w-4 shrink-0', now.spin && 'animate-spin')} />
          {now.text}
        </p>
        <Button size="sm" variant="outline" onClick={syncFilesNow}>
          <RefreshCw className="mr-2 h-4 w-4" />
          {tr('Sincronizar ahora')}
        </Button>
      </div>
      {files.devices.length > 0 ? (
        <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
          {files.devices.map((device, i) => (
            <li key={i} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 truncate font-medium text-foreground">{device.name}</span>
              <span className={cn('flex shrink-0 items-center gap-1.5 text-xs', device.missing === 0 ? 'text-emerald-500' : 'text-muted-foreground')}>
                {device.missing === 0 && <CircleCheck className="h-3.5 w-3.5" />}
                {device.missing === 0 ? tr('Tiene todo') : tr('Le faltan {n}', { n: device.missing })}
                <span className="text-muted-foreground">· {ago(device.ago)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-border/60 p-4 text-center text-sm text-muted-foreground">{tr('Actívalo también en tus otros dispositivos.')}</p>
      )}
      <DevicesCard />
    </>
  );
}

/** Lo que pasa mientras Google está en su ventana o en el navegador. */
const STAGE: Partial<Record<GoogleAuthStage, () => string>> = {
  browser: () => tr('Elige tu cuenta en el navegador. Al terminar, vuelve a Frame: el acceso se completa solo.'),
  retrying: () => tr('La conexión falló; reintentando'),
};

/** La confirmación: qué se hace con sus archivos y, al aceptar, el permiso de Google. */
function TurnOnDialog({ userProfile, open, onClose }: { userProfile: UserProfile & { email: string }; open: boolean; onClose: () => void }) {
  const [stage, setStage] = useState<GoogleAuthStage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { email } = userProfile;

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await turnOnSyncFiles(userProfile.id, email, setStage);
      onClose();
    } catch (problem) {
      const text = errorText(problem);
      // Cancelar en la pantalla de Google es una decisión, no un error.
      if (text !== tr('Inicio de sesión cancelado.')) setError(text);
    } finally {
      setBusy(false);
      setStage(null);
    }
  };
  const close = () => {
    cancelGoogleAuth();
    setError(null);
    onClose();
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && close()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-3">
            <DriveLogo className="h-7 w-7 shrink-0" />
            {tr('¿Usar tu Google Drive?')}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-left">
              <p>
                {isGmail(email)
                  ? tr('Tus archivos personales se suben al Drive de {email}, tus otros dispositivos los descargan y luego se eliminan de ahí automáticamente.', { email })
                  : tr('Tus archivos personales se suben al Google Drive que elijas (el mismo en todos tus dispositivos), se descargan en los demás y luego se eliminan de ahí automáticamente.')}
              </p>
              <p className="text-xs">{tr('Frame solo ve lo que ella misma sube. Y lo que borres de tu música en un dispositivo se borra en todos.')}</p>
              {stage && STAGE[stage] && <p className="rounded-lg bg-primary/5 p-3 text-xs text-foreground/90">{STAGE[stage]!()}</p>}
              {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={close}>{tr('Cancelar')}</AlertDialogCancel>
          {stage === 'browser' && (
            <Button variant="outline" onClick={reopenGoogleAuth}>
              {tr('Volver a abrir Google')}
            </Button>
          )}
          <Button onClick={() => void accept()} disabled={busy}>
            {busy && <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />}
            {tr('Activar')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TurnOffDialog({ userProfile, open, onClose }: { userProfile: UserProfile; open: boolean; onClose: () => void }) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{tr('¿Dejar de sincronizar este dispositivo?')}</AlertDialogTitle>
          <AlertDialogDescription>{tr('Tus archivos se quedan aquí. Lo nuevo ya no llegará a tus otros dispositivos, ni lo de ellos a este.')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr('Cancelar')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => void turnOffSyncFiles(userProfile.id)}>{tr('Desactivar')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Cómo se le ofreció ya aquí: por la campana o preguntándoselo. */
const offeredKey = (uid: string) => `syncFilesOffered_${uid}`;

/**
 * En otro dispositivo de la cuenta está encendido y en este no, o aquí ya se usaba su Drive con una versión anterior: se ofrece, una
 * vez. Y a quien tiene varios dispositivos y ninguno encendido se lo cuenta la campana, también una vez: desde la 2.0.9 sus fotos van
 * por ahí.
 */
export function SyncFilesOffer({ userProfile }: { userProfile: UserProfile }) {
  const files = useSyncFiles();
  const { rows } = useDevices();
  const [asking, setAsking] = useState(false);
  const uid = userProfile.id;
  const off = files !== null && !files.on && hasDrive(userProfile);
  const others = (rows ?? []).filter((row) => row.linked && row.device_id !== deviceId());
  const ask = off && (hadDrive() || others.some((row) => row.sync?.files === true));

  useEffect(() => {
    if (!off || (!ask && others.length === 0)) return;
    const offered = safeRead<string | null>(offeredKey(uid), null);
    if (ask) {
      if (offered === 'pregunta') return;
      const timer = window.setTimeout(() => {
        // Nada de ponerse encima de lo que la persona esté haciendo.
        if (document.querySelector('[role="dialog"],[role="alertdialog"]')) return;
        safeWrite(offeredKey(uid), 'pregunta');
        setAsking(true);
      }, 4000);
      return () => window.clearTimeout(timer);
    }
    if (offered) return;
    safeWrite(offeredKey(uid), 'campana');
    const texts = inBothLangs(() => ({
      title: tr('Tus archivos, en todos tus dispositivos'),
      detail: tr('Activa «Sincronizar datos» en Ajustes: tu música, fotos, documentos y grabaciones irán por tu Google Drive.'),
    }));
    const { title, detail } = texts.es ?? { title: '', detail: '' };
    logNotification({ kind: 'aviso', title, detail, texts, route: '/settings' });
  }, [off, ask, others.length, uid]);

  return hasDrive(userProfile) ? <TurnOnDialog userProfile={userProfile} open={asking} onClose={() => setAsking(false)} /> : null;
}
