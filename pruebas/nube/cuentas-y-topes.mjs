// Eliminar una cuenta, los topes contra abusos y la red de 30 días, llamando desde el supabase-js real contra Postgres + PostgREST.
// Primero en ROJO (la base como estaba el 24-dic-2026) y después en VERDE con las migraciones del repositorio.
import { encender, marcador } from './local.mjs';
const { ve, fin } = marcador(); const n = await encender({ hasta: '0001' }); const { q } = n; const uno = async (s, p) => Object.values((await q(s, p))[0] ?? {})[0];
const U = (k) => `${String(k).repeat(8)}-0000-4000-8000-000000000000`; const INV = '610702217421';
const siembra = async (u) => {
  await q('insert into auth.users(id) values ($1) on conflict do nothing', [u]); await q(`insert into public.backups(user_id, data) values ($1, '{"v":2,"data":{"tasks":[{"id":"a"}]}}') on conflict do nothing`, [u]); await q('insert into public.profiles(id) values ($1) on conflict do nothing', [u]);
  await q(`insert into public.telemetry_events(user_id, event, props) values ($1, 'error', '{"scope":"x","name":"E","message":"prueba"}')`, [u]); await q(`insert into public.telemetry_users(user_id) values ($1) on conflict do nothing`, [u]); await q(`insert into public.telemetry_daily(user_id, day) values ($1, '2026-12-01') on conflict do nothing`, [u]); await q(`insert into public.telemetry_weekly(user_id, week_start) values ($1, '2026-11-30') on conflict do nothing`, [u]); await q(`insert into private.telemetry_event_days(user_id, day, ev, sc, rep, opens) values ($1, '2026-12-01', '{}', '{}', '{}', '{}') on conflict do nothing`, [u]); await q(`insert into public.devices(user_id, device_id, kind, platform, app_version) values ($1, 'equipo-de-prueba', 'laptop', 'windows', '2.0.2') on conflict do nothing`, [u]);
};
const queda = async (u) => (await q(`select (select count(*)::int from auth.users where id::text = $1) cuenta, (select count(*)::int from public.backups where user_id::text = $1) respaldo, (select count(*)::int from public.profiles where id::text = $1) perfil, (select count(*)::int from public.devices where user_id::text = $1) equipos, (select count(*)::int from public.telemetry_events where user_id = $1) eventos, (select count(*)::int from public.telemetry_users where user_id = $1) uso, (select count(*)::int from public.telemetry_daily where user_id = $1) dias, (select count(*)::int from public.telemetry_weekly where user_id = $1) semanas, (select count(*)::int from private.telemetry_event_days where user_id = $1) compactado, (select count(*)::int from public.error_log where $1 = any(user_ids)) errores`, [u]))[0];
const nada = (x) => Object.values(x).every((v) => v === 0);
try {
  await q(`insert into public.usage_snapshots(id, data, owner_id) values (1, '{"a":1}', 'panel') on conflict do nothing`);
  for (const k of [1, 2, 3, 4, 5]) await siembra(U(k)); await siembra(U(6)); const beto = JSON.stringify(await queda(U(2)));
  console.log('== Hoy'); const r0 = await n.cliente(U(1)).rpc('delete_current_user'); ve('ROJO: eliminar la cuenta desde la app falla y no borra nada', r0.error?.code === '21000' && (await queda(U(1))).respaldo === 1, r0.error?.message);
  const grande = 'x'.repeat(200_000); const g0 = await n.cliente(U(3)).from('telemetry_events').insert({ user_id: INV, event: 'a', app_version: grande }); ve('ROJO: un desconocido puede guardar 200 KB en una petición', !g0.error); await q('delete from public.telemetry_events where user_id = $1', [INV]);

  console.log('\n== Con 0023, 0024 y 0025'); await n.aplicar({ desde: '0023' }); await n.aplicar({ desde: '0023' }); ve('las migraciones se pueden volver a aplicar', true);
  const r1 = await n.cliente(U(1)).rpc('delete_current_user'); const q1 = await queda(U(1)); ve('eliminar la cuenta desde la app borra todo lo suyo', !r1.error && nada(q1), r1.error?.message ?? q1); ve('la otra cuenta queda igual', JSON.stringify(await queda(U(2))) === beto);
  const s = (await q('select data, owner_id from public.usage_snapshots'))[0]; ve('la foto del panel se vacía y conserva a su responsable', JSON.stringify(s.data) === '{}' && s.owner_id === 'panel');
  const e1 = await n.cliente(U(1)).from('telemetry_events').insert({ user_id: U(1), event: 'app_open' }); await n.cliente(U(1)).rpc('telemetry_report', { p: { user_id: U(1), days: [{ d: '2026-12-02', m: 5 }], weeks: [{ week_start: '2026-11-30' }] } }); ve('otro equipo que sigue abierto no la revive', nada(await queda(U(1))), { insercion: e1.error?.message ?? 'aceptada y descartada' });
  await q('delete from auth.users where id = $1', [U(3)]); ve('borrada desde el panel de Supabase o por SQL, igual', nada(await queda(U(3))));
  await q(`create table private.nueva (user_id text, x int)`); await q(`insert into private.nueva values ($1, 1), ($2, 1)`, [U(4), U(2)]); await n.cliente(U(4)).rpc('delete_current_user'); ve('una tabla que se añada mañana entra sola', (await uno('select count(*)::int from private.nueva where user_id = $1', [U(4)])) === 0 && (await uno('select count(*)::int from private.nueva')) === 1);
  await q(`create function private.rompe() returns trigger language plpgsql as $$ begin raise exception 'fallo de prueba'; end $$`); await q(`create trigger rompe before delete on private.nueva for each row execute function private.rompe()`); await q(`insert into private.nueva values ($1, 1)`, [U(5)]); const r5 = await n.cliente(U(5)).rpc('delete_current_user'); const q5 = await queda(U(5));
  ve('si algo secundario falla, la cuenta y su trabajo se borran igual', !r5.error && q5.cuenta === 0 && q5.respaldo === 0, q5); ve('y queda anotado para terminarlo', (await uno('select pending from private.forgotten where person = $1', [U(5)])) === true); await q('drop trigger rompe on private.nueva'); await q('select private.prune_diagnostics()'); ve('la tarea diaria lo termina', nada(await queda(U(5))) && (await uno('select pending from private.forgotten where person = $1', [U(5)])) === false && (await uno('select count(*)::int from private.nueva where user_id = $1', [U(5)])) === 0); ve('la tarea diaria no toca a nadie más', JSON.stringify(await queda(U(2))) === beto);
  await q(`update private.forgotten set at = now() - interval '61 days'`); await q('select private.prune_diagnostics()'); ve('a los 60 días se olvida también el identificador', (await uno('select count(*)::int from private.forgotten')) === 0);
  await q('delete from auth.users where id = $1', [U(6)]); const d = await n.cliente(U(2)).rpc('accounts_gone', { p_ids: [U(6), U(2), U(9)] }); ve('la nube de servicios sabe cuáles se eliminaron, y de las demás nada', JSON.stringify(d.data) === JSON.stringify([U(6)]), d.error?.message ?? d.data);

  console.log('\n== Métricas de cada uno');
  const anota = async (quien, de, evento) => { await n.cliente(quien).from('telemetry_events').insert({ user_id: de, event: evento }); return uno('select count(*)::int from public.telemetry_events where user_id = $1 and event = $2', [de, evento]); };
  const semana = async (quien, de) => { await n.cliente(quien).rpc('telemetry_report', { p: { user_id: de, city: 'Lima', days: [{ d: '2026-12-02', m: 77 }], weeks: [] } }); return uno('select count(*)::int from public.telemetry_daily where user_id = $1 and minutes = 77', [de]); };
  ve('cada cuenta anota lo suyo', (await anota(U(2), U(2), 'mia')) === 1 && (await semana(U(2), U(2))) === 1);
  await siembra(U(8)); ve('otra cuenta, o quien no ha entrado, no anota nada a su nombre', (await anota(U(2), U(8), 'ajena')) === 0 && (await anota(null, U(8), 'ajena')) === 0 && (await semana(U(2), U(8))) === 0);
  ve('un invitado sí', (await anota(null, '610702217422', 'invitado')) === 1 && (await anota(null, '99999999-9999-4999-8999-999999999999', 'invitado')) === 1);

  const GUEST = '610702217499';
  await n.cliente(null).rpc('telemetry_report', { p: { user_id: GUEST, is_guest: true, days: [{ d: '2026-12-02', m: 60 }], weeks: [] } });
  const suyas = async () => uno('select count(*)::int from public.telemetry_daily where user_id = $1', [GUEST]);
  const antes = await suyas();
  await n.cliente(null).from('telemetry_events').insert({ user_id: '610702217498', event: 'guest_linked', props: { guest: GUEST } });
  const ajeno = await suyas();
  await n.cliente(U(2)).from('telemetry_events').insert({ user_id: U(2), event: 'guest_linked', props: { guest: GUEST } });
  ve('al vincular su cuenta, el invitado deja de contar aparte; nadie más puede quitarlo', antes === 1 && ajeno === 1 && (await suyas()) === 0, [antes, ajeno, await suyas()]);

  console.log('\n== Oponerse al diagnóstico');
  const OP = '0b6f3c1e-7a2d-4c5b-9e8f-1a2b3c4d5e6f', codigo = ((BigInt('0x' + OP.replaceAll('-', '')) % 10n ** 12n) + '').padStart(12, '0').replace(/(.{4})(?=.)/g, '$1-');
  await siembra(OP);
  const otra = JSON.stringify(await queda(U(2)));
  await q('select private.oppose($1)', [codigo]);
  const op1 = await queda(OP);
  ve('por el identificador que ve en Ajustes se van sus métricas, y su cuenta y su trabajo no', op1.cuenta === 1 && op1.respaldo === 1 && op1.equipos === 1 && op1.eventos + op1.uso + op1.dias + op1.semanas + op1.compactado + op1.errores === 0, op1);
  await n.cliente(OP).from('telemetry_events').insert({ user_id: OP, event: 'app_open' });
  await n.cliente(OP).rpc('telemetry_report', { p: { user_id: OP, days: [{ d: '2026-12-02', m: 5 }], weeks: [{ week_start: '2026-11-30' }] } });
  await q('select private.prune_diagnostics()');
  ve('lo que mande después no se guarda, y la limpieza de cada noche no toca lo suyo', JSON.stringify(await queda(OP)) === JSON.stringify(op1), await queda(OP));
  ve('para la nube de servicios no es una cuenta eliminada', JSON.stringify((await n.cliente(OP).rpc('accounts_gone', { p_ids: [OP] })).data) === '[]');
  ve('las demás, igual', JSON.stringify(await queda(U(2))) === otra);

  console.log('\n== Topes'); const c = n.cliente(U(2)); const g1 = await c.from('telemetry_events').insert({ user_id: INV, event: 'a', app_version: grande }); ve('una petición enorme se rechaza', g1.error?.code === '42501', g1.error?.message); const g2 = await c.from('telemetry_events').insert({ user_id: INV, event: 'app_open', app_version: '2.0.3', platform: 'windows' }); ve('lo normal entra', !g2.error && (await uno('select count(*)::int from public.telemetry_events where user_id = $1', [INV])) === 1);
  const l = await c.rpc('telemetry_report', { p: { user_id: INV, app_version: '2.0.3', platform: 'windows', profile: { lang: 'ja' } } }); ve('el idioma de quien usa japonés ya no se pierde', !l.error && (await uno('select lang from public.telemetry_users where user_id = $1', [INV])) === 'ja', l.error?.message);
  const sueltas = await uno(`select string_agg(p.proname, ', ') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.prosecdef and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) and p.proname <> 'has_account'`); ve('ninguna función interna con poderes se puede llamar desde fuera', !sueltas, sueltas ?? '');
  ve('nadie de fuera puede vaciar una tabla', !(await uno(`select bool_or(has_table_privilege(r, c.oid, 'truncate')) from pg_class c join pg_namespace n on n.oid = c.relnamespace, unnest(array['anon','authenticated']) r where n.nspname = 'public' and c.relkind = 'r'`)));

  console.log('\n== La red de 30 días'); const v2 = (tasks) => JSON.stringify({ v: 2, data: { tasks }, meta: { collections: {}, scalars: {} } }); const T = (k) => Array.from({ length: k }, (_, i) => ({ id: `t${i}` })); const sube = async (k) => { const r = await c.from('backups').update({ data: JSON.parse(v2(T(k))), updated_at: new Date().toISOString() }).eq('user_id', U(2)).select('user_id'); if (r.error) throw new Error(r.error.message); };
  await sube(100); await sube(95); ve('borrar unas pocas no guarda nada de más', (await uno('select count(*)::int from private.backup_rescue')) === 0); await sube(20); const re = (await q('select why, jsonb_array_length(data #> $1) as n from private.backup_rescue', [['data', 'tasks']]))[0]; ve('si una subida se lleva 75 de 95 tareas, la versión anterior se guarda', re?.n === 95, re); ve('y la subida se respeta', (await uno(`select jsonb_array_length(data #> '{data,tasks}') from public.backups where user_id = $1`, [U(2)])) === 20);
  for (let i = 0; i < 8; i++) { await sube(100); await sube(5); } ve('como mucho cinco por persona', (await uno('select count(*)::int from private.backup_rescue')) === 5); await q('delete from auth.users where id = $1', [U(2)]); ve('y desaparece con la cuenta', (await uno('select count(*)::int from private.backup_rescue')) === 0);
} finally { await n.apagar(); }
fin();
