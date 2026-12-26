// La nube de Frame entera en este equipo y solo en 127.0.0.1: Postgres 17 con los roles y ajustes de Supabase (incluida la
// regla `safeupdate`, que el editor SQL no pone y la API sí), PostgREST y una puerta con las direcciones que usa la app.
// Cuentas inventadas; nada sale a la red.
//
// Hace falta FRAME_PG: la carpeta `bin` de un Postgres 17 con `postgrest` dentro y `safeupdate` instalada.
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = process.env.RAIZ_FRAME ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PG = process.env.FRAME_PG ?? path.join(os.homedir(), 'Frame 2026-12/arreglo/pg17/bin');
const MIGRACIONES = path.join(REPO, 'supabase/migrations');
const ext = os.platform() === 'win32' ? '.exe' : '';
const exe = (n) => path.join(PG, `${n}${ext}`);
const pedir = createRequire(path.join(REPO, 'package.json'));
export const espera = (ms) => new Promise((r) => setTimeout(r, ms));

/** Lo que un proyecto de Supabase trae de serie y las migraciones dan por hecho. */
export const DE_SERIE = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create role copia_diaria nologin;
  create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;
  create schema auth; create schema storage; create schema extensions; create schema cron;
  create extension if not exists pgcrypto with schema extensions;
  create type auth.aal_level as enum ('aal1', 'aal2', 'aal3');
  create table auth.users (id uuid primary key, email text, created_at timestamptz default now(), last_sign_in_at timestamptz, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', email_confirmed_at timestamptz);
  create table auth.identities (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users (id) on delete cascade, provider text);
  create table auth.sessions (id uuid primary key, user_id uuid references auth.users (id) on delete cascade, aal auth.aal_level default 'aal1', created_at timestamptz default now(), updated_at timestamptz default now(), not_after timestamptz);
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select auth.jwt() ->> 'role' $$;
  create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
  alter table storage.objects enable row level security; grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  create table cron.job (jobid serial primary key, jobname text unique, schedule text, command text, active boolean default true);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c) on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid::bigint $$;
  grant usage on schema public, auth, storage, extensions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`;

/** Las migraciones del repositorio, en orden. `hasta` deja la base como estaba antes de una de ellas. */
export const migraciones = ({ desde = '0000', hasta = '9999' } = {}) =>
  readdirSync(MIGRACIONES).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f.slice(0, 4) >= desde && f.slice(0, 4) <= hasta).sort()
    .map((f) => [f, readFileSync(path.join(MIGRACIONES, f), 'utf8').replace(/create extension if not exists pg_cron[^;]*;/gi, '')]);

const SECRETO = 'solo-para-esta-prueba-local-0123456789abcdef';
const b64 = (x) => Buffer.from(x).toString('base64url');
export const llave = (datos) => { const t = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ exp: 4102444800, ...datos }))}`; return `${t}.${createHmac('sha256', SECRETO).update(t).digest('base64url')}`; };

export async function encender({ hasta = '9999', puertos = [55433, 55434, 55435] } = {}) {
  if (!existsSync(exe('postgres'))) throw new Error('Falta FRAME_PG: la carpeta bin de un Postgres 17 con postgrest y safeupdate');
  const [pgPort, restPort, puertaPort] = puertos;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'frame-nube-')); const datos = path.join(dir, 'datos');
  execFileSync(exe('initdb'), ['-D', datos, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale', '-N'], { stdio: 'ignore' });
  execFileSync(exe('pg_ctl'), ['start', '-w', '-D', datos, '-l', path.join(dir, 'pg.log'), '-o', `-p ${pgPort} -c listen_addresses=127.0.0.1 -c shared_buffers=32MB -c max_connections=60 -c fsync=off -c timezone=UTC`], { stdio: 'ignore' });
  const { Pool } = pedir('pg'); const db = new Pool({ host: '127.0.0.1', port: pgPort, user: 'postgres', database: 'postgres', max: 6 }); db.on('error', () => {});
  let rest = null, puerta = null;
  const apagar = async () => {
    puerta?.closeAllConnections?.(); puerta?.close(); rest?.kill(); await db.end().catch(() => {});
    try { execFileSync(exe('pg_ctl'), ['stop', '-m', 'immediate', '-D', datos], { stdio: 'ignore' }); } catch { /* ya estaba apagado */ }
    for (let i = 0; i < 20; i++) { try { rmSync(dir, { recursive: true, force: true }); break; } catch { await espera(200); } }
  };
  try {
    await db.query(DE_SERIE);
    const aplicar = async (r) => { for (const [f, s] of migraciones(r)) { try { await db.query(s); } catch (e) { e.message = `${f}: ${e.message}`; throw e; } } };
    await aplicar({ hasta });
    await db.query(`alter role authenticator set session_preload_libraries = 'safeupdate'; alter role authenticator set statement_timeout = '8s'; alter role authenticated set statement_timeout = '8s'; alter role anon set statement_timeout = '3s'`);
    const registro = path.join(dir, 'rest.log');
    /** Arranca PostgREST (o lo rearranca, para que relea las funciones: en Windows su aviso `reload schema` se pierde). */
    const encenderRest = async () => {
    if (rest) { const fin = new Promise((ok) => rest.once('exit', ok)); rest.kill(); await fin; }
    const fd = openSync(registro, 'a');
    rest = spawn(exe('postgrest'), [], { stdio: ['ignore', fd, fd], env: { ...process.env, PATH: `${PG}${path.delimiter}${process.env.PATH}`, PGRST_DB_URI: `postgres://authenticator@127.0.0.1:${pgPort}/postgres`, PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: SECRETO, PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(restPort), PGRST_DB_CHANNEL_ENABLED: 'false', PGRST_LOG_LEVEL: 'error' } }); closeSync(fd);
    let ultimo = ''; for (let i = 0; ; i++) { try { const x = await fetch(`http://127.0.0.1:${restPort}/backups?limit=0`, { headers: { authorization: `Bearer ${llave({ role: 'authenticated', sub: '00000000-0000-4000-8000-000000000000' })}` } }); if (x.ok) break; ultimo = `${x.status} ${(await x.text()).slice(0, 200)}`; } catch (e) { ultimo = e.message; } if (i > 150) throw new Error(`PostgREST no arrancó: ${ultimo}\n${readFileSync(registro, 'utf8').slice(-1500)}`); await espera(100); }
    };
    await encenderRest();
    /** Lo que pasó por la puerta, para contar peticiones y bytes. `antes.de` detiene una petición; `caida` la corta. */
    const bitacora = []; const antes = { de: async () => {} }; const caida = { si: () => null };
    const comoPersona = async (auth, s, p) => { const c = await db.connect(); try { await c.query('begin'); await c.query(`select set_config('request.jwt.claims', $1, true)`, [Buffer.from((auth ?? '').split('.')[1] ?? 'e30', 'base64url').toString()]); await c.query('set local role authenticated'); const r = await c.query(s, p); await c.query('commit'); return r.rows; } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); } };
    puerta = http.createServer(async (q, r) => {
      const trozos = []; for await (const t of q) trozos.push(t); const cuerpo = Buffer.concat(trozos); const corte = caida.si(q);
      if (corte === 'red') return q.socket.destroy(); if (corte) { r.writeHead(corte, { 'content-type': 'application/json' }); return r.end('{"message":"caída de prueba"}'); }
      const nota = { metodo: q.method, ruta: q.url.split('?')[0], url: q.url, equipo: q.headers['x-equipo'], sube: cuerpo.length, baja: 0, estado: 0 }; bitacora.push(nota); await antes.de(nota);
      const di = (n, x) => { const t = JSON.stringify(x); nota.estado = n; nota.baja = t.length; r.writeHead(n, { 'content-type': 'application/json' }); r.end(t); };
      try {
        if (q.url.startsWith('/storage/v1/object/list/')) return di(200, await comoPersona(q.headers.authorization, `select substr(name, length($1) + 2) as name, id, metadata from storage.objects where bucket_id = 'user-images' and name like $1 || '/%'`, [JSON.parse(cuerpo).prefix]));
        if (q.method === 'DELETE' && q.url.startsWith('/storage/v1/object/')) return di(200, await comoPersona(q.headers.authorization, `delete from storage.objects where bucket_id = 'user-images' and name = any ($1) returning name`, [JSON.parse(cuerpo).prefixes]));
        if (!q.url.startsWith('/rest/v1/')) return di(404, { message: `sin imitar: ${q.method} ${q.url}` });
        const cab = { ...q.headers }; delete cab.host; delete cab.connection;
        const p = http.request({ host: '127.0.0.1', port: restPort, method: q.method, path: q.url.slice('/rest/v1'.length), headers: cab }, (x) => { nota.estado = x.statusCode; r.writeHead(x.statusCode, x.headers); x.on('data', (d) => { nota.baja += d.length; }); x.pipe(r); });
        p.on('error', (e) => di(502, { message: e.message })); p.end(cuerpo);
      } catch (e) { di(500, { message: e.message, code: e.code }); }
    });
    await new Promise((ok) => puerta.listen(puertaPort, '127.0.0.1', ok));
    const { createClient } = pedir('@supabase/supabase-js');
    /** El supabase-js de la app con la llave de esa persona (o la pública, sin `uid`). `corte()` dice si no hay red. */
    const cliente = (uid, { corte = () => false, equipo = 'equipo' } = {}) => {
      const token = uid ? llave({ sub: uid, role: 'authenticated', session_id: '11111111-1111-4111-8111-111111111111' }) : llave({ role: 'anon' });
      const c = createClient(`http://127.0.0.1:${puertaPort}`, llave({ role: 'anon' }), { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { headers: { 'x-equipo': equipo }, fetch: (u, o = {}) => { if (corte()) return Promise.reject(new TypeError('Failed to fetch')); const h = new Headers(o.headers); h.set('authorization', `Bearer ${token}`); return fetch(u, { ...o, headers: h }); } } });
      c.auth.getSession = async () => ({ data: { session: uid ? { user: { id: uid }, access_token: token } : null }, error: null }); return c;
    };
    const recargar = encenderRest;
    return { db, q: async (s, p) => (await db.query(s, p)).rows, aplicar: async (r) => { await aplicar(r); await recargar(); }, recargar, cliente, bitacora, antes, caida, apagar, puerto: { pg: pgPort, rest: restPort, puerta: puertaPort } };
  } catch (e) { await apagar(); throw e; }
}

/** Marcador de las pruebas: una línea por comprobación y el código de salida al final. */
export function marcador() {
  let mal = 0, total = 0;
  return {
    ve: (t, ok, x = '') => { total++; if (!ok) mal++; console.log(`${ok ? 'BIEN' : 'MAL '} · ${t}${x === '' || (ok && !process.env.VER) ? '' : ` — ${typeof x === 'string' ? x : JSON.stringify(x)}`}`); return ok; },
    fin: () => { console.log(mal ? `\n${mal} de ${total} MAL` : `\n${total} comprobaciones, todas bien`); process.exitCode = mal ? 1 : 0; },
  };
}
