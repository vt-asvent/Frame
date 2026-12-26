import { useSyncExternalStore } from 'react';

// Lo común a las dos formas de tener listo el programa de una fuente de música (engine-app.ts, una por app).

export type EngineHealth = 'up' | 'down' | 'outdated';
type EngineStep = 'starting' | 'installing' | 'updating';

export const versionParts = (version: string): number[] => version.split('.').map((part) => Number.parseInt(part, 10) || 0);

export function versionBelow(version: string, minimum: number[]): boolean {
  const parts = versionParts(version);
  const at = minimum.findIndex((want, i) => (parts[i] ?? 0) !== want);
  return at >= 0 && (parts[at] ?? 0) < minimum[at];
}

// Lo que se está haciendo ahora (para que «+ Añadir» lo cuente).
let step: EngineStep | null = null;
const listeners = new Set<() => void>();
export const setStep = (next: EngineStep | null) => {
  step = next;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useEngineStep = (): EngineStep | null => useSyncExternalStore(subscribe, () => step, () => step);
