-- Reward TT System: run the every-minute job. Run in the NEW Supabase project > SQL Editor,
-- AFTER the site is live on Vercel. Safe to run again.
-- 1. The address below must be your live site.
-- 2. The secret must be the SAME as CRON_SECRET in Vercel. Never commit the real one.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname = 'tt-schedule-tick';

select cron.schedule(
  'tt-schedule-tick',
  '* * * * *',  -- every minute
  $$
  select net.http_post(
    url := 'https://reward-tt-system.vercel.app/cron/tick',
    headers := jsonb_build_object(
      'Authorization', 'Bearer PUT-YOUR-CRON_SECRET-HERE',
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
  $$
);

-- Check it (after a few minutes):
--   select status_code, content, created from net._http_response order by created desc limit 5;
-- Stop it:
--   select cron.unschedule('tt-schedule-tick');
