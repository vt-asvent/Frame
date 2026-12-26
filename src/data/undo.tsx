import { ToastAction } from '@/components/ui/toast';
import { toast } from '@/hooks/use-toast';
import { tr } from '@/lib/i18n';
import { IS_ANDROID } from '@/lib/platform';

// ============================================================
// Deshacer lo último que se quitó: con Ctrl+Z en la computadora y con un botón
// en el aviso en Android.
//
// El cambio ya está guardado cuando se ofrece: `undo` lo devuelve escribiendo
// otra vez, y `commit` hace lo que no tiene vuelta atrás (archivos, imágenes,
// audios, la métrica) cuando ya no cabe deshacerlo.
// ============================================================

export interface Undoable {
  /** `false`: no se pudo guardar, y todo sigue como estaba. */
  undo: () => boolean;
  commit?: () => void;
}

/** Lo que se puede deshacer. */
const UNDO_MS = 7000;

let last: { action: Undoable; timer: ReturnType<typeof setTimeout>; title: string } | null = null;

/** Lo último ya no se puede deshacer: lo irreversible se hace ahora. */
export function settleUndo(): void {
  if (!last) return;
  const { action, timer } = last;
  clearTimeout(timer);
  last = null;
  try {
    action.commit?.();
  } catch (error) {
    console.error('No se pudo terminar lo que ya no se deshace', error);
  }
}

/** Deshace lo último (o, con `action`, eso si sigue siendo lo último). */
export function undoLast(action?: Undoable): boolean {
  if (!last || (action && last.action !== action)) return false;
  const { action: it, timer, title } = last;
  clearTimeout(timer);
  last = null;
  if (it.undo()) return true;
  // Sigue pudiéndose. En Android el botón se fue con el aviso: otra vez, y con el motivo.
  if (IS_ANDROID) offerUndo(title, tr('El disco no dejó escribir y lo último no se guardó. Vuelve a intentarlo.'), it);
  else last = { action: it, timer: setTimeout(settleUndo, UNDO_MS), title };
  return false;
}

/** Avisa de lo que se acaba de quitar y deja deshacerlo. */
export function offerUndo(title: string, description: string | undefined, action: Undoable): void {
  settleUndo();
  last = { action, timer: setTimeout(settleUndo, UNDO_MS), title };
  toast({
    title,
    description,
    ...(IS_ANDROID && {
      duration: UNDO_MS,
      action: <ToastAction altText={tr('Deshacer')} onClick={() => undoLast(action)}>{tr('Deshacer')}</ToastAction>,
    }),
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', settleUndo);
  window.addEventListener('keydown', (event) => {
    // Dentro de un campo de texto, Ctrl+Z es del CAMPO (deshacer lo escrito), no de la app.
    const at = event.target as HTMLElement | null;
    if (at && (at.tagName === 'INPUT' || at.tagName === 'TEXTAREA' || at.isContentEditable)) return;
    // La tecla de la Z también con un teclado ruso o griego, donde escribe otra letra.
    if (!event.ctrlKey || !(/^[a-z]$/i.test(event.key) ? event.key.toLowerCase() === 'z' : event.code === 'KeyZ')) return;
    event.preventDefault();
    undoLast();
  });
}
