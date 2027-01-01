import React, { useEffect, useState, ReactNode, useCallback } from 'react';
import AppShell from '@/components/layout/AppShell';
import { CourseProvider } from '@/context/CourseContext';
import OverdueTasksAlert from '@/components/tasks/OverdueTasksAlert';
import AuthForm from '@/components/auth/AuthForm';
import type { UserProfile, InterruptedSession } from '@/types';
import CompleteProfileForm from '@/components/auth/CompleteProfileForm';
import PageLoader from '@/components/layout/PageLoader';
import { Toaster } from '@/components/ui/toaster';
import InterruptedSessionManager from '@/components/auth/InterruptedSessionManager';
import { clearRecoverableSession, readRecoverableSession } from '@/lib/session-recovery';
import { study } from '@/data/study-clock';
import { flushEvents, hookTelemetryFlushOnOnline, pruneTelemetryStamps, trackDaily, trackEvent } from '@/lib/telemetry';
import { useTodayKey } from '@/hooks/use-today';
import { usePathname } from '@/lib/navigation';
import { APP_VERSION } from '@/lib/version';
import { findGuestToAdopt, rememberAdoptionAnswer } from '@/lib/guest-migration';
import {
  clearGuestLinkPending,
  mergeGuestIntoAccount,
  guestLinkFor,
  askToBringGuest,
  setGuestLinkState,
  usernameFromGoogle,
  type PendingGuestLink,
  markGuestLinkPending,
} from '@/lib/guest-link';
import GuestLinkOverlay from '@/components/auth/GuestLinkOverlay';
import { validateUsername } from '@/components/auth/AuthShell';
import { isSupabaseConfigured } from '@/lib/supabase/client';
import {
  SESSION_OPENED_EVENT,
  SESSION_OPEN_FAILED_EVENT,
  getActiveSession,
  hasStoredSession,
  onAuthChange,
  storedSessionUserId,
  tidyName,
  updatePersonNames,
  updateUsername,
} from '@/lib/supabase/auth';
import { CLOUD_APPLIED_EVENT, pushToCloud, pullFromCloud, readCursor } from '@/lib/supabase/sync';
import { toast } from '@/hooks/use-toast';
import { startLiveSync } from '@/lib/supabase/live-sync';
import { startAccountSettings } from '@/lib/account-settings';
import { startImageRefs } from '@/lib/image-refs';
import { startSyncCheck } from '@/lib/sync-check';
import { startRecordingsSweep } from '@/lib/recordings-sync';
import { startDevices } from '@/lib/devices';
import { resetSyncStatus } from '@/lib/sync-status';
import { startImageRestore } from '@/lib/image-sync';
import { startSyncFiles } from '@/lib/sync-files';
import { clearSessionLost, markSessionLost } from '@/lib/connection-status';
import { startSessionGuard } from '@/lib/supabase/session-guard';
import { consumeIntentionalSignOut, uploadUsername, waitingUsername } from '@/lib/supabase/auth';
import { startUpdaterLoop } from '@/lib/updater';
import { mark } from '@/lib/boot-trace';
import { IS_ANDROID } from '@/lib/platform';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { prepareProfile } from '@/lib/profile-scope';
import type { Session } from '@supabase/supabase-js';
import { recordAcceptance } from '@/lib/terms-acceptance';
import { tr, useLang } from '@/lib/i18n';
import { GUEST_NAME, usernameLabel } from '@/lib/enum-labels';
import { disconnectGoogle } from '@/lib/google/auth';

function MainApp({ children, userProfile }: { children: ReactNode; userProfile: UserProfile }) {
  const uid = userProfile.id;
  const lang = useLang();
  const [interruptedSession, setInterruptedSession] = useState<InterruptedSession | null>(null);
  const [isCheckingSession, setIsCheckingSession] = useState(true);

  useEffect(() => {
    let alive = true;
    const unbind = study.bind(uid);
    // Una sola comprobación al arrancar, por id y no por objeto: editar el nombre crea un perfil nuevo con el mismo id y
    // reabriría el rescate sobre la sesión viva.
    void (async () => {
      const left = readRecoverableSession(uid);
      const offer = left && (await study.takeUp(left));
      if (!alive) return;
      setInterruptedSession(offer);
      setIsCheckingSession(false);
    })();
    return () => {
      alive = false;
      unbind();
    };
  }, [uid]);

  // Uso: una apertura al día por estudiante y una marca por pantalla al día.
  // Es lo que permite saber cuántos usan Frame CADA día y qué abren; nunca
  // viaja contenido. Ver src/lib/telemetry.ts.
  const pathname = usePathname();
  const today = useTodayKey(); // abierta de un día para otro, el nuevo también cuenta
  useEffect(() => {
    if (!userProfile) return;
    pruneTelemetryStamps();
    hookTelemetryFlushOnOnline();
    trackDaily('app_open', 'app', { version: APP_VERSION, guest: userProfile.isGuest === true });
    void flushEvents();
  }, [userProfile, today]);

  useEffect(() => {
    if (!userProfile) return;
    trackDaily('screen_view', pathname, { screen: pathname });
  }, [pathname, userProfile]);

  // Sincronización en la nube (solo usuarios autenticados): respaldo periódico + al cerrar.
  //
  // Depende del ID y no del objeto de perfil: cambiar el nombre o el avatar
  // crea un objeto nuevo, y con él este efecto se desmontaba y volvía a montar
  // lanzando una sincronización completa de propina.
  const syncUid = userProfile && !userProfile.isGuest ? userProfile.id : null;
  useEffect(() => {
    if (!syncUid || !isSupabaseConfigured) return;
    const uid = syncUid;

    // En vivo: sube al cambiar algo, avisa a los otros dispositivos por
    // Realtime y baja en cuanto ellos avisan (lib/supabase/live-sync.ts).
    const stopLiveSync = startLiveSync(uid);
    // Las fotos que subió una versión anterior, si aquí faltan: lib/image-sync.ts.
    const stopImageRestore = startImageRestore(uid);
    // 1.6.8: las de asignaturas, colecciones y playlists por referencia; los
    // ajustes que siguen a la cuenta (idioma, proporción, ciudad del clima); y
    // el verificador de lo que no está sincronizado (la campana).
    const stopImageRefs = startImageRefs(uid);
    const stopSettings = startAccountSettings(uid);
    const stopSyncCheck = startSyncCheck(uid);
    const stopRecordings = startRecordingsSweep(uid);
    // 1.9.2: este equipo en Ajustes → Dispositivos (lib/devices.ts).
    const stopDevices = startDevices(uid);
    const handleUnload = () => { void pushToCloud(uid); };
    window.addEventListener('beforeunload', handleUnload);

    return () => {
      stopLiveSync();
      stopImageRestore();
      stopImageRefs();
      stopSettings();
      stopSyncCheck();
      stopRecordings();
      stopDevices();
      resetSyncStatus();
      window.removeEventListener('beforeunload', handleUnload);
      // Último respaldo, solo si la sesión de esta cuenta sigue aquí. Al cerrar
      // sesión ya no está (el respaldo se hizo antes de salir): intentarlo solo
      // dejaba un «la sincronización falló» que recibía a quien entrara después.
      if (storedSessionUserId() === uid) void pushToCloud(uid);
    };
  }, [syncUid]);

  // «Sincronizar datos»: los archivos, por el Google Drive de la persona (lib/sync-files.ts).
  const email = userProfile.email ?? '';
  useEffect(() => (syncUid && email ? startSyncFiles(syncUid, email) : undefined), [syncUid, email]);

  /** `resumed`: sigue abierta, y su rastro en el disco es el de ahora. */
  const handleSessionHandled = (resumed: boolean) => {
    if (!resumed) clearRecoverableSession(uid);
    setInterruptedSession(null);
  };

  if (isCheckingSession) {
    return <PageLoader />;
  }

  mark('datos-cargados');

  return (
    <CourseProvider userProfile={userProfile}>
      <AppShell userProfile={userProfile}>
        {/* Al cambiar de idioma, la página abierta se monta de nuevo: así nada
            de lo que calculó (y guardó en memoria) se queda en el idioma
            anterior. El resto (barra lateral, reproductor, datos) solo se
            repinta: la música y el temporizador siguen como estaban. */}
        <React.Fragment key={lang}>{children}</React.Fragment>
      </AppShell>
      <Toaster />
      {/* Alerta diaria de tareas vencidas (reprogramar/culminar/eliminar) */}
      <OverdueTasksAlert />
      {interruptedSession && (
        <InterruptedSessionManager
          session={interruptedSession}
          onDone={handleSessionHandled}
        />
      )}
    </CourseProvider>
  );
}

/** El nombre con que este equipo guarda el perfil de esa cuenta. */
function usernameHere(uid: string): string {
  try {
    const profile = JSON.parse(localStorage.getItem('userProfile') ?? 'null') as UserProfile | null;
    return profile?.id === uid ? profile.username || '' : '';
  } catch {
    return '';
  }
}

function AppController({ children }: { children: React.ReactNode }) {
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [authStatus, setAuthStatus] = useState<'loading' | 'unauthenticated' | 'needs-completion' | 'authenticated'>('loading');

  // Actualizaciones: solo se MIRA si hay versión nueva (testigo del sidebar y
  // campana). Instalar lo decide el usuario en el recuadro de actualización.
  useEffect(() => startUpdaterLoop(), []);
  // El vigía de la sesión (1.9.5): la renueva en cuanto algo la pone en duda (session-guard.ts).
  useEffect(() => startSessionGuard(), []);

  // Gmail, YouTube y Classroom: las páginas son de cada perfil (1.6.7). Al
  // cambiar de cuenta se cierran las del anterior, y la sesión de Google que
  // hasta la 1.6.6 compartían todos los perfiles se borra una sola vez.
  useEffect(() => {
    if (IS_ANDROID || !isTauri()) return;
    void invoke('google_embed_close_all').catch(() => undefined);
  }, [userProfile?.id]);
  useEffect(() => {
    if (IS_ANDROID || !isTauri() || localStorage.getItem('googleSessionIsolated') === '1') return;
    void invoke<number>('clear_shared_google_session')
      .then(() => localStorage.setItem('googleSessionIsolated', '1'))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    /** Usuario ya hidratado en este arranque: evita repetir el trabajo. */
    let hydratedUid: string | null = null;
    // Mientras se restaura la sesión guardada, supabase-js emite SIGNED_IN con
    // ella (`_recoverAndRefresh`, al iniciarse) antes de que `init` la hidrate:
    // sin esta marca se hidrataba dos veces, con dos bajadas de la nube a la
    // vez, y cada arranque contaba como inicio de sesión nuevo (13-oct-2026).
    let booting = true;
    /** Traslado de invitado en marcha (evita hacerlo dos veces a la vez). */
    let guestLinkInFlight = false;

    const loadProfile = (): UserProfile | null => {
      let loaded: UserProfile | null = null;
      try {
        const storedProfileRaw = localStorage.getItem('userProfile');
        if (storedProfileRaw) {
          const profile: UserProfile = JSON.parse(storedProfileRaw);

          // --- ID Validation and Regeneration ---
          // Dos formas válidas de id: los 12 dígitos de un perfil local y el UUID
          // de una cuenta de Supabase. Antes solo se aceptaba la primera, y esta
          // función se ejecuta también al guardar el nombre o el avatar en
          // Ajustes: a quien entraba con Google se le REGENERABA el id, la app
          // pasaba a leer claves vacías (todo "desaparecía" hasta reiniciar) y
          // la nube dejaba de sincronizar por no coincidir el id con la sesión.
          const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(profile.id ?? '');
          const isValidId = !!profile.id && (/^\d{12}$/.test(profile.id) || isUuid);
          if (!isValidId) {
              const timestampPart = String(Date.now()).slice(-8);
              const randomPart = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
              profile.id = timestampPart + randomPart;
              localStorage.setItem('userProfile', JSON.stringify(profile));
          }
          // --- End ID Validation ---
          
          // --- CreatedAt Back-fill ---
          if (!profile.createdAt) {
              profile.createdAt = new Date().toISOString();
              localStorage.setItem('userProfile', JSON.stringify(profile));
          }
          // --- End CreatedAt Back-fill ---

          if (profile.username) {
            // Camino sin red de una cuenta: sin esto, el SIGNED_IN que supabase-js
            // repite al recuperar el foco disparaba una rehidratación completa.
            if (!profile.isGuest) hydratedUid = profile.id;
            prepareProfile(profile.id);
            setUserProfile(profile);
            setAuthStatus('authenticated');
            loaded = profile;
          } else {
            setAuthStatus('needs-completion');
          }
        } else {
          // Pantalla de acceso: quien entre ahora se hidrata SIEMPRE. Sin esto,
          // si el cierre de sesión no llegó a avisar (SIGNED_OUT), volver a
          // entrar con la misma cuenta se ignoraba y el botón giraba sin fin.
          // Y el perfil en memoria se suelta aquí, no solo con ese aviso.
          hydratedUid = null;
          setUserProfile(null);
          setAuthStatus('unauthenticated');
        }
      } catch (e) {
        console.error("Failed to parse user profile from localStorage", e);
        hydratedUid = null;
        // El perfil es la llave de todos los datos (`courses_<id>`, `tasks_<id>`…):
        // borrarlo a ciegas los dejaba huérfanos. El valor ilegible se aparta
        // por si hay que rescatar el id a mano, y se vuelve al acceso.
        try {
          const broken = localStorage.getItem('userProfile');
          if (broken) localStorage.setItem('userProfile__corrupt', broken);
          localStorage.removeItem('userProfile');
        } catch {
          /* almacenamiento vetado: nada más que hacer */
        }
        setAuthStatus('unauthenticated');
      }
      return loaded;
    };

    /**
     * `background` (1.7.2): la cuenta ya está pintada desde el equipo (la
     * restauró `loadProfile` al arrancar); la nube se baja sin esperar y la
     * interfaz relee lo fusionado cuando llega. Antes, cada arranque con
     * cuenta esperaba a la sesión y a la bajada (hasta 12 s de pantalla de
     * carga, y más con la red lenta: Diego medía ~20 s).
     */
    const hydrateFromSession = async (session: Session, fresh = false, background = false) => {
      const user = session.user;
      hydratedUid = user.id;
      // Sesión viva de nuevo: fuera el aviso de «vuelve a entrar».
      clearSessionLost();
      const username = waitingUsername(user.id) || (user.user_metadata?.username as string) || '';
      const firstNames = String(user.user_metadata?.first_names ?? '').trim();
      const lastNames = String(user.user_metadata?.last_names ?? '').trim();
      const profile: UserProfile = {
        id: user.id,
        username,
        isGuest: false,
        email: user.email ?? undefined,
        createdAt: user.created_at || new Date().toISOString(),
        ...(firstNames ? { firstNames } : {}),
        ...(lastNames ? { lastNames } : {}),
      };

      // Nube -> local antes de montar la app. Con tope: en una red lenta
      // (la del colegio) la espera no puede ser indefinida. Si se agota, se
      // entra con lo que hay en el equipo y el siguiente ciclo de
      // sincronización fusiona la nube (fusión a tres bandas: no pisa nada).
      const pull = pullFromCloud(user.id);
      try {
        const first = background
          ? null
          : await Promise.race([pull, new Promise<null>((resolve) => setTimeout(() => resolve(null), 12_000))]);
        // La bajada tardó más que la espera y la app ya se montó con lo del
        // disco: cuando termine, que relea lo fusionado. Si no, su siguiente
        // guardado pisaría lo que llegó de la nube.
        if (first === null) {
          // Un equipo recién estrenado se vería vacío sin decir por qué.
          const notice = background || readCursor(user.id) ? null : toast({ title: tr('Trayendo tus datos de la nube'), description: tr('La conexión va lenta: irán apareciendo solos.'), duration: Infinity });
          void pull
            .then((result) => {
              if (result.applied) window.dispatchEvent(new Event(CLOUD_APPLIED_EVENT));
            })
            .catch(() => undefined)
            .finally(() => notice?.dismiss());
        }
      } catch (e) {
        console.error('pullFromCloud failed', e);
      }

      // --- Invitado que vincula su cuenta de Google (ver guest-link.ts) ---
      // La marca se deja justo antes de abrir la sesión: si Frame se cerró a
      // mitad, este arranque termina el trabajo. La fusión solo AÑADE, así
      // que repetirla nunca duplica ni borra nada.
      //
      // Solo vale para la cuenta que la estrenó.
      let pending = guestLinkFor(user);
      // Quien entró con Google desde la pantalla de acceso y tiene en este equipo un perfil de invitado con datos: se le
      // ofrece sumarlo. Si dice que sí, queda la misma marca, y si algo se corta se termina al abrir.
      let asked = false;
      if (!pending && fresh && !guestLinkInFlight) {
        const guest = findGuestToAdopt(user.id);
        if (guest && (await askToBringGuest(guest.username ? usernameLabel(guest.username) : undefined))) {
          markGuestLinkPending(guest, {}, { account: user.id });
          pending = guestLinkFor(user);
          asked = true;
        } else if (guest) rememberAdoptionAnswer(user.id, guest.id);
      }
      let linkedGuest: PendingGuestLink | null = null;
      if (pending && !guestLinkInFlight) {
        guestLinkInFlight = true;
        setGuestLinkState({ phase: 'merging' });
        try {
          // Antes que nada, la cuenta entera: sin lo de su nube, las metas y los ajustes del invitado pasarían por suyos.
          const cloud = await Promise.race([pull, new Promise<null>((resolve) => setTimeout(() => resolve(null), 60_000))]);
          if (!cloud?.ok) throw new Error(tr('No se pudo traer tu cuenta de la nube.'));
          const result = await mergeGuestIntoAccount({ id: pending.guestId }, user.id, pending.picture);
          clearGuestLinkPending();
          if (!asked) linkedGuest = pending;
          setGuestLinkState({ phase: 'uploading', result });
          const sent = await Promise.race([pushToCloud(user.id), new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000))]);
          setGuestLinkState({ phase: 'done', result, backedUp: sent?.ok === true }); // si no, el ciclo automático lo sube después
        } catch (e: any) {
          console.error('No se pudo vincular el invitado', e);
          setGuestLinkState({ phase: 'error', message: e?.message ? String(e.message) : undefined });
        } finally {
          guestLinkInFlight = false;
        }
      }

      // Cuenta NUEVA que viene de un invitado: el perfil se completa solo con
      // el nombre que dio Google, sin otra pantalla. Si algo falla, «Completa
      // tu perfil» aparece con el nombre de usuario ya escrito.
      let finalUsername = username;
      let finalFirst = firstNames;
      let finalLast = lastNames;
      if (!finalUsername && linkedGuest) {
        const auto = {
          username:
            linkedGuest.username && linkedGuest.username !== GUEST_NAME
              ? linkedGuest.username.slice(0, 12)
              : usernameFromGoogle(linkedGuest.firstNames, tr('Estudiante')),
          firstNames: tidyName(linkedGuest.firstNames ?? ''),
          lastNames: tidyName(linkedGuest.lastNames ?? ''),
        };
        finalFirst = finalFirst || auto.firstNames;
        finalLast = finalLast || auto.lastNames;
        if (!validateUsername(auto.username)) {
          try {
            const saved = await updateUsername(auto.username);
            if (!saved.error) {
              finalUsername = auto.username;
              // Los nombres de Google son un extra: si fallan, no frenan nada.
              if (auto.firstNames || auto.lastNames) await updatePersonNames(auto).catch(() => undefined);
            }
          } catch {
            /* se completará a mano */
          }
        }
      }
      // Lo pudo completar en este equipo mientras la nube contestaba.
      if (!finalUsername) finalUsername = usernameHere(user.id);
      const finalProfile: UserProfile = {
        ...profile,
        username: finalUsername,
        ...(finalFirst ? { firstNames: finalFirst } : {}),
        ...(finalLast ? { lastNames: finalLast } : {}),
      };

      localStorage.setItem('userProfile', JSON.stringify(finalProfile));
      void recordAcceptance(user);
      void uploadUsername(user.id);
      // Solo los inicios de sesión de verdad, no cada arranque con sesión viva.
      if (fresh) trackEvent('account_signed_in', { provider: String(user.app_metadata?.provider ?? 'email') });
      if (linkedGuest) {
        const since = Date.parse(linkedGuest.createdAt);
        trackEvent('guest_linked', {
          days_as_guest: Number.isNaN(since) ? -1 : Math.floor((Date.now() - since) / 86_400_000),
          auto_profile: Boolean(finalUsername),
          guest: linkedGuest.guestId, // sus métricas viajan ahora con la cuenta: la nube quita las suyas, y no cuenta dos veces
        });
      }
      prepareProfile(finalProfile.id);
      setUserProfile(finalProfile);
      setAuthStatus(finalUsername ? 'authenticated' : 'needs-completion');
    };

    const init = async () => {
      // Lo que las versiones anteriores dejaron guardado de Google (tokens en
      // claro que ya nada usa) se borra en cada arranque (1.7.0).
      disconnectGoogle();
      // Primero lo que hay en el equipo: Frame se pinta en el acto, con o sin
      // red (1.7.2). La sesión de la nube se comprueba después, sin bloquear.
      const stored = loadProfile();
      if (!isSupabaseConfigured) return;
      try {
        const session = await getActiveSession();
        if (!session?.user) {
          // Una cuenta sin sesión guardada no vuelve sola: que se sepa, y cómo reconectarla.
          if (stored && !stored.isGuest && !hasStoredSession()) markSessionLost(stored.id);
          return;
        }
        // La misma cuenta que ya está pintada: la nube, en segundo plano. Otra
        // (o ninguna guardada): se hidrata como siempre.
        const background = !!stored && !stored.isGuest && stored.id === session.user.id;
        // Alguien entró mientras esto esperaba y ya se le hidrató (SESSION_OPENED_EVENT).
        if (!background && session.user.id === hydratedUid) return;
        await hydrateFromSession(session, false, background);
      } catch (e) {
        console.error('Supabase session check failed', e);
      }
    };

    void init().finally(async () => {
      booting = false;
      // Quien inició sesión MIENTRAS Frame arrancaba vio descartado su SIGNED_IN
      // (abajo): si hay una sesión que nadie hidrató, se atiende ahora.
      if (!isSupabaseConfigured) return;
      try {
        const session = await getActiveSession();
        if (session?.user && session.user.id !== hydratedUid) await hydrateFromSession(session, true);
      } catch (e) {
        console.error('Supabase late session check failed', e);
      }
    });

    // Listen for custom event to reload profile
    window.addEventListener('profileUpdated', loadProfile);

    // Alguien acaba de entrar (correo, Google): auth.ts lo dice con la sesión en
    // la mano. No se espera al SIGNED_IN de supabase-js, que puede tardar medio
    // minuto si la biblioteca aún está arrancando; cuando llegue, ya es la
    // misma cuenta y se ignora abajo.
    /** Abre la sesión de quien entra; si algo lo impide (el equipo sin espacio…), el acceso lo dice y deja reintentar. */
    const openSession = (session: Session) => {
      void hydrateFromSession(session, true).catch((error) => {
        console.error('No se pudo abrir la sesión', error);
        hydratedUid = null;
        window.dispatchEvent(new Event(SESSION_OPEN_FAILED_EVENT));
      });
    };
    const onSessionOpened = (event: Event) => {
      const session = (event as CustomEvent<Session | null>).detail;
      if (!session?.user || session.user.id === hydratedUid) return;
      openSession(session);
    };
    window.addEventListener(SESSION_OPENED_EVENT, onSessionOpened);

    const unsubscribe = isSupabaseConfigured
      ? onAuthChange((event, session) => {
          if (event === 'SIGNED_IN' && session?.user) {
            // supabase-js repite SIGNED_IN cada vez que la ventana recupera el
            // foco. Rehidratar ahí suponía, en CADA alt-tab: una sincronización
            // completa con la nube, recargar todo el estado desde disco, releer
            // todas las canciones de IndexedDB y reiniciar la cola de música.
            // Solo se hidrata cuando de verdad entra un usuario distinto.
            if (booting || session.user.id === hydratedUid) return;
            openSession(session);
          } else if (event === 'SIGNED_OUT') {
            // Un aviso atrasado (supabase-js lo tuvo en cola mientras arrancaba):
            // si hay una sesión guardada, alguien entró DESPUÉS de ese cierre. No
            // se le echa por un cierre que ya pasó.
            if (hasStoredSession()) {
              consumeIntentionalSignOut();
              return;
            }
            // ¿Lo pidió el usuario? Si no (la nube cerró la sesión por su
            // cuenta: token revocado, cambio de contraseña…), NO se le echa:
            // sus datos siguen en el equipo y la campana le ofrece volver a
            // conectar cuando quiera para seguir sincronizando.
            const asked = consumeIntentionalSignOut();
            // Sin cuenta a la vista (un invitado, la pantalla de acceso) es el aviso atrasado de un cierre que ya pasó:
            // quien entró después no tiene nada que ver con él.
            if (!hydratedUid) return;
            if (!asked) {
              markSessionLost(hydratedUid);
              return;
            }
            hydratedUid = null;
            localStorage.removeItem('userProfile');
            setUserProfile(null);
            setAuthStatus('unauthenticated');
          }
        })
      : () => {};

    return () => {
      window.removeEventListener('profileUpdated', loadProfile);
      window.removeEventListener(SESSION_OPENED_EVENT, onSessionOpened);
      unsubscribe();
    };
  }, []);

  const handleProfileComplete = useCallback((completedProfile: UserProfile) => {
    // The form has already saved the full profile to localStorage.
    // Now we update the state to render the main app.
    prepareProfile(completedProfile.id);
    setUserProfile(completedProfile);
    setAuthStatus('authenticated');
  }, []);


  if (authStatus === 'loading') {
    return <PageLoader />;
  }
  if (authStatus !== 'authenticated') mark('listo'); // el acceso también es haber abierto bien
  
  if (authStatus === 'authenticated' && userProfile) {
    mark('perfil-leido');
    return (
      <>
        <MainApp key={userProfile.id} userProfile={userProfile}>{children}</MainApp>
        <GuestLinkOverlay />
      </>
    );
  }

  if (authStatus === 'needs-completion') {
    // El <Toaster /> de MainApp no existe todavía en estas dos pantallas: sin
    // el suyo propio, todos los avisos del acceso (contraseña incorrecta,
    // «confirma tu correo», errores de Google) se perdían sin verse.
    return (
      <>
        <CompleteProfileForm onProfileComplete={handleProfileComplete} />
        <Toaster />
        <GuestLinkOverlay />
      </>
    );
  }

  // Default to unauthenticated
  return (
    <>
      <AuthForm />
      <Toaster />
      <GuestLinkOverlay />
    </>
  );
}


export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return <AppController>{children}</AppController>;
}
