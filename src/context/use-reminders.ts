import { useEffect, useRef } from 'react';
import { useLang } from '@/lib/i18n';
import { useNotificationPrefs } from '@/lib/notification-log';
import { startReminderVoice, type ReminderVoice } from '@/lib/reminder-voice';
import type { LocalCalendarEvent, Task } from '@/types';

/** Los recordatorios de quien tiene Frame abierta (data/reminders.ts), al día con lo que cambie. */
export function useReminders(uid: string, tasks: Task[], events: LocalCalendarEvent[]): void {
  const voice = useRef<ReminderVoice | null>(null);
  useEffect(() => {
    voice.current = startReminderVoice(uid);
    return () => voice.current?.stop();
  }, [uid]);
  // El texto va en el idioma de Frame, y las preferencias también valen para lo que da el sistema.
  const lang = useLang();
  const { enabled, sound } = useNotificationPrefs();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false); // al empezar ya se miran
    const soon = setTimeout(() => voice.current?.refresh(), 1000);
    return () => clearTimeout(soon);
  }, [tasks, events, lang, enabled, sound]);
}
