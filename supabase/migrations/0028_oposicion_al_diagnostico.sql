-- 0028 · Quien se opone al diagnóstico (Política de Privacidad, 4): lo que mande después no se guarda. Ni su cuenta ni su
-- trabajo se tocan: por eso no va en `private.forgotten`, que es la lista de las cuentas que se eliminaron.
--
-- Escribe a vt.asvent@gmail.com con el identificador que ve en Ajustes, y aquí basta:  select private.oppose('1234-5678-9012');
-- (`private.oppose` quita además lo que ya había: está en 0025.)
create table if not exists private.opposed (
  person text primary key,
  at     timestamptz not null default now()
);
alter table private.opposed enable row level security;
comment on table private.opposed is 'Quienes se opusieron al diagnóstico: de ellos no se guarda ninguna métrica.';

-- El identificador que la persona ve, a partir del de su cuenta: el mismo cálculo que src/lib/account-code.ts.
create or replace function private.account_code(p_id text)
returns text
language sql
immutable
set search_path to ''
as $$
  select case
    when p_id ~ '^\d{12}$' then p_id
    when p_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then (
      select lpad(((
          (case when h < 0 then h + 18446744073709551616 else h end) * 18446744073709551616
          + (case when l < 0 then l + 18446744073709551616 else l end)) % 1000000000000)::text, 12, '0')
        from (select ('x' || left(replace(p_id, '-', ''), 16))::bit(64)::bigint::numeric as h,
                     ('x' || right(replace(p_id, '-', ''), 16))::bit(64)::bigint::numeric as l) x)
  end
$$;

-- De quién no se guarda nada: quien eliminó su cuenta, quien se opuso, y quien escribe a nombre de otro.
create or replace function private.refused(p_person text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select private.gone(p_person) or private.not_theirs(p_person) or exists (select 1 from private.opposed o where o.person = p_person)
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
  if new.created_at < now() - interval '30 days' or private.refused(new.user_id) then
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
  if private.refused(new.user_id) or pg_total_relation_size(tg_relid) > 40 * 1024 * 1024 then
    return null;
  end if;
  return new;
end;
$$;

revoke all on function private.account_code(text), private.refused(text), private.telemetry_event_guard(), private.telemetry_row_guard()
  from public, anon, authenticated;
