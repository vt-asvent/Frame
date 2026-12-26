// La base de la nube rechaza un JSON entero por un solo carácter: medio emoji (un título cortado a los doscientos caracteres
// justo por la mitad de uno) o un nulo (pegado de un PDF). La cuenta dejaba de sincronizar para siempre.
const BROKEN = /\\u(?:0000|d[89a-f][0-9a-f]{2})/i;
const HALVES = /\0|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

const mend = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replace(HALVES, '');
  if (Array.isArray(value)) return value.map(mend);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.replace(HALVES, ''), mend(item)]));
  return value;
};

/** El mismo JSON, sin lo que la nube no admite. Casi siempre, tal cual. */
export function wellFormed(json: string): string {
  if (!BROKEN.test(json)) return json;
  try {
    return JSON.stringify(mend(JSON.parse(json)));
  } catch {
    return json;
  }
}
