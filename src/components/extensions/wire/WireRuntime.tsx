import { useEffect, useRef } from 'react';
import { useCourse } from '@/context/CourseContext';
import { IMAGE_EDITED_EVENT } from '@/data/images';
import { useExtensionOn } from '@/lib/extensions/store';
import { forgetWireChecks, noteWirePeer, openWireFor, requestWireCycle, runWireCycle, setWireRuntime, WIRE, type WireContext } from '@/lib/extensions/wire/relay';
import { onPeerMessage } from '@/lib/sync-peers';
import { SYNC_DEEP_EVENT, SYNC_NOW_EVENT } from '@/lib/sync-status';

// ============================================================
// El relevo de Wire en segundo plano (montado en el diseño principal).
// Da una vuelta al arrancar, cada minuto y medio (cada 20 s mientras la
// vista en vivo de Ajustes está a la vista), al volver a la ventana, poco
// después de que cambie la biblioteca o los adjuntos y, desde la 1.9.2, en
// cuanto otro equipo de la cuenta avisa de que algo viajó.
// ============================================================

const SLOW_MS = 90_000;
const LIVE_MS = 20_000;

/** La vista en vivo pide más ritmo mientras se ve. */
export const wireLive = { visible: false };

export default function WireRuntime() {
  const on = useExtensionOn(WIRE);
  const { userProfile, songs, addSongs, tasks, archivedTasks, incompleteTasks, notes, archivedNotes, localEvents, recordings, areSongsLoading } = useCourse();
  const ctxRef = useRef<WireContext | null>(null);

  // Mientras la biblioteca carga no hay vuelta (1.9.6): una lista de canciones aún vacía diría
  // a los demás equipos que aquí falta todo, y empezarían a subirlo.
  ctxRef.current =
    userProfile && !areSongsLoading
      ? { uid: userProfile.id, songs, addSongs, tasks, archivedTasks, incompleteTasks, notes, archivedNotes, localEvents }
      : null;

  // Vuelta periódica.
  useEffect(() => {
    if (!on || !userProfile) return;
    setWireRuntime(true);
    let stop = false;
    let timer: number | undefined;
    const loop = async () => {
      if (stop) return;
      if (ctxRef.current && document.visibilityState === 'visible') await runWireCycle(ctxRef.current);
      if (!stop) timer = window.setTimeout(() => void loop(), wireLive.visible ? LIVE_MS : SLOW_MS);
    };
    // Antes de nada, de quién es el Drive conectado en este equipo (2.0.3).
    void openWireFor()
      .catch(() => undefined)
      .then(() => {
        if (!stop) timer = window.setTimeout(() => void loop(), 4000);
      });
    const onVisible = () => {
      if (document.visibilityState === 'visible' && ctxRef.current) requestWireCycle(1500);
    };
    // «Sincronizar ahora» / «Corregir» (Ajustes → Dispositivos): una vuelta ya.
    const onNow = () => ctxRef.current && requestWireCycle(0);
    // Otro equipo subió o bajó algo: esta vuelta no espera al minuto y medio
    // (ni a que la ventana esté a la vista: en la laptop, minimizada también llega).
    const stopPeers = onPeerMessage((message) => {
      if (message.t !== 'wire') return;
      // Si ese equipo tiene Wire en otro Drive, nunca se pasarán nada: que se sepa (1.9.6).
      noteWirePeer(message);
      if (ctxRef.current) requestWireCycle(1500);
    });
    // Una portada nueva no cambia ninguna lista: lo dice ella.
    const onImage = () => ctxRef.current && requestWireCycle(5000);
    window.addEventListener(IMAGE_EDITED_EVENT, onImage);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(SYNC_DEEP_EVENT, forgetWireChecks);
    window.addEventListener(SYNC_NOW_EVENT, onNow);
    return () => {
      stop = true;
      setWireRuntime(false);
      window.clearTimeout(timer);
      stopPeers();
      window.removeEventListener(IMAGE_EDITED_EVENT, onImage);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(SYNC_DEEP_EVENT, forgetWireChecks);
      window.removeEventListener(SYNC_NOW_EVENT, onNow);
    };
  }, [on, userProfile?.id]);

  // Cambió la biblioteca, los adjuntos o las grabaciones (aquí o en otro equipo): vuelta pronto (con el contexto nuevo).
  const files = [...tasks, ...localEvents].reduce((sum, owner) => sum + (owner.attachments?.length ?? 0), 0);
  const fingerprint = `${songs.length}:${songs.filter((s) => s.isFavorite).length}:${files}:${notes.filter((n) => n.kind === 'file').length}:${recordings.length}`;
  useEffect(() => {
    if (!on || !ctxRef.current) return;
    const timer = window.setTimeout(() => ctxRef.current && void runWireCycle(ctxRef.current), 5000);
    return () => window.clearTimeout(timer);
  }, [on, fingerprint, areSongsLoading]);

  return null;
}
