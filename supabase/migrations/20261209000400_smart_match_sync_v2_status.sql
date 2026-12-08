begin;
alter table dfl_awards_private.s4_sync_jobs
 add column last_scan_at timestamptz,
 add column last_scan_failed boolean not null default false;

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

create or replace function public.dfl_s4_sync_candidates(p_fixture bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select 1 from public.league_admins where user_id=auth.uid()) then raise exception 'ADMIN_REQUIRED' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('match_id',c->'match_id','match_date',c->'match_date',
 'score_a',c->'score_a','score_b',c->'score_b','scope_complete',coalesce(j.scans#>'{v2,complete}'='true'::jsonb,false),
 'shots_a',c#>'{match_stats,a,shoot_total}','shots_b',c#>'{match_stats,b,shoot_total}',
 'possession_a',c#>'{match_stats,a,possession}','possession_b',c#>'{match_stats,b,possession}') order by c->>'match_date' desc)
 from dfl_awards_private.s4_sync_jobs j cross join lateral jsonb_array_elements(j.candidates) c
 where j.fixture_id=p_fixture and j.state in ('pending','review')
   and jsonb_typeof(j.scans->'v2')='object'
   and not exists(select 1 from public.dfl_official_reserved_ids(array[c->>'match_id']))), '[]'::jsonb);
end $$;
-- The existing admin RPC accepts a null Match ID to request an immediate rescan.
create or replace function public.dfl_s4_confirm_sync(p_fixture bigint,p_match text) returns boolean
language plpgsql security definer set search_path='' as $$
declare m public.v144_matches%rowtype; j dfl_awards_private.s4_sync_jobs%rowtype; lifecycle text; requested timestamptz:=clock_timestamp();
begin
 if not exists(select 1 from public.league_admins where user_id=auth.uid()) then raise exception 'ADMIN_REQUIRED' using errcode='42501'; end if;
 select status into lifecycle from public.v144_seasons where season_id=4 for share;
 select * into m from public.v144_matches where id=p_fixture and season_id=4 for update;
 if not found or lifecycle not in ('active','playoffs') or m.home_score is null or m.away_score is null
    or exists(select 1 from dfl_awards_private.s4_verified_details where id=p_fixture) then return false; end if;
 select * into j from dfl_awards_private.s4_sync_jobs where fixture_id=p_fixture for update;
 if p_match is not null then
  if j.state is null or j.state not in ('pending','review') or jsonb_typeof(j.scans->'v2') is distinct from 'object' then return false; end if;
  return dfl_awards_private.link_s4_sync(p_fixture,p_match);
 end if;
 if j.lease_until>requested or j.last_requested_at>requested-interval '1 minute' then return false; end if;
 insert into dfl_awards_private.s4_sync_jobs(fixture_id,registered_at,due_at,last_requested_at)
 values(p_fixture,requested,requested,requested)
 on conflict(fixture_id) do update set state='pending',due_at=excluded.due_at,last_requested_at=excluded.last_requested_at,
   resume_due_at=case when j.state='pending' and j.due_at>requested then j.due_at end,
   lease=null,lease_until=null,candidates='[]';
 begin
  perform dfl_awards_private.kick_s4_sync();
 exception when others then
  raise warning 'Official sync dispatch deferred to cron: %',sqlstate;
 end;
 return true;
end $$;

-- Preserve the existing public no-argument response; the per-fixture response is admin-only.
create function public.dfl_s4_sync_status(p_fixture bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select 1 from public.league_admins where user_id=auth.uid()) then raise exception 'ADMIN_REQUIRED' using errcode='42501'; end if;
 return (
  select jsonb_build_object(
   'lookup_state',case
    when v.id is not null then 'linked'
    when j.lease_until>now() and (j.last_scan_at is null or j.last_scan_at<j.lease_until-interval '2 minutes') then 'running'
    when j.lease_until<=now() and (j.last_scan_at is null or j.last_scan_at<j.lease_until-interval '2 minutes') then 'failed'
    when j.last_requested_at>coalesce(j.last_scan_at,'-infinity'::timestamptz) then 'queued'
    when j.last_scan_failed then 'failed'
    when eligible.n>0 then 'candidates'
    when j.scans#>'{v2,complete}'='true'::jsonb then 'no_match'
    when j.state='pending' and j.last_scan_at is null and j.scans->'v2' is null then 'queued'
    else 'incomplete' end,
   'has_candidates',eligible.n>0,
   'last_scan_at',j.last_scan_at,
   'retry_at',case when v.id is null and j.state='pending' then
    coalesce(j.resume_due_at,case when j.due_at>now() then j.due_at
     when j.last_scan_failed and j.lease_until>now() then j.lease_until end) end,
   'scope_complete',coalesce(j.scans#>'{v2,complete}'='true'::jsonb,false))
  from public.v144_matches m
  left join dfl_awards_private.s4_verified_details v using(id)
  left join dfl_awards_private.s4_sync_jobs j on j.fixture_id=m.id
  cross join lateral (select count(*) n from jsonb_array_elements(j.candidates) c
   where j.state in ('pending','review') and jsonb_typeof(j.scans->'v2')='object'
    and not exists(select 1 from public.dfl_official_reserved_ids(array[c->>'match_id']))) eligible
  where m.id=p_fixture and m.season_id=4 and m.home_score is not null and m.away_score is not null);
end $$;
revoke all on function public.dfl_s4_sync_status(bigint) from public,anon,authenticated;
grant execute on function public.dfl_s4_sync_status(bigint) to authenticated;
commit;
