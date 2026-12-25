import { invoke, isTauri } from '@tauri-apps/api/core';

// ============================================================
// Un reloj que solo avanza.
//
// La hora del equipo salta (la corrige internet, la cambia alguien, se agota la
// pila de la placa) y con ella una sesión de estudio ganaba o perdía horas. Este
// cuenta milisegundos, también mientras el equipo duerme, y no se entera de la
// hora que marque.
//
// Es `performance.now()`, que en Android se para con el teléfono dormido: cuando
// no avanza igual que la hora, se le pregunta al sistema cuánto lleva encendido
// (`steady_clock`) y se pone al día.
// ============================================================

let offset = 0;
/** Lo que llevaba encendido el equipo cuando este reloj marcaba cero; `null`: no se sabe. */
let boot: number | null = null;
let last = { steady: performance.now(), wall: Date.now() };

/** Milisegundos de este reloj. */
export const steady = (): number => performance.now() + offset;
/** Un instante de este reloj, en milisegundos desde que se encendió el equipo. */
export const sinceBoot = (at: number): number | null => (boot === null ? null : at + boot);

/** Pregunta al sistema y se pone al día. */
export async function syncSteady(): Promise<void> {
  if (isTauri()) {
    const before = performance.now();
    const on = await invoke<number>('steady_clock').catch(() => null);
    if (on !== null) {
      const mid = (before + performance.now()) / 2; // la respuesta es de en medio de la espera
      if (boot === null) boot = on - (mid + offset);
      else offset = on - boot - mid;
    }
  }
  last = { steady: steady(), wall: Date.now() };
}

/** ¿Avanzaron distinto este reloj y la hora desde la última vez? Uno se paró o la otra saltó: hay que preguntar. */
export const steadyDrifted = (): boolean => Math.abs(Date.now() - last.wall - (steady() - last.steady)) > 1500;
