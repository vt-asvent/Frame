-- 0025 · Eliminar la cuenta borra de verdad todo lo suyo, y nada más.
--
-- Qué fallaba (desde el 13-oct-2026): `delete_current_user` hacía un `update` sin `where`. La API de Supabase carga
-- `safeupdate`, que lo rechaza (21000), y la función se deshacía entera: la cuenta y su trabajo seguían ahí.
--
-- Cómo queda: la cuenta ES la fila de `auth.users`. Al borrarla cae todo: por clave foránea lo que la tiene, y por el
-- disparador lo que se guarda por texto (los invitados no tienen cuenta). El disparador recorre las tablas que llevan
-- `user_id`: una tabla nueva entra sola. Vale igual si se borra desde la app, desde el panel de Supabase o por SQL.
-- Si algo secundario falla, la cuenta se borra igual y la tarea diaria lo termina (`private.forgotten`).

create or replace function private.forget(p_person text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  t record;
begin
  for t in
    select n.nspname as s, c.relname as n
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attname = 'user_id' and not a.attisdropped
     where c.relkind in ('r', 'p') and n.nspname in ('public', 'private')
  loop
    execute format('delete from %I.%I where user_id::text = $1', t.s, t.n) using p_person;
  end loop;
  update public.error_log set user_ids = array_remove(user_ids, p_person) where p_person = any (user_ids);
end;
$$;

create or replace function private.on_account_deleted()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  failed boolean := false;
begin
  begin
    perform private.forget(old.id::text);
    -- La foto del panel la nombra: se vacía (conserva a su responsable) y se rehace sola.
    update public.usage_snapshots set generated_at = '-infinity', data = '{}'::jsonb where id = 1;
  exception when others then
    failed := true; -- nada secundario impide eliminar una cuenta
  end;
  insert into private.forgotten (person, pending) values (old.id::text, failed)
  on conflict (person) do update set at = now(), pending = excluded.pending;
  return old;
end;
$$;

create or replace trigger on_account_deleted
  after delete on auth.users
  for each row execute function private.on_account_deleted();

create or replace function public.delete_current_user()
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'No hay sesión activa';
  end if;
  delete from auth.users where id = me;
end;
$$;
revoke all on function public.delete_current_user() from public, anon;
grant execute on function public.delete_current_user() to authenticated;

-- La tarea diaria: diagnóstico de más de 12 meses, red de respaldos de más de 30 días, y lo que quedara de quien se fue.
create or replace function private.prune_diagnostics()
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  f record;
begin
  delete from public.telemetry_events      where created_at < now() - interval '12 months';
  delete from private.telemetry_event_days where day < (now() - interval '12 months')::date;
  delete from public.telemetry_daily       where day < (now() - interval '12 months')::date;
  delete from public.telemetry_weekly      where week_start < (now() - interval '12 months')::date;
  delete from public.telemetry_users       where last_seen < now() - interval '12 months';
  delete from public.error_log             where last_seen < now() - interval '12 months';
  delete from private.backup_rescue        where saved_at < now() - interval '30 days';
  for f in select person from private.forgotten loop
    perform private.forget(f.person);
    update private.forgotten set pending = false where person = f.person and pending;
  end loop;
  delete from private.forgotten where at < now() - interval '60 days' and not pending;
end;
$$;

-- Las fotos viven en Storage y solo se borran por su API. La app lo hace al eliminar la cuenta; si se corta, la limpieza
-- de cada noche (repositorio privado) quita las que ya no tienen dueño.
create or replace function private.has_account(p_id text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$ select exists (select 1 from auth.users u where u.id::text = p_id) $$;

revoke all on function private.forget(text), private.on_account_deleted(), private.prune_diagnostics(), private.has_account(text)
  from public, anon, authenticated;
grant execute on function private.has_account(text) to anon;

-- Un invitado que vincula su cuenta sigue siendo la misma persona: la app vuelve a contar lo suyo con el id de la cuenta, y
-- el panel lo veía dos veces. Al vincular (`guest_linked`, con el id del invitado) se quitan las métricas de aquel id.
create or replace function private.on_guest_linked()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  guest text := new.props ->> 'guest';
begin
  if guest ~ '^\d{12}$' and new.user_id = auth.uid()::text and exists (select 1 from public.telemetry_users u where u.user_id = guest and u.is_guest) then
    perform private.forget(guest);
  end if;
  return null;
exception when others then
  return null; -- una cifra repetida no impide nada
end;
$$;
create or replace trigger telemetry_guest_linked
  after insert on public.telemetry_events
  for each row when (new.event = 'guest_linked') execute function private.on_guest_linked();
revoke all on function private.on_guest_linked() from public, anon, authenticated;

-- Quien se opone al diagnóstico, por el identificador que ve en Ajustes (0028). Se van sus métricas; su cuenta, no.
create or replace function private.oppose(p_code text)
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  code text := regexp_replace(coalesce(p_code, ''), '\D', '', 'g');
  who  text;
begin
  select x.id into who
    from (select u.id::text as id from auth.users u union select t.user_id from public.telemetry_users t union select e.user_id from public.telemetry_events e) x
   where private.account_code(x.id) = code limit 1;
  if who is null and code ~ '^\d{12}$' then
    who := code; -- un invitado del que aún no llegó nada
  elsif who is null then
    raise exception 'No hay nadie con el identificador %', p_code;
  end if;
  insert into private.opposed (person) values (who) on conflict (person) do nothing;
  delete from public.telemetry_events where user_id = who;
  delete from private.telemetry_event_days where user_id = who;
  delete from public.telemetry_daily where user_id = who;
  delete from public.telemetry_weekly where user_id = who;
  delete from public.telemetry_users where user_id = who;
  update public.error_log set user_ids = array_remove(user_ids, who) where who = any (user_ids);
  return 'Hecho: de ' || p_code || ' ya no queda ni se guardará ninguna métrica';
end;
$$;
revoke all on function private.oppose(text) from public, anon, authenticated;

-- Permisos que Supabase da de serie y nadie usa: las reglas por fila no filtran un TRUNCATE.
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate, references, trigger on tables from anon, authenticated;
