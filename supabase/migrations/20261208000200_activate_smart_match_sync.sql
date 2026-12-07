-- Apply after the Edge Function and web deployment have passed read-only checks.
select cron.schedule('dit-official-smart-sync-v1','* * * * *','select dfl_awards_private.kick_s4_sync()');
