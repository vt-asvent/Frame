import { useEffect } from 'react';
import { differenceInCalendarDays, format, startOfDay } from 'date-fns';
import { tr } from '@/lib/i18n';
import { notify } from '@/lib/notify';
import { safeRead, safeWrite } from '@/lib/safe-storage';
import type { Task } from '@/types';

/**
 * Recordatorios de tareas. Cada una lleva el SUYO y nace apagado: días de la semana, hora y, para lo muy importante, cada
 * cuántos minutos reaparece ese día. El día se parte en tramos (el 0 empieza a la hora elegida y, si se repite, cada uno
 * dura ese intervalo) y se avisa UNA vez por tramo: abrir Frame tarde da el aviso pendiente una sola vez, no una ráfaga.
 */
export function useTaskReminders(uid: string, tasks: Task[]): void {
  useEffect(() => {
    const armed = tasks.filter((task) => task.reminderEnabled === true && !!task.reminderTime && (task.progress ?? 0) < 100);
    if (armed.length === 0) return;
    const key = `taskReminderLastSent_tasks_${uid}`;

    const check = () => {
      const now = new Date();
      const sent = safeRead<Record<string, string | number>>(key, {});
      let changed = false;
      for (const task of armed) {
        if (task.reminderDays?.length && !task.reminderDays.includes(now.getDay())) continue;
        const [h, m] = (task.reminderTime ?? '').split(':').map(Number);
        const start = startOfDay(now).setHours(h, m);
        if (Number.isNaN(start) || now.getTime() < start) continue;
        const every = Math.max(0, task.reminderRepeatMinutes ?? 0) * 60_000;
        const slot = `${format(now, 'yyyy-M-d')}#${every > 0 ? Math.floor((now.getTime() - start) / every) : 0}`;
        if (sent[task.id] === slot) continue;
        const days = task.dueDate ? differenceInCalendarDays(new Date(task.dueDate), now) : null;
        const when = () => (days === null ? '' : days < 0 ? tr(' · vencida') : days === 0 ? tr(' · vence hoy') : days === 1 ? tr(' · vence mañana') : tr(' · en {diff} días', { diff: days }));
        void notify({
          text: () => ({ title: tr('Recordatorio de tarea'), body: `${task.name}${task.courseName ? ` — ${task.courseName}` : ''}${when()}` }),
          kind: 'recordatorio',
          route: '/tareas',
        });
        sent[task.id] = slot;
        changed = true;
      }
      if (!changed) return;
      // De paso se olvidan las marcas de tareas que ya no existen.
      const alive = new Set(tasks.map((task) => task.id));
      for (const id of Object.keys(sent)) if (!alive.has(id)) delete sent[id];
      safeWrite(key, sent);
    };

    const first = setTimeout(check, 12_000);
    const each = setInterval(check, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(each);
    };
  }, [uid, tasks]);
}
