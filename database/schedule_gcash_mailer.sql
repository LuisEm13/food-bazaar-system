-- Uses the same Vault entries as the existing registration mailer.
select cron.schedule('kkc-gcash-mailer','* * * * *',$job$
  select net.http_post(
    url := rtrim(project.decrypted_secret,'/') || '/functions/v1/gcash-mailer',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || worker.decrypted_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 90000
  )
  from vault.decrypted_secrets project cross join vault.decrypted_secrets worker
  where project.name='kkc_project_url' and worker.name='kkc_registration_worker_secret';
$job$);
