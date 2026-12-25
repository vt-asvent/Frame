// El final de una sesión de estudio, encargado al sistema por si Frame no está delante cuando toque. Es de Android, que
// congela la app en segundo plano; en Windows Frame sigue corriendo y avisa ella.
export const armSessionAlarm = (_endsAt: number): void => undefined;
export const disarmSessionAlarm = (): void => undefined;
export const sessionAlarmIsArmedFor = (_endsAt: number): boolean => false;
