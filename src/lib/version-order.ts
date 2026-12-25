/** ¿`candidate` es posterior a `current`? (2.0.4 > 2.0.3) */
export function isNewerVersion(candidate: string, current: string): boolean {
  const [a, b] = [candidate, current].map((version) => version.split('.').map((part) => parseInt(part, 10) || 0));
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (x !== y) return x > y;
  }
  return false;
}
