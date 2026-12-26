import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';

// ============================================================
// Un solo código para Windows y Android
//
// `src/` de este repositorio es la base de las dos apps. Lo que solo existe en
// una vive en su propia capa: Frame móvil tiene un `src/` con los archivos que
// son de Android, y al compilar se superpone a esta base (un archivo de allí
// sustituye al de aquí del mismo nombre).
//
// - Una diferencia pequeña (un tamaño, un texto, un botón) se escribe aquí, con
//   IS_ANDROID o la variante `android:` de Tailwind: al compilar cada app, la
//   rama de la otra desaparece.
// - Una diferencia de fondo (cómo se guarda la música, cómo avisa el sistema) es
//   un «puerto»: un módulo con la misma forma en las dos partes.
// - Copiar un archivo entero a la capa para cambiarle unas líneas es volver a
//   tener dos códigos: `scripts/comprobar-capa.mjs` lo señala.
// ============================================================

/** Esta compilación es la de Android (se decide al compilar, no al abrir). */
export const IS_ANDROID: boolean = __ANDROID__;

/** Y corre en un celular (lado corto de menos de 600 dp; lo decide index.html antes del primer pintado). */
export const IS_PHONE = __ANDROID__ && document.documentElement.dataset.device === 'phone';

/** Corre dentro del envoltorio nativo (no en un navegador de pruebas). */
export const IS_NATIVE = (() => {
  try {
    return isTauri();
  } catch {
    return false;
  }
})();

/** Abre una dirección fuera de Frame, en el navegador del sistema. */
export async function openOutside(url: string): Promise<void> {
  if (IS_NATIVE) await openUrl(url);
  else window.open(url, '_blank', 'noopener');
}
