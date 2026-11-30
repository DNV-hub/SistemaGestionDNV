-- Correo diario de fotos pendientes (07:10 Lima = 12:10 UTC) vía Edge Function puente-fotos-aviso.
create or replace function public.puente_lanzar_fotos(p_cuerpo jsonb default '{}'::jsonb)
returns bigint language plpgsql security definer set search_path = public, extensions, net, vault as $$
declare v_clave text; v_id bigint;
begin
  select decrypted_secret into v_clave from vault.decrypted_secrets where name = 'puente_clave';
  select net.http_post(
    url := 'https://buzonjgnnbkeaqiqrwmy.supabase.co/functions/v1/puente-fotos-aviso',
    body := p_cuerpo,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-puente-clave', v_clave),
    timeout_milliseconds := 60000) into v_id;
  return v_id;
end $$;
revoke all on function public.puente_lanzar_fotos(jsonb) from public, anon, authenticated;
grant execute on function public.puente_lanzar_fotos(jsonb) to service_role;
select cron.schedule('puente-fotos-aviso-diario', '10 12 * * *', $$select public.puente_lanzar_fotos('{}'::jsonb)$$);
