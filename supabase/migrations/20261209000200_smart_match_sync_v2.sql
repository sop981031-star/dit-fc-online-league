begin;
alter table dfl_awards_private.s4_sync_jobs
  add column retry_started_at timestamptz,
  add column last_requested_at timestamptz,
  add column resume_due_at timestamptz;

create or replace function public.dfl_s4_claim_sync() returns jsonb
language plpgsql security definer set search_path='' as $$
declare j dfl_awards_private.s4_sync_jobs%rowtype; target bigint; result jsonb;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('dfl-s4-sync-worker',0)) then return null; end if;
 if exists(select 1 from dfl_awards_private.s4_sync_jobs where lease_until>now()) then return null; end if;
 -- Stop queued requests satisfied by the existing manual connection.
 update dfl_awards_private.s4_sync_jobs s set state='linked',due_at=null,lease=null,lease_until=null,scans='{}',candidates='[]'
 where s.state='pending' and exists(select 1 from dfl_awards_private.s4_verified_details v where v.id=s.fixture_id);
 select q.fixture_id into target from dfl_awards_private.s4_sync_jobs q
 where q.state='pending' and q.due_at<=now() and (q.lease_until is null or q.lease_until<=now())
 and exists(select 1 from public.v144_seasons where season_id=4 and status in ('active','playoffs'))
 order by q.due_at,q.fixture_id limit 1 for update skip locked;
 if not found then return null; end if;
 update dfl_awards_private.s4_sync_jobs set lease=gen_random_uuid(),lease_until=now()+interval '2 minutes'
 where fixture_id=target returning * into j;
 select to_jsonb(j)||jsonb_build_object('home',m.home,'away',m.away,'home_score',m.home_score,
 'away_score',m.away_score,'started_at',s.started_at,'home_ouid',a.ouid,'away_ouid',b.ouid)
 into result from public.v144_matches m join public.v144_seasons s using(season_id)
 left join public.league_nexon_accounts_v1290 a on a.player_name=m.home
 left join public.league_nexon_accounts_v1290 b on b.player_name=m.away where m.id=j.fixture_id;
 return result;
end $$;

-- Both paths lock the official fixture before the sync row, the same order as score changes.
create or replace function dfl_awards_private.link_s4_sync(p_fixture bigint,p_match text) returns boolean
language plpgsql security definer set search_path='' as $$
declare m public.v144_matches%rowtype; j dfl_awards_private.s4_sync_jobs%rowtype; c jsonb;
 started timestamptz; lifecycle text; fixture_num integer; match_time timestamptz;
begin
 select started_at,status into started,lifecycle from public.v144_seasons where season_id=4 for share;
 select * into m from public.v144_matches where id=p_fixture and season_id=4 for update;
 if not found or m.home_score is null or m.away_score is null then return false; end if;
 select * into j from dfl_awards_private.s4_sync_jobs where fixture_id=p_fixture for update;
 if not found then return false; end if;
 select v into c from jsonb_array_elements(j.candidates) v where v->>'match_id'=p_match;
 if c is null then return false; end if;
 match_time:=(c->>'match_date')::timestamptz;
 if lifecycle not in ('active','playoffs') or started is null or match_time is null or match_time<started or
    (c->>'match_type')::int is distinct from 40 or c->>'player_a' is distinct from m.home or c->>'player_b' is distinct from m.away or
    (c->>'score_a')::int is distinct from m.home_score or (c->>'score_b')::int is distinct from m.away_score or
    (c#>>'{match_stats,a,match_end_type}')::int is distinct from 0 or (c#>>'{match_stats,b,match_end_type}')::int is distinct from 0 or
    not exists(select 1 from public.league_nexon_accounts_v1290 where player_name=m.home and ouid=c->>'home_ouid') or
    not exists(select 1 from public.league_nexon_accounts_v1290 where player_name=m.away and ouid=c->>'away_ouid') then return false; end if;
 if exists(select 1 from dfl_awards_private.s4_verified_details where id=p_fixture)
    or exists(select 1 from public.league_nexon_fixture_links_v1296 where match_id=p_match)
    or exists(select 1 from public.dfl_s4_cup_details where match_id=p_match) then return false; end if;
 if m.phase='regular' then
  select coalesce(min((game->>'num')::int),m.slot::int) into fixture_num
  from public.league_season_states_v127 s cross join lateral jsonb_array_elements(s.payload->'matches') game
  where s.season_id=4 and ((game->>'a'=m.home and game->>'b'=m.away) or (game->>'b'=m.home and game->>'a'=m.away));
  -- Store in the draft fixture orientation for compatibility with manual tools.
  if exists(select 1 from public.league_season_states_v127 s cross join lateral jsonb_array_elements(s.payload->'matches') game
   where s.season_id=4 and (game->>'num')::int=fixture_num and game->>'a'=m.away and game->>'b'=m.home) then
   c:=jsonb_set(c,'{match_stats}',c->'match_stats'||jsonb_build_object('a',c#>'{match_stats,b}','b',c#>'{match_stats,a}','player_a',m.away,'player_b',m.home));
   insert into public.league_nexon_fixture_links_v1296(season_id,fixture_num,player_a,player_b,match_id,match_date,score_a,score_b,match_stats,verified_by)
   values(4,fixture_num,m.away,m.home,p_match,match_time,m.away_score,m.home_score,c->'match_stats',auth.uid())
   on conflict do nothing;
  else
   insert into public.league_nexon_fixture_links_v1296(season_id,fixture_num,player_a,player_b,match_id,match_date,score_a,score_b,match_stats,verified_by)
   values(4,fixture_num,m.home,m.away,p_match,match_time,m.home_score,m.away_score,c->'match_stats',auth.uid())
   on conflict do nothing;
  end if;
 else
  insert into public.dfl_s4_cup_details(fixture_id,match_id,player_a,player_b,score_a,score_b,match_stats,match_date)
  values(p_fixture,p_match,m.home,m.away,m.home_score,m.away_score,c->'match_stats',match_time) on conflict do nothing;
 end if;
 if not found then return false; end if;
 update public.league_preseason_matches_v1298 set excluded_official=true where match_id=p_match and excluded_official is distinct from true;
 update dfl_awards_private.s4_sync_jobs set state='linked',due_at=null,lease=null,lease_until=null,scans='{}',candidates='[]'
 where fixture_id=p_fixture;
 return true;
exception when unique_violation then return false;
end $$;

create or replace function public.dfl_s4_finish_sync(p_fixture bigint,p_lease uuid,p_candidates jsonb,p_scans jsonb,p_match text default null)
returns text language plpgsql security definer set search_path='' as $$
declare j dfl_awards_private.s4_sync_jobs%rowtype;
 delays int[]:=array[0,30,60,90,120,180,360,1440]; next_attempt integer; next_due timestamptz; retry_start timestamptz; coverage_complete boolean;
begin
 perform 1 from public.v144_seasons where season_id=4 for share;
 perform 1 from public.v144_matches where id=p_fixture for update;
 select * into j from dfl_awards_private.s4_sync_jobs where fixture_id=p_fixture and lease=p_lease and lease_until>now() for update;
 if not found then return 'cancelled'; end if;
 -- Ignore responses from a worker still running the previous matching rules.
 if jsonb_typeof(p_scans->'v2') is distinct from 'object' then return 'upgrade_required'; end if;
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
 -- Decide after reserving IDs already linked by either official linking path.
 if coverage_complete and jsonb_array_length(p_candidates)=1
    and dfl_awards_private.link_s4_sync(p_fixture,p_candidates->0->>'match_id') then return 'linked'; end if;
 -- An operator can check before the scheduled retry without consuming that retry.
 if j.resume_due_at>now() and not (coverage_complete and jsonb_array_length(p_candidates)>0) then
  update dfl_awards_private.s4_sync_jobs set due_at=j.resume_due_at,resume_due_at=null,lease=null,lease_until=null
   where fixture_id=p_fixture;
  return 'pending';
 end if;
 next_attempt:=j.attempt+1;
 -- After an outage, skip elapsed intermediate slots instead of issuing bursts.
 while next_attempt<7 and retry_start+make_interval(mins=>delays[next_attempt+1])<=now() loop
  next_attempt:=next_attempt+1;
 end loop;
 if j.attempt=7 or now()>=retry_start+interval '24 hours' or (coverage_complete and jsonb_array_length(p_candidates)>0) then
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
 where j.fixture_id=p_fixture and j.state='review'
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
  if j.state is distinct from 'review' or jsonb_typeof(j.scans->'v2') is distinct from 'object' then return false; end if;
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

-- Give all eligible, unlinked fixtures a new retry cycle under V2.
-- Leave completed-season snapshots and already-verified official links alone.
insert into dfl_awards_private.s4_sync_jobs(fixture_id,registered_at,retry_started_at,due_at)
select m.id,coalesce(m.updated_at,now()),now(),now()
from public.v144_matches m join public.v144_seasons s using(season_id)
where m.season_id=4 and s.status in ('active','playoffs') and m.home_score is not null and m.away_score is not null
  and not exists(select 1 from dfl_awards_private.s4_verified_details v where v.id=m.id)
on conflict(fixture_id) do update set retry_started_at=excluded.retry_started_at,due_at=excluded.due_at,
  attempt=0,state='pending',candidates='[]',scans='{}',resume_due_at=null,lease=null,lease_until=null;
commit;
