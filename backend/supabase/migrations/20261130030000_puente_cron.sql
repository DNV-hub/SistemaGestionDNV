-- Programa el puente a Teams: envío cada 10 min y resumen diario (07:00 Lima).
create extension if not exists pg_cron;
select cron.schedule('puente-teams-cada-10-min', '*/10 * * * *', $$select public.puente_lanzar()$$);
select cron.schedule('puente-teams-resumen-diario', '0 12 * * *', $$select public.puente_lanzar('{"modo":"resumen"}'::jsonb)$$);
