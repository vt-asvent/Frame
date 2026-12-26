// ============================================================
// Formateo de duraciones de estudio. La fuente de verdad de una sesión
// es `durationSec` (segundos exactos); `duration` son esos mismos
// segundos expresados en minutos con decimales.
// ============================================================

import { getLang, tr, type Lang } from '@/lib/i18n';

/** Segundos exactos de una sesión, tolerando datos antiguos (solo minutos). */
export function sessionSeconds(s: { durationSec?: number; duration: number }): number {
  if (typeof s.durationSec === 'number' && Number.isFinite(s.durationSec)) {
    return Math.max(0, Math.round(s.durationSec));
  }
  return Math.max(0, Math.round((s.duration || 0) * 60));
}

/** "01:23:45" si hay horas, "23:45" si no. */
export function formatHMS(totalSeconds: number): string {
  const t = Math.max(0, Math.round(totalSeconds || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Horas, minutos y segundos, como se escriben pegados a la cifra. */
const UNITS: Partial<Record<Lang, [h: string, m: string, s: string]>> = { ru: ['ч', 'м', 'с'], ja: ['時間', '分', '秒'] };
const units = () => UNITS[getLang()] ?? ['h', 'm', 's'];

/** "1h 05m 30s" · "5m 30s" · "42s". */
export function formatDurationLabel(totalSeconds: number): string {
  const t = Math.max(0, Math.round(totalSeconds || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const [H, M, S] = units();
  if (h > 0) return `${h}${H} ${String(m).padStart(2, '0')}${M} ${String(s).padStart(2, '0')}${S}`;
  if (m > 0) return `${m}${M} ${String(s).padStart(2, '0')}${S}`;
  return `${s}${S}`;
}

/** "Xh Ym" a partir de MINUTOS. null si es 0 (para omitir la etiqueta).
 *  Las horas justas se escriben "2h", no "2h 0m": el cero no aporta nada. */
export function formatTotalMinutes(totalMinutes: number): string | null {
  // Menos de un minuto se omite, igual que cero: "0m" no informa de nada.
  if (!Number.isFinite(totalMinutes) || totalMinutes < 1) return null;
  const h = Math.floor(totalMinutes / 60);
  const m = Math.floor(totalMinutes % 60);
  const [H, M] = units();
  if (h === 0) return `${m}${M}`;
  return m === 0 ? `${h}${H}` : `${h}${H} ${m}${M}`;
}

/**
 * Horas y minutos, sin segundos: «45 min», «2 h», «1 h 5 min». Redondea al
 * minuto más cercano (10 canciones de 3 min justos = «30 min»).
 */
export function formatHoursMinutes(totalMinutes: number): string {
  const minutes = Math.max(0, Math.round(Number.isFinite(totalMinutes) ? totalMinutes : 0));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return tr('{m} min', { m });
  return m === 0 ? tr('{h} h', { h }) : tr('{h} h {m} min', { h, m });
}

/** Igual que `formatTotalMinutes` pero nunca devuelve null: "0m" si no hay tiempo. */
export function formatMinutes(totalMinutes: number): string {
  return formatTotalMinutes(totalMinutes) ?? `0${units()[1]}`;
}
