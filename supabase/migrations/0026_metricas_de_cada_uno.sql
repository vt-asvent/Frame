-- Nadie anota métricas a nombre de una cuenta que no es la suya. Lo que llega con un identificador que no es de una cuenta
-- (un invitado, un fallo del acceso) sigue entrando con los topes de siempre.
create or replace function private.not_theirs(p text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select case when auth.role() in ('anon', 'authenticated') and p ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    then p is distinct from auth.uid()::text and exists (select 1 from auth.users u where u.id = p::uuid)
    else false end
$$;

create or replace function private.telemetry_event_guard()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.created_at is null or new.created_at > now() then
    new.created_at := now();
  end if;
  if new.created_at < now() - interval '30 days' then
    return null;
  end if;
  -- Otro equipo que sigue abierto no revive a quien eliminó su cuenta.
  if private.gone(new.user_id) or private.not_theirs(new.user_id) then
    return null;
  end if;
  if pg_total_relation_size('public.telemetry_events') > 60 * 1024 * 1024 then
    return null;
  end if;
  if (select count(*) from public.telemetry_events e
       where e.user_id = new.user_id and e.created_at > now() - interval '1 day') >= 500 then
    return null;
  end if;
  return new;
end;
$$;

create or replace function private.telemetry_row_guard()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if private.gone(new.user_id) or private.not_theirs(new.user_id) or pg_total_relation_size(tg_relid) > 40 * 1024 * 1024 then
    return null;
  end if;
  return new;
end;
$$;

revoke all on function private.not_theirs(text), private.telemetry_event_guard(), private.telemetry_row_guard() from public, anon, authenticated;
