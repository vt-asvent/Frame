import '@/app/globals.css';
import React, { type ComponentType } from 'react';
import ReactDOM from 'react-dom/client';
import { Router } from '@/lib/navigation';
import { isTauri } from '@tauri-apps/api/core';
import { RootErrorBoundary } from '@/components/layout/InterfaceErrorBoundary';
import { initAttention } from '@/lib/attention';
import { initTheme } from '@/lib/theme';
import { prepareLang, useLang } from '@/lib/i18n';
import { mark } from '@/lib/boot-trace';
import { IS_ANDROID, openOutside } from '@/lib/platform';
import { nativeStore } from '@/lib/safe-storage';
import { startPlatform } from '@/lib/start';
import { initZoom } from '@/lib/zoom';
import WaitingForData from '@/components/layout/WaitingForData';
import TextFieldMenu, { openTextFieldMenu, textFieldAt } from '@/components/layout/TextFieldMenu';

type ErrorInput = Parameters<typeof import('@/lib/error-report').reportError>[0];
const reportError = (input: ErrorInput) =>
  void import('@/lib/error-report').then(({ reportError: report }) => report(input)).catch(() => undefined);

// Lo que cada sistema necesita antes que nada (start.ts).
startPlatform();
// Tema (claro/oscuro/dispositivo) aplicado antes de montar la interfaz.
initTheme();
initAttention();
mark('tema');

// El menú del clic derecho lo pone el motor web, y ofrece "Atrás",
// "Actualizar", "Imprimir", "Guardar como…": opciones de navegador que en una
// app no significan nada y pueden dejar la ventana en un estado que el usuario
// no pidió. En Android es el de la pulsación larga («copiar», «buscar en la
// web»…), que sobre una tarjeta solo tapa la interfaz. Se desactiva.
//
// Con UNA excepción: los campos de texto. Ahí el menú es el de cortar, copiar
// y pegar —útil y sin nada de navegación—, y quitarlo solo estorbaría. Si el
// del sistema hablara otro idioma que Frame, sale el de Frame (1.6.7).
document.addEventListener('contextmenu', (event) => {
  const field = textFieldAt(event.target);
  if (field && !openTextFieldMenu(event, field)) return;
  event.preventDefault();
});

// Archivos arrastrados desde el explorador (1.6.5) o desde otra app, en pantalla
// dividida (Android). La ventana principal deja
// que el motor web reciba los soltados (`dragDropEnabled: false`) para que la
// zona de «Adjuntar archivo» los enlace; fuera de esa zona, soltar un archivo
// no debe hacer nada (el motor lo abriría y la app se iría de su página).
// Tampoco un enlace: el motor se iría a esa página. Texto sí, en un campo de texto.
const stray = (event: DragEvent) =>
  !event.defaultPrevented && (Array.from(event.dataTransfer?.types ?? []).includes('Files') || !textFieldAt(event.target));
window.addEventListener('dragover', (event) => {
  if (!stray(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
});
window.addEventListener('drop', (event) => {
  if (stray(event)) event.preventDefault();
});
// Un enlace a otra parte se abre en el navegador del equipo: la ventana de Frame nunca sale de Frame.
window.addEventListener('click', (event) => {
  const link = event.composedPath().find((el) => el instanceof HTMLAnchorElement);
  if (event.defaultPrevented || !link || link.origin === location.origin || !/^(https?|mailto|tel):/.test(link.href)) return;
  event.preventDefault();
  void openOutside(link.href);
});
// F5 y Ctrl+R son del navegador: aquí recargaban la app y se llevaban lo que estuviera a medias.
if (import.meta.env.PROD)
  window.addEventListener('keydown', (event) => {
    if (event.key === 'F5' || (event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'r')) event.preventDefault();
  });

// Las ventanas auxiliares (la flotante de Enfoque y el vistazo al horario)
// cargan este mismo bundle, pero solo montan su pieza: nada de router,
// contextos ni datos.
const windowLabel = (() => {
  try {
    if (!isTauri()) return '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (window as any).__TAURI_INTERNALS__?.metadata?.currentWebview?.label ?? '';
  } catch {
    return '';
  }
})();

const isMiniTimerWindow = windowLabel === 'minitimer';
const isSchedulePeekWindow = windowLabel === 'schedulepeek';
if (!IS_ANDROID && windowLabel === 'main') initZoom();

const store = nativeStore();
/** Los datos no se dejaron leer: no se empieza sin ellos. */
const locked = !!store && store.sinLeer.length > 0;
/** Ni si el programa no llegó a poner su almacén en la página: lo que se guardara iría al del motor web, y parecería una Frame vacía. */
const missing = import.meta.env.PROD && windowLabel === 'main' && !store;
if (missing) reportError({ scope: 'almacen', name: 'NoStore', message: 'La página se abrió sin el almacén' });
/** Se trabajó con una versión anterior después de estrenar esta: antes de nada, lo que se hizo con ella, a su sitio. */
const recovered =
  !locked && !isMiniTimerWindow && !isSchedulePeekWindow && store
    ? import('@/lib/old-version').then(({ noteMovedRows, recoverOldVersionWork }) => {
        if (store.deAntes) recoverOldVersionWork();
        else setTimeout(noteMovedRows, 3000);
      }).catch((error) => console.error('Lo hecho con la versión anterior sigue allí', error))
    : null;

/** Hasta la 2.0.6, publicada ese día, Frame podía leer mal su propia página: a quien la estrenó antes se le repasa lo guardado. */
const mended =
  !locked && !isMiniTimerWindow && !isSchedulePeekWindow && store?.desde && store.desde < Date.UTC(2026, 11, 26, 20, 34) && localStorage.getItem('lettersMended') === null
    ? import('@/lib/mend-letters').then(({ mendLetters }) => mendLetters()).catch(() => undefined)
    : null;

// Fallos que React no ve (promesas sin atender, errores en manejadores): se
// reportan con su mensaje para poder enterarse de que algo se rompe en el
// equipo de un estudiante. Solo en la ventana principal, y con tope por
// arranque (ver ERROR_BUDGET en telemetry.ts).
if (!isMiniTimerWindow && !isSchedulePeekWindow) {
  window.addEventListener('error', (event) => {
    reportError({
      scope: 'window',
      name: event.error?.name ?? 'Error',
      message: event.message,
      stack: event.error?.stack,
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    reportError({
      scope: 'promise',
      name: reason?.name ?? 'UnhandledRejection',
      message: String(reason?.message ?? reason ?? ''),
      stack: reason?.stack,
    });
  });
}

mark('react-montado');

// Cada ventana carga SOLO lo suyo: la flotante de Estudio y el vistazo al
// horario no necesitan la app entera (ni la nube, ni las interfaces), y la
// principal arranca leyendo lo justo para pintar Inicio.
const loadView = (): Promise<{ default: ComponentType }> =>
  !IS_ANDROID && isMiniTimerWindow
    ? import('@/components/temporizador/MiniTimerWindow')
    : !IS_ANDROID && isSchedulePeekWindow
      ? import('@/components/schedule/SchedulePeekWindow')
      : import('./App');

/** Raíz suscrita al idioma: al cambiarlo, toda la interfaz se repinta en el
 *  acto (el árbol se crea aquí dentro, así que nada se queda sin repintar). */
function LangRoot({ View }: { View: ComponentType }) {
  useLang();
  return (
    // Última línea de defensa: envuelve TODO, contextos incluidos, para que
    // ningún fallo pueda dejar la ventana en blanco y sin explicación.
    <RootErrorBoundary>
      {isMiniTimerWindow || isSchedulePeekWindow ? <View /> : <Router><View /></Router>}
      <TextFieldMenu />
    </RootErrorBoundary>
  );
}

const root = ReactDOM.createRoot(document.getElementById('root')!);
const show = (view: React.ReactNode) => root.render(<React.StrictMode>{view}</React.StrictMode>);

// El diccionario del idioma guardado se carga antes del primer pintado: nunca
// se ve un parpadeo en el otro idioma. Y la interfaz antes de montarla: con
// `lazy`, React pone antes un hueco vacío y no lo cambia hasta 300 ms después.
void Promise.all([prepareLang(), store?.deAntes ? recovered : null, mended])
  .catch(() => undefined)
  .then(() => {
    if (locked || missing) return show(<WaitingForData store={store} />);
    return loadView().then(
      ({ default: View }) => show(<LangRoot View={View} />),
      (error) => show(<LangRoot View={() => { throw error; }} />)
    );
  });
