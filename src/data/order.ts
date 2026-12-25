import { reorderPlaylists } from '@/lib/playlist-order';
import type { Playlist } from '@/types';

// Poner cada cosa en su sitio sin pisar lo que otro equipo acaba de cambiar.

/** Las playlists en el orden que eligió el usuario (1.6.8: el orden es un campo que viaja); las que no lo tienen, detrás
 *  y en su orden de siempre. */
export const byOrder = (list: Playlist[]): Playlist[] =>
  list
    .map((playlist, index) => ({ playlist, index }))
    .sort((a, b) => (a.playlist.order ?? Infinity) - (b.playlist.order ?? Infinity) || a.index - b.index)
    .map(({ playlist }) => playlist);

/** El sitio de una playlist nueva: al final. */
export const nextOrder = (list: Playlist[]): number => list.reduce((max, p) => Math.max(max, (p.order ?? -1) + 1), list.length);

/**
 * La lista con `moved` en su orden nuevo, reescribiendo solo las fichas que cambian de sitio (lib/playlist-order.ts):
 * renumerarlas todas pisaba lo que otro equipo acababa de editar en ellas. Queda también ordenada en sí: hay pantallas
 * que la recorren sin mirar `order`. Devuelve `list` si no cambia nada.
 */
export function withOrder<T extends { id: string; order?: number }>(list: T[], moved: { id: string }[]): T[] {
  const ids = moved.map((item) => item.id);
  const moving = new Set(ids);
  const next = new Map(reorderPlaylists(list.filter((item) => moving.has(item.id)), ids).map((item) => [item.id, item]));
  if (list.every((item) => (next.get(item.id) ?? item) === item)) return list;
  return list.map((item) => next.get(item.id) ?? item).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/**
 * DESHACER SIN PISAR. Devuelve solo lo quitado, a su sitio: respeta el orden de antes, conserva lo que se editó
 * entretanto y deja al final lo que se creó después. (Restaurar la foto entera se llevaba por delante todo lo hecho en
 * los siete segundos siguientes.)
 */
export function restoreRecords<T extends { id: string }>(now: T[], before: T[], removed: T[]): T[] {
  const back = new Map(removed.map((item) => [item.id, item]));
  const live = new Map(now.map((item) => [item.id, item]));
  const out = before.flatMap((item) => live.get(item.id) ?? back.get(item.id) ?? []);
  const placed = new Set(out.map((item) => item.id));
  return [...out, ...now.filter((item) => !placed.has(item.id))];
}

/** Lo mismo para listas de ids (las canciones de una playlist). */
export function restoreIds(now: string[], before: string[], removed: string[]): string[] {
  const back = new Set(removed);
  const live = new Set(now);
  const out = before.filter((id) => live.has(id) || back.has(id));
  const placed = new Set(out);
  return [...out, ...now.filter((id) => !placed.has(id))];
}
