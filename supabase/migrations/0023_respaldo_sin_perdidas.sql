-- 0023 · La nube no acepta que una subida pierda el trabajo de nadie.
--
-- Vale para cualquier versión instalada, también la 1.7.2: la protección está en la base, no en la app.
--  1. Una subida que no trae una colección que ya estaba (una app que no la conoce, una lista que no se pudo leer) la
--     conserva, con sus marcas. Vaciarla a propósito sí se respeta: entonces viene, vacía.
--  2. Una subida que encoge mucho una colección se acepta, pero antes se guarda la versión anterior: las cinco últimas
--     de cada persona, 30 días. Es la red para un fallo que hoy no conocemos.
-- Formato: {v: 2, data: {colección: …}, meta: {collections, scalars}}. Cualquier otro pasa sin tocar.

-- Cinco huecos por persona que se van pisando. Lo de una cuenta que se va lo quita `private.forget` (0025).
create table if not exists private.backup_rescue (
  user_id  uuid not null,
  slot     smallint not null check (slot between 0 and 4),
  saved_at timestamptz not null default now(),
  why      text not null,
  data     jsonb not null,
  primary key (user_id, slot)
);
alter table private.backup_rescue enable row level security;
comment on table private.backup_rescue is 'Versión anterior de un respaldo cuando una subida lo encogió mucho. 5 por persona, 30 días.';

create or replace function private.keep_lost_keys()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  -- Las seis que la app retiró a propósito en la 1.6.8 (RETIRED_KEYS, sync-merge.ts): eran la mitad del respaldo.
  retired constant text[] := array['classSessions', 'schedules', 'playHistory', 'headerQuote', 'school', 'competencyCourseIds'];
  o       jsonb := old.data;
  n       jsonb := new.data;
  had     jsonb := o -> 'data';
  has_now jsonb := n -> 'data';
  lost    text[];
  shrunk  text;
begin
  if (o ->> 'v') is distinct from '2' or (n ->> 'v') is distinct from '2'
     or jsonb_typeof(had) is distinct from 'object' or jsonb_typeof(has_now) is distinct from 'object' then
    return new;
  end if;

  begin
    select string_agg(k || ' ' || a || '→' || b, ', ') into shrunk
      from (select e.key as k, jsonb_array_length(e.value) as a, jsonb_array_length(has_now -> e.key) as b
              from jsonb_each(had) e
             where jsonb_typeof(e.value) = 'array' and jsonb_typeof(has_now -> e.key) = 'array') x
     where a - b >= 10 and b < a * 0.6;
    if shrunk is not null then
      insert into private.backup_rescue as r (user_id, slot, why, data)
      select old.user_id, s, left(shrunk, 200), old.data
        from generate_series(0, 4) as s
        left join private.backup_rescue x on x.user_id = old.user_id and x.slot = s
       order by x.saved_at nulls first, s
       limit 1
      on conflict (user_id, slot) do update set saved_at = clock_timestamp(), why = excluded.why, data = excluded.data;
    end if;
  exception when others then
    null; -- guardar la red nunca impide guardar el trabajo
  end;

  select array_agg(k) into lost
    from jsonb_object_keys(had) as k
   where not (has_now ? k)
     and k <> all (retired)
     and (had -> k) not in ('null'::jsonb, '[]'::jsonb, '{}'::jsonb);
  if lost is null then
    return new;
  end if;

  new.data := n || jsonb_build_object(
    'data', has_now || (select jsonb_object_agg(k, had -> k) from unnest(lost) as k),
    -- Con sus marcas: las de la subida mandan; si no las trae, las de antes.
    'meta', jsonb_build_object(
      'collections', coalesce((select jsonb_object_agg(k, o #> array['meta', 'collections', k]) from unnest(lost) as k
                                where (o #> '{meta,collections}') ? k), '{}'::jsonb) || coalesce(n #> '{meta,collections}', '{}'::jsonb),
      'scalars',     coalesce((select jsonb_object_agg(k, o #> array['meta', 'scalars', k]) from unnest(lost) as k
                                where (o #> '{meta,scalars}') ? k), '{}'::jsonb)     || coalesce(n #> '{meta,scalars}', '{}'::jsonb)));
  -- Imprescindible: quien subió sin la clave ve otra versión en su siguiente sonda (≤ 60 s), baja la fila y la recupera.
  new.updated_at := new.updated_at + interval '1 millisecond';

  begin
    perform private.record_error(new.user_id::text, null, null, jsonb_build_object(
      'scope', 'nube', 'name', 'respaldo-recortado', 'message', 'Una subida no traía: ' || array_to_string(lost, ', ')), now());
  exception when others then
    null; -- anotarlo nunca impide guardar
  end;
  return new;
end;
$$;
revoke all on function private.keep_lost_keys() from public, anon, authenticated;

create or replace trigger backups_keep_lost_keys
  before update of data on public.backups
  for each row execute function private.keep_lost_keys();
