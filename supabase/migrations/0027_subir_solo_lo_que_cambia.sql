-- Subir solo lo que cambia: la fila de la cuenta se arregla aquí con lo que mandó la app (src/lib/sync-patch.ts), en vez de
-- volver a mandarla entera por cada cambio. La fila queda con la forma de siempre: cualquier versión la lee y la escribe.
--
-- `null`: la fila ya no es la que ese equipo vio. Si no se deja arreglar, falla, y la app la sube entera como antes.
create or replace function public.backup_patch(p_was timestamptz, p_now timestamptz, p jsonb)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  st    jsonb;
  k     text;
  c     jsonb;
  list  jsonb;
  marks jsonb;
  many  jsonb;
begin
  select b.data into st from public.backups b where b.user_id = auth.uid() and b.updated_at = p_was for update;
  if not found then
    return null;
  end if;
  if (st ->> 'v') is distinct from '2' or jsonb_typeof(st -> 'data') is distinct from 'object'
     or jsonb_typeof(st #> '{meta,collections}') is distinct from 'object' or jsonb_typeof(st #> '{meta,scalars}') is distinct from 'object' then
    raise exception 'la fila no tiene la forma esperada';
  end if;

  for k, c in select e.key, e.value from jsonb_each(coalesce(p -> 'c', '{}'::jsonb)) e loop
    if st -> 'data' ? k or p -> 'n' ? k then
      list := coalesce(st -> 'data' -> k, '[]'::jsonb);
      if jsonb_typeof(list) is distinct from 'array' then
        raise exception 'la lista % no es una lista', k;
      end if;
      select coalesce(jsonb_agg(x.r order by x.place, x.n), '[]'::jsonb) into list
        from (select f.r, 0 as place, f.n from jsonb_array_elements(coalesce(c -> 'f', '[]'::jsonb)) with ordinality as f (r, n)
              union all
              select coalesce(c -> 'u' -> o.id, o.r), 1, o.n
                from (select e.r, e.n, coalesce(e.r ->> 'id', e.r ->> 'month') as id from jsonb_array_elements(list) with ordinality as e (r, n)) o
               where not coalesce(c -> 'g' ? o.id, false)
              union all
              select l.r, 2, l.n from jsonb_array_elements(coalesce(c -> 'l', '[]'::jsonb)) with ordinality as l (r, n)) x;
      st := jsonb_set(st, array['data', k], list);
    end if;
    marks := coalesce(st #> array['meta', 'collections', k], '{}'::jsonb);
    marks := (marks - coalesce((select array_agg(x.id) from jsonb_array_elements_text(c -> 'x') as x (id)), '{}'::text[])) || coalesce(c -> 'm', '{}'::jsonb);
    st := jsonb_set(st, array['meta', 'collections', k], marks);
  end loop;

  st := jsonb_set(st, '{data}', ((st -> 'data') - coalesce((select array_agg(x.k) from jsonb_array_elements_text(p -> 'r') as x (k)), '{}'::text[])) || coalesce(p -> 'd', '{}'::jsonb));
  st := jsonb_set(st, '{meta,scalars}', (st #> '{meta,scalars}') || coalesce(p -> 's', '{}'::jsonb));

  select coalesce(jsonb_object_agg(e.key, jsonb_array_length(st -> 'data' -> e.key)), '{}'::jsonb) into many from jsonb_each(coalesce(p -> 'n', '{}'::jsonb)) e;
  if many is distinct from coalesce(p -> 'n', '{}'::jsonb) then
    raise exception 'no cuadra';
  end if;
  update public.backups set data = st, updated_at = p_now where user_id = auth.uid();
  return many;
end;
$$;
revoke all on function public.backup_patch(timestamptz, timestamptz, jsonb) from public, anon;
grant execute on function public.backup_patch(timestamptz, timestamptz, jsonb) to authenticated;
