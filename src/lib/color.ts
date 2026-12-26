// Pasar un color de una forma a otra.

export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Tono 0..360, saturación y valor 0..1. */
export interface Hsv {
  h: number;
  s: number;
  v: number;
}

export function hsvToRgb({ h, s, v }: Hsv): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5) * 255, f(3) * 255, f(1) * 255];
}

/** De 0..255 a 0..1: el mayor, el menor, su diferencia y el tono en sextos de vuelta (-1..5). */
function parts(red: number, green: number, blue: number) {
  const [r, g, b] = [red / 255, green / 255, blue / 255];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const h = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { max, min, d, h };
}

export function rgbToHsv(r: number, g: number, b: number): Hsv {
  const { max, d, h } = parts(r, g, b);
  return { h: (h * 60 + 360) % 360, s: max === 0 ? 0 : d / max, v: max };
}

/** «#RRGGBB» → tono (0..360), saturación y luz (0..100), redondeados; `null` si no es un color. */
export function hslOf(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const { max, min, d, h } = parts(n >> 16, (n >> 8) & 255, n & 255);
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : l > 0.5 ? d / (2 - max - min) : d / (max + min);
  return [Math.round((h < 0 ? h + 6 : h) * 60), Math.round(s * 100), Math.round(l * 100)];
}
