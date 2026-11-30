-- El puente corre cada 2 minutos (antes 10) para que las correcciones lleguen casi al momento.
select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'puente-teams-cada-10-min'), schedule := '*/2 * * * *');
