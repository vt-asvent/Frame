// Biblioteca (Frame 1.9.7): la carpeta «AK Lore» del Drive de Asvent, tal cual.
//
// Lo que hay en Drive es la Biblioteca: subir, mover, renombrar o reemplazar un
// archivo allí basta para que la app lo muestre así, sin actualizarla. Cada 5
// minutos (cron) esta nube pregunta si algo cambió; si es así, lee la carpeta
// entera, guarda lo que vio en D1 (`lore_nodos`) y arma el índice que pide la
// app, en partes (`lore_estado`). El contrato de la carpeta (qué va en cada
// sitio, títulos, descripciones y propiedades) está fuera de este repositorio.
//
// El plan gratis da 10 ms de procesador por ejecución: aquí no se interpreta el
// JSON de Drive. El texto de cada página va tal cual a D1, que lo recorre con
// sus funciones JSON, y el índice sale de D1 ya armado.
//
// Ni los archivos ni sus portadas se copian: pasan de Drive a la app. Copiar las
// portadas agotó el cupo de la base el 13-nov-2026 y la llenó al 82 % en dos
// meses. Se guarda solo el enlace que Drive da a cada una, que dura unas horas y
// se renueva en cada lectura; si ya caducó, se le pide otro en el momento.
//
// «No lo vi» no es «se borró»: si faltan muchos archivos, se comprueba con Drive
// antes de quitarlos, y si no aparece ni la carpeta raíz no se toca nada. La raíz
// es siempre la misma carpeta, se llame como se llame.
//
// Rutas (con la sesión de Frame y la Biblioteca activada, o con el pase que da
// el índice):
//   GET /app/biblioteca?parte=0&si=<actualizado> → { formato, actualizado, raiz, partes, parte, config, nodos, pase }
//   GET /app/biblioteca/archivo/<id> → el archivo (admite Range, para hojear un PDF)
//   GET /app/biblioteca/vista/<id> → su portada (no cuenta para el tope)
//   GET /app/biblioteca/tarjetas/<clave> → sus tarjetas de estudio (JSON)
import { DAILY_FILES, mirarCuenta } from './descargas';
import { drive, pasarArchivo } from './drive';
import { type Env, esCupo, hoy, json, medianoche, nuevoPase } from './util';

const CARPETA = 'application/vnd.google-apps.folder';
const ATAJO = 'application/vnd.google-apps.shortcut';
const DRIVE_ID = /^[A-Za-z0-9_-]{10,100}$/;
const CLAVE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const POR_PAGINA = 500;
/** 20 000 archivos y carpetas: por debajo de las 50 peticiones que da el plan gratis por ejecución. */
const MAX_PAGINAS = 40;
/** Sin cambios en Drive, cada cuánto se relee igual la carpeta entera: renueva los enlaces de las portadas y recoge lo que su registro de cambios se dejara. */
const RELEER_CADA_MS = 3 * 3_600_000;
/** Páginas del registro de cambios que se miran por vuelta; con más, se relee la carpeta y se estrena marca. */
const MAX_PAGINAS_CAMBIOS = 5;
/** Lo más que la lectura puede gastar al día de la base: bien por debajo de lo que el plan da a toda la cuenta. */
const MAX_ESCRITAS_DIA = 20_000;
const MAX_LEIDAS_DIA = 1_500_000;
/** Si faltan más que estos, y más de uno de cada cinco, se comprueba con Drive antes de quitarlos. */
const MUCHOS = 20;
const NODOS_POR_PARTE = 400;
const MAX_TARJETAS = 1_000_000;
const MAX_CONFIG = 500_000;
/** Lado mayor de la portada. Va en su versión: al cambiarlo, la app pide la nueva. */
const LADO_VISTA = 640;
const CAMPOS =
  'nextPageToken,files(id,name,mimeType,parents,description,properties,size,modifiedTime,sha256Checksum,version,thumbnailLink,shortcutDetails(targetId))';
const SIN_CACHE = { 'cache-control': 'private, no-store' };

// ------------------------------------------------------------
// La lectura de cada 5 minutos
// ------------------------------------------------------------

/** Los archivos de las páginas recién leídas, tal como los dio Drive. */
const LEIDOS = `lore_estado p, json_each(p.v, '$.files') f WHERE p.k GLOB 'pagina:*' AND json_extract(f.value, '$.id') IS NOT NULL`;

const GUARDAR_NODOS = `INSERT INTO lore_nodos (id, padre, nombre, mime, descripcion, props, tamano, modificado, huella, destino, version, miniatura)
SELECT json_extract(f.value, '$.id'), json_extract(f.value, '$.parents[0]'), json_extract(f.value, '$.name'), json_extract(f.value, '$.mimeType'),
  json_extract(f.value, '$.description'), json_extract(f.value, '$.properties'), CAST(json_extract(f.value, '$.size') AS INTEGER),
  json_extract(f.value, '$.modifiedTime'), json_extract(f.value, '$.sha256Checksum'), json_extract(f.value, '$.shortcutDetails.targetId'),
  CAST(json_extract(f.value, '$.version') AS TEXT), CASE WHEN json_extract(f.value, '$.thumbnailLink') IS NOT NULL THEN '1' END
FROM ${LEIDOS} AND json_extract(f.value, '$.name') IS NOT NULL AND json_extract(f.value, '$.mimeType') IS NOT NULL
ON CONFLICT (id) DO UPDATE SET padre = excluded.padre, nombre = excluded.nombre, mime = excluded.mime, descripcion = excluded.descripcion,
  props = excluded.props, tamano = excluded.tamano, modificado = excluded.modificado, huella = excluded.huella, destino = excluded.destino,
  version = excluded.version, miniatura = excluded.miniatura
WHERE lore_nodos.version IS NOT excluded.version OR lore_nodos.padre IS NOT excluded.padre OR lore_nodos.nombre IS NOT excluded.nombre
  OR lore_nodos.miniatura IS NOT excluded.miniatura`;

/** Los enlaces de las portadas, repartidos por la última letra del id: encontrar uno es leer una fila pequeña. */
const GUARDAR_ENLACES = `INSERT OR REPLACE INTO lore_estado (k, v)
SELECT 'enlaces:' || substr(json_extract(f.value, '$.id'), -1), json_group_object(json_extract(f.value, '$.id'), json_extract(f.value, '$.thumbnailLink'))
FROM ${LEIDOS} AND json_extract(f.value, '$.thumbnailLink') IS NOT NULL GROUP BY 1`;

const FALTAN = `lore_nodos WHERE id NOT IN (SELECT json_extract(f.value, '$.id') FROM ${LEIDOS})`;

/** Los nodos que se ven: los de la raíz para abajo, sin carpetas ni archivos que empiecen por «_» o «.» (salvo `_Biblioteca`). */
const ARBOL = `arbol(id) AS (
  SELECT n.id FROM lore_nodos n WHERE n.padre = (SELECT v FROM lore_estado WHERE k = 'raiz')
    AND (substr(n.nombre, 1, 1) NOT IN ('_', '.') OR n.nombre = '_Biblioteca')
  UNION ALL
  SELECT n.id FROM lore_nodos n JOIN arbol a ON n.padre = a.id WHERE substr(n.nombre, 1, 1) NOT IN ('_', '.')
)`;

/** La raíz: la que se pida; si no, la que ya era; y solo la primera vez, la carpeta «AK Lore» de más arriba. */
const RAIZ = `INSERT OR REPLACE INTO lore_estado (k, v)
SELECT 'raiz', COALESCE(?1, (SELECT v FROM lore_estado WHERE k = 'raiz'), (SELECT r.id FROM lore_nodos r WHERE r.nombre = 'AK Lore' AND r.mime = '${CARPETA}'
  AND (r.padre IS NULL OR r.padre NOT IN (SELECT id FROM lore_nodos)) ORDER BY r.id LIMIT 1)) AS id
WHERE id IS NOT NULL AND id IS NOT (SELECT v FROM lore_estado WHERE k = 'raiz')`;

const INDICE = `WITH RECURSIVE ${ARBOL},
filas AS (
  SELECT n.id, n.padre, n.nombre, n.mime, n.descripcion, n.props, n.tamano, n.modificado, n.huella, n.destino,
    CASE WHEN n.miniatura IS NOT NULL THEN COALESCE(n.version, '0') || '.${LADO_VISTA}' END AS vista,
    (row_number() OVER (ORDER BY n.id) - 1) / ${NODOS_POR_PARTE} AS parte
  FROM arbol a JOIN lore_nodos n ON n.id = a.id
  WHERE n.mime NOT GLOB 'application/vnd.google-apps.*' OR n.mime IN ('${CARPETA}', '${ATAJO}')
)
INSERT INTO lore_estado (k, v)
SELECT 'indice:' || parte, json_group_array(json_object(
  'i', id, 'p', padre, 'n', nombre, 'k', CASE mime WHEN '${CARPETA}' THEN 'd' WHEN '${ATAJO}' THEN 's' ELSE 'f' END,
  'm', mime, 'd', descripcion, 'x', json(props), 'z', tamano, 't', modificado, 'h', huella, 'g', destino, 'v', vista))
FROM filas GROUP BY parte`;

/** Busca un campo de primer nivel en la respuesta de Drive sin interpretarla entera (un valor escapado dentro de un texto no coincide). */
const campo = (texto: string, nombre: string): string | null => new RegExp(`"${nombre}"\\s*:\\s*"([^"\\\\]+)"`).exec(texto)?.[1] ?? null;

export interface Vuelta {
  paginas: number;
  cambios: number;
  borrados: number;
  config: boolean;
  indice: boolean;
  /** Filas de la base escritas y leídas en esta vuelta: lo que cuenta para los topes diarios del plan. */
  escritas: number;
  leidas: number;
  /** Drive dice que nada cambió: no se leyó la carpeta. */
  omitida?: boolean;
  error?: string;
}

/** ¿Cambió algo en Drive desde la marca? Si no, dice la marca nueva. Ante la duda (Drive no responde, demasiadas páginas), sí. */
async function cambiosDesde(env: Env, marca: string): Promise<{ hay: boolean; marca?: string }> {
  let token = marca;
  for (let i = 0; i < MAX_PAGINAS_CAMBIOS; i++) {
    const q = new URLSearchParams({ pageToken: token, pageSize: '100', spaces: 'drive', includeRemoved: 'true', fields: 'newStartPageToken,nextPageToken,changes(fileId)' });
    const r = await drive(env, `changes?${q}`);
    const j = r?.ok ? ((await r.json().catch(() => null)) as { newStartPageToken?: string; nextPageToken?: string; changes?: unknown[] } | null) : null;
    if (!j || j.changes?.length) return { hay: true };
    // Una página vacía con continuación: cambios de otros archivos del Drive, que este permiso no ve.
    if (j.newStartPageToken) return { hay: false, marca: j.newStartPageToken };
    if (!j.nextPageToken) return { hay: true };
    token = j.nextPageToken;
  }
  return { hay: true };
}

/** La marca desde la que se preguntará la próxima vez qué cambió. */
async function marcaDeCambios(env: Env): Promise<string | null> {
  const r = await drive(env, 'changes/startPageToken');
  const j = r?.ok ? ((await r.json().catch(() => null)) as { startPageToken?: string } | null) : null;
  return j?.startPageToken && /^[A-Za-z0-9_-]{1,200}$/.test(j.startPageToken) ? j.startPageToken : null;
}

/** La base dijo que la cuenta agotó su tope diario: hasta medianoche (UTC) no tiene sentido volver a leer la carpeta. */
let baseAgotadaHasta = 0;

interface Gasto {
  d: string;
  w: number;
  r: number;
}

/** Lo que la lectura lleva gastado hoy (UTC, como cuenta Cloudflare); otro día empieza de cero. */
function gastoDe(texto: string | undefined, dia: string): Gasto {
  try {
    const g = JSON.parse(texto ?? '') as Gasto;
    if (g?.d === dia && Number.isFinite(g.w) && Number.isFinite(g.r)) return g;
  } catch {
    /* sin anotar aún */
  }
  return { d: dia, w: 0, r: 0 };
}

/** Una vuelta: si Drive dice que nada cambió y no toca releer, no hace nada más. */
export async function sincronizar(env: Env, ahora = Date.now()): Promise<Vuelta> {
  const v: Vuelta = { paginas: 0, cambios: 0, borrados: 0, config: false, indice: false, escritas: 0, leidas: 0 };
  if (!env.LORE_SA_JSON) return { ...v, error: 'sin-drive' };
  if (ahora < baseAgotadaHasta) return { ...v, error: 'cupo de la base' };
  const { DB } = env;
  const suma = <T extends { meta?: { rows_written?: number; rows_read?: number } }>(r: T): T => {
    v.escritas += r.meta?.rows_written ?? 0;
    v.leidas += r.meta?.rows_read ?? 0;
    return r;
  };

  const antes = suma(await DB.prepare("SELECT k, v FROM lore_estado WHERE k IN ('raiz', 'config_version', 'partes', 'cambios', 'releida', 'gasto')").all<{ k: string; v: string }>());
  const estado = Object.fromEntries(antes.results.map((r) => [r.k, r.v]));
  const gasto = gastoDe(estado.gasto, hoy(ahora));
  if (gasto.w >= MAX_ESCRITAS_DIA || gasto.r >= MAX_LEIDAS_DIA) return { ...v, error: `presupuesto (${gasto.w} escritas, ${gasto.r} leídas hoy)` };

  if (estado.raiz && estado.partes && estado.cambios && ahora - Number(estado.releida ?? 0) < RELEER_CADA_MS) {
    const c = await cambiosDesde(env, estado.cambios);
    if (!c.hay) {
      // La marca avanza aunque los cambios fueran de otros archivos: la próxima pregunta vuelve a ser de una página.
      if (c.marca && c.marca !== estado.cambios) await DB.prepare("INSERT OR REPLACE INTO lore_estado (k, v) VALUES ('cambios', ?)").bind(c.marca).run();
      return { ...v, omitida: true };
    }
  }

  try {
    v.error = await leerCarpeta(env, v, estado, suma, ahora);
  } catch (e) {
    v.error = String(e).slice(0, 200);
    if (esCupo(e)) baseAgotadaHasta = medianoche(ahora);
  }
  // Las páginas ya no hacen falta, y lo gastado se anota pase lo que pase. Si la base ya no deja escribir, esto también
  // falla, y ya no hay nada que cuidar.
  gasto.w += v.escritas + v.paginas + 1;
  gasto.r += v.leidas;
  await DB.batch([DB.prepare("DELETE FROM lore_estado WHERE k GLOB 'pagina:*'"), DB.prepare("INSERT OR REPLACE INTO lore_estado (k, v) VALUES ('gasto', ?)").bind(JSON.stringify(gasto))]).catch(() => undefined);
  return v;
}

/** Los que faltan ¿se fueron de verdad? Se le pregunta a Drive por unos pocos: si alguno sigue ahí, la lista vino incompleta. */
async function siguenAhi(env: Env, ids: string[]): Promise<boolean> {
  const muestra = await Promise.all(
    ids.map(async (id) => {
      const r = await drive(env, `files/${encodeURIComponent(id)}?fields=trashed`);
      if (r?.status === 404) return false;
      return !r?.ok || ((await r.json().catch(() => null)) as { trashed?: boolean } | null)?.trashed !== true;
    }),
  );
  return muestra.some(Boolean);
}

/** La lectura completa. Devuelve el error, si lo hubo; lo hecho queda en `v`. */
async function leerCarpeta(env: Env, v: Vuelta, estado: Record<string, string>, suma: <T extends { meta?: { rows_written?: number; rows_read?: number } }>(r: T) => T, ahora: number): Promise<string | undefined> {
  const { DB } = env;
  // La marca se pide ANTES de leer: lo que cambie durante la lectura saldrá en la siguiente pregunta.
  const marca = await marcaDeCambios(env);

  // 1. Todo lo que ve el lector, por páginas, tal cual a D1.
  let pagina: string | null = null;
  do {
    const q = new URLSearchParams({ q: 'trashed = false', pageSize: String(POR_PAGINA), fields: CAMPOS, spaces: 'drive' });
    if (pagina) q.set('pageToken', pagina);
    const r = await drive(env, `files?${q}`);
    if (!r?.ok) return `drive ${r?.status ?? 'red'}`;
    const texto = await r.text();
    suma(await DB.prepare('INSERT OR REPLACE INTO lore_estado (k, v) VALUES (?, ?)').bind(`pagina:${v.paginas}`, texto).run());
    pagina = campo(texto, 'nextPageToken');
    v.paginas++;
  } while (pagina && v.paginas < MAX_PAGINAS);
  if (pagina) return 'demasiados archivos';

  // 2. Lo que ya no está (borrado, a la papelera o fuera del alcance del lector), si de verdad no está.
  const [faltan, total, raiz] = (
    await DB.batch<{ id: string; n: number }>([
      DB.prepare(`SELECT id, 0 AS n FROM ${FALTAN}`),
      DB.prepare("SELECT '' AS id, count(*) AS n FROM lore_nodos"),
      DB.prepare(`SELECT '' AS id, count(*) AS n FROM ${LEIDOS} AND json_extract(f.value, '$.id') = ?1`).bind(env.LORE_ROOT ?? estado.raiz ?? ''),
    ])
  ).map((r) => suma(r).results);
  if ((estado.raiz || env.LORE_ROOT) && !raiz?.[0]?.n) return 'no se ve la carpeta raíz';
  const fuera = faltan?.map((r) => r.id) ?? [];
  if (fuera.length > MUCHOS && fuera.length * 5 > (total?.[0]?.n ?? 0) && (await siguenAhi(env, [0, 0.25, 0.5, 0.75].map((x) => fuera[Math.floor(x * fuera.length)]!)))) return `lista incompleta (faltan ${fuera.length})`;

  // 3. Los nodos, los enlaces de las portadas y la raíz.
  const [quitados, guardados] = (
    await DB.batch([
      DB.prepare(`DELETE FROM ${FALTAN}`),
      DB.prepare(GUARDAR_NODOS),
      DB.prepare("DELETE FROM lore_estado WHERE k GLOB 'enlaces:*'"),
      DB.prepare(GUARDAR_ENLACES),
      DB.prepare(RAIZ).bind(env.LORE_ROOT ?? null),
    ])
  ).map((r) => suma(r).meta.changes ?? 0);
  v.borrados = quitados ?? 0;
  v.cambios = guardados ?? 0;

  // 4. La configuración.
  const cfg = suma(
    await DB.prepare(
      "SELECT n.id, n.version, n.tamano FROM lore_nodos n JOIN lore_nodos b ON b.id = n.padre WHERE n.nombre = 'biblioteca.json' AND b.nombre = '_Biblioteca' AND b.padre = (SELECT v FROM lore_estado WHERE k = 'raiz') LIMIT 1",
    ).all<{ id: string; version: string | null; tamano: number | null }>(),
  ).results[0];
  const versionCfg = cfg ? `${cfg.id}:${cfg.version ?? ''}` : '';
  if (versionCfg !== (estado.config_version ?? '')) {
    const r = cfg && (cfg.tamano ?? 0) <= MAX_CONFIG ? await drive(env, `files/${encodeURIComponent(cfg.id)}?alt=media`) : null;
    const texto = r?.ok ? await r.text() : null;
    if (!cfg) {
      suma(await DB.prepare("DELETE FROM lore_estado WHERE k IN ('config', 'config_version')").run());
      v.config = true;
    } else if (texto !== null && texto.length <= MAX_CONFIG) {
      // Si no es JSON válido, se queda la anterior; el validador lo dice.
      const hechos = await DB.batch([
        DB.prepare("INSERT OR REPLACE INTO lore_estado (k, v) SELECT 'config', json(?1) WHERE json_valid(?1) AND json_type(?1) = 'object'").bind(texto),
        DB.prepare("INSERT OR REPLACE INTO lore_estado (k, v) VALUES ('config_version', ?)").bind(versionCfg),
      ]);
      hechos.forEach(suma);
      v.config = true;
    }
  }

  // 5. El índice, solo si algo cambió; y desde dónde preguntar la próxima vez.
  v.indice = !!(v.cambios || v.borrados || v.config || !estado.partes);
  const pon = (k: string, valor: string) => DB.prepare('INSERT OR REPLACE INTO lore_estado (k, v) VALUES (?, ?)').bind(k, valor);
  const hechos = await DB.batch([
    ...(v.indice
      ? [
          DB.prepare("DELETE FROM lore_estado WHERE k GLOB 'indice:*'"),
          DB.prepare(INDICE),
          DB.prepare("INSERT OR REPLACE INTO lore_estado (k, v) SELECT 'partes', count(*) FROM lore_estado WHERE k GLOB 'indice:*'"),
          pon('actualizado', new Date(ahora).toISOString()),
        ]
      : []),
    ...(marca ? [pon('cambios', marca)] : []),
    pon('releida', String(ahora)),
  ]);
  hechos.forEach(suma);
  return undefined;
}

// ------------------------------------------------------------
// Lo que pide la app
// ------------------------------------------------------------

/** El índice por partes, con un pase nuevo. Con `si` igual al último, solo dice que no cambió (una lectura de D1). */
export async function bibliotecaIndice(env: Env, owner: string, url: URL): Promise<Response> {
  const n = Number(url.searchParams.get('parte') ?? '0');
  const parte = Number.isInteger(n) && n >= 0 && n < 1000 ? n : -1;
  if (parte < 0) return json({ error: 'not_found' }, 404);
  const { results } = await env.DB.prepare("SELECT k, v FROM lore_estado WHERE k IN ('actualizado', 'partes', 'raiz', 'config', ?1)")
    .bind(`indice:${parte}`)
    .all<{ k: string; v: string }>();
  const e = Object.fromEntries(results.map((r) => [r.k, r.v]));
  const actualizado = e.actualizado ?? null;
  const si = url.searchParams.get('si');
  const pase = parte === 0 ? await nuevoPase(env, owner) : {};
  if (parte === 0 && si && si === actualizado) return json({ formato: 2, actualizado, igual: true, ...pase }, 200, SIN_CACHE);
  const partes = Number(e.partes ?? 0);
  if (parte > 0 && parte >= partes) return json({ error: 'not_found' }, 404);
  // Se arma como texto: D1 ya lo devolvió en JSON y volver a interpretarlo gastaría procesador.
  const cabeza = JSON.stringify({ formato: 2, actualizado, raiz: e.raiz ?? null, partes, parte, ...pase }).slice(0, -1);
  return new Response(`${cabeza},"config":${(parte === 0 && e.config) || 'null'},"nodos":${e[`indice:${parte}`] ?? '[]'}}`, {
    headers: { 'content-type': 'application/json; charset=utf-8', ...SIN_CACHE },
  });
}

interface Nodo {
  nombre: string;
  mime: string;
  tamano: number | null;
  /** Cuelga de la raíz. */
  dentro: number;
  /** Está en una carpeta apartada («_…», «.…») que no es `_Biblioteca`, o la es. */
  apartado: number;
  propio: number;
  enlace: string | null;
}

/** Lo que se sabe de un archivo. Si la base no responde, lo dice Drive: el lector solo ve la Biblioteca. */
async function nodoDe(env: Env, id: string): Promise<Nodo | null> {
  if (!DRIVE_ID.test(id)) return null;
  try {
    return await env.DB.prepare(
      `WITH RECURSIVE sube(id, padre, nombre, nivel) AS (
        SELECT id, padre, nombre, 0 FROM lore_nodos WHERE id = ?1
        UNION ALL SELECT p.id, p.padre, p.nombre, s.nivel + 1 FROM lore_nodos p JOIN sube s ON p.id = s.padre WHERE s.nivel < 12
      ),
      raiz(v) AS (SELECT v FROM lore_estado WHERE k = 'raiz')
      SELECT x.nombre, x.mime, x.tamano,
        EXISTS (SELECT 1 FROM sube, raiz WHERE sube.id = raiz.v) AS dentro,
        EXISTS (SELECT 1 FROM sube, raiz WHERE sube.id <> raiz.v AND substr(sube.nombre, 1, 1) IN ('_', '.') AND NOT (sube.nombre = '_Biblioteca' AND sube.padre = raiz.v)) AS apartado,
        EXISTS (SELECT 1 FROM sube, raiz WHERE sube.nombre = '_Biblioteca' AND sube.padre = raiz.v) AS propio,
        (SELECT json_extract(v, '$."' || ?1 || '"') FROM lore_estado WHERE k = 'enlaces:' || substr(?1, -1)) AS enlace
      FROM lore_nodos x WHERE x.id = ?1`,
    )
      .bind(id)
      .first<Nodo>();
  } catch (e) {
    console.error('biblioteca sin base', String(e).slice(0, 120));
    return nodoSegunDrive(env, id, e);
  }
}

/** Lo mismo, preguntándole a Drive: qué es y de qué carpetas cuelga, hasta la última que ve el lector (la raíz). */
async function nodoSegunDrive(env: Env, id: string, error: unknown): Promise<Nodo | null> {
  type Ficha = { name: string; mimeType: string; size?: string; trashed?: boolean; thumbnailLink?: string; parents?: string[] };
  const ficha = async (cual: string): Promise<Ficha | null> => {
    const r = await drive(env, `files/${encodeURIComponent(cual)}?fields=name,mimeType,size,trashed,thumbnailLink,parents`);
    if (r?.status === 404) return null;
    const f = r?.ok ? ((await r.json().catch(() => null)) as Ficha | null) : null;
    if (!f) throw error;
    return f;
  };
  const f = await ficha(id);
  if (!f) return null;
  const nombres = [f.name];
  for (let padre = f.parents?.[0], i = 0; padre && i < 12; i++) {
    const p = await ficha(padre);
    if (!p) break;
    nombres.push(p.name);
    padre = p.parents?.[0];
  }
  nombres.pop();
  const propio = nombres.at(-1) === '_Biblioteca';
  if (propio) nombres.pop();
  return { nombre: f.name, mime: f.mimeType, tamano: Number(f.size ?? 0), dentro: f.trashed ? 0 : 1, apartado: Number(nombres.some((n) => /^[_.]/.test(n))), propio: Number(propio), enlace: f.thumbnailLink ?? null };
}

const TIPOS_SERVIBLES = /^(application\/(pdf|json|msword|vnd\.openxmlformats-officedocument\.[a-z.]+|vnd\.ms-[a-z.]+|vnd\.oasis\.opendocument\.[a-z.]+|epub\+zip)|image\/(jpeg|png|webp|gif)|audio\/(mpeg|mp4|ogg|wav|x-wav|webm|aac|x-m4a)|video\/(mp4|webm|quicktime)|text\/(plain|csv|markdown))$/;

/** Un archivo: se trae de Drive, se pasa sin guardarlo y luego se cuenta. Con Range, solo ese tramo (el visor de PDF hojea así los libros grandes). */
export async function bibliotecaArchivo(req: Request, env: Env, owner: string, id: string, luego: (p: Promise<unknown>) => void): Promise<Response> {
  const nodo = await nodoDe(env, id);
  if (!nodo || !nodo.dentro || nodo.apartado || nodo.propio || nodo.mime.startsWith('application/vnd.google-apps.')) return json({ error: 'not_found' }, 404);
  const tamano = Math.max(0, nodo.tamano ?? 0);
  const rango = req.headers.get('range')?.trim() ?? '';
  const m = /^bytes=(\d+)-(\d*)$/.exec(rango);
  const inicio = m ? Number(m[1]) : 0;
  const fin = m?.[2] ? Math.min(Number(m[2]), tamano - 1) : tamano - 1;
  if (m && tamano && inicio > fin) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${tamano}` } });
  const lote = !m && new URL(req.url).searchParams.get('lote') === '1';
  const cuenta = await mirarCuenta(env, { owner, id, bytes: Math.max(0, fin - inicio + 1), entero: !m, lote });
  if (cuenta.error) return json(cuenta.error === 'lleno' ? { error: 'lleno', vuelve: medianoche() } : { error: 'quota', files: DAILY_FILES, vuelve: medianoche() }, 429);
  const { r, servido } = await pasarArchivo(env, id, nodo.nombre, TIPOS_SERVIBLES.test(nodo.mime) ? nodo.mime : 'application/octet-stream', m ? rango : undefined);
  if (servido) luego(cuenta.anotar());
  return r;
}

const grande = (enlace: string) => enlace.replace(/=s\d+$/, `=s${LADO_VISTA}`);

/** La portada de un archivo, directa de Drive. No cuenta para el tope. */
export async function bibliotecaVista(env: Env, id: string): Promise<Response> {
  const nodo = await nodoDe(env, id);
  if (!nodo || !nodo.dentro || nodo.apartado) return json({ error: 'not_found' }, 404);
  let r = nodo.enlace?.startsWith('https://') ? await drive(env, grande(nodo.enlace)) : null;
  if (!r?.ok) {
    // El enlace ya caducó (o es nuevo): se pide otro en el momento.
    const ficha = await drive(env, `files/${encodeURIComponent(id)}?fields=thumbnailLink`);
    const nuevo = ficha?.ok ? ((await ficha.json().catch(() => null)) as { thumbnailLink?: string } | null)?.thumbnailLink : null;
    if (ficha?.status === 404 || (ficha?.ok && !nuevo)) return json({ error: 'not_found' }, 404);
    r = nuevo?.startsWith('https://') ? await drive(env, grande(nuevo)) : null;
  }
  const mime = (r?.headers.get('content-type') ?? '').split(';')[0]!.trim();
  if (!r?.ok || !r.body || !/^image\/(jpeg|png|webp)$/.test(mime)) return json({ error: 'drive' }, 503);
  // La app pide `?v=<versión>`: si la portada cambia, cambia la dirección.
  return new Response(r.body, { headers: { 'content-type': mime, 'cache-control': 'private, max-age=2592000, immutable' } });
}

/** Las tarjetas de estudio de un archivo: `_Biblioteca/Tarjetas/<clave>.json`. */
export async function bibliotecaTarjetas(env: Env, clave: string): Promise<Response> {
  if (!CLAVE.test(clave) || clave.length > 64) return json({ error: 'not_found' }, 404);
  const nodo = await env.DB.prepare(
    `SELECT n.id, n.tamano FROM lore_nodos n JOIN lore_nodos t ON t.id = n.padre JOIN lore_nodos b ON b.id = t.padre
     WHERE n.nombre = ?1 AND t.nombre = 'Tarjetas' AND b.nombre = '_Biblioteca' AND b.padre = (SELECT v FROM lore_estado WHERE k = 'raiz') LIMIT 1`,
  )
    .bind(`${clave}.json`)
    .first<{ id: string; tamano: number | null }>();
  if (!nodo || (nodo.tamano ?? 0) > MAX_TARJETAS) return json({ error: 'not_found' }, 404);
  const r = await drive(env, `files/${encodeURIComponent(nodo.id)}?alt=media`);
  if (!r?.ok || !r.body) return json({ error: 'drive' }, 503);
  return new Response(r.body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, max-age=600' } });
}
