import { useEffect, type RefObject } from 'react';

const STOPS = 'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Mientras `active`, el foco entra en esta caja, el tabulador da la vuelta por ella y al cerrar vuelve a donde estaba. (Los
 *  recuadros ya lo hacen; esto es para lo que ocupa la ventana sin ser uno.) */
export function useFocusInside(box: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const el = box.current;
    if (!active || !el) return;
    const before = document.activeElement as HTMLElement | null;
    el.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const stops = [...el.querySelectorAll<HTMLElement>(STOPS)].filter((s) => s.offsetParent !== null);
      const end = event.shiftKey ? stops[0] : stops[stops.length - 1];
      if (!end || (document.activeElement !== end && document.activeElement !== el)) return;
      event.preventDefault();
      (event.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
    };
    el.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('keydown', onKey);
      before?.focus({ preventScroll: true });
    };
  }, [active, box]);
}
