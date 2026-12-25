-- 0024 · Topes que no puede esquivar quien inserta, y nada vuelve a entrar de una cuenta que se fue.
--
-- La llave pública va dentro del instalador. El freno de 500 al día es por `user_id`, y ese lo inventa quien inserta;
-- `app_version` y `platform` no tenían límite: una sola petición guardaba 1 MB. Aquí el tope es de la tabla entera:
-- durante un abuso se pierde diagnóstico, nunca el trabajo de nadie.

create table if not exists private.forgotten (
  person  text primary key,
  at      timestamptz not null default now(),
  pending boolean not null default false
);
alter table private.forgotten enable row level security;
comment on table private.forgotten is 'Cuentas que se fueron en los últimos 60 días: nada suyo puede volver a entrar, y lo que quedara a medias se termina (0025).';

create or replace function private.gone(p_person text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$ select exists (select 1 from private.forgotten f where f.person = p_person) $$;

-- De las que pregunta la nube de servicios, cuáles se fueron. No dice si una cuenta existe.
create or replace function public.accounts_gone(p_ids uuid[])
returns uuid[]
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(array_agg(f.person::uuid), '{}')
    from private.forgotten f
   where f.person = any (select x::text from unnest(p_ids[1:500]) as x)
$$;
revoke all on function public.accounts_gone(uuid[]) from public;
grant execute on function public.accounts_gone(uuid[]) to anon, authenticated;

alter policy telemetry_events_insert on public.telemetry_events with check (
  char_length(user_id) between 1 and 64 and char_length(event) between 1 and 64 and pg_column_size(props) < 4096
  and char_length(coalesce(app_version, '')) <= 20 and char_length(coalesce(platform, '')) <= 20);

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
  if private.gone(new.user_id) then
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

-- `telemetry_report` crea hasta 231 filas por llamada con cualquier identificador. Mismo principio, en sus tablas.
create or replace function private.telemetry_row_guard()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if private.gone(new.user_id) or pg_total_relation_size(tg_relid) > 40 * 1024 * 1024 then
    return null;
  end if;
  return new;
end;
$$;
create or replace trigger telemetry_users_guard  before insert on public.telemetry_users  for each row execute function private.telemetry_row_guard();
create or replace trigger telemetry_weekly_guard before insert on public.telemetry_weekly for each row execute function private.telemetry_row_guard();
create or replace trigger telemetry_daily_guard  before insert on public.telemetry_daily  for each row execute function private.telemetry_row_guard();

-- Las mismas ocho lenguas que tiene la app (solo aceptaba dos).
create or replace function private.tlang(p text)
returns text
language sql
immutable
set search_path to ''
as $$ select case when p in ('es', 'en', 'pt', 'fr', 'it', 'de', 'ru', 'ja') then p end $$;

do $migration$
declare
  def text := pg_get_functiondef('public.telemetry_report(jsonb)'::regprocedure);
  was constant text := 'case when pro ->> ''lang'' in (''es'', ''en'') then pro ->> ''lang'' else null end';
begin
  if position(was in def) > 0 then
    execute replace(def, was, 'private.tlang(pro ->> ''lang'')');
  elsif position('private.tlang' in def) = 0 then
    raise exception 'telemetry_report no es la esperada: revisa el idioma a mano';
  end if;
end;
$migration$;

-- Lo interno no se llama desde fuera. (La API solo enseña `public`; esto es la segunda puerta.)
revoke all on function private.gone(text), private.telemetry_event_guard(), private.telemetry_row_guard(),
  private.record_error(text, text, text, jsonb, timestamptz), private.on_error_event()
  from public, anon, authenticated;
