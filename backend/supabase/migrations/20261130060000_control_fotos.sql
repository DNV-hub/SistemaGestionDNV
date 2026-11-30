-- Entrega 2: control de fotos. Motivo "Sin fotos del día" viaja en el propio reporte
-- (así funciona sin señal) y una función de lectura alimenta el panel y el correo diario.

alter table public.rdc_reportes add column if not exists sin_fotos_motivo text;

-- Una fila por frente y fecha con reporte Finalizado: qué se exigía y cuánto se subió.
-- Más una fila por cada envío de fotos sin frente (frente_id nulo).
-- SECURITY INVOKER: la RLS decide quién ve qué (el panel es para rdc.ver_todos).
create or replace function public.fotos_control(p_desde date, p_hasta date)
returns table (
  fecha date, frente_id uuid, frente_nombre text, reporte_id uuid,
  es_correccion boolean, sin_fotos_motivo text,
  req_redline boolean, req_sketch boolean, req_cierre boolean,
  n_diarias int, n_sketch int, n_redline int, n_cierre int
)
language sql stable security invoker set search_path = public as $$
  with envios as (
    select e.fecha, e.frente_id, e.categoria,
           coalesce(sum(jsonb_array_length(e.archivos)), 0)::int as n
    from rdc_fotos_envios e
    where e.fecha between p_desde and p_hasta
    group by 1, 2, 3
  ),
  rep as (
    select r.fecha, r.frente_id, f.nombre as frente_nombre, r.id as reporte_id,
           bool_or(r.es_correccion) over (partition by r.fecha, r.frente_id) as es_correccion,
           r.sin_fotos_motivo, coalesce(r.redline, false) as req_redline,
           coalesce(r.restriccion_acceso, false) as req_cierre,
           exists (select 1 from rdc_reporte_elementos el where el.reporte_id = r.id
                   and (el.actividad in ('Perforación', 'Inyección') or el.elemento = 'Malla')) as req_sketch,
           row_number() over (partition by r.fecha, r.frente_id order by r.es_correccion, r.created_at) as rn
    from rdc_reportes r join frentes f on f.id = r.frente_id
    where r.estado = 'Finalizado' and r.eliminado_at is null and r.fecha between p_desde and p_hasta
  )
  select rep.fecha, rep.frente_id, rep.frente_nombre, rep.reporte_id, rep.es_correccion, rep.sin_fotos_motivo,
         rep.req_redline, rep.req_sketch, rep.req_cierre,
         coalesce((select n from envios x where x.fecha = rep.fecha and x.frente_id = rep.frente_id and x.categoria = 'Fotos RDC'), 0),
         coalesce((select sum(n) from envios x where x.fecha = rep.fecha and x.frente_id = rep.frente_id and x.categoria = 'Sketch'), 0)::int,
         coalesce((select n from envios x where x.fecha = rep.fecha and x.frente_id = rep.frente_id and x.categoria = 'Redlines'), 0),
         coalesce((select n from envios x where x.fecha = rep.fecha and x.frente_id = rep.frente_id and x.categoria = 'Cierre de vía'), 0)
  from rep where rep.rn = 1
  union all
  select x.fecha, null, '(sin frente)', null, false, null, false, false, false,
         case when x.categoria = 'Fotos RDC' then x.n else 0 end,
         case when x.categoria = 'Sketch' then x.n else 0 end,
         case when x.categoria = 'Redlines' then x.n else 0 end,
         case when x.categoria = 'Cierre de vía' then x.n else 0 end
  from envios x where x.frente_id is null
  order by 1 desc, 3;
$$;
revoke all on function public.fotos_control(date, date) from public, anon;
grant execute on function public.fotos_control(date, date) to authenticated, service_role;
