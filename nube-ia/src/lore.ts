// La Biblioteca de las apps 1.9.2 a 1.9.6: una lista plana de guías (`lore`)
// que siguen en la carpeta «AK Lore». Las apps de ahora usan biblioteca.ts;
// esto queda para quien no actualizó.
//
// Rutas: GET /app/lore → { format: 1, guides: [...] }
//        GET /app/lore/archivo/<id> → el archivo
//        GET /app/lore/vista/<id> → la vista previa de un destacado (1.9.4)
import { DAILY_FILES, mirarCuenta } from './descargas';
import { pasarArchivo } from './drive';
import { type Env, json } from './util';

const ID = /^[a-z0-9][a-z0-9-]{2,79}$/;

interface LoreRow {
  id: string;
  title: string;
  subject: string;
  section: string;
  kind: string;
  component: string | null;
  lang: string | null;
  year: number | null;
  size: number;
  pages: number | null;
  summary: string | null;
  format: string;
  updated: string;
  preview: number;
}

export async function loreIndex(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    'SELECT id, title, subject, section, kind, component, lang, year, size, pages, summary, format, updated, EXISTS (SELECT 1 FROM lore_vistas v WHERE v.id = lore.id) AS preview FROM lore ORDER BY section, subject, kind, title',
  ).all<LoreRow>();
  const guides = results.map((r) => Object.fromEntries(Object.entries({ ...r, preview: !!r.preview }).filter(([, v]) => v !== null && v !== false && v !== '')));
  // Sin caché: la del navegador no distingue sesiones y, tras cambiar de cuenta en el mismo equipo, serviría el índice
  // sin pasar por la comprobación. La app guarda su propia copia para buscar sin conexión.
  return json({ format: 1, guides }, 200, { 'cache-control': 'private, no-store' });
}

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};

export async function loreView(env: Env, id: string): Promise<Response> {
  const row = ID.test(id) ? await env.DB.prepare('SELECT mime, datos FROM lore_vistas WHERE id = ?').bind(id).first<{ mime: string; datos: number[] }>() : null;
  if (!row) return json({ error: 'not_found' }, 404);
  return new Response(Uint8Array.from(row.datos), { headers: { 'content-type': row.mime, 'cache-control': 'private, max-age=604800' } });
}

export async function loreFile(env: Env, owner: string, id: string, luego: (p: Promise<unknown>) => void): Promise<Response> {
  const row = ID.test(id) ? await env.DB.prepare('SELECT drive_id, title, size, format FROM lore WHERE id = ?').bind(id).first<{ drive_id: string; title: string; size: number; format: string }>() : null;
  if (!row) return json({ error: 'not_found' }, 404);
  const cuenta = await mirarCuenta(env, { owner, id: row.drive_id, bytes: row.size, entero: true, lote: false });
  if (cuenta.error) return json({ error: cuenta.error, files: DAILY_FILES }, 429);
  const { r, servido } = await pasarArchivo(env, row.drive_id, `${row.title}.${row.format}`, MIME[row.format] ?? 'application/octet-stream');
  if (servido) luego(cuenta.anotar());
  return r;
}
