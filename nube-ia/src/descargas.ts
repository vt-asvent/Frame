// Cuánto baja cada cuenta de la Biblioteca al día: un tope de archivos y de
// bytes, holgado para bajar «Tu paquete» (un millar de archivos) y seguir
// usándola, y otro de paquetes entre todas las cuentas.
//
// Anotar cuesta escrituras de una base con cupo diario, así que se anota lo
// justo y después de servir: un archivo nunca espera a su anotación ni depende
// de ella (el 13-nov-2026 dependía, y la Biblioteca se quedó sin descargas).
import { type Env, hoy, huella } from './util';

export const DAILY_FILES = 2000;
export const DAILY_BYTES = 5_000_000_000;
/** Archivos que se reparten al día en paquetes, entre todas las cuentas: cada uno es al menos una de las 100 000 peticiones del plan gratis. */
export const LOTE_DIA = 20_000;
/** De los tramos pequeños de un archivo ya abierto se anota, en promedio, una vez cada tantos bytes (y de golpe). */
export const UNIDAD_DE_TRAMOS = 4 * 1_048_576;

/**
 * Los bytes que se anotan por una petición. Exactos si abre el archivo, si lo pide entero o si el tramo es grande.
 * Un tramo pequeño (hojear un PDF son decenas, de 256 KB) se anota por muestreo: con probabilidad `bytes / UNIDAD`
 * se anota una UNIDAD entera. En promedio es lo mismo que anotarlos todos, sin una escritura por tramo, y nadie puede
 * esquivarlo partiendo la descarga en trozos. `azar`: un número en [0, 1).
 */
export function bytesACobrar(bytes: number, exacto: boolean, azar: number): number {
  if (exacto || bytes >= UNIDAD_DE_TRAMOS) return bytes;
  return azar < bytes / UNIDAD_DE_TRAMOS ? UNIDAD_DE_TRAMOS : 0;
}

/**
 * Con qué probabilidad se anota un archivo de un paquete: una de cada 16 veces como poco, más cuanto más pesa y
 * siempre desde 64 MiB. Al anotarlo cuenta por 1/p archivos y bytes/p bytes: en promedio, lo mismo que anotarlos todos.
 */
export const probabilidadDeLote = (bytes: number): number => Math.min(1, Math.max(1 / 16, bytes / (64 * 1_048_576)));

const azar = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;

export interface Pedido {
  owner: string;
  id: string;
  bytes: number;
  entero: boolean;
  /** Un archivo entero de «Tu paquete»: cientos seguidos. */
  lote: boolean;
}

export interface Cuenta {
  error?: 'quota' | 'lleno';
  /** Lo anota, ya servido. */
  anotar: () => Promise<unknown>;
}

const nadaQueAnotar = { anotar: async () => undefined };

/** Lo que la cuenta lleva hoy y si este archivo cabe. Si la base no responde, cabe. */
export async function mirarCuenta(env: Env, p: Pedido): Promise<Cuenta> {
  const day = hoy();
  const { DB } = env;
  try {
    // Qué archivos abrió cada cuenta no lo puede leer nadie: queda la huella, que solo sirve para no contarlo dos veces.
    const abierto = await huella(env, 'abierto', p.owner, day, p.id);
    const [cuenta, extra] = await DB.batch<{ n: number; bytes: number }>([
      DB.prepare('SELECT n, bytes FROM lore_descargas WHERE owner = ? AND day = ?').bind(p.owner, day),
      p.lote
        ? DB.prepare('SELECT CAST(v AS REAL) AS n, 0 AS bytes FROM lore_estado WHERE k = ?').bind(`lote:${day}`)
        : DB.prepare('SELECT 1 AS n, 0 AS bytes FROM lore_abiertos WHERE owner = ? AND day = ? AND id = ?').bind(p.owner, day, abierto),
    ]);
    const lleva = cuenta?.results[0] ?? { n: 0, bytes: 0 };
    if (p.lote && (extra?.results[0]?.n ?? 0) > LOTE_DIA) return { error: 'lleno', ...nadaQueAnotar };

    const abre = !p.lote && !extra?.results.length;
    const parte = p.lote ? probabilidadDeLote(p.bytes) : 1;
    const toca = !p.lote || azar() < parte;
    const n = p.lote ? 1 / parte : Number(abre);
    const bytes = p.lote ? Math.round(p.bytes / parte) : bytesACobrar(p.bytes, abre || p.entero, azar());
    if (lleva.n + (toca ? n : 0) > DAILY_FILES || lleva.bytes + (toca ? bytes : 0) > DAILY_BYTES) return { error: 'quota', ...nadaQueAnotar };
    if (!toca || (!n && !bytes)) return nadaQueAnotar;

    const pasos = [
      DB.prepare('INSERT INTO lore_descargas (owner, day, n, bytes) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (owner, day) DO UPDATE SET n = n + excluded.n, bytes = bytes + excluded.bytes').bind(p.owner, day, n, bytes),
      ...(abre ? [DB.prepare('INSERT OR IGNORE INTO lore_abiertos (owner, day, id) VALUES (?, ?, ?)').bind(p.owner, day, abierto)] : []),
      ...(p.lote ? [DB.prepare('INSERT INTO lore_estado (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = CAST(v AS REAL) + CAST(excluded.v AS REAL)').bind(`lote:${day}`, String(n))] : []),
    ];
    return { anotar: () => DB.batch(pasos).catch((e) => console.error('descarga sin anotar', String(e).slice(0, 160))) };
  } catch (e) {
    console.error('descarga sin contar', String(e).slice(0, 160));
    return nadaQueAnotar;
  }
}
