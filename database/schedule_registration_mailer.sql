-- Enable pg_cron and pg_net in Supabase first. Create the following named
-- secrets in Vault through the dashboard so their values stay out of this SQL.
--   kkc_project_url: Supabase project URL
--   kkc_registration_worker_secret: same value as APPROVAL_WORKER_SECRET
select cron.schedule('kkc-registration-mailer','* * * * *',$job$
  select net.http_post(
    url := rtrim(project.decrypted_secret,'/') || '/functions/v1/registration-mailer',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || worker.decrypted_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 90000
  )
  from vault.decrypted_secrets project cross join vault.decrypted_secrets worker
  where project.name='kkc_project_url' and worker.name='kkc_registration_worker_secret';
$job$);
