-- Review after official-sync.sql. Reuse the existing callback without editing any schedule.
create or replace function dfl_awards_private.kick_s4_sync() returns void
language plpgsql security definer set search_path='' as $$
declare endpoint text;
begin
 if not exists(select 1 from cron.job where jobname='dit-official-smart-sync-v1' and active) then return; end if;
 if exists(select from public.v144_seasons where season_id>4 and status in ('active','playoffs')) then
   if not exists(select from dfl_sync_private.jobs j join public.v144_seasons s using(season_id)
      where s.status in ('active','playoffs') and j.due_at<=clock_timestamp() and
      (j.lease_until is null or j.lease_until<=clock_timestamp())) or
      exists(select from dfl_sync_private.jobs where lease_until>clock_timestamp()) then return;end if;
 elsif exists(select from public.v144_seasons where season_id=4 and status in ('active','playoffs')) then
 if not exists(select 1 from dfl_awards_private.s4_sync_jobs where state='pending'
  and due_at<=clock_timestamp() and (lease_until is null or lease_until<=clock_timestamp())) then return; end if;
 if exists(select 1 from dfl_awards_private.s4_sync_jobs where lease_until>clock_timestamp()) then return; end if;
 else return;end if;
 select substring(command from 'url\s*:=\s*''([^'']+)''')
 into endpoint from cron.job where jobname='dit-friendly-daily-v1301';
 if endpoint is null then raise exception 'Friendly sync endpoint not configured'; end if;
 perform net.http_post(url:=endpoint,
 headers:=jsonb_build_object('Content-Type','application/json','x-friendly-sync-secret',
 (select decrypted_secret from vault.decrypted_secrets where name='friendly_sync_token_v1301')),
 body:='{"mode":"official"}'::jsonb,timeout_milliseconds:=65000);
end $$;
revoke all on function dfl_awards_private.kick_s4_sync() from public,anon,authenticated,service_role;
