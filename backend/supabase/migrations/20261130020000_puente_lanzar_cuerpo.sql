-- puente_lanzar ahora recibe el cuerpo completo (modo enviar / resumen / prueba),
-- para poder disparar pruebas controladas desde SQL sin tocar la cola real.
drop function if exists public.puente_lanzar(text);

create or replace function public.puente_lanzar(p_cuerpo jsonb default '{"modo":"enviar"}'::jsonb)
returns bigint
language plpgsql
security definer
set search_path = public, extensions, net, vault
as $$
declare
  v_clave text;
  v_id bigint;
begin
  select decrypted_secret into v_clave from vault.decrypted_secrets where name = 'puente_clave';
  select net.http_post(
    url := 'https://buzonjgnnbkeaqiqrwmy.supabase.co/functions/v1/puente-teams',
    body := p_cuerpo,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-puente-clave', v_clave),
    timeout_milliseconds := 140000
  ) into v_id;
  return v_id;
end;
$$;

revoke all on function public.puente_lanzar(jsonb) from public, anon, authenticated;
