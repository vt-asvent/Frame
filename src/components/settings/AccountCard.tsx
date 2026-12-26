import { IS_ANDROID } from '@/lib/platform';
import { useState } from 'react';
import { Link2, LoaderCircle, LogOut, Settings, ShieldAlert, Trash2 } from 'lucide-react';
import GuestLinkDialog from '@/components/auth/GuestLinkDialog';
import NotionImportDialog from '@/components/extensions/NotionImportDialog';
import { NotionLogo } from '@/components/extensions/ExtensionIcons';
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
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useToast } from '@/hooks/use-toast';
import { wipeLocalAccountData } from '@/lib/account';
import { leaveDeletedNotice, markAccountDeletion } from '@/lib/account-deletion';
import { disconnectGoogle } from '@/lib/google/auth';
import { isSupabaseConfigured } from '@/lib/supabase/client';
import { deleteRemoteAccount, signOut, within, type DeleteAccountMode } from '@/lib/supabase/auth';
import { pushToCloud } from '@/lib/supabase/sync';
import { rememberGuest } from '@/lib/guest-migration';
import { collectLocalData } from '@/lib/storage-snapshot';
import { pendingChanges } from '@/lib/sync-merge';
import { cn } from '@/lib/utils';
import type { UserProfile } from '@/types';
import { errorText, tr } from '@/lib/i18n';

/** Palabra que se escribe para confirmar el borrado: en el idioma de la
 *  interfaz, igual que la instrucción que la pide. */
const confirmWord = () => tr('eliminar');
const SUPPORT_EMAIL = 'vt.asvent@gmail.com';

const WHAT_IS_LOST = [
  'Asignaturas, tareas y todo el archivo histórico',
  'Recursos, notas y documentos adjuntos',
  'Sesiones de estudio, rendimiento diario y rachas',
  'Hábitos y eventos del calendario',
  'Grabaciones de voz guardadas en la aplicación',
  'Biblioteca de música, playlists y carátulas',
  'Imágenes de perfil, portadas y personalización',
];

type DeletePhase = 'confirm' | 'working';

/**
 * Rueda de la cuenta (Ajustes) y su menú pequeño, anclado a ella: vincular
 * (solo invitados), cerrar sesión y eliminar la cuenta. «Importar de Notion»
 * es desde la 1.7.3 la extensión Notion (Ajustes → Extensiones).
 * (El panel de uso del responsable salió de la app en la 1.7.0: es la
 * página aparte de métricas, `metricas/`.)
 *
 * Sustituye al antiguo recuadro «Ajustes de cuenta» (de ahí el nombre del
 * archivo): eran cuatro opciones metidas en un recuadro a pantalla completa.
 *
 * Cierre de sesión con último respaldo; eliminación definitiva con
 * confirmación fuerte (casilla + palabra escrita). El flujo de borrado
 * termina SIEMPRE con una recarga dura de la ventana: si se desmontara
 * `MainApp` cambiando de estado, la limpieza del intervalo de sincronización
 * del layout volvería a subir un snapshot a la nube.
 */
export default function AccountMenu({ userProfile }: { userProfile: UserProfile | null }) {
  const { toast } = useToast();

  const [menuOpen, setMenuOpen] = useState(false);
  const [notionOpen, setNotionOpen] = useState(false);

  const [logoutOpen, setLogoutOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  /** Cambios que el último respaldo no pudo subir: se dice antes de salir. */
  const [unsaved, setUnsaved] = useState(0);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [phase, setPhase] = useState<DeletePhase>('confirm');
  const [confirmText, setConfirmText] = useState('');
  const [understood, setUnderstood] = useState(false);

  // Solo las cuentas de Supabase tienen identificador estable: en las sesiones
  // locales, cerrar sesión generaría un perfil nuevo y dejaría los datos
  // huérfanos, así que ahí no se ofrece la acción.
  const isCloud = !!userProfile && !userProfile.isGuest && isSupabaseConfigured;
  /** Invitado con servicio de cuentas disponible: puede vincular Google. */
  const canLink = !!userProfile && userProfile.isGuest && isSupabaseConfigured;
  const canDelete = confirmText.trim().toLowerCase() === confirmWord() && understood;

  /** Cada opción cierra el menú antes de abrir lo suyo. */
  const pick = (action: () => void) => () => {
    setMenuOpen(false);
    action();
  };

  const openDeleteDialog = () => {
    setConfirmText('');
    setUnderstood(false);
    setPhase('confirm');
    setDeleteOpen(true);
  };

  const handleLogout = async () => {
    if (!userProfile) return;
    setIsLoggingOut(true);

    // Último respaldo antes de salir: el ciclo automático es de 60 s y, sin
    // esto, se perdería hasta un minuto de trabajo.
    if (isCloud && !unsaved) {
      // Con tope: en una red colgada, salir no puede quedarse esperando.
      const backup = await within(pushToCloud(userProfile.id), 8000).catch(() => undefined);
      const left = backup?.ok ? 0 : pendingChanges(userProfile.id, collectLocalData(userProfile.id)).length;
      if (left > 0) {
        setUnsaved(left);
        setIsLoggingOut(false);
        return; // el recuadro lo cuenta, y la segunda vez sale
      }
    }

    try {
      disconnectGoogle();
    } catch {
      /* revocar tokens locales es un extra */
    }
    try {
      await signOut();
    } catch {
      /* la sesión local se limpia igualmente */
    }

    // Sesión de INVITADO: se recuerda el perfil. «Entrar como invitado» lo
    // ofrece para retomarlo, y al entrar con una cuenta Frame ofrece sumar
    // sus datos (guest-migration); sin esto quedarían huérfanos.
    if (!isCloud) {
      try {
        rememberGuest(userProfile);
      } catch {
        /* si no cabe, el borrado de sesión sigue adelante */
      }
    }

    // Ruta de perfiles locales: el layout escucha 'profileUpdated'.
    localStorage.removeItem('userProfile');
    window.dispatchEvent(new Event('profileUpdated'));
    setIsLoggingOut(false);
  };

  const handleDeleteAccount = async () => {
    if (!userProfile || !canDelete) return;
    setPhase('working');
    // Desde aquí el respaldo automático queda anulado: si no, su siguiente ciclo
    // volvería a subir a la nube lo que se está borrando.
    markAccountDeletion();

    try {
      let mode: DeleteAccountMode = 'data-only';
      let remoteError: string | null = null;

      if (isCloud) {
        const result = await deleteRemoteAccount(userProfile.id);
        mode = result.mode;
        remoteError = result.error;
      }

      if (remoteError) console.error('Borrado remoto parcial:', remoteError);
      // Primero se borra y después se dice (2.0.3): hasta la 2.0.2 el recuadro lo daba por hecho y el borrado del
      // equipo esperaba a otro botón. Cerrar la sesión desmonta este menú: el resultado lo enseña la pantalla de
      // acceso tras recargar (AuthForm).
      const kept = `${outcomeMessage(mode, remoteError)} ${tr(IS_ANDROID ? 'Los archivos que ya hubieras guardado por tu cuenta en carpetas del dispositivo (informes en Descargas, la música que copiaste) siguen donde los dejaste.' : 'Los archivos que ya hubieras guardado por tu cuenta en carpetas del equipo (audios exportados, música copiada) siguen donde los dejaste.')}`;
      try {
        // Fuera la sesión de TODOS los equipos: si solo se purgaron los datos, otro los volvería a subir.
        if (isCloud) await signOut({ everywhere: true });
      } catch {
        /* la sesión ya puede estar invalidada en el servidor */
      }
      const whole = await wipeLocalAccountData(userProfile.id);
      const notice = whole ? kept : `${kept} ${tr('Un archivo tuyo sigue abierto en otro programa: ciérralo y Frame terminará de borrarlo sola.')}`;
      leaveDeletedNotice(isCloud && mode === 'full' && !remoteError ? tr('Cuenta eliminada') : tr('Datos eliminados'), notice);
      // Recarga dura: cualquier desmontaje de React dispararía el respaldo automático del layout y resucitaría los datos.
      window.location.reload();
    } catch (error) {
      console.error('No se pudo eliminar la cuenta:', error);
      setPhase('confirm');
      toast({
        variant: 'destructive',
        title: tr('No se pudo eliminar la cuenta'),
        description: errorText(error),
      });
    }
  };

  const outcomeMessage = (mode: DeleteAccountMode, remoteError: string | null): string => {
    if (remoteError) {
      return tr('Se eliminó todo lo guardado en este dispositivo, pero el borrado en la nube quedó incompleto. Escribe a {SUPPORT_EMAIL} para terminarlo.', { SUPPORT_EMAIL });
    }
    if (!isCloud) {
      return tr('Se eliminó todo lo que la aplicación guardaba en este dispositivo. No había ningún dato en la nube.');
    }
    if (mode === 'full') {
      return tr('Tu cuenta y todos tus datos se eliminaron por completo, aquí y en la nube.');
    }
    return tr('Se eliminaron todos tus datos, aquí y en la nube, y se cerró tu sesión. Tu correo sigue registrado como cuenta de acceso: si quieres retirarlo también, escribe a {SUPPORT_EMAIL}.', { SUPPORT_EMAIL });
  };

  const deleteTitle = isCloud ? tr('Eliminar cuenta permanentemente') : tr('Eliminar todos mis datos');

  return (
    <>
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          {/* Cerrada, discreta como los botones del tema; con el menú abierto,
              sólida (como el botón activo de la barra superior). */}
          <Button
            variant={menuOpen ? 'default' : 'ghost'}
            size="icon"
            title={tr(IS_ANDROID ? 'Cerrar sesión, importar de Notion y eliminar cuenta' : 'Cerrar sesión y eliminar cuenta')}
            aria-label={tr('Opciones de la cuenta')}
            className={cn(
              'h-9 w-9 rounded-md border',
              menuOpen
                ? 'border-primary'
                : 'border-border bg-transparent text-muted-foreground hover:bg-secondary hover:text-primary'
            )}
          >
            <Settings className="h-5 w-5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={8} className="w-56 p-2">
          <div className="flex flex-col gap-1.5">
            {canLink && (
              <>
                <Button
                  variant="fantasma"
                  size="sm"
                  className="w-full justify-start android:h-11"
                  onClick={pick(() => setLinkOpen(true))}
                  title={tr('Pasa tus datos de invitado a una cuenta y quedan respaldados en la nube')}
                >
                  <Link2 className="h-4 w-4" />
                  {tr('Vincular mi cuenta')}
                </Button>
                <div role="separator" className="mx-2 my-0.5 h-px bg-border/70" />
              </>
            )}

            {/* Botones normales, sin azul fantasma (1.6.7, Diego). */}
            <Button
              variant="outline"
              size="sm"
              className="w-full justify-start android:h-11"
              onClick={pick(() => {
                setUnsaved(0);
                setLogoutOpen(true);
              })}
            >
              <LogOut className="h-4 w-4" />
              {tr('Cerrar sesión')}
            </Button>

            {IS_ANDROID && (
              <Button
                variant="outline"
                size="sm"
                className="h-11 w-full justify-start"
                onClick={pick(() => setNotionOpen(true))}
                title={tr('Tus tareas y fechas de una base de datos de Notion')}
              >
                <NotionLogo className="h-4 w-4" />
                {tr('Importar de Notion')}
              </Button>
            )}

            <Button
              variant="gris"
              size="sm"
              className="w-full justify-start android:h-11"
              onClick={pick(openDeleteDialog)}
              disabled={!userProfile}
            >
              <Trash2 className="h-4 w-4" />
              {isCloud ? tr('Eliminar cuenta') : tr('Eliminar mis datos')}
            </Button>

          </div>
        </PopoverContent>
      </Popover>

      {userProfile && canLink && <GuestLinkDialog open={linkOpen} onOpenChange={setLinkOpen} guest={userProfile} />}

      {/* En Windows, Notion es una extensión y se abre desde su panel. */}
      {IS_ANDROID && <NotionImportDialog open={notionOpen} onOpenChange={setNotionOpen} />}

      {/* --- Cerrar sesión --- */}
      <AlertDialog open={logoutOpen} onOpenChange={(open) => !isLoggingOut && setLogoutOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr('¿Cerrar sesión?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {unsaved > 0
                ? tr('No se pudo subir el último respaldo: {n} cambios están solo en este equipo. No se borran; subirán cuando vuelvas a entrar aquí con tu cuenta.', { n: unsaved })
                : isCloud
                ? tr('Se cerrará tu sesión en este dispositivo y volverás a la pantalla de acceso. Antes de salir se guarda un último respaldo, así que tus datos sincronizados se conservan intactos.')
                : tr(IS_ANDROID ? 'Tu sesión es de invitado. Tus datos NO se borran: se quedan en este dispositivo y vuelves a ellos pulsando «Entrar como invitado». Para no depender de este dispositivo, mejor vincula antes tu cuenta (en esta misma rueda, «Vincular mi cuenta»): tus datos pasan a tu cuenta y quedan respaldados en la nube.' : 'Tu sesión es de invitado. Tus datos NO se borran: se quedan en este equipo y vuelves a ellos pulsando «Entrar como invitado». Para no depender de este equipo, mejor vincula antes tu cuenta (en esta misma rueda, «Vincular mi cuenta»): tus datos pasan a tu cuenta y quedan respaldados en la nube.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isLoggingOut}>{tr('Cancelar')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={isLoggingOut}
              onClick={(e) => {
                e.preventDefault();
                void handleLogout();
              }}
            >
              {isLoggingOut && <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />}
              {tr('Cerrar sesión')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* --- Eliminar cuenta --- */}
      <AlertDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          // Durante el borrado no se cierra: termina recargando.
          if (!open && phase === 'confirm') setDeleteOpen(false);
        }}
      >
        <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="text-destructive">{deleteTitle}</AlertDialogTitle>
                <AlertDialogDescription asChild>
                  <div className="space-y-3">
                    <p>{tr('Se eliminará de forma definitiva:')}</p>
                    <ul className="list-inside list-disc space-y-1 text-xs">
                      {WHAT_IS_LOST.map((item) => (
                        <li key={item}>{tr(item)}</li>
                      ))}
                      {isCloud && <li>{tr('Tu respaldo y tus métricas en la nube')}</li>}
                    </ul>
                  </div>
                </AlertDialogDescription>
              </AlertDialogHeader>

              <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                <p className="text-xs font-semibold text-destructive">
                  {tr('Esta acción es irreversible. Frame no puede recuperar nada después.')}
                </p>
              </div>

              <div role="separator" className="mx-8 h-px bg-border/70" />

              <div className="space-y-4">
                <div className="flex items-start gap-2">
                  <Checkbox
                    id="confirmar-borrado-cuenta"
                    checked={understood}
                    disabled={phase === 'working'}
                    onCheckedChange={(value) => setUnderstood(value === true)}
                    className="mt-0.5"
                  />
                  <Label
                    htmlFor="confirmar-borrado-cuenta"
                    className="text-xs font-normal leading-snug text-muted-foreground"
                  >
                    {tr('Entiendo que perderé todos mis datos y que no hay vuelta atrás.')}
                  </Label>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="palabra-confirmacion" className="text-xs">
                    {tr('Escribe')}{' '}<span className="font-bold text-destructive">{confirmWord()}</span>{' '}{tr('para confirmar')}
                  </Label>
                  <Input
                    id="palabra-confirmacion"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    placeholder={confirmWord()}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={phase === 'working'}
                  />
                </div>
              </div>

              <AlertDialogFooter>
                <AlertDialogCancel disabled={phase === 'working'}>{tr('Cancelar')}</AlertDialogCancel>
                <AlertDialogAction
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  disabled={!canDelete || phase === 'working'}
                  onClick={(e) => {
                    // Radix cierra el diálogo al hacer clic: hay que impedirlo
                    // para conservar el estado de carga durante el proceso.
                    e.preventDefault();
                    void handleDeleteAccount();
                  }}
                >
                  {phase === 'working' && <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />}
                  {phase === 'working' ? tr('Eliminando…') : tr('Eliminar definitivamente')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
