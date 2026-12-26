import { invoke, isTauri } from '@tauri-apps/api/core';
import { safeRead, safeWrite } from '@/lib/safe-storage';

// ============================================================
// Ctrl y «+», «−» o 0, como en cualquier navegador: todo Frame más grande o más
// pequeño, y así se queda en este equipo. (En Android manda el tamaño de letra
// del sistema.)
// ============================================================

const KEY = 'zoom';
const STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75];

/** El paso siguiente, el anterior o el de siempre. `null`: esa tecla no es para esto. */
export function nextZoom(now: number, key: string): number | null {
  if (key === '0') return 1;
  if (key === '+' || key === '=') return STEPS.find((step) => step > now) ?? now;
  if (key === '-') return STEPS.filter((step) => step < now).at(-1) ?? now;
  return null;
}

const apply = (value: number) => void invoke('plugin:webview|set_webview_zoom', { label: 'main', value }).catch(() => undefined);

export function initZoom(): void {
  if (!isTauri()) return;
  let now = safeRead<number>(KEY, 1);
  if (!STEPS.includes(now)) now = 1;
  if (now !== 1) apply(now);
  window.addEventListener('keydown', (event) => {
    if (!event.ctrlKey || event.altKey) return;
    const next = nextZoom(now, event.key);
    if (next === null) return;
    event.preventDefault();
    if (next === now) return;
    now = next;
    apply(now);
    safeWrite(KEY, now);
  });
}
