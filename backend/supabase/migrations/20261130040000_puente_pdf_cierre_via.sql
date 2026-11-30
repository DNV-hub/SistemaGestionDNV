-- Entrega 1 de "PDF + Control de cierre de vía + retención".
--
-- 1. El espacio `rdc-fotos` acepta PDF (Redline, Sketch y Control de cierre de
--    vía se suben escaneados para no perder calidad). El límite por archivo
--    sigue en 10 MB; la app limita cada PDF a 5 MB.
-- 2. Nueva carpeta de destino «cierre» en las equivalencias de nombre.
-- 3. Retención: el puente ya entregó el archivo a Teams, así que los archivos
--    de «Fotos RDC» y «Cierre de vía» se borran del almacenamiento a los 30
--    días de enviados. Sketch y Redline NO se purgan: el visor de "sketch
--    anterior" de la app los lee desde aquí.

update storage.buckets
set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
where id = 'rdc-fotos';

alter table public.puente_carpetas drop constraint puente_carpetas_destino_check;
alter table public.puente_carpetas
  add constraint puente_carpetas_destino_check check (destino in ('excel', 'fotos', 'sketch', 'redline', 'cierre'));

alter table public.puente_envios add column purgado_at timestamptz;

-- Envíos ya entregados a Teams, con más de p_dias, cuyos archivos todavía están
-- en el almacenamiento. La Edge Function borra los archivos y marca purgado_at.
create or replace function public.puente_pendientes_purga(p_dias integer default 30, p_limite integer default 200)
returns table (envio_id uuid, archivos jsonb)
language sql
security definer
set search_path = public
as $$
  select p.id, e.archivos
  from puente_envios p
  join rdc_fotos_envios e on e.id = p.referencia_id
  where p.tipo = 'foto'
    and p.estado = 'enviado'
    and p.purgado_at is null
    and p.enviado_at < now() - make_interval(days => p_dias)
    and e.categoria in ('Fotos RDC', 'Cierre de vía')
  order by p.enviado_at
  limit p_limite;
$$;
revoke all on function public.puente_pendientes_purga(integer, integer) from public, anon, authenticated;
grant execute on function public.puente_pendientes_purga(integer, integer) to service_role;

-- Limpieza diaria (03:00 Lima).
select cron.schedule('puente-teams-purga-diaria', '0 8 * * *', $$select public.puente_lanzar('{"modo":"purgar"}'::jsonb)$$);
