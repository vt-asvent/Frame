-- 0001 · La base de Frame, entera. Rehace en un proyecto vacío de Supabase lo que había en producción el 25-dic-2026.
--
-- Sale del volcado de la propia base y se comprueba contra él (npm run probar:nube): cargarla y volver a volcarla da lo
-- mismo. Sustituye a las 22 migraciones anteriores, que ya no se podían correr desde cero; están en el historial de Git.
-- Lo que no sale del volcado (almacén de fotos y tareas programadas) va al final.
set check_function_bodies = off;
create schema if not exists private;
grant usage on schema private to authenticated;

-- Supabase da permisos a todo lo que se crea. Aquí cada uno va escrito; los de serie vuelven al final.
alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges in schema public revoke all on functions from anon, authenticated, service_role;

CREATE FUNCTION private.base32_decode(p text) RETURNS bytea
    LANGUAGE plpgsql IMMUTABLE STRICT
    SET search_path TO ''
    AS $$
declare
  alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  clean text := upper(regexp_replace(p, '[\s=]', '', 'g'));
  bits text := '';
  idx integer;
  decoded bytea := ''::bytea;
begin
  for i in 1 .. length(clean) loop
    idx := position(substr(clean, i, 1) in alphabet) - 1;
    if idx < 0 then
      raise exception 'clave no válida' using errcode = '22023';
    end if;
    bits := bits || (idx::bit(5))::text;
  end loop;
  for i in 0 .. (length(bits) / 8) - 1 loop
    decoded := decoded || set_byte('\x00'::bytea, 0, (substr(bits, i * 8 + 1, 8)::bit(8))::integer);
  end loop;
  return decoded;
end
$$;

CREATE FUNCTION private.base32_encode(p bytea) RETURNS text
    LANGUAGE plpgsql IMMUTABLE STRICT
    SET search_path TO ''
    AS $$
declare
  alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  bits text := '';
  encoded text := '';
begin
  for i in 0 .. length(p) - 1 loop
    bits := bits || (get_byte(p, i)::bit(8))::text;
  end loop;
  while length(bits) % 5 <> 0 loop
    bits := bits || '0';
  end loop;
  for i in 0 .. (length(bits) / 5) - 1 loop
    encoded := encoded || substr(alphabet, (substr(bits, i * 5 + 1, 5)::bit(5))::integer + 1, 1);
  end loop;
  return encoded;
end
$$;

CREATE FUNCTION private.build_usage_snapshot(me text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  tz        constant text := 'America/Lima';
  epoch     constant date := date '2024-01-01';
  today     date := (now() at time zone tz)::date;
  since     date := today - 399;
  since_ts  timestamptz := (since::timestamp at time zone tz);
  result    jsonb;
begin
  with
  tu as (select * from public.telemetry_users where user_id <> me),
  te as (
    select e.user_id, e.event, e.props, e.created_at, (e.created_at at time zone tz)::date - epoch as dn
      from public.telemetry_events e
     where e.user_id <> me and e.created_at >= since_ts
  ),
  tc as (
    select c.user_id, c.ev, c.sc, c.rep, c.opens, c.day - epoch as dn
      from private.telemetry_event_days c
     where c.user_id <> me and c.day >= since
  ),
  td as (select d.*, d.day - epoch as dn from public.telemetry_daily d where d.user_id <> me and d.day >= since),
  evd as (
    select user_id, dn, event, sum(case when event in ('library_download', 'song_download') and props ->> 'n' ~ '^[0-9]{1,4}$' then least((props ->> 'n')::int, 1000) else 1 end)::bigint as n from te group by user_id, dn, event
    union all
    select c.user_id, c.dn, k.key, k.value::bigint from tc c cross join lateral jsonb_each(c.ev) k
  ),
  scd as (
    select user_id, dn, props ->> 'screen' as screen, count(*) as n from te
     where event = 'screen_view' and props ->> 'screen' is not null
     group by user_id, dn, props ->> 'screen'
    union all
    select c.user_id, c.dn, k.key, k.value::bigint from tc c cross join lateral jsonb_each(c.sc) k
  ),
  active as (
    select user_id, dn from evd
    union select user_id, dn from td
    union select user_id, (last_seen at time zone tz)::date - epoch from tu where last_seen >= since_ts
  ),
  opens as (
    select ((extract(isodow from te.created_at at time zone coalesce(u.timezone, tz))::int - 1) * 24
            + extract(hour from te.created_at at time zone coalesce(u.timezone, tz))::int) as slot
      from te left join tu u on u.user_id = te.user_id
     where te.event = 'app_open'
    union all
    select unnest(c.opens)::int from tc c
  ),
  active_by as (
    select user_id, jsonb_agg(dn order by dn) as a from (select distinct user_id, dn from active) x group by user_id
  ),
  daily_by as (
    select user_id, jsonb_agg(jsonb_build_array(dn, minutes, sessions, tasks, tasks_on_time, tasks_with_due, tasks_high,
                                                habits_done, habits_possible, focus_avg) order by dn) as d
      from td group by user_id
  ),
  events_by as (
    select user_id, jsonb_object_agg(event, n) as e
      from (select user_id, event, sum(n)::bigint as n from evd group by user_id, event) x group by user_id
  ),
  screens_by as (
    select user_id, jsonb_object_agg(screen, n) as sc
      from (select user_id, screen, sum(n)::bigint as n from scd group by user_id, screen) x group by user_id
  ),
  dev as (
    select d.user_id::text as user_id, d.kind
      from public.devices d
     where d.linked and d.last_seen > now() - interval '30 days'
       and d.user_id::text in (select user_id from tu)
  ),
  devices_by as (select user_id, count(*) as nd from dev group by user_id)
  select jsonb_build_object(
    'v', 1,
    'generated_at', now(),
    'tz', tz,
    'epoch', epoch,
    'today', today - epoch,
    'since', since - epoch,
    'users', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', u.user_id,
        'g', coalesce(u.is_guest, false),
        'n', p.username,
        'cc', u.country_code, 'co', u.country, 'ci', u.city, 're', u.region,
        'tz', u.timezone, 'la', u.lang, 'lo', u.locale, 'dv', u.device,
        'pl', u.platform, 've', u.app_version,
        'fs', u.first_seen, 'ls', u.last_seen,
        't', jsonb_build_array(u.total_study_minutes, u.total_study_sessions, u.total_tasks_completed,
                               u.total_songs, u.total_courses, u.total_playlists, u.total_habits),
        'f', u.features, 'st', u.streak, 'bs', u.best_streak,
        'sl', u.session_lengths, 'fo', u.focus_counts, 'mx', u.study_matrix,
        'a', coalesce(ab.a, '[]'::jsonb),
        'd', coalesce(db.d, '[]'::jsonb),
        'e', coalesce(eb.e, '{}'::jsonb),
        'nd', coalesce(dvb.nd, 0),
        'sc', coalesce(sb.sc, '{}'::jsonb)
      ) order by u.last_seen desc), '[]'::jsonb)
        from tu u
        left join public.profiles p on not coalesce(u.is_guest, false) and p.id::text = u.user_id
        left join active_by ab on ab.user_id = u.user_id
        left join daily_by db on db.user_id = u.user_id
        left join events_by eb on eb.user_id = u.user_id
        left join screens_by sb on sb.user_id = u.user_id
        left join devices_by dvb on dvb.user_id = u.user_id
    ),
    'ev', (
      select coalesce(jsonb_object_agg(x.event, x.days), '{}'::jsonb)
        from (select event, jsonb_agg(jsonb_build_array(dn, n, users) order by dn) as days
                from (select event, dn, sum(n)::bigint as n, count(distinct user_id) as users
                        from evd group by event, dn) per_day
               group by event) x
    ),
    'sc', (
      select coalesce(jsonb_object_agg(x.screen, x.days), '{}'::jsonb)
        from (select screen, jsonb_agg(jsonb_build_array(dn, n, users) order by dn) as days
                from (select screen, dn, sum(n)::bigint as n, count(distinct user_id) as users
                        from scd group by screen, dn) per_day
               group by screen) x
    ),
    'reports', (
      select coalesce(jsonb_object_agg(x.fmt, x.n), '{}'::jsonb)
        from (select fmt, sum(n)::bigint as n
                from (select coalesce(props ->> 'format', '?') as fmt, count(*) as n from te
                       where event = 'report_generated' group by coalesce(props ->> 'format', '?')
                      union all
                      select k.key, k.value::bigint from tc c cross join lateral jsonb_each(c.rep) k) r
               group by fmt) x
    ),
    'devices', (
      select jsonb_build_object(
        'laptop', count(*) filter (where kind = 'laptop'),
        'phone', count(*) filter (where kind = 'phone'),
        'tablet', count(*) filter (where kind = 'tablet'),
        'accounts', count(distinct user_id))
        from dev
    ),
    'mx_open', (
      select coalesce(jsonb_agg(coalesce(o.n, 0) order by g.slot), '[]'::jsonb)
        from generate_series(0, 167) g(slot)
        left join (select slot, count(*) as n from opens group by slot) o on o.slot = g.slot
    ),
    'errors', (
      select jsonb_build_object(
        'open',    count(*) filter (where status = 'abierto'),
        'fixed',   count(*) filter (where status = 'corregido'),
        'ignored', count(*) filter (where status = 'ignorado'),
        'top', (select coalesce(jsonb_agg(jsonb_build_object(
                  'scope', scope, 'name', name, 'message', left(message, 160), 'n', occurrences,
                  'users', coalesce(array_length(array_remove(user_ids, me), 1), 0),
                  'last', last_seen, 'versions', versions) order by occurrences desc), '[]'::jsonb)
                  from (select * from public.error_log where status = 'abierto' order by occurrences desc limit 8) top)
      )
        from public.error_log
    )
  ) into result;
  return result;
end;
$_$;

CREATE FUNCTION private.compact_telemetry(keep_days integer DEFAULT 14) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  tz     constant text := 'America/Lima';
  cutoff timestamptz := (((now() at time zone tz)::date - greatest(keep_days, 1))::timestamp at time zone tz);
  moved  integer;
begin
  with gone as (
    delete from public.telemetry_events e
     where e.created_at < cutoff
    returning e.user_id, e.event, e.props, e.created_at
  ),
  tagged as (
    select g.user_id, (g.created_at at time zone tz)::date as day, g.event, g.props,
           case when g.event = 'app_open' then
             ((extract(isodow from g.created_at at time zone coalesce(u.timezone, tz))::int - 1) * 24
              + extract(hour from g.created_at at time zone coalesce(u.timezone, tz))::int)::smallint
           end as slot
      from gone g
      left join public.telemetry_users u on u.user_id = g.user_id
  ),
  ev as (
    select user_id, day, jsonb_object_agg(event, n) as ev
      from (select user_id, day, event, sum(case when event in ('library_download', 'song_download') and props ->> 'n' ~ '^[0-9]{1,4}$' then least((props ->> 'n')::int, 1000) else 1 end)::bigint as n from tagged group by user_id, day, event) x
     group by user_id, day
  ),
  sc as (
    select user_id, day, jsonb_object_agg(screen, n) as sc
      from (select user_id, day, props ->> 'screen' as screen, count(*) as n from tagged
             where event = 'screen_view' and props ->> 'screen' is not null
             group by user_id, day, props ->> 'screen') x
     group by user_id, day
  ),
  rep as (
    select user_id, day, jsonb_object_agg(fmt, n) as rep
      from (select user_id, day, coalesce(props ->> 'format', '?') as fmt, count(*) as n from tagged
             where event = 'report_generated'
             group by user_id, day, coalesce(props ->> 'format', '?')) x
     group by user_id, day
  ),
  op as (
    select user_id, day, array_agg(slot order by slot) as opens from tagged where slot is not null group by user_id, day
  )
  insert into private.telemetry_event_days as c (user_id, day, ev, sc, rep, opens)
  select ev.user_id, ev.day, ev.ev, coalesce(sc.sc, '{}'::jsonb), coalesce(rep.rep, '{}'::jsonb), coalesce(op.opens, '{}')
    from ev
    left join sc  on sc.user_id  = ev.user_id and sc.day  = ev.day
    left join rep on rep.user_id = ev.user_id and rep.day = ev.day
    left join op  on op.user_id  = ev.user_id and op.day  = ev.day
  on conflict (user_id, day) do update set
    ev    = private.jsonb_add(c.ev, excluded.ev),
    sc    = private.jsonb_add(c.sc, excluded.sc),
    rep   = private.jsonb_add(c.rep, excluded.rep),
    opens = c.opens || excluded.opens;
  get diagnostics moved = row_count;
  return moved;
end;
$_$;

CREATE FUNCTION private.error_fingerprint(scope text, name text, message text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select md5(
    coalesce(scope, '') || '|' || coalesce(name, '') || '|' ||
    regexp_replace(
      regexp_replace(lower(coalesce(message, '')), '[0-9a-f]{8}(-?[0-9a-f]{4}){3}-?[0-9a-f]{12}|[0-9a-f]{12,}', '<id>', 'g'),
      '\d+', '<n>', 'g')
  )
$$;

CREATE FUNCTION private.jsonb_add(a jsonb, b jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select coalesce(jsonb_object_agg(key, total), '{}'::jsonb)
    from (select key, sum(value::bigint)::bigint as total
            from (select * from jsonb_each(coalesce(a, '{}'::jsonb))
                  union all
                  select * from jsonb_each(coalesce(b, '{}'::jsonb))) x
           group by key) y
$$;

CREATE FUNCTION private.jwt_session_id() RETURNS uuid
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  select case
           when (auth.jwt() ->> 'session_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           then (auth.jwt() ->> 'session_id')::uuid
         end
$_$;

CREATE FUNCTION private.on_error_event() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.record_error(new.user_id, new.app_version, new.platform, new.props, new.created_at);
  return new;
end;
$$;

CREATE FUNCTION private.prune_diagnostics() RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  delete from public.telemetry_events      where created_at < now() - interval '12 months';
  delete from private.telemetry_event_days where day < (now() - interval '12 months')::date;
  delete from public.telemetry_daily       where day < (now() - interval '12 months')::date;
  delete from public.telemetry_weekly      where week_start < (now() - interval '12 months')::date;
  delete from public.telemetry_users       where last_seen < now() - interval '12 months';
  delete from public.error_log             where last_seen < now() - interval '12 months';
$$;

CREATE FUNCTION private.record_error(p_user text, p_version text, p_platform text, p_props jsonb, p_at timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_scope   text := left(p_props ->> 'scope', 40);
  v_name    text := left(p_props ->> 'name', 80);
  v_message text := left(coalesce(p_props ->> 'message', ''), 500);
  v_route   text := nullif(left(coalesce(p_props ->> 'route', ''), 120), '');
  v_stack   text := nullif(left(coalesce(p_props ->> 'stack', ''), 2000), '');
  v_fp      text := private.error_fingerprint(v_scope, v_name, v_message);
  v_benign  boolean := v_message ~* '(resizeobserver loop|^script error\.?$)';
  v_at      timestamptz := coalesce(p_at, now());
begin
  insert into public.error_log as l (
    fingerprint, scope, name, message, route, stack, first_seen, last_seen,
    user_ids, versions, platforms, status, resolution)
  values (
    v_fp, v_scope, v_name, v_message, v_route, v_stack, v_at, v_at,
    array[p_user],
    case when p_version is null then '{}' else array[p_version] end,
    case when p_platform is null then '{}' else array[p_platform] end,
    case when v_benign then 'ignorado' else 'abierto' end,
    case when v_benign then 'Aviso inofensivo del navegador: no rompe nada.' end)
  on conflict (fingerprint) do update set
    last_seen   = greatest(l.last_seen, v_at),
    occurrences = l.occurrences + 1,
    route       = coalesce(v_route, l.route),
    stack       = coalesce(v_stack, l.stack),
    user_ids    = case when p_user = any(l.user_ids) or cardinality(l.user_ids) >= 200
                       then l.user_ids else l.user_ids || p_user end,
    versions    = case when p_version is null or p_version = any(l.versions)
                       then l.versions else l.versions || p_version end,
    platforms   = case when p_platform is null or p_platform = any(l.platforms)
                       then l.platforms else l.platforms || p_platform end,
    status      = case when l.status = 'corregido' and p_platform is not null
                            and l.fixed_in ? p_platform
                            and private.version_ge(p_version, l.fixed_in ->> p_platform)
                       then 'abierto' else l.status end,
    resolution  = case when l.status = 'corregido' and p_platform is not null
                            and l.fixed_in ? p_platform
                            and private.version_ge(p_version, l.fixed_in ->> p_platform)
                       then concat_ws(' · ', l.resolution, 'Reapareció en ' || p_version || ' (' || p_platform || ')')
                       else l.resolution end,
    updated_at  = now();
end;
$_$;

CREATE FUNCTION private.refresh_usage_snapshot() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  owner text;
begin
  select owner_id into owner from public.usage_snapshots where id = 1;
  if owner is null then
    return;
  end if;
  update public.usage_snapshots set generated_at = now(), data = private.build_usage_snapshot(owner) where id = 1;
end;
$$;

CREATE FUNCTION private.telemetry_event_guard() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if new.created_at is null or new.created_at > now() then
    new.created_at := now();
  end if;
  if new.created_at < now() - interval '30 days' then
    return null;
  end if;
  if (select count(*) from public.telemetry_events e
       where e.user_id = new.user_id and e.created_at > now() - interval '1 day') >= 500 then
    return null;
  end if;
  return new;
end;
$$;

CREATE FUNCTION private.tfeatures(p jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $_$
  select case
    when jsonb_typeof(p) = 'object' then
      (select coalesce(jsonb_object_agg(k, private.tint(p, k, 1000000)), '{}'::jsonb)
         from (select k from jsonb_object_keys(p) k where k ~ '^[a-z][a-z_]{0,23}$' limit 40) keys)
    else null
  end
$_$;

CREATE FUNCTION private.tint(p jsonb, k text, top integer) RETURNS integer
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $_$
  select least(greatest(
    case when (p ->> k) ~ '^-?\d{1,9}(\.\d+)?$' then round((p ->> k)::numeric)::integer else 0 end, 0), top)
$_$;

CREATE FUNCTION private.tints(p jsonb, n integer, top integer) RETURNS integer[]
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $_$
  select case
    when jsonb_typeof(p) = 'array' and jsonb_array_length(p) = n then
      (select array_agg(least(greatest(
                case when x #>> '{}' ~ '^\d{1,9}$' then (x #>> '{}')::integer else 0 end, 0), top) order by i)
         from jsonb_array_elements(p) with ordinality as t(x, i))
    else null
  end
$_$;

CREATE FUNCTION private.totp_code(p_key bytea, p_step bigint) RETURNS text
    LANGUAGE plpgsql IMMUTABLE STRICT
    SET search_path TO ''
    AS $$
declare
  mac bytea := extensions.hmac(decode(lpad(to_hex(p_step), 16, '0'), 'hex'), p_key, 'sha1');
  pos integer := get_byte(mac, 19) & 15;
  num bigint;
begin
  num := ((get_byte(mac, pos) & 127)::bigint << 24)
       | (get_byte(mac, pos + 1)::bigint << 16)
       | (get_byte(mac, pos + 2)::bigint << 8)
       |  get_byte(mac, pos + 3)::bigint;
  return lpad((num % 1000000)::text, 6, '0');
end
$$;

CREATE FUNCTION private.ttext(p jsonb, k text, top integer) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select nullif(left(regexp_replace(coalesce(p ->> k, ''), '[[:cntrl:]]', '', 'g'), top), '')
$$;

CREATE FUNCTION private.version_ge(a text, b text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $_$
  select case
    when coalesce(a, '') !~ '^\d+(\.\d+)*$' or coalesce(b, '') !~ '^\d+(\.\d+)*$' then false
    else string_to_array(a, '.')::int[] >= string_to_array(b, '.')::int[]
  end
$_$;

CREATE FUNCTION public.delete_current_user() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'auth'
    AS $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'No hay sesión activa';
  end if;

  delete from public.backups               where user_id = uid;
  delete from public.telemetry_events      where user_id = uid::text;
  delete from private.telemetry_event_days where user_id = uid::text;
  delete from public.telemetry_daily       where user_id = uid::text;
  delete from public.telemetry_weekly      where user_id = uid::text;
  delete from public.telemetry_users       where user_id = uid::text;
  update public.error_log set user_ids = array_remove(user_ids, uid::text) where uid::text = any (user_ids);
  delete from public.profiles              where id      = uid;
  update public.usage_snapshots set generated_at = '-infinity', data = '{}'::jsonb;

  delete from auth.users                   where id      = uid;
end;
$$;

CREATE FUNCTION public.device_forget(p_device_id text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  delete from public.devices
   where user_id = auth.uid()
     and device_id = p_device_id;
$$;

CREATE FUNCTION public.device_heartbeat(p_device_id text, p_kind text, p_platform text, p_app_version text, p_sync jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  me uuid := auth.uid();
  sid uuid;
  alive boolean := true;
  clean_kind text := case when p_kind in ('laptop', 'phone', 'tablet') then p_kind else 'laptop' end;
  clean_platform text := case when p_platform in ('windows', 'android', 'ios', 'macos', 'linux', 'web') then p_platform else 'web' end;
  clean_version text := left(coalesce(p_app_version, ''), 20);
  clean_sync jsonb := '{}'::jsonb;
begin
  if me is null then
    raise exception 'sin sesión' using errcode = '28000';
  end if;
  if p_device_id is null or p_device_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'dispositivo no válido' using errcode = '22023';
  end if;

  begin
    sid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  exception when others then
    sid := null;
  end;

  -- ¿Sigue existiendo la sesión que late? La llave vale hasta una hora después
  -- de cerrarse la sesión. Si no se puede saber, se da por viva.
  if sid is not null then
    begin
      alive := exists (
        select 1 from auth.sessions s
         where s.id = sid
           and s.user_id = me
           and (s.not_after is null or s.not_after > now())
      );
    exception when others then
      alive := true;
    end;
  end if;

  -- Solo el resumen que arma Frame (unos pocos números); nada más grande.
  if p_sync is not null and jsonb_typeof(p_sync) = 'object' and pg_column_size(p_sync) <= 2000 then
    clean_sync := p_sync;
  end if;

  if alive then
    insert into public.devices as d (user_id, device_id, kind, platform, app_version, linked, last_seen, unlinked_at, sync, session_id)
    values (me, p_device_id, clean_kind, clean_platform, clean_version, true, now(), null, clean_sync, sid)
    on conflict (user_id, device_id) do update
      set kind = excluded.kind,
          platform = excluded.platform,
          app_version = excluded.app_version,
          last_seen = now(),
          sync = excluded.sync,
          session_id = excluded.session_id,
          -- La despedida manda: esta misma sesión acaba de cerrar aquí, así que
          -- este latido salió antes y llegó después. No revive el equipo.
          linked = not (
            not d.linked
            and d.unlinked_at is not null
            and d.unlinked_at > now() - interval '2 minutes'
            and d.session_id is not distinct from excluded.session_id
          ),
          unlinked_at = case
            when not d.linked
             and d.unlinked_at is not null
             and d.unlinked_at > now() - interval '2 minutes'
             and d.session_id is not distinct from excluded.session_id
            then d.unlinked_at
            else null
          end;
  else
    -- Sesión cerrada desde fuera: el equipo se ve (sigue abierto), pero ya no
    -- está vinculado. Si no tenía fila (se olvidó), no se crea.
    update public.devices d
       set kind = clean_kind,
           platform = clean_platform,
           app_version = clean_version,
           last_seen = now(),
           sync = clean_sync,
           session_id = sid,
           linked = false
     where d.user_id = me and d.device_id = p_device_id;
  end if;

  -- Los equipos cuya sesión ya no existe dejan de estar vinculados. Sin hora
  -- de despedida: no llegaron a avisar.
  begin
    update public.devices d
       set linked = false
     where d.user_id = me
       and d.linked
       and d.session_id is not null
       and not exists (
         select 1 from auth.sessions s
          where s.id = d.session_id and (s.not_after is null or s.not_after > now())
       );
  exception when others then
    null;
  end;

  -- Tope: como mucho 20 equipos por cuenta (los vistos más recientemente).
  delete from public.devices x
   where x.user_id = me
     and x.device_id in (
       select y.device_id from public.devices y
        where y.user_id = me
        order by y.last_seen desc
        offset 20
     );

  return jsonb_build_object(
    'cloud_at', (select b.updated_at from public.backups b where b.user_id = me),
    'now', now(),
    'devices', coalesce((
      select jsonb_agg(jsonb_build_object(
               'device_id', d.device_id,
               'kind', d.kind,
               'platform', d.platform,
               'app_version', d.app_version,
               'linked', d.linked,
               'first_seen', d.first_seen,
               'last_seen', d.last_seen,
               'unlinked_at', d.unlinked_at,
               'sync', d.sync,
               'resync_at', d.resync_at
             ) order by d.last_seen desc)
        from public.devices d
       where d.user_id = me
    ), '[]'::jsonb)
  );
end;
$_$;

CREATE FUNCTION public.device_request_resync(p_from text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update public.devices
     set resync_at = now()
   where user_id = auth.uid()
     and linked
     and device_id <> coalesce(p_from, '');
$$;

CREATE FUNCTION public.device_unlink(p_device_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  sid uuid;
begin
  begin
    sid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  exception when others then
    sid := null;
  end;

  update public.devices
     set linked = false,
         unlinked_at = now(),
         session_id = coalesce(sid, session_id)
   where user_id = auth.uid() and device_id = p_device_id;
end;
$$;

CREATE FUNCTION public.extension_catalog_list() RETURNS TABLE(id text, manifest jsonb, preview_url text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select c.id, c.manifest, c.preview_url
  from public.extension_catalog c
  where c.active
  order by c.id
  limit 200;
$$;

CREATE FUNCTION public.impact_overview() RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
declare
  today  date := (now() at time zone 'America/Lima')::date;
  me     text := coalesce(auth.uid()::text, '');
  result jsonb;
begin
  if not public.is_frame_owner() then
    raise exception 'Solo el responsable de Frame puede consultar el impacto' using errcode = '42501';
  end if;

  with td as (
    select * from public.telemetry_daily where user_id <> me
  ),
  firsts as (
    select user_id, min(day) as d0 from td where minutes > 0 or tasks > 0 group by user_id
  ),
  rel as (
    select t.*, f.d0, ((t.day - f.d0) / 7) + 1 as wk
      from td t join firsts f using (user_id)
     where t.day >= f.d0
  ),
  per_user_week as (
    select user_id, wk,
           sum(minutes) as minutes, sum(sessions) as sessions,
           count(*) filter (where minutes > 0) as active_days,
           sum(tasks) as tasks,
           avg(focus_avg) filter (where focus_avg is not null) as focus
      from rel where wk between 1 and 12 group by user_id, wk
  ),
  observable as (
    select f.user_id, g.wk from firsts f cross join generate_series(1, 12) as g(wk)
     where f.d0 + (g.wk * 7) <= today
  ),
  grid as (
    select o.user_id, o.wk,
           coalesce(p.minutes, 0) as minutes, coalesce(p.sessions, 0) as sessions,
           coalesce(p.active_days, 0) as active_days, coalesce(p.tasks, 0) as tasks, p.focus
      from observable o left join per_user_week p on p.user_id = o.user_id and p.wk = o.wk
  ),
  cohort as (
    select wk,
           count(*) as users_observable,
           count(*) filter (where minutes > 0 or tasks > 0) as users_active,
           round(avg(minutes)) as avg_minutes,
           round((percentile_cont(0.5) within group (order by minutes))::numeric) as median_minutes,
           round(avg(focus)::numeric, 1) as avg_focus,
           round(avg(active_days)::numeric, 1) as avg_active_days,
           sum(tasks) as tasks
      from grid group by wk
  ),
  pair12 as (
    select a.minutes as m1, b.minutes as m2 from grid a join grid b on b.user_id = a.user_id and b.wk = 2 where a.wk = 1 and a.minutes > 0
  ),
  pair14 as (
    select a.minutes as m1, b.minutes as m2 from grid a join grid b on b.user_id = a.user_id and b.wk = 4 where a.wk = 1 and a.minutes > 0
  )
  select jsonb_build_object(
    'generated_at', now(),
    'today', today,
    'headline', jsonb_build_object(
      'students',       (select count(*) from firsts),
      'students_2w',    (select count(*) from (select user_id from per_user_week where minutes > 0 or tasks > 0 group by user_id having count(*) >= 2) x),
      'first_day',      (select min(d0) from firsts),
      'minutes',        (select coalesce(sum(minutes), 0) from td),
      'sessions',       (select coalesce(sum(sessions), 0) from td),
      'study_days',     (select count(*) from td where minutes > 0),
      'tasks',          (select coalesce(sum(tasks), 0) from td),
      'tasks_high',     (select coalesce(sum(tasks_high), 0) from td),
      'tasks_with_due', (select coalesce(sum(tasks_with_due), 0) from td),
      'tasks_on_time',  (select coalesce(sum(tasks_on_time), 0) from td),
      'focus_avg',      (select round(avg(focus_avg)::numeric, 1) from td where focus_avg is not null),
      'habits_rate',    (select case when sum(habits_possible) > 0 then round(100.0 * sum(habits_done) / sum(habits_possible)) end from td)
    ),
    'cohort', (select coalesce(jsonb_agg(to_jsonb(c) order by c.wk), '[]'::jsonb) from cohort c),
    'w1_w2', (select jsonb_build_object(
                'n', count(*), 'sum_w1', coalesce(sum(m1), 0), 'sum_w2', coalesce(sum(m2), 0),
                'mean_w1', round(avg(m1)), 'mean_w2', round(avg(m2)),
                'median_change_pct', round((percentile_cont(0.5) within group (order by (m2 - m1) * 100.0 / m1))::numeric),
                'improved', count(*) filter (where m2 > m1)) from pair12),
    'w1_w4', (select jsonb_build_object(
                'n', count(*), 'sum_w1', coalesce(sum(m1), 0), 'sum_w2', coalesce(sum(m2), 0),
                'mean_w1', round(avg(m1)), 'mean_w2', round(avg(m2)),
                'median_change_pct', round((percentile_cont(0.5) within group (order by (m2 - m1) * 100.0 / m1))::numeric),
                'improved', count(*) filter (where m2 > m1)) from pair14),
    'by_classroom', (select coalesce(jsonb_agg(jsonb_build_object(
                       'classroom', c.classroom, 'students', c.n, 'minutes', c.minutes, 'tasks', c.tasks) order by c.classroom), '[]'::jsonb)
                       from (select coalesce(u.classroom, 'Sin salón') as classroom, count(distinct u.user_id) as n,
                                    coalesce(sum(d.minutes), 0) as minutes, coalesce(sum(d.tasks), 0) as tasks
                               from public.telemetry_users u left join td d on d.user_id = u.user_id
                              where u.user_id <> me
                              group by 1) c),
    'calendar_weeks', (select coalesce(jsonb_agg(jsonb_build_object(
                         'week_start', cw.w, 'users', cw.users, 'minutes', cw.minutes, 'tasks', cw.tasks) order by cw.w), '[]'::jsonb)
                         from (select date_trunc('week', day)::date as w, count(distinct user_id) as users,
                                      sum(minutes) as minutes, sum(tasks) as tasks
                                 from td where day >= today - 7 * 16 group by 1) cw)
  ) into result;

  return result;
end;
$$;

CREATE FUNCTION public.is_frame_owner() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  select coalesce(public.metrics_owner_account() and public.metrics_unlocked(), false)
$$;

CREATE FUNCTION public.metrics_owner_account() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(lower(auth.jwt() ->> 'email') = (select o.email from private.frame_owner o), false)
$$;

CREATE FUNCTION public.metrics_totp_begin() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  me uuid := auth.uid();
  sid uuid := private.jwt_session_id();
  current_row private.metrics_totp%rowtype;
  fresh text;
begin
  if me is null then
    raise exception 'sin sesión' using errcode = '28000';
  end if;
  if not public.metrics_owner_account() then
    return jsonb_build_object('ok', false, 'reason', 'not-owner');
  end if;
  if sid is null or not exists (select 1 from auth.sessions s where s.id = sid and s.user_id = me) then
    return jsonb_build_object('ok', false, 'reason', 'session');
  end if;
  select * into current_row from private.metrics_totp t where t.user_id = me for update;
  if found and current_row.confirmed then
    return jsonb_build_object('ok', false, 'reason', 'exists');
  end if;
  -- Una clave a medio confirmar se le repite solo a la sesión que la creó, y un cuarto de hora.
  if found and current_row.session_id = sid and current_row.created_at > now() - interval '15 minutes' then
    return jsonb_build_object('ok', true, 'secret', current_row.secret);
  end if;
  fresh := private.base32_encode(extensions.gen_random_bytes(20));
  insert into private.metrics_totp (user_id, secret, confirmed, created_at, session_id)
  values (me, fresh, false, now(), sid)
  on conflict (user_id) do update set secret = excluded.secret, confirmed = false, created_at = now(), session_id = excluded.session_id;
  update private.metrics_unlock_state s set last_step = 0 where s.user_id = me;
  return jsonb_build_object('ok', true, 'secret', fresh);
end
$$;

CREATE FUNCTION public.metrics_totp_state() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select case
           when not public.metrics_owner_account() then 'not-owner'
           when exists (select 1 from private.metrics_totp t where t.user_id = auth.uid() and t.confirmed) then 'ready'
           else 'none'
         end
$$;

CREATE FUNCTION public.metrics_unlock(p_code text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  me uuid := auth.uid();
  sid uuid := private.jwt_session_id();
  digits text := regexp_replace(coalesce(p_code, ''), '\D', '', 'g');
  totp private.metrics_totp%rowtype;
  secret_key bytea;
  now_step bigint := floor(extract(epoch from now()) / 30)::bigint;
  st private.metrics_unlock_state%rowtype;
  matched bigint;
  fails integer;
  good_until timestamptz := now() + interval '12 hours';
begin
  if me is null then
    raise exception 'sin sesión' using errcode = '28000';
  end if;
  if not public.metrics_owner_account() then
    return jsonb_build_object('ok', false, 'reason', 'not-owner');
  end if;
  if sid is null or not exists (select 1 from auth.sessions s where s.id = sid and s.user_id = me) then
    return jsonb_build_object('ok', false, 'reason', 'session');
  end if;

  -- Con la fila bloqueada: un metrics_totp_begin a la vez espera a que esto termine (y al revés).
  select * into totp from private.metrics_totp t where t.user_id = me for update;
  if not found
     or (not totp.confirmed and (totp.session_id is distinct from sid or totp.created_at < now() - interval '15 minutes')) then
    return jsonb_build_object('ok', false, 'reason', 'no-factor');
  end if;
  begin
    secret_key := private.base32_decode(totp.secret);
  exception when others then
    secret_key := null;
  end;
  if secret_key is null or length(secret_key) < 10 then
    return jsonb_build_object('ok', false, 'reason', 'unavailable');
  end if;

  insert into private.metrics_unlock_state (user_id) values (me) on conflict (user_id) do nothing;
  select * into st from private.metrics_unlock_state s where s.user_id = me for update;

  if st.locked_until is not null and st.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'retry_in', ceil(extract(epoch from st.locked_until - now()))::integer);
  end if;

  if length(digits) = 6 then
    select candidate into matched
      from unnest(array[now_step, now_step - 1, now_step + 1]) as candidate
     where candidate > st.last_step and private.totp_code(secret_key, candidate) = digits
     limit 1;
  end if;

  if matched is null then
    fails := case when st.window_start < now() - interval '10 minutes' then 1 else st.failures + 1 end;
    if fails >= 5 then
      update private.metrics_unlock_state s
         set failures = 0, window_start = now(), locked_until = now() + interval '15 minutes'
       where s.user_id = me;
      return jsonb_build_object('ok', false, 'reason', 'locked', 'retry_in', 900);
    end if;
    update private.metrics_unlock_state s
       set failures = fails,
           window_start = case when st.window_start < now() - interval '10 minutes' then now() else st.window_start end,
           locked_until = null
     where s.user_id = me;
    return jsonb_build_object('ok', false, 'reason', 'code', 'left', 5 - fails);
  end if;

  update private.metrics_unlock_state s
     set failures = 0, window_start = now(), locked_until = null, last_step = matched
   where s.user_id = me;
  if not totp.confirmed then
    update private.metrics_totp t
       set confirmed = true, session_id = null
     where t.user_id = me and not t.confirmed and t.secret = totp.secret and t.session_id = sid;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'no-factor');
    end if;
  end if;

  begin
    delete from auth.sessions s
     where s.user_id = me
       and s.id <> sid
       and (s.aal::text = 'aal2' or exists (select 1 from private.metrics_unlocks u where u.session_id = s.id));
  exception when others then
    null; -- si un día cambia el esquema de Auth, el panel sigue abriendo
  end;
  delete from private.metrics_unlocks u
   where u.until < now() or (u.user_id = me and u.session_id <> sid);

  insert into private.metrics_unlocks (session_id, user_id, until)
  values (sid, me, good_until)
  on conflict (session_id) do update set until = excluded.until, unlocked_at = now();

  return jsonb_build_object('ok', true, 'until', good_until);
end
$$;

CREATE FUNCTION public.metrics_unlocked() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (
    select 1
      from private.metrics_unlocks u
      join auth.sessions s on s.id = u.session_id
     where u.session_id = private.jwt_session_id()
       and u.user_id = auth.uid()
       and s.user_id = u.user_id
       and u.until > now()
  )
$$;

CREATE FUNCTION public.telemetry_report(p jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
declare
  uid  text := left(coalesce(p ->> 'user_id', ''), 64);
  room text := case when (p ->> 'classroom') ~ '^[345][ABCD]$' then p ->> 'classroom' else null end;
  tot  jsonb := coalesce(p -> 'totals', '{}'::jsonb);
  pro  jsonb := case when jsonb_typeof(p -> 'profile') = 'object' then p -> 'profile' else null end;
  zone text := private.ttext(p -> 'profile', 'timezone', 64);
begin
  if char_length(uid) < 6 or pg_column_size(p) > 65536 then
    return;
  end if;
  if zone is not null and not exists (select 1 from pg_timezone_names where name = zone) then
    zone := null;
  end if;

  insert into public.telemetry_users as u (
    user_id, country, app_version, platform, last_seen,
    total_study_minutes, total_study_sessions, total_tasks_completed,
    total_songs, total_courses, total_playlists, total_habits, classroom, is_guest,
    city, region, country_code, timezone, lang, locale, device,
    study_matrix, session_lengths, focus_counts, features, streak, best_streak, profile_at)
  values (
    uid, nullif(left(coalesce(p ->> 'country', ''), 60), ''), left(coalesce(p ->> 'app_version', ''), 20),
    left(coalesce(p ->> 'platform', ''), 20), now(),
    private.tint(tot, 'minutes', 10000000), private.tint(tot, 'sessions', 1000000), private.tint(tot, 'tasks', 1000000),
    private.tint(tot, 'songs', 1000000), private.tint(tot, 'courses', 10000), private.tint(tot, 'playlists', 10000),
    private.tint(tot, 'habits', 10000), room, (p ->> 'is_guest')::boolean,
    private.ttext(pro, 'city', 80), private.ttext(pro, 'region', 80),
    case when upper(coalesce(pro ->> 'country_code', '')) ~ '^[A-Z]{2}$' then upper(pro ->> 'country_code') else null end,
    zone,
    case when pro ->> 'lang' in ('es', 'en') then pro ->> 'lang' else null end,
    case when coalesce(pro ->> 'locale', '') ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$' then pro ->> 'locale' else null end,
    case when pro ->> 'device' in ('desktop', 'tablet', 'phone') then pro ->> 'device' else null end,
    private.tints(pro -> 'matrix', 168, 100000),
    private.tints(pro -> 'slen', 5, 100000),
    private.tints(pro -> 'focus', 5, 100000),
    private.tfeatures(pro -> 'features'),
    case when pro is null then null else private.tint(pro, 'streak', 100000) end,
    case when pro is null then null else private.tint(pro, 'best_streak', 100000) end,
    case when pro is null then null else now() end)
  on conflict (user_id) do update set
    country               = coalesce(excluded.country, u.country),
    app_version           = excluded.app_version,
    platform              = excluded.platform,
    last_seen             = now(),
    total_study_minutes   = excluded.total_study_minutes,
    total_study_sessions  = excluded.total_study_sessions,
    total_tasks_completed = excluded.total_tasks_completed,
    total_songs           = excluded.total_songs,
    total_courses         = excluded.total_courses,
    total_playlists       = excluded.total_playlists,
    total_habits          = excluded.total_habits,
    classroom             = excluded.classroom,
    is_guest              = coalesce(excluded.is_guest, u.is_guest),
    city            = case when excluded.profile_at is null then u.city else excluded.city end,
    region          = case when excluded.profile_at is null then u.region else excluded.region end,
    country_code    = coalesce(excluded.country_code, u.country_code),
    timezone        = coalesce(excluded.timezone, u.timezone),
    lang            = coalesce(excluded.lang, u.lang),
    locale          = coalesce(excluded.locale, u.locale),
    device          = coalesce(excluded.device, u.device),
    study_matrix    = coalesce(excluded.study_matrix, u.study_matrix),
    session_lengths = coalesce(excluded.session_lengths, u.session_lengths),
    focus_counts    = coalesce(excluded.focus_counts, u.focus_counts),
    features        = coalesce(excluded.features, u.features),
    streak          = coalesce(excluded.streak, u.streak),
    best_streak     = greatest(excluded.best_streak, u.best_streak),
    profile_at      = coalesce(excluded.profile_at, u.profile_at);

  insert into public.telemetry_weekly as w (
    user_id, week_start, study_sessions, study_minutes, tasks_completed, songs_added,
    active_days, focus_avg, tasks_high, tasks_on_time, tasks_with_due, habits_rate, updated_at)
  select
    uid, (x ->> 'week_start')::date,
    private.tint(x, 'sessions', 5000), private.tint(x, 'minutes', 20000), private.tint(x, 'tasks', 5000),
    private.tint(x, 'songs_added', 100000), private.tint(x, 'active_days', 7),
    case when (x ->> 'focus_avg') ~ '^\d{1,2}(\.\d+)?$' then least((x ->> 'focus_avg')::numeric, 20) else null end,
    private.tint(x, 'tasks_high', 5000), private.tint(x, 'tasks_on_time', 5000), private.tint(x, 'tasks_with_due', 5000),
    case when (x ->> 'habits_rate') ~ '^\d{1,3}$' then least((x ->> 'habits_rate')::integer, 100) else null end,
    now()
  from (select x from jsonb_array_elements(coalesce(p -> 'weeks', '[]'::jsonb)) x limit 30) weeks
  where (x ->> 'week_start') ~ '^\d{4}-\d{2}-\d{2}$'
    and (x ->> 'week_start')::date between date '2024-01-01' and (now() + interval '7 days')::date
  on conflict (user_id, week_start) do update set
    study_sessions  = excluded.study_sessions,
    study_minutes   = excluded.study_minutes,
    tasks_completed = greatest(excluded.tasks_completed, w.tasks_completed),
    songs_added     = greatest(excluded.songs_added, w.songs_added),
    active_days     = excluded.active_days,
    focus_avg       = excluded.focus_avg,
    tasks_high      = greatest(excluded.tasks_high, w.tasks_high),
    tasks_on_time   = greatest(excluded.tasks_on_time, w.tasks_on_time),
    tasks_with_due  = greatest(excluded.tasks_with_due, w.tasks_with_due),
    habits_rate     = excluded.habits_rate,
    updated_at      = now()
  where (w.study_sessions, w.study_minutes, w.tasks_completed, w.songs_added, w.active_days,
         w.focus_avg, w.tasks_high, w.tasks_on_time, w.tasks_with_due, w.habits_rate)
        is distinct from
        (excluded.study_sessions, excluded.study_minutes, greatest(excluded.tasks_completed, w.tasks_completed),
         greatest(excluded.songs_added, w.songs_added), excluded.active_days, excluded.focus_avg,
         greatest(excluded.tasks_high, w.tasks_high), greatest(excluded.tasks_on_time, w.tasks_on_time),
         greatest(excluded.tasks_with_due, w.tasks_with_due), excluded.habits_rate);

  insert into public.telemetry_daily as d (
    user_id, day, minutes, sessions, focus_avg, tasks, tasks_high, tasks_on_time, tasks_with_due,
    habits_done, habits_possible, updated_at)
  select
    uid, (x ->> 'd')::date,
    private.tint(x, 'm', 1440), private.tint(x, 's', 200),
    case when (x ->> 'f') ~ '^\d{1,2}(\.\d+)?$' then least((x ->> 'f')::numeric, 20) else null end,
    private.tint(x, 't', 500), private.tint(x, 'th', 500), private.tint(x, 'to', 500), private.tint(x, 'td', 500),
    private.tint(x, 'hd', 200), private.tint(x, 'hp', 200), now()
  from (select x from jsonb_array_elements(coalesce(p -> 'days', '[]'::jsonb)) x limit 200) days
  where (x ->> 'd') ~ '^\d{4}-\d{2}-\d{2}$'
    and (x ->> 'd')::date between date '2024-01-01' and (now() + interval '1 day')::date
  on conflict (user_id, day) do update set
    minutes         = excluded.minutes,
    sessions        = excluded.sessions,
    focus_avg       = excluded.focus_avg,
    tasks           = greatest(excluded.tasks, d.tasks),
    tasks_high      = greatest(excluded.tasks_high, d.tasks_high),
    tasks_on_time   = greatest(excluded.tasks_on_time, d.tasks_on_time),
    tasks_with_due  = greatest(excluded.tasks_with_due, d.tasks_with_due),
    habits_done     = excluded.habits_done,
    habits_possible = excluded.habits_possible,
    updated_at      = now()
  where (d.minutes, d.sessions, d.focus_avg, d.tasks, d.tasks_high, d.tasks_on_time, d.tasks_with_due,
         d.habits_done, d.habits_possible)
        is distinct from
        (excluded.minutes, excluded.sessions, excluded.focus_avg, greatest(excluded.tasks, d.tasks),
         greatest(excluded.tasks_high, d.tasks_high), greatest(excluded.tasks_on_time, d.tasks_on_time),
         greatest(excluded.tasks_with_due, d.tasks_with_due), excluded.habits_done, excluded.habits_possible);
end;
$_$;

CREATE FUNCTION public.usage_snapshot(max_age_hours integer DEFAULT 6, force boolean DEFAULT false, known timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  me    text := coalesce(auth.uid()::text, '');
  hours integer := least(greatest(coalesce(max_age_hours, 6), 1), 168);
  snap  public.usage_snapshots%rowtype;
  fresh jsonb;
begin
  if not public.is_frame_owner() then
    raise exception 'Solo el responsable de Frame puede consultar el panel de uso' using errcode = '42501';
  end if;
  select * into snap from public.usage_snapshots where id = 1;
  if found and not coalesce(force, false) and snap.generated_at > now() - make_interval(hours => hours) then
    if snap.owner_id is distinct from me then
      update public.usage_snapshots set owner_id = me where id = 1;
    end if;
    if known is not null and known >= snap.generated_at then
      return jsonb_build_object('v', 1, 'same', true);
    end if;
    return snap.data;
  end if;
  fresh := private.build_usage_snapshot(me);
  insert into public.usage_snapshots (id, generated_at, data, owner_id) values (1, now(), fresh, me)
    on conflict (id) do update set generated_at = excluded.generated_at, data = excluded.data, owner_id = excluded.owner_id;
  return fresh;
end;
$$;

CREATE FUNCTION public.usage_user_detail(targets text[]) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  me text := coalesce(auth.uid()::text, '');
  tz constant text := 'America/Lima';
begin
  if not public.is_frame_owner() then
    raise exception 'Solo el responsable de Frame puede consultar el panel de uso' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_object_agg(u.user_id, jsonb_build_object(
      'mx', u.study_matrix,
      'weeks', (select coalesce(jsonb_agg(jsonb_build_array(w.week_start, w.study_minutes, w.study_sessions, w.active_days,
                                                            w.tasks_completed, w.tasks_on_time, w.tasks_with_due, w.focus_avg,
                                                            w.habits_rate) order by w.week_start), '[]'::jsonb)
                  from public.telemetry_weekly w where w.user_id = u.user_id),
      'opens', (select coalesce(jsonb_agg(coalesce(o.n, 0) order by g.slot), '[]'::jsonb)
                  from generate_series(0, 167) g(slot)
                  left join (select s.slot, count(*) as n
                               from (select ((extract(isodow from e.created_at at time zone coalesce(u.timezone, tz))::int - 1) * 24
                                             + extract(hour from e.created_at at time zone coalesce(u.timezone, tz))::int) as slot
                                       from public.telemetry_events e
                                      where e.user_id = u.user_id and e.event = 'app_open'
                                     union all
                                     select unnest(c.opens)::int from private.telemetry_event_days c
                                      where c.user_id = u.user_id) s
                              group by s.slot) o on o.slot = g.slot),
      'recent', (select coalesce(jsonb_agg(jsonb_build_object(
                    'at', e.created_at, 'e', e.event, 'v', e.app_version,
                    's', e.props ->> 'screen', 'f', e.props ->> 'format', 'p', e.props ->> 'priority',
                    'm', e.props ->> 'minutes') order by e.created_at desc), '[]'::jsonb)
                   from (select * from public.telemetry_events
                          where user_id = u.user_id and event <> 'error'
                          order by created_at desc limit 60) e)
    )), '{}'::jsonb)
      from public.telemetry_users u
     where u.user_id = any (targets[1:200]) and u.user_id <> me
  );
end;
$$;

CREATE TABLE private.frame_owner (
    only_row boolean DEFAULT true NOT NULL,
    email text NOT NULL,
    CONSTRAINT frame_owner_email_check CHECK (((email = lower(email)) AND (POSITION(('@'::text) IN (email)) > 1))),
    CONSTRAINT frame_owner_only_row_check CHECK (only_row)
);

CREATE TABLE private.metrics_totp (
    user_id uuid NOT NULL,
    secret text NOT NULL,
    confirmed boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    session_id uuid,
    CONSTRAINT metrics_totp_secret_check CHECK ((length(secret) >= 16))
);

CREATE TABLE private.metrics_unlock_state (
    user_id uuid NOT NULL,
    failures integer DEFAULT 0 NOT NULL,
    window_start timestamp with time zone DEFAULT now() NOT NULL,
    locked_until timestamp with time zone,
    last_step bigint DEFAULT 0 NOT NULL
);

CREATE TABLE private.metrics_unlocks (
    session_id uuid NOT NULL,
    user_id uuid NOT NULL,
    unlocked_at timestamp with time zone DEFAULT now() NOT NULL,
    until timestamp with time zone NOT NULL
);

CREATE TABLE private.telemetry_event_days (
    user_id text NOT NULL,
    day date NOT NULL,
    ev jsonb DEFAULT '{}'::jsonb NOT NULL,
    sc jsonb DEFAULT '{}'::jsonb NOT NULL,
    rep jsonb DEFAULT '{}'::jsonb NOT NULL,
    opens smallint[] DEFAULT '{}'::smallint[] NOT NULL
);

CREATE TABLE public.backups (
    user_id uuid NOT NULL,
    data jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.devices (
    user_id uuid NOT NULL,
    device_id text NOT NULL,
    kind text NOT NULL,
    platform text NOT NULL,
    app_version text NOT NULL,
    linked boolean DEFAULT true NOT NULL,
    first_seen timestamp with time zone DEFAULT now() NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL,
    unlinked_at timestamp with time zone,
    sync jsonb DEFAULT '{}'::jsonb NOT NULL,
    resync_at timestamp with time zone,
    session_id uuid,
    CONSTRAINT devices_app_version_check CHECK ((char_length(app_version) <= 20)),
    CONSTRAINT devices_device_id_check CHECK ((device_id ~ '^[A-Za-z0-9_-]{8,64}$'::text)),
    CONSTRAINT devices_kind_check CHECK ((kind = ANY (ARRAY['laptop'::text, 'phone'::text, 'tablet'::text]))),
    CONSTRAINT devices_platform_check CHECK ((platform = ANY (ARRAY['windows'::text, 'android'::text, 'ios'::text, 'macos'::text, 'linux'::text, 'web'::text]))),
    CONSTRAINT devices_sync_check CHECK ((pg_column_size(sync) <= 2048))
);

COMMENT ON TABLE public.devices IS 'Equipos (laptop, celular, tablet) con los que cada cuenta abre Frame. Solo se lee y escribe con las funciones device_*.';

COMMENT ON COLUMN public.devices.unlinked_at IS 'Cuándo cerró sesión el equipo. Nulo con linked = false: la sesión se cerró sin que el equipo avisara.';

COMMENT ON COLUMN public.devices.session_id IS 'Sesión de Supabase Auth del último latido. Nunca sale de la base: sirve para saber si el equipo sigue vinculado.';

CREATE TABLE public.error_log (
    fingerprint text NOT NULL,
    scope text,
    name text,
    message text DEFAULT ''::text NOT NULL,
    route text,
    stack text,
    first_seen timestamp with time zone DEFAULT now() NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL,
    occurrences integer DEFAULT 1 NOT NULL,
    user_ids text[] DEFAULT '{}'::text[] NOT NULL,
    versions text[] DEFAULT '{}'::text[] NOT NULL,
    platforms text[] DEFAULT '{}'::text[] NOT NULL,
    status text DEFAULT 'abierto'::text NOT NULL,
    fixed_in jsonb DEFAULT '{}'::jsonb NOT NULL,
    resolution text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT error_log_status_check CHECK ((status = ANY (ARRAY['abierto'::text, 'corregido'::text, 'ignorado'::text])))
);

CREATE TABLE public.extension_catalog (
    id text NOT NULL,
    manifest jsonb NOT NULL,
    preview_url text,
    active boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT extension_catalog_id_check CHECK ((id ~ '^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*){1,4}$'::text)),
    CONSTRAINT extension_catalog_preview_url_check CHECK (((preview_url IS NULL) OR (preview_url ~ '^https://'::text)))
);

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    username text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.telemetry_daily (
    user_id text NOT NULL,
    day date NOT NULL,
    minutes integer DEFAULT 0 NOT NULL,
    sessions integer DEFAULT 0 NOT NULL,
    focus_avg numeric(4,1),
    tasks integer DEFAULT 0 NOT NULL,
    tasks_high integer DEFAULT 0 NOT NULL,
    tasks_on_time integer DEFAULT 0 NOT NULL,
    tasks_with_due integer DEFAULT 0 NOT NULL,
    habits_done integer DEFAULT 0 NOT NULL,
    habits_possible integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.telemetry_events (
    id bigint NOT NULL,
    user_id text NOT NULL,
    event text NOT NULL,
    props jsonb DEFAULT '{}'::jsonb NOT NULL,
    app_version text,
    platform text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.telemetry_events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.telemetry_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.telemetry_users (
    user_id text NOT NULL,
    country text,
    app_version text,
    platform text,
    first_seen timestamp with time zone DEFAULT now() NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL,
    total_study_minutes integer DEFAULT 0 NOT NULL,
    total_study_sessions integer DEFAULT 0 NOT NULL,
    total_tasks_completed integer DEFAULT 0 NOT NULL,
    total_songs integer DEFAULT 0 NOT NULL,
    total_courses integer DEFAULT 0 NOT NULL,
    total_playlists integer DEFAULT 0 NOT NULL,
    total_habits integer DEFAULT 0 NOT NULL,
    classroom text,
    is_guest boolean,
    city text,
    region text,
    country_code text,
    timezone text,
    lang text,
    locale text,
    device text,
    study_matrix integer[],
    session_lengths integer[],
    focus_counts integer[],
    features jsonb,
    streak integer,
    best_streak integer,
    profile_at timestamp with time zone,
    CONSTRAINT telemetry_users_classroom_check CHECK (((classroom IS NULL) OR (classroom ~ '^[345][ABCD]$'::text)))
);

CREATE TABLE public.telemetry_weekly (
    user_id text NOT NULL,
    week_start date NOT NULL,
    study_sessions integer DEFAULT 0 NOT NULL,
    study_minutes integer DEFAULT 0 NOT NULL,
    tasks_completed integer DEFAULT 0 NOT NULL,
    songs_added integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    active_days integer DEFAULT 0 NOT NULL,
    focus_avg numeric(4,1),
    tasks_high integer DEFAULT 0 NOT NULL,
    tasks_on_time integer DEFAULT 0 NOT NULL,
    tasks_with_due integer DEFAULT 0 NOT NULL,
    habits_rate integer
);

CREATE TABLE public.usage_snapshots (
    id smallint DEFAULT 1 NOT NULL,
    generated_at timestamp with time zone DEFAULT now() NOT NULL,
    data jsonb NOT NULL,
    owner_id text,
    CONSTRAINT usage_snapshots_id_check CHECK ((id = 1))
);

ALTER TABLE ONLY private.frame_owner
    ADD CONSTRAINT frame_owner_pkey PRIMARY KEY (only_row);

ALTER TABLE ONLY private.metrics_totp
    ADD CONSTRAINT metrics_totp_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY private.metrics_unlock_state
    ADD CONSTRAINT metrics_unlock_state_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY private.metrics_unlocks
    ADD CONSTRAINT metrics_unlocks_pkey PRIMARY KEY (session_id);

ALTER TABLE ONLY private.telemetry_event_days
    ADD CONSTRAINT telemetry_event_days_pkey PRIMARY KEY (user_id, day);

ALTER TABLE ONLY public.backups
    ADD CONSTRAINT backups_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.devices
    ADD CONSTRAINT devices_pkey PRIMARY KEY (user_id, device_id);

ALTER TABLE ONLY public.error_log
    ADD CONSTRAINT error_log_pkey PRIMARY KEY (fingerprint);

ALTER TABLE ONLY public.extension_catalog
    ADD CONSTRAINT extension_catalog_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.telemetry_daily
    ADD CONSTRAINT telemetry_daily_pkey PRIMARY KEY (user_id, day);

ALTER TABLE ONLY public.telemetry_events
    ADD CONSTRAINT telemetry_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.telemetry_users
    ADD CONSTRAINT telemetry_users_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.telemetry_weekly
    ADD CONSTRAINT telemetry_weekly_pkey PRIMARY KEY (user_id, week_start);

ALTER TABLE ONLY public.usage_snapshots
    ADD CONSTRAINT usage_snapshots_pkey PRIMARY KEY (id);

CREATE INDEX error_log_status_seen_idx ON public.error_log USING btree (status, last_seen DESC);

CREATE INDEX telemetry_daily_day_idx ON public.telemetry_daily USING btree (day);

CREATE INDEX telemetry_events_created_idx ON public.telemetry_events USING btree (created_at DESC);

CREATE INDEX telemetry_events_event_idx ON public.telemetry_events USING btree (event, created_at DESC);

CREATE INDEX telemetry_events_user_created_idx ON public.telemetry_events USING btree (user_id, created_at DESC);

CREATE TRIGGER telemetry_events_error_log AFTER INSERT ON public.telemetry_events FOR EACH ROW WHEN ((new.event = 'error'::text)) EXECUTE FUNCTION private.on_error_event();

CREATE TRIGGER telemetry_events_guard BEFORE INSERT ON public.telemetry_events FOR EACH ROW EXECUTE FUNCTION private.telemetry_event_guard();

ALTER TABLE ONLY private.metrics_totp
    ADD CONSTRAINT metrics_totp_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY private.metrics_unlock_state
    ADD CONSTRAINT metrics_unlock_state_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY private.metrics_unlocks
    ADD CONSTRAINT metrics_unlocks_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.backups
    ADD CONSTRAINT backups_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.devices
    ADD CONSTRAINT devices_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE private.frame_owner ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.metrics_totp ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.metrics_unlock_state ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.metrics_unlocks ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.telemetry_event_days ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.backups ENABLE ROW LEVEL SECURITY;

CREATE POLICY backups_delete_own ON public.backups FOR DELETE USING ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY backups_insert_own ON public.backups FOR INSERT WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY backups_select_own ON public.backups FOR SELECT USING ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY backups_update_own ON public.backups FOR UPDATE USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.error_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY error_log_owner_read ON public.error_log FOR SELECT TO authenticated USING (public.is_frame_owner());

CREATE POLICY error_log_owner_update ON public.error_log FOR UPDATE TO authenticated USING (public.is_frame_owner()) WITH CHECK (public.is_frame_owner());

ALTER TABLE public.extension_catalog ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY profiles_insert_own ON public.profiles FOR INSERT WITH CHECK ((( SELECT auth.uid() AS uid) = id));

CREATE POLICY profiles_select_own ON public.profiles FOR SELECT USING ((( SELECT auth.uid() AS uid) = id));

CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE USING ((( SELECT auth.uid() AS uid) = id)) WITH CHECK ((( SELECT auth.uid() AS uid) = id));

ALTER TABLE public.telemetry_daily ENABLE ROW LEVEL SECURITY;

CREATE POLICY telemetry_daily_owner_read ON public.telemetry_daily FOR SELECT TO authenticated USING (( SELECT public.is_frame_owner() AS is_frame_owner));

ALTER TABLE public.telemetry_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY telemetry_events_insert ON public.telemetry_events FOR INSERT TO authenticated, anon WITH CHECK ((((char_length(user_id) >= 1) AND (char_length(user_id) <= 64)) AND ((char_length(event) >= 1) AND (char_length(event) <= 64)) AND (pg_column_size(props) < 4096)));

CREATE POLICY telemetry_events_owner_read ON public.telemetry_events FOR SELECT TO authenticated USING (public.is_frame_owner());

ALTER TABLE public.telemetry_users ENABLE ROW LEVEL SECURITY;

CREATE POLICY telemetry_users_owner_read ON public.telemetry_users FOR SELECT TO authenticated USING (public.is_frame_owner());

ALTER TABLE public.telemetry_weekly ENABLE ROW LEVEL SECURITY;

CREATE POLICY telemetry_weekly_owner_read ON public.telemetry_weekly FOR SELECT TO authenticated USING (public.is_frame_owner());

ALTER TABLE public.usage_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION private.base32_decode(p text) FROM PUBLIC;

REVOKE ALL ON FUNCTION private.base32_encode(p bytea) FROM PUBLIC;

REVOKE ALL ON FUNCTION private.build_usage_snapshot(me text) FROM PUBLIC;

REVOKE ALL ON FUNCTION private.compact_telemetry(keep_days integer) FROM PUBLIC;

REVOKE ALL ON FUNCTION private.jwt_session_id() FROM PUBLIC;

REVOKE ALL ON FUNCTION private.prune_diagnostics() FROM PUBLIC;

REVOKE ALL ON FUNCTION private.refresh_usage_snapshot() FROM PUBLIC;

REVOKE ALL ON FUNCTION private.telemetry_event_guard() FROM PUBLIC;

REVOKE ALL ON FUNCTION private.totp_code(p_key bytea, p_step bigint) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.delete_current_user() FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_current_user() TO authenticated;
GRANT ALL ON FUNCTION public.delete_current_user() TO service_role;

REVOKE ALL ON FUNCTION public.device_forget(p_device_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.device_forget(p_device_id text) TO authenticated;
GRANT ALL ON FUNCTION public.device_forget(p_device_id text) TO service_role;

REVOKE ALL ON FUNCTION public.device_heartbeat(p_device_id text, p_kind text, p_platform text, p_app_version text, p_sync jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.device_heartbeat(p_device_id text, p_kind text, p_platform text, p_app_version text, p_sync jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.device_heartbeat(p_device_id text, p_kind text, p_platform text, p_app_version text, p_sync jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.device_request_resync(p_from text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.device_request_resync(p_from text) TO authenticated;
GRANT ALL ON FUNCTION public.device_request_resync(p_from text) TO service_role;

REVOKE ALL ON FUNCTION public.device_unlink(p_device_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.device_unlink(p_device_id text) TO authenticated;
GRANT ALL ON FUNCTION public.device_unlink(p_device_id text) TO service_role;

REVOKE ALL ON FUNCTION public.extension_catalog_list() FROM PUBLIC;
GRANT ALL ON FUNCTION public.extension_catalog_list() TO authenticated;
GRANT ALL ON FUNCTION public.extension_catalog_list() TO service_role;

REVOKE ALL ON FUNCTION public.impact_overview() FROM PUBLIC;
GRANT ALL ON FUNCTION public.impact_overview() TO authenticated;
GRANT ALL ON FUNCTION public.impact_overview() TO service_role;

GRANT ALL ON FUNCTION public.is_frame_owner() TO anon;
GRANT ALL ON FUNCTION public.is_frame_owner() TO authenticated;
GRANT ALL ON FUNCTION public.is_frame_owner() TO service_role;

REVOKE ALL ON FUNCTION public.metrics_owner_account() FROM PUBLIC;
GRANT ALL ON FUNCTION public.metrics_owner_account() TO anon;
GRANT ALL ON FUNCTION public.metrics_owner_account() TO authenticated;
GRANT ALL ON FUNCTION public.metrics_owner_account() TO service_role;

REVOKE ALL ON FUNCTION public.metrics_totp_begin() FROM PUBLIC;
GRANT ALL ON FUNCTION public.metrics_totp_begin() TO authenticated;
GRANT ALL ON FUNCTION public.metrics_totp_begin() TO service_role;

REVOKE ALL ON FUNCTION public.metrics_totp_state() FROM PUBLIC;
GRANT ALL ON FUNCTION public.metrics_totp_state() TO authenticated;
GRANT ALL ON FUNCTION public.metrics_totp_state() TO service_role;

REVOKE ALL ON FUNCTION public.metrics_unlock(p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.metrics_unlock(p_code text) TO authenticated;
GRANT ALL ON FUNCTION public.metrics_unlock(p_code text) TO service_role;

REVOKE ALL ON FUNCTION public.metrics_unlocked() FROM PUBLIC;
GRANT ALL ON FUNCTION public.metrics_unlocked() TO anon;
GRANT ALL ON FUNCTION public.metrics_unlocked() TO authenticated;
GRANT ALL ON FUNCTION public.metrics_unlocked() TO service_role;

REVOKE ALL ON FUNCTION public.telemetry_report(p jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.telemetry_report(p jsonb) TO anon;
GRANT ALL ON FUNCTION public.telemetry_report(p jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.telemetry_report(p jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.usage_snapshot(max_age_hours integer, force boolean, known timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.usage_snapshot(max_age_hours integer, force boolean, known timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.usage_snapshot(max_age_hours integer, force boolean, known timestamp with time zone) TO service_role;

REVOKE ALL ON FUNCTION public.usage_user_detail(targets text[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.usage_user_detail(targets text[]) TO authenticated;
GRANT ALL ON FUNCTION public.usage_user_detail(targets text[]) TO service_role;

GRANT ALL ON TABLE public.backups TO anon;
GRANT ALL ON TABLE public.backups TO authenticated;
GRANT ALL ON TABLE public.backups TO service_role;

GRANT ALL ON TABLE public.devices TO service_role;

GRANT ALL ON TABLE public.error_log TO anon;
GRANT ALL ON TABLE public.error_log TO authenticated;
GRANT ALL ON TABLE public.error_log TO service_role;

GRANT ALL ON TABLE public.extension_catalog TO anon;
GRANT ALL ON TABLE public.extension_catalog TO authenticated;
GRANT ALL ON TABLE public.extension_catalog TO service_role;

GRANT ALL ON TABLE public.profiles TO anon;
GRANT ALL ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;

GRANT ALL ON TABLE public.telemetry_daily TO anon;
GRANT ALL ON TABLE public.telemetry_daily TO authenticated;
GRANT ALL ON TABLE public.telemetry_daily TO service_role;

GRANT ALL ON TABLE public.telemetry_events TO anon;
GRANT ALL ON TABLE public.telemetry_events TO authenticated;
GRANT ALL ON TABLE public.telemetry_events TO service_role;

GRANT ALL ON SEQUENCE public.telemetry_events_id_seq TO anon;
GRANT ALL ON SEQUENCE public.telemetry_events_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.telemetry_events_id_seq TO service_role;

GRANT ALL ON TABLE public.telemetry_users TO anon;
GRANT ALL ON TABLE public.telemetry_users TO authenticated;
GRANT ALL ON TABLE public.telemetry_users TO service_role;

GRANT ALL ON TABLE public.telemetry_weekly TO anon;
GRANT ALL ON TABLE public.telemetry_weekly TO authenticated;
GRANT ALL ON TABLE public.telemetry_weekly TO service_role;

GRANT ALL ON TABLE public.usage_snapshots TO anon;
GRANT ALL ON TABLE public.usage_snapshots TO authenticated;
GRANT ALL ON TABLE public.usage_snapshots TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;

-- Fotos de perfil y de horario: cada quien, su carpeta.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('user-images', 'user-images', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do nothing;
create policy user_images_read   on storage.objects for select to authenticated using (bucket_id = 'user-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy user_images_insert on storage.objects for insert to authenticated with check (bucket_id = 'user-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy user_images_update on storage.objects for update to authenticated using (bucket_id = 'user-images' and (storage.foldername(name))[1] = (select auth.uid())::text) with check (bucket_id = 'user-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy user_images_delete on storage.objects for delete to authenticated using (bucket_id = 'user-images' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Cada día se compacta el diagnóstico y se borra el de más de 12 meses; cada 6 horas se rehace la foto del panel. Hora UTC.
create extension if not exists pg_cron;
select cron.schedule('frame-telemetria-diaria', '10 9 * * *', 'select private.compact_telemetry(14); select private.prune_diagnostics();');
select cron.schedule('frame-foto-de-uso', '25 */6 * * *', 'select private.refresh_usage_snapshot();');
