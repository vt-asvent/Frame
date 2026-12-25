/**
 * Lo que cada sistema necesita antes de montar la interfaz. En Android, los
 * márgenes de sus barras y las migas del arranque (en su capa); en Windows,
 * que el motor web no vacíe por espacio la música y los audios.
 */
export function startPlatform(): void {
  void navigator.storage?.persist?.().catch(() => false);
}
