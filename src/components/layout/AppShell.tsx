import { lazy, Suspense, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { ChevronRight, ChevronUp, Music } from 'lucide-react';
import ReconnectDialog from '@/components/auth/ReconnectDialog';
import AppBackdrop from '@/components/extensions/animaciones/Backdrops';
import IaRuntime from '@/components/extensions/ia/IaRuntime';
import WireRuntime from '@/components/extensions/wire/WireRuntime';
import AppCloseGuard from '@/components/layout/AppCloseGuard';
import BootReport from '@/components/layout/BootReport';
import ConnectionNotice from '@/components/layout/ConnectionNotice';
import Header, { MOBILE_NAV_EVENT } from '@/components/layout/header';
import InterfaceErrorBoundary from '@/components/layout/InterfaceErrorBoundary';
import Sidebar from '@/components/layout/sidebar';
import { SidebarContent } from '@/components/layout/SidebarContent';
import MusicDownloadsRuntime from '@/components/music/MusicDownloadsRuntime';
import MusicPlayer from '@/components/music/MusicPlayer';
import SyncIssuesDialog from '@/components/sync/SyncIssuesDialog';
import StudyVideoHost from '@/components/temporizador/StudyVideoHost';
import { Button } from '@/components/ui/button';
import { useCourse } from '@/context/CourseContext';
import { useKeepAwake } from '@/hooks/use-keep-awake';
import { noteSaveFailure, useToast } from '@/hooks/use-toast';
import { reportError } from '@/lib/error-report';
import { useEscape } from '@/hooks/use-escape';
import { tr } from '@/lib/i18n';
import { hasFile, onFiles } from '@/data/files';
import { IS_ANDROID } from '@/lib/platform';
import { activeProfileId } from '@/lib/profile-scope';
import { useCovers } from '@/lib/covers';
import { isRecorderBusy, subscribeRecorder } from '@/lib/recordings';
import { nativeStore, onSaveFailure } from '@/lib/safe-storage';
import { CLOUD_APPLIED_EVENT } from '@/lib/supabase/sync';
import { hasAccepted, noticeNewTerms } from '@/lib/terms-acceptance';
import { currentTimetableImageKey } from '@/lib/timetable';
import { getUpdateState, recordUpdateLanding, setUpdateBusyGuard, subscribeUpdate } from '@/lib/updater';
import { cn } from '@/lib/utils';
import type { UserProfile } from '@/types';

// ============================================================
// El armazón de Frame: la barra lateral, la cabecera, la interfaz abierta y la
// barra de música, y lo que vigila mientras la app está en marcha.
// ============================================================

// El recuadro de actualizar se usa de vez en cuando: se carga la primera vez que
// se abre y se queda montado, para conservar su animación de cierre.
const UpdateDialog = lazy(() => import('@/components/layout/UpdateDialog'));
const TermsGate = lazy(() => import('@/components/auth/TermsConsent'));

function UpdateOnDemand() {
  // Abierto, u obligatorio: se abre solo en cuanto se puede instalar.
  const open = useSyncExternalStore(subscribeUpdate, () => getUpdateState().dialogOpen || getUpdateState().required);
  const [used, setUsed] = useState(false);
  useEffect(() => {
    if (open) setUsed(true);
  }, [open]);
  return <Suspense fallback={null}>{used && <UpdateDialog />}</Suspense>;
}

/** Lo que Frame vigila mientras está abierta, sin pintar nada. */
function useWatchers(userProfile: UserProfile | null) {
  const { isPlaying, isTimerActive } = useCourse();
  const { toast } = useToast();

  // También al grabar: con la pantalla apagada, Android calla el micrófono.
  const recording = useSyncExternalStore(subscribeRecorder, isRecorderBusy);
  useKeepAwake(isTimerActive || recording);

  // Quedarse sin espacio es la vía más silenciosa de perder datos: el guardado
  // falla, la app sigue como si nada y el trabajo del día se esfuma al cerrar.
  // Aquí se avisa en cuanto ocurre.
  useEffect(() => {
    onSaveFailure((why, undone) => {
      toast({
        variant: 'destructive',
        title: why === 'blocked' ? tr('No se pudo guardar') : tr('No hay espacio para guardar'),
        description:
          why === 'disk'
            ? tr('Lo último no se guardó. Libera espacio en el equipo o borra grabaciones y música que ya no uses.')
            : why === 'blocked'
              ? undone
                ? tr('El disco no dejó escribir y lo último no se guardó. Vuelve a intentarlo.')
                : tr('El disco no deja escribir. Frame lo sigue intentando: no la cierres todavía.')
              : tr('Lo último no se guardó: el almacén de tareas y sesiones está lleno. Vacía la cola de «Añadir música» o desactiva la Biblioteca.'),
      });
      noteSaveFailure();
    });
    // Un archivo de Frame estaba roto y se abrió una copia: se dice, y queda anotado.
    const broken = nativeStore()?.avisos.splice(0) ?? [];
    if (broken.length > 0) {
      reportError({ scope: 'almacen', name: 'CajaRota', message: broken.map((a) => a.de).join(' · ') });
      const lost = broken.some((a) => a.de.startsWith('nada')); // ni copia quedaba
      toast({
        variant: 'destructive',
        title: lost ? tr('No se pudo leer parte de tus datos') : tr('Se recuperó una copia de tus datos'),
        description: lost
          ? tr('Un archivo de Frame está dañado. Si tienes una cuenta, lo que falte vuelve solo de la nube.')
          : tr('Un archivo de Frame estaba dañado y se abrió su última copia. Revisa si falta algo de lo más reciente.'),
      });
    }
    return () => onSaveFailure(null);
  }, [toast]);

  // Unos Términos nuevos se dicen en la campana.
  useEffect(() => {
    if (userProfile) noticeNewTerms();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userProfile?.id]);

  // El programa se cayó la última vez: se cuenta como cualquier otro error.
  useEffect(() => {
    if (!isTauri()) return;
    void invoke<string | null>('last_failure')
      .then((what) => what && reportError({ scope: 'programa', name: 'Caida', message: what }))
      .catch(() => undefined);
  }, []);

  // Hasta la 2.0.3 un recurso se abría como copia, y lo corregido en ella se perdía: lo que quede, a Documentos.
  useEffect(() => {
    if (IS_ANDROID || !isTauri()) return;
    void invoke<number>('rescue_edited_notes')
      .then((saved) => saved > 0 && toast({ title: tr('Por si los corregiste'), description: tr('Los archivos que abriste desde Frame con otro programa están en Documentos\\Frame\\Corregidos.'), duration: 15_000 }))
      .catch(() => undefined);
  }, [toast]);

  // Nada de cerrarse para actualizar mientras se estudia, suena música o hay una
  // grabación a medias. La grabadora se lee en el momento: su estado vive fuera
  // de React.
  useEffect(() => {
    setUpdateBusyGuard(() => isTimerActive || isPlaying || isRecorderBusy());
    return () => setUpdateBusyGuard(null);
  }, [isTimerActive, isPlaying]);
  // Al abrir tras una actualización, aquí Frame ya se puede usar: es el final de
  // su cronómetro.
  useEffect(() => recordUpdateLanding(), []);

  // Vistazo al horario desde el borde izquierdo de la pantalla (Windows). El
  // vigilante del cursor vive en Rust y nace apagado: encenderlo sin imagen
  // guardada abriría una ventana vacía cada vez que el ratón roza el borde.
  useEffect(() => {
    if (IS_ANDROID || !isTauri()) return;
    let alive = true;
    const sync = async () => {
      const uid = activeProfileId();
      const enabled = !!uid && (await hasFile('imagen', currentTimetableImageKey(uid)).catch(() => false));
      if (alive) void invoke('schedule_peek_enable', { enabled }).catch(() => undefined);
    };
    void sync();
    // Otro horario elegido o borrado, uno llegado de otro dispositivo o su foto.
    const events = ['scheduleImageUpdated', CLOUD_APPLIED_EVENT];
    for (const name of events) window.addEventListener(name, sync);
    const off = onFiles((change) => void ((!change || change.kind === 'imagen') && sync()));
    return () => {
      alive = false;
      off();
      for (const name of events) window.removeEventListener(name, sync);
      void invoke('schedule_peek_enable', { enabled: false }).catch(() => undefined);
    };
    // Otro perfil, otro horario (1.6.7): se vuelve a mirar al cambiar de cuenta.
  }, [userProfile?.id]);
}

/** La barra lateral como panel, cuando la pantalla no da para tenerla fija. */
function NavPanel({ userProfile }: { userProfile: UserProfile | null }) {
  const [open, setOpen] = useState(false);
  /** El ratón roza el borde: asoma el botón que lo abre. */
  const [near, setNear] = useState(false);
  useCovers(open || near);
  useEscape(open, () => setOpen(false));
  // La abre también el botón de la cabecera, y se cierra al girar a horizontal o
  // al ensanchar la ventana: ahí la barra vuelve a estar fija y el panel taparía
  // la app sin motivo.
  useEffect(() => {
    const show = () => setOpen(true);
    const wide = window.matchMedia(IS_ANDROID ? '(min-width: 1024px)' : '(min-width: 768px)');
    const close = () => { if (wide.matches) setOpen(false); };
    window.addEventListener(MOBILE_NAV_EVENT, show);
    wide.addEventListener('change', close);
    return () => {
      window.removeEventListener(MOBILE_NAV_EVENT, show);
      wide.removeEventListener('change', close);
    };
  }, []);

  return (
    <div className={IS_ANDROID ? 'lg:hidden' : 'md:hidden'}>
      {/* En la computadora aparece al acercar el ratón al borde. */}
      {!IS_ANDROID && (
        <div className="group fixed left-0 top-1/2 -translate-y-1/2 z-30 h-48 w-12" onPointerEnter={() => setNear(true)} onPointerLeave={() => setNear(false)}>
          <Button aria-label={tr('Abrir el menú')}
            variant="secondary"
            className={cn(
              'absolute left-0 top-1/2 -translate-y-1/2 z-10 h-24 w-8 rounded-l-none p-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100',
              open && '!opacity-0 pointer-events-none'
            )}
            onClick={() => setOpen(true)}
          >
            <ChevronRight className="h-5 w-5" />
          </Button>
        </div>
      )}
      {/* Velo: cierra el panel al pulsar fuera. */}
      {open && <div className="fixed inset-0 bg-black/60 z-40 animate-in fade-in-0" onClick={() => setOpen(false)} />}
      {/* El panel, por encima del velo. Es `fixed`: ocupa la pantalla entera y no hereda el relleno de #root,
          así que en Android descuenta aquí las barras del sistema (1.3.2). Sin eso, el pie con el perfil —la
          entrada a Ajustes— quedaba DEBAJO de la barra de navegación, y el logo, bajo la de estado. */}
      <div
        className={cn(
          'fixed top-0 left-0 h-full w-[250px] z-50 transition-transform duration-300 ease-in-out shadow-2xl android:box-border android:bg-card',
          open ? 'translate-x-0' : '-translate-x-full'
        )}
        style={
          IS_ANDROID
            ? {
                width: 'calc(300px + var(--safe-left, 0px))',
                paddingTop: 'var(--safe-top, 0px)',
                paddingBottom: 'var(--safe-bottom, 0px)',
                paddingLeft: 'var(--safe-left, 0px)',
              }
            : undefined
        }
      >
        <SidebarContent userProfile={userProfile} onLinkClick={() => setOpen(false)} showCloseButton={true} hostDialogs={false} />
      </div>
    </div>
  );
}

/** Devolver la barra de música escondida. */
function ShowPlayerButton() {
  const { currentSong, isPlayerVisible, setPlayerVisible, isSidebarCollapsed } = useCourse();
  if (!currentSong || isPlayerVisible) return null;
  // En la computadora aparece al acercar el ratón al borde inferior. Con el dedo no hay nada que acercar: la
  // pestaña está siempre a la vista, POR ENCIMA de la barra de navegación de Android (--safe-bottom).
  if (IS_ANDROID) {
    return (
      <div className={cn('fixed z-30 left-0 right-0', isSidebarCollapsed ? 'lg:left-[68px]' : 'lg:left-[250px]')} style={{ bottom: 'var(--safe-bottom, 0px)' }}>
        <Button
          variant="secondary"
          aria-label={tr('Mostrar el reproductor')}
          title={tr('Mostrar el reproductor')}
          className="absolute bottom-0 left-1/2 h-10 w-36 -translate-x-1/2 gap-1.5 rounded-b-none border border-b-0 border-primary/40 p-0 text-primary shadow-lg"
          onClick={() => setPlayerVisible(true)}
        >
          <Music className="h-4 w-4" />
          <ChevronUp className="h-5 w-5" />
        </Button>
      </div>
    );
  }
  return (
    <div className={cn('group fixed bottom-0 z-30 h-12', 'left-0 right-0', isSidebarCollapsed ? 'md:left-[68px]' : 'md:left-[250px]')}>
      <Button aria-label={tr('Mostrar el reproductor')}
        variant="secondary"
        className="absolute bottom-0 left-1/2 -translate-x-1/2 z-10 h-8 w-24 rounded-b-none p-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100"
        onClick={() => setPlayerVisible(true)}
      >
        <ChevronUp className="h-5 w-5" />
      </Button>
    </div>
  );
}

export default function AppShell({ children, userProfile }: { children: ReactNode; userProfile: UserProfile | null }) {
  const { currentSong } = useCourse();
  useWatchers(userProfile);
  const hasAccount = !!userProfile && !userProfile.isGuest;
  const [lacksTerms] = useState(() => !!userProfile && !hasAccepted(userProfile.id));

  return (
    // El color de fondo lo pone <body>: liso (1.6.8, Diego), salvo que la extensión Animaciones pinte detrás. En
    // Android la altura real la fija #root, que ya descuenta las barras del sistema.
    <div className="relative flex h-screen text-foreground android:h-full">
      <AppBackdrop />
      {/* La franja de la barra de estado lleva el color de la cabecera; sin ella, los fondos de Animaciones asomaban
          por encima de Frame (2.0.2). Donde Android no dibuja debajo de esa barra, no ocupa nada. */}
      {IS_ANDROID && <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-30 bg-background" style={{ height: 'var(--safe-top, 0px)' }} />}
      <Sidebar userProfile={userProfile} />
      <NavPanel userProfile={userProfile} />

      {/* `min-w-0`: sin él este item flexible conserva su `min-width: auto` y cualquier contenido ancho (una tabla, un
          calendario) estira toda la app en lugar de desplazarse dentro de su caja. */}
      <div className="flex min-w-0 flex-1 flex-col">
        <Header userProfile={userProfile} />
        {/* Invitado: la «G» del pie del menú vincula su cuenta (GuestLinkBadge). Cuenta: «Sin conexión» sube a la
            campana (ConnectionNotice). */}
        {hasAccount && <ConnectionNotice uid={userProfile.id} />}
        <div className="flex-1 flex flex-col min-h-0">
          {/* `relative` envuelve SOLO el área con scroll, siempre por encima del reproductor de música.
              `data-frame-content`: aquí va la imagen de fondo de Animaciones (1.8.0). */}
          <div data-frame-content className="relative flex min-h-0 flex-1 flex-col">
            <div className="flex-1 overflow-y-auto">
              {/* h-full: las interfaces incrustadas (Calendario, Gmail, YouTube, Drive) se centran verticalmente en el
                  espacio real, con o sin barra de reproducción. La frontera va DENTRO de <main>: si una interfaz
                  revienta, el menú y la cabecera siguen en pie y el usuario tiene por dónde salir. */}
              <main className="h-full">
                {/* Si el arranque anterior murió a medias (Android), aquí se dice por dónde iba. */}
                <BootReport />
                <InterfaceErrorBoundary>{children}</InterfaceErrorBoundary>
              </main>
            </div>
          </div>
          {/* En Android va siempre montado: al abrir Frame le pregunta al motor de música si siguió sonando sin ella. */}
          {(currentSong || IS_ANDROID) && <MusicPlayer />}
        </div>
      </div>
      <ShowPlayerButton />

      {/* Recuadro de actualización: lo abren el testigo junto al perfil y la campana. */}
      <UpdateOnDemand />
      {/* En un equipo compartido, la casilla de los Términos la marcó otra persona. */}
      {userProfile && lacksTerms && <Suspense fallback={null}><TermsGate uid={userProfile.id} /></Suspense>}
      {/* Verificador de sincronización: se abre desde la campana (1.6.8). */}
      {hasAccount && <SyncIssuesDialog />}
      {/* La nube cerró la sesión de este equipo: se reconecta sin salir (la campana, Dispositivos). */}
      {hasAccount && <ReconnectDialog userProfile={userProfile} />}
      {/* Reproductor de vídeos de estudio: vive aquí para no desmontarse al cambiar de interfaz (Estudio solo le
          reserva el hueco). */}
      <StudyVideoHost />

      {/* Lo que sigue en marcha aunque se cambie de interfaz: Wire (música, imágenes propias y adjuntos entre los
          equipos de la cuenta), la cola de «Añadir música» y, en la computadora, el puente con las IA y la despedida
          al cerrar. */}
      {(hasAccount || !IS_ANDROID) && <WireRuntime />}
      {(hasAccount || !IS_ANDROID) && <MusicDownloadsRuntime />}
      {!IS_ANDROID && <IaRuntime />}
      {!IS_ANDROID && <AppCloseGuard />}
    </div>
  );
}
