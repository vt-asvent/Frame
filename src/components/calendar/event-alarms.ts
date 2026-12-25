import type { LocalCalendarEvent } from '@/types';

// Los avisos del calendario encargados al sistema son de Android, que congela la app en segundo plano. En Windows Frame
// sigue corriendo y los da ella misma (useEventReminders.ts): aquí no hay nada que encargar.
export const armedIdFor = (_scope: string, _mark: string, _fireAt: number): number | null => null;
export const reclaimPending = async (_ids: number[]): Promise<Set<number>> => new Set();
export const onResyncRequest = (_listener: () => void) => (): void => undefined;
export const requestAlarmResync = (): void => undefined;
export const syncEventAlarms = async (_events: LocalCalendarEvent[], _scope: string | null): Promise<void> => undefined;
