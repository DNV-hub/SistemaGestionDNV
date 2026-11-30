-- PUENTE AUTOMÁTICO SUPABASE → TEAMS (Plan B sin laptop).
--
-- Problema real: los Excel y las fotos de los supervisores llegan a Supabase,
-- pero solo pasaban a la carpeta de Teams cuando se encendía la laptop de
-- Planeamiento (agente local). Esta migración prepara el puente que lo hace
-- solo desde la nube:
--
--   pg_cron (cada 10 min) → pg_net → Edge Function `puente-teams`
--     → arma el Excel / lee las fotos del bucket `rdc-fotos`
--     → un correo por destino vía Resend, con la ruta en el asunto
--     → flujo de Power Automate del usuario → SharePoint (carpeta de Teams)
--
-- El puente NO guarda archivos: solo pasa. Lo único que persiste aquí es una
-- tabla de control con identificadores y fechas (qué se envió, cuándo, cuántos
-- intentos), para no repetir envíos y poder reintentar.

create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------------
-- Control de envíos (solo ids y fechas, nunca el contenido)
-- ---------------------------------------------------------------------------
create table public.puente_envios (
  id uuid primary key default gen_random_uuid(),
  tipo text not null check (tipo in ('excel', 'foto')),
  -- excel: rdc_reportes.id · foto: rdc_fotos_envios.id (sin FK a propósito:
  -- el control no debe impedir archivar o limpiar el dato original).
  referencia_id uuid not null,
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'enviado', 'error', 'omitido', 'revisar')),
  destino text,                              -- ruta relativa dentro de "06 Reportes llenados de campo"
  archivos_total integer not null default 0,
  archivos_enviados integer not null default 0, -- avance si un envío de fotos se parte en varios correos
  intentos integer not null default 0,
  ultimo_error text,
  proximo_intento timestamptz not null default now(),
  enviado_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tipo, referencia_id)
);
create index puente_envios_pendientes on public.puente_envios (estado, proximo_intento);

-- Solo la Edge Function (service_role) toca estas tablas: RLS activa y sin
-- políticas = ningún usuario de la app puede leerlas ni escribirlas.
alter table public.puente_envios enable row level security;

-- ---------------------------------------------------------------------------
-- Equivalencias de nombre de carpeta (frente del sistema → carpeta de Teams)
-- Solo las que difieren; si un frente no está aquí, se usa su nombre tal cual.
-- ---------------------------------------------------------------------------
create table public.puente_carpetas (
  destino text not null check (destino in ('excel', 'fotos', 'sketch', 'redline')),
  frente_nombre text not null,
  carpeta text not null,
  primary key (destino, frente_nombre)
);
alter table public.puente_carpetas enable row level security;

insert into public.puente_carpetas (destino, frente_nombre, carpeta) values
  ('excel',  'VPM - 03', 'VPM-03'),   -- el archivo se llama "VPM - 03_..." pero la carpeta es VPM-03
  ('sketch', 'ZCM07',    'ZCM-07'),   -- carpeta de sketches ya existente en Teams
  ('sketch', 'ZCM06',    'ZCM-06');

-- ---------------------------------------------------------------------------
-- Clave compartida entre pg_cron y la Edge Function (vive en Vault: nadie la
-- escribe ni la ve; la función la valida contra puente_validar_clave).
-- ---------------------------------------------------------------------------
select vault.create_secret(
  replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  'puente_clave',
  'Clave que pg_cron envía a la Edge Function puente-teams'
);

create or replace function public.puente_validar_clave(p_clave text)
returns boolean
language sql
security definer
set search_path = public, vault
as $$
  select exists (
    select 1 from vault.decrypted_secrets
    where name = 'puente_clave' and decrypted_secret = p_clave and p_clave is not null and p_clave <> ''
  );
$$;

-- Registra como pendientes los reportes finalizados y los envíos de fotos que
-- todavía no tienen fila de control. Devuelve cuántos agregó.
create or replace function public.puente_registrar_nuevos()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_excel integer;
  v_fotos integer;
begin
  insert into puente_envios (tipo, referencia_id)
  select 'excel', r.id
  from rdc_reportes r
  where r.estado = 'Finalizado'
    and r.eliminado_at is null
    and r.fecha between date '2026-01-01' and current_date + 2
  on conflict (tipo, referencia_id) do nothing;
  get diagnostics v_excel = row_count;

  insert into puente_envios (tipo, referencia_id)
  select 'foto', e.id
  from rdc_fotos_envios e
  where jsonb_array_length(e.archivos) > 0
  on conflict (tipo, referencia_id) do nothing;
  get diagnostics v_fotos = row_count;

  return v_excel + v_fotos;
end;
$$;

-- Dispara la Edge Function (la llama pg_cron). Devuelve el id de la petición
-- de pg_net, útil para ver el resultado en net._http_response.
create or replace function public.puente_lanzar(p_modo text default 'enviar')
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
    body := jsonb_build_object('modo', p_modo),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-puente-clave', v_clave),
    timeout_milliseconds := 140000
  ) into v_id;
  return v_id;
end;
$$;

revoke all on function public.puente_validar_clave(text) from public, anon, authenticated;
revoke all on function public.puente_registrar_nuevos() from public, anon, authenticated;
revoke all on function public.puente_lanzar(text) from public, anon, authenticated;
grant execute on function public.puente_validar_clave(text) to service_role;
grant execute on function public.puente_registrar_nuevos() to service_role;

-- ---------------------------------------------------------------------------
-- Punto de partida: todo lo que ya existe se da por entregado (el agente
-- local ya lo copió a Teams), salvo lo verificado como faltante el 2026-11-29
-- contra las carpetas reales de Teams:
--   · el RDC de BPN - 32 del 26/11 (nunca llegó a Teams)
--   · el envío de fotos de Juan Ticona de las 00:07 UTC del 30/11 (llegó
--     después de la última corrida del agente)
-- ---------------------------------------------------------------------------
insert into public.puente_envios (tipo, referencia_id, estado)
select 'excel', r.id, 'omitido'
from rdc_reportes r
where r.estado = 'Finalizado' and r.eliminado_at is null
on conflict (tipo, referencia_id) do nothing;

insert into public.puente_envios (tipo, referencia_id, estado)
select 'foto', e.id, 'omitido'
from rdc_fotos_envios e
where e.created_at < timestamptz '2026-11-30 00:00:00+00'
on conflict (tipo, referencia_id) do nothing;

update public.puente_envios p
set estado = 'pendiente', proximo_intento = now()
where p.tipo = 'excel'
  and p.referencia_id in (
    select r.id from rdc_reportes r join frentes f on f.id = r.frente_id
    where f.nombre = 'BPN - 32' and r.fecha = date '2026-11-26' and r.estado = 'Finalizado'
  );

-- Lo que llegó desde las 00:00 UTC del 30/11 queda pendiente.
select public.puente_registrar_nuevos();
