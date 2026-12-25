import { useEffect, useRef } from 'react';
import { notify } from '@/lib/notify';
import { useLang } from '@/lib/i18n';
import type { LocalCalendarEvent } from '@/types';
import { addDays, eventEnd, eventReminderSlots, toKey } from './calendar-model';
import { armedIdFor, onResyncRequest, reclaimPending, syncEventAlarms } from './event-alarms';
import { reminderContent, reminderMark, reminderTimes, slotContent } from './reminder-content';

// ============================================================
// Avisos de los eventos del calendario LOCAL.
//
// Un evento con hora y `remindBefore` avisa con la notificación nativa de
// Frame (con su sonido), también con la ventana oculta en la bandeja. En un
// rango de días avisa cada día a esa hora: «tomar la pastilla del 1 al 7».
//
// Vive junto al estado (CourseContext), no en la interfaz Calendario: el aviso
// tiene que llegar estés donde estés dentro de la app.
//
// Cada aviso se da UNA vez por día y evento; si después se cambia la hora o
// la antelación de modo que el aviso cae más tarde, se vuelve a dar a la nueva
// hora. Si Frame estaba cerrado a la hora del aviso, al abrirlo se da el
// pendiente mientras el evento no haya pasado (con un margen de 15 minutos);
// uno ya pasado no se da tarde.
//
// 1.6.8 (Diego): el recordatorio es el mismo que el de una tarea (días de la
// semana, hora y repetición, ver ReminderEditor). Avisa desde hoy hasta que
// pasa el evento; un «Recordatorio» (el tipo), solo dentro de sus días. El
// día se parte en tramos como en las tareas (eventReminderSlots): un aviso
// por tramo, así que abrir Frame tarde da el pendiente una sola vez y no una
// ráfaga. El aviso antiguo (`remindBefore`) sigue valiendo en los eventos que
// aún lo traen.
// ============================================================

const GRACE_MS = 15 * 60_000;
/** Espera tras un cambio de los eventos antes de rehacer el encargo. */
const RESYNC_DEBOUNCE_MS = 1500;
/** El horizonte de lo encargado avanza solo, una vez por hora. */
const RESYNC_EVERY_MS = 60 * 60_000;

/** `scope`: sufijo único del usuario (la clave de sus eventos); null = sin sesión. */
export function useLocalEventReminders(events: LocalCalendarEvent[], scope: string | null) {
  // Espejo: el temporizador se arma una vez por usuario y lee siempre lo último.
  const eventsRef = useRef(events);
  eventsRef.current = events;
  // Lo encargado lleva el texto en el idioma de entonces: al cambiarlo, se
  // vuelve a encargar en el nuevo (la firma `sig` cambia sola).
  const lang = useLang();

  // ---- Encargo a Android: al cambiar los eventos, al volver y cada hora ----
  const hadScope = useRef(false);
  useEffect(() => {
    if (!scope) {
      // Solo al cerrar la sesión de verdad (no mientras arranca la app) se
      // anula lo encargado para la cuenta anterior.
      if (hadScope.current) void syncEventAlarms([], null);
      hadScope.current = false;
      return;
    }
    hadScope.current = true;
    const timer = setTimeout(() => void syncEventAlarms(eventsRef.current, scope), RESYNC_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [events, scope, lang]);

  useEffect(() => {
    if (!scope) return;
    const resync = () => void syncEventAlarms(eventsRef.current, scope);
    const onVisible = () => {
      if (document.visibilityState === 'visible') resync();
    };
    const interval = setInterval(resync, RESYNC_EVERY_MS);
    document.addEventListener('visibilitychange', onVisible);
    // Al conceder el permiso de avisos (ver FullCalendarView).
    const offRequest = onResyncRequest(resync);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      offRequest();
    };
  }, [scope]);

  // ---- Reloj de la app ----
  useEffect(() => {
    if (!scope) return;
    const sentKey = `localEventReminderSent_${scope}`;
    // Copia en memoria de las marcas dadas en esta sesión: con localStorage
    // lleno o inaccesible, un aviso no se repetiría cada 30 s.
    const memo: Record<string, number> = {};

    const readSent = (): Record<string, number> => {
      try {
        const raw = window.localStorage.getItem(sentKey);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch {
        return {};
      }
    };

    const check = () => {
      const armed = eventsRef.current.filter(
        (event) =>
          !!event.time && !event.reminderEnabled && typeof event.remindBefore === 'number' && event.remindBefore >= 0
      );
      const reminded = eventsRef.current.filter((event) => event.reminderEnabled === true && !!event.reminderTime);
      if (armed.length === 0 && reminded.length === 0) return;

      const now = new Date();
      const today = toKey(now);
      const sent = { ...readSent(), ...memo };
      let changed = false;
      /** Vencidos que tenía encargados Android: se miran aparte (ver abajo). */
      const delegated: { id: number; content: { title: string; body: string } }[] = [];

      // --- Recordatorio como el de las tareas (1.6.8) ---
      for (const event of reminded) {
        // El aviso vigente: el último tramo de hoy que ya llegó.
        const due = eventReminderSlots(event, today).filter((slot) => slot.at <= now.getTime()).pop();
        if (!due || sent[due.mark]) continue;
        const alarmId = armedIdFor(scope, due.mark, due.at);
        // Sin alarma nativa avisa Frame mismo (texto como función: la campana
        // lo guarda en los dos idiomas).
        if (alarmId === null) void notify({ text: () => slotContent(event, today), kind: 'recordatorio', route: '/calendario' });
        else delegated.push({ id: alarmId, content: slotContent(event, today) });
        sent[due.mark] = memo[due.mark] = Date.now();
        changed = true;
      }

      for (const event of armed) {
        const last = eventEnd(event);
        // Hoy y mañana bastan: el aviso más adelantado es «el día antes».
        for (const day of [today, addDays(today, 1)]) {
          if (day < event.date || day > last) continue;
          const times = reminderTimes(event, day);
          if (!times) continue;
          const { at, fireAt } = times;
          if (now.getTime() < fireAt || now.getTime() > at.getTime() + GRACE_MS) continue;
          // La marca guarda cuándo se dio el aviso, y solo cuenta si fue a partir
          // de la hora de aviso actual: si luego se movió el evento o se acortó
          // la antelación, el aviso cae más tarde y se vuelve a dar.
          const mark = reminderMark(event, day);
          if (sent[mark] && sent[mark] >= fireAt) continue;

          const content = reminderContent(event, at, now);
          const alarmId = armedIdFor(scope, mark, fireAt);
          // Sin alarma nativa avisa Frame mismo, y la campana guarda el aviso
          // en los dos idiomas (por eso el texto va como función).
          if (alarmId === null) void notify({ text: () => reminderContent(event, at, now), kind: 'recordatorio', route: '/calendario' });
          else delegated.push({ id: alarmId, content });
          sent[mark] = memo[mark] = Date.now();
          changed = true;
        }
      }

      // Lo encargado a Android normalmente ya lo dio él a su hora. Si sigue
      // pendiente (se retrasó), se anula y avisa la app ahora: nunca dos veces.
      if (delegated.length) {
        void reclaimPending(delegated.map((item) => item.id)).then((reclaimed) => {
          for (const item of delegated) {
            if (reclaimed.has(item.id)) void notify({ text: () => item.content, kind: 'recordatorio', route: '/calendario' });
          }
        });
      }

      if (changed) {
        // De paso se olvidan las marcas de hace más de dos días.
        const horizon = Date.now() - 2 * 86_400_000;
        for (const [mark, at] of Object.entries(sent)) {
          if (at < horizon) {
            delete sent[mark];
            delete memo[mark];
          }
        }
        try {
          window.localStorage.setItem(sentKey, JSON.stringify(sent));
        } catch {
          /* sin almacenamiento: la copia en memoria evita repetirlo en esta sesión */
        }
      }
    };

    const initial = setTimeout(check, 8_000);
    const interval = setInterval(check, 30_000);
    // Al volver a Frame se mira en el acto: con la app congelada en segundo
    // plano el reloj no corría.
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(initial);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [scope]);
}
