import { safeRead } from '@/lib/safe-storage';
import type { InterruptedSession, SessionNote } from '@/types';

// ============================================================
// Lo que quedó de una sesión de estudio que no se llegó a registrar.
//
// Mientras hay sesión, su estado queda en el disco cada segundo
// (data/study-clock.ts): no se depende de ningún aviso de cierre, que no llega
// cuando Frame se actualiza, se la mata o se va la luz. Al abrir se mira aquí si
// quedó algo y se ofrece retomarla, registrarla o tirarla.
// ============================================================

export const activeSessionKey = (uid: string) => `activeSession_${uid}`;
/** Hasta la 2.0.3, la que se dejaba a propósito y la que se cerraba iban aparte. */
const oldKey = (uid: string) => `interruptedSession_${uid}`;

const when = (session: InterruptedSession): number => Date.parse(session.suspendedAt ?? session.updatedAt ?? '') || 0;

/** Lo que se puede rescatar, o `null`. `origin` dice de dónde salió: solo cambia las palabras. */
export function readRecoverableSession(uid: string): InterruptedSession | null {
  const last = safeRead<InterruptedSession | null>(activeSessionKey(uid), null);
  const old = safeRead<InterruptedSession | null>(oldKey(uid), null);
  // La más reciente: una suspensión vieja que sobreviviera no puede tapar la sesión de hoy.
  const [found] = [
    ...(last ? [{ ...last, origin: last.origin ?? ('live' as const) }] : []),
    ...(old ? [{ ...old, origin: old.suspendedAt ? ('suspend' as const) : ('unload' as const) }] : []),
  ]
    .filter((session) => (session.duration ?? 0) > 0)
    .sort((a, b) => when(b) - when(a));
  if (found) return found;

  // Ni rastro de la sesión, pero sus anotaciones siguen ahí: sin esto no se podrían registrar ni quitar. El minuto de la
  // última da un suelo honesto de cuánto duró; nunca un tiempo inventado.
  const notes = safeRead<SessionNote[]>(`sessionNotes_${uid}`, []);
  if (!Array.isArray(notes) || notes.length === 0) return null;
  return {
    duration: Math.max(1, Math.round(Math.max(...notes.map((note) => note.elapsedSec ?? 0)))),
    selectionMode: safeRead<'rendimiento' | 'tiempo'>(`selectionMode_${uid}`, 'rendimiento'),
    timerMode: 'stopwatch',
    origin: 'notes',
    updatedAt: notes[notes.length - 1]?.at,
  };
}

/** Borra todo rastro: la sesión ya se registró, se retomó o se tiró. */
export function clearRecoverableSession(uid: string): void {
  localStorage.removeItem(activeSessionKey(uid));
  localStorage.removeItem(oldKey(uid));
}
