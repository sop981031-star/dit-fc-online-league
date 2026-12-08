create or replace function public.dfl_s4_finish_sync(p_fixture bigint,p_lease uuid,p_candidates jsonb,p_scans jsonb,p_match text default null)
returns text language plpgsql security definer set search_path='' as $$
declare j dfl_awards_private.s4_sync_jobs%rowtype;
 delays int[]:=array[0,30,60,90,120,180,360,1440]; next_attempt integer; next_due timestamptz; retry_start timestamptz; coverage_complete boolean; needs_review boolean;
begin
 perform 1 from public.v144_seasons where season_id=4 for share;
 perform 1 from public.v144_matches where id=p_fixture for update;
 select * into j from dfl_awards_private.s4_sync_jobs where fixture_id=p_fixture and lease=p_lease and lease_until>now() for update;
 if not found then return 'cancelled'; end if;
 -- A fatal worker error keeps its existing lease and retry schedule.
 if p_scans is null then
  update dfl_awards_private.s4_sync_jobs set last_scan_at=clock_timestamp(),last_scan_failed=true where fixture_id=p_fixture;
  return 'failed';
 end if;
 -- Ignore responses from a worker still running the previous matching rules.
 if jsonb_typeof(p_scans->'v2') is distinct from 'object' then return 'upgrade_required'; end if;
 update dfl_awards_private.s4_sync_jobs set last_scan_at=clock_timestamp(),
  last_scan_failed=coalesce(p_scans#>'{v2,failed}'='true'::jsonb,false) where fixture_id=p_fixture;
 coverage_complete:=coalesce(p_scans#>'{v2,complete}'='true'::jsonb,false);
 retry_start:=coalesce(j.retry_started_at,j.registered_at);
 if exists(select 1 from dfl_awards_private.s4_verified_details where id=p_fixture) then
  update dfl_awards_private.s4_sync_jobs set state='linked',due_at=null,lease=null,lease_until=null,scans='{}',candidates='[]' where fixture_id=p_fixture;
  return 'linked';
 end if;
 select coalesce(jsonb_agg(c order by c->>'match_date' desc),'[]') into p_candidates
 from jsonb_array_elements(p_candidates) c
 where not exists(select 1 from public.league_nexon_fixture_links_v1296 where match_id=c->>'match_id')
   and not exists(select 1 from public.dfl_s4_cup_details where match_id=c->>'match_id');
 update dfl_awards_private.s4_sync_jobs set candidates=p_candidates,scans=p_scans where fixture_id=p_fixture;
 -- Two eligible sightings already require an operator even if more pages remain.
 needs_review:=jsonb_array_length(p_candidates)>1 or (coverage_complete and jsonb_array_length(p_candidates)=1);
 -- Decide after reserving IDs already linked by either official linking path.
 if coverage_complete and jsonb_array_length(p_candidates)=1
    and dfl_awards_private.link_s4_sync(p_fixture,p_candidates->0->>'match_id') then return 'linked'; end if;
 -- Keep cap-limited progress in the same retry attempt and yield to the next Cron tick.
 if not coverage_complete and not needs_review and now()<retry_start+interval '24 hours'
    and p_scans#>'{v2,continue_next_cron}'='true'::jsonb then
  update dfl_awards_private.s4_sync_jobs
   set due_at=date_trunc('minute',clock_timestamp())+interval '1 minute',lease=null,lease_until=null
   where fixture_id=p_fixture;
  return 'pending';
 end if;
 -- An operator can check before the scheduled retry without consuming that retry.
 if j.resume_due_at>now() and not needs_review then
  update dfl_awards_private.s4_sync_jobs set due_at=j.resume_due_at,resume_due_at=null,lease=null,lease_until=null
   where fixture_id=p_fixture;
  return 'pending';
 end if;
 next_attempt:=j.attempt+1;
 -- After an outage, skip elapsed intermediate slots instead of issuing bursts.
 while next_attempt<7 and retry_start+make_interval(mins=>delays[next_attempt+1])<=now() loop
  next_attempt:=next_attempt+1;
 end loop;
 if j.attempt=7 or now()>=retry_start+interval '24 hours' or needs_review then
  update dfl_awards_private.s4_sync_jobs set state='review',due_at=null,resume_due_at=null,lease=null,lease_until=null where fixture_id=p_fixture;
  return 'review';
 end if;
 next_due:=greatest(now(),retry_start+make_interval(mins=>delays[next_attempt+1]));
 update dfl_awards_private.s4_sync_jobs set attempt=next_attempt,due_at=next_due,resume_due_at=null,lease=null,lease_until=null where fixture_id=p_fixture;
 return 'pending';
end $$;
