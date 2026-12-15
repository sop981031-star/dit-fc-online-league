-- P05 review only. Install after multi-account.sql and season-operations.sql in a fresh isolated environment.
-- No schedule, credentials, endpoints or production data are provisioned here.
begin;
create schema dfl_sync_private;
revoke all on schema dfl_sync_private from public,anon,authenticated,service_role;

create table dfl_sync_private.jobs (
 season_id integer not null check(season_id>4), fixture_id bigint primary key references public.v144_matches(id),
 version_at timestamptz not null, registered_at timestamptz not null default clock_timestamp(),
 due_at timestamptz default clock_timestamp(), last_scan_at timestamptz, requested_at timestamptz,
 resume_due_at timestamptz, attempt integer not null default 0,
 state text not null default 'queued', lease uuid, lease_until timestamptz,
 scans jsonb not null default '{}', candidates jsonb not null default '[]', token uuid not null default gen_random_uuid()
);
create index official_due on dfl_sync_private.jobs(season_id,due_at);
create table dfl_sync_private.links (
 season_id integer not null check(season_id>4), fixture_id bigint primary key references public.v144_matches(id),
 match_id text unique not null, version_at timestamptz not null, played_at timestamptz not null,
 source jsonb not null, previously_excluded boolean not null, linked_at timestamptz not null default clock_timestamp(), selected_by uuid
);
create table dfl_sync_private.history (
 event_id bigint generated always as identity primary key, season_id integer not null,fixture_id bigint not null,
 actor uuid, changed_at timestamptz not null default clock_timestamp(),
 prior_result jsonb, next_result jsonb, prior_link jsonb
);
-- Current, score-consistent sources for later P06 aggregation. Never join by slot or player alone.
create view dfl_sync_private.verified as
 select l.season_id,l.fixture_id,l.match_id,l.played_at,m.phase,m.slot,m.home,m.away,m.home_score,m.away_score,
 l.source->'match_stats' match_stats
 from dfl_sync_private.links l join public.v144_matches m
 on (m.season_id,m.id,m.updated_at)=(l.season_id,l.fixture_id,l.version_at)
 and m.home=l.source->>'player_a' and m.away=l.source->>'player_b'
 and m.home_score=(l.source->>'score_a')::int and m.away_score=(l.source->>'score_b')::int;
revoke all on all tables in schema dfl_sync_private from public,anon,authenticated,service_role;

create or replace function public.dfl_official_reserved_ids(p_ids text[]) returns table(match_id text)
language sql stable security definer set search_path='' as $$
 select l.match_id from public.league_nexon_fixture_links_v1296 l where l.match_id=any(p_ids)
 union select c.match_id from public.dfl_s4_cup_details c where c.match_id=any(p_ids)
 union select l.match_id from dfl_sync_private.links l where l.match_id=any(p_ids)
$$;
revoke all on function public.dfl_official_reserved_ids(text[]) from public,anon,authenticated;
grant execute on function public.dfl_official_reserved_ids(text[]) to service_role;

-- Share the legacy official-ID lock with both link paths and late friendly imports.
create function dfl_sync_private.reserve() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('dfl-s4-official:'||new.match_id,0));
 if tg_table_name='league_preseason_matches_v1298' then
   if exists(select from public.dfl_official_reserved_ids(array[new.match_id])) then
     new.excluded_official:=true;
   end if;
 elsif exists(select from dfl_sync_private.links where match_id=new.match_id) then
   raise exception 'OFFICIAL_ID_RESERVED' using errcode='23505';
 end if;
 return new;
end $$;
create trigger dfl_new_regular_guard before insert or update of match_id on public.league_nexon_fixture_links_v1296
 for each row execute function dfl_sync_private.reserve();
create trigger dfl_new_cup_guard before insert or update of match_id on public.dfl_s4_cup_details
 for each row execute function dfl_sync_private.reserve();
create trigger dfl_friendly_guard before insert or update of match_id,excluded_official on public.league_preseason_matches_v1298
 for each row execute function dfl_sync_private.reserve();

-- Prevent an obsolete result from rewriting a downstream bracket.
create function dfl_sync_private.guard_score() returns trigger language plpgsql security definer set search_path='' as $$
declare next_slot text; width integer; idx integer;
begin
 if old.phase<>'regular' and old.home_score is not null and (new.home_score is null or
    (old.home_score>old.away_score) is distinct from (new.home_score>new.away_score)) then
   if old.slot like 'r%_%' then
     width:=substring(split_part(old.slot,'_',1) from 2)::int;
     idx:=(split_part(old.slot,'_',2)::int+1)/2;
     next_slot:=case when width=8 then 'sf'||idx else 'r'||(width/2)||'_'||idx end;
   elsif old.slot like 'sf%' then next_slot:='final';
   end if;
   if exists(select from public.v144_matches d where d.season_id=old.season_id and
     ((d.phase=old.phase and d.slot=next_slot) or
      (old.slot='final' and old.phase in ('ucl','uel') and d.phase='supercup'))) then
     raise exception 'BRACKET_LOCKED';
   end if;
 end if;
 new.updated_at:=greatest(clock_timestamp(),old.updated_at+interval '1 microsecond');
 return new;
end $$;
create trigger dfl_result_guard before update of home_score,away_score on public.v144_matches
 for each row when(new.season_id>4 and (new.home_score,new.away_score) is distinct from (old.home_score,old.away_score))
 execute function dfl_sync_private.guard_score();

create function dfl_sync_private.score_event() returns trigger
language plpgsql security definer set search_path='' as $$
declare prior dfl_sync_private.links%rowtype;
begin
 delete from dfl_sync_private.links where fixture_id=new.id and season_id=new.season_id returning * into prior;
 if prior.match_id is not null then
   perform pg_advisory_xact_lock(hashtextextended('dfl-s4-official:'||prior.match_id,0));
   update public.league_preseason_matches_v1298 set excluded_official=prior.previously_excluded where match_id=prior.match_id
    and not exists(select from public.dfl_official_reserved_ids(array[prior.match_id]));
 end if;
 insert into dfl_sync_private.history(season_id,fixture_id,actor,prior_result,next_result,prior_link)
 values(new.season_id,new.id,auth.uid(),to_jsonb(old),to_jsonb(new),case when prior.match_id is not null then to_jsonb(prior) end);
 delete from dfl_sync_private.jobs where fixture_id=new.id;
 if new.home_score is not null and new.away_score is not null then
   insert into dfl_sync_private.jobs(season_id,fixture_id,version_at) values(new.season_id,new.id,new.updated_at);
   begin perform dfl_awards_private.kick_s4_sync();
   exception when others then raise warning 'Dispatch deferred: %',sqlstate;end;
 end if;
 return new;
end $$;
create trigger dfl_result_event after update of home_score,away_score on public.v144_matches
 for each row when(new.season_id>4 and (new.home_score,new.away_score) is distinct from (old.home_score,old.away_score))
 execute function dfl_sync_private.score_event();

create function dfl_sync_private.close_jobs() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update dfl_sync_private.jobs set state='closed',lease=null,lease_until=null,due_at=null,resume_due_at=null
 where season_id=new.season_id and state<>'linked';
 return new;
end $$;
create trigger dfl_close_jobs after update of status on public.v144_seasons
 for each row when(new.season_id>4 and new.status='completed') execute function dfl_sync_private.close_jobs();

-- Invalidate pending work only. Linked sources retain the actual OUID privately.
create function dfl_sync_private.coach_event() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update dfl_sync_private.jobs j set state='queued',lease=null,lease_until=null,token=gen_random_uuid(),
  candidates='[]',scans='{}',due_at=clock_timestamp(),resume_due_at=null
 from public.v144_matches m join public.v144_seasons s using(season_id)
 where (j.season_id,j.fixture_id)=(m.season_id,m.id) and s.status in ('active','playoffs')
   and j.state not in ('closed','linked') and new.player_name in (m.home,m.away);
 return new;
end $$;
create trigger refresh_extra_job after insert or update of active on dfl_coach_private.extra
 for each row execute function dfl_sync_private.coach_event();

create function public.dfl_claim_official() returns jsonb language plpgsql security definer set search_path='' as $$
declare sid integer; j dfl_sync_private.jobs%rowtype; result jsonb;
begin
 select season_id into sid from public.v144_seasons where status in ('active','playoffs') for share;
 if sid is null then return null;end if;
 if sid=4 then return public.dfl_s4_claim_sync();end if;
 if not pg_try_advisory_xact_lock(hashtextextended('dfl-s4-sync-worker',0)) or
    exists(select from dfl_sync_private.jobs where season_id=sid and lease_until>clock_timestamp()) then return null;end if;
 select q.* into j from dfl_sync_private.jobs q join public.v144_matches m
   on (m.season_id,m.id,m.updated_at)=(q.season_id,q.fixture_id,q.version_at)
 where q.season_id=sid and q.due_at<=clock_timestamp() and (q.lease_until is null or q.lease_until<=clock_timestamp())
 order by q.due_at,q.fixture_id limit 1 for update of q skip locked;
 if not found then return null;end if;
 update dfl_sync_private.jobs set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '2 minutes',state='running'
 where fixture_id=j.fixture_id returning * into j;
 select jsonb_build_object('season_id',sid,'fixture_id',m.id,'lease',j.lease,'scans',j.scans,'attempt',j.attempt,
   'home',m.home,'away',m.away,'home_score',m.home_score,'away_score',m.away_score,'started_at',s.started_at,
   'home_ouid',a.ouid,'away_ouid',b.ouid,
   'home_extra',(select jsonb_agg(ouid order by ouid) from dfl_coach_private.extra where active and player_name=m.home),
   'away_extra',(select jsonb_agg(ouid order by ouid) from dfl_coach_private.extra where active and player_name=m.away),
   'version_at',j.version_at) into result
 from public.v144_matches m join public.v144_seasons s using(season_id)
 left join public.league_nexon_accounts_v1290 a on a.player_name=m.home
 left join public.league_nexon_accounts_v1290 b on b.player_name=m.away
 where m.id=j.fixture_id and m.season_id=sid;
 return result;
end $$;

-- Only service-side scan results enter here. Revalidate both raw identities, score and projections.
create function dfl_sync_private.valid_candidate(c jsonb,m public.v144_matches,opening timestamptz)
returns boolean language plpgsql stable set search_path='' set timezone='UTC' as $$
declare side text; ou text; player text; goals integer; raw_side jsonb; stats jsonb;
begin
 if (c->>'match_id' ~ '^[a-zA-Z0-9_-]{8,100}$' and c->>'match_type'='40'
   and c->>'player_a'=m.home and c->>'player_b'=m.away and (c->>'match_date')::timestamptz>=opening
   and c->>'home_ouid'<>c->>'away_ouid' and c#>>'{raw,matchId}'=c->>'match_id'
   and c#>>'{raw,matchType}'='40' and jsonb_array_length(c#>'{raw,matchInfo}')=2
   and c#>>'{match_stats,match_id}'=c->>'match_id'
   and (c#>>'{raw,matchDate}')::timestamptz=(c->>'match_date')::timestamptz) is not true then return false;end if;
 foreach side in array array['a','b'] loop
   ou:=c->>case side when 'a' then 'home_ouid' else 'away_ouid' end;
   player:=case side when 'a' then m.home else m.away end;
   goals:=case side when 'a' then m.home_score else m.away_score end;
   stats:=c->'match_stats'->side;
   select v into raw_side from jsonb_array_elements(c#>'{raw,matchInfo}') v where v->>'ouid'=ou;
   if (exists(select from dfl_coach_private.active where player_name=player and ouid=ou)
     and (c->>('score_'||side))::int=goals and (stats->>'goals')::int=goals
     and (raw_side#>>'{shoot,goalTotal}')::int=goals and raw_side#>>'{matchDetail,matchEndType}'='0'
     and stats->>'match_end_type'='0' and exists(select from jsonb_array_elements(stats->'players') p
       where (p->>'sp_id')::bigint>0 and (p->>'rating')::numeric>0 and (p->>'rating')::numeric<=10)) is not true
     then return false;end if;
 end loop;
 return true;
exception when data_exception then return false;
end $$;

-- Caller locks season -> fixture -> job. Client selection can name only a saved candidate.
create function dfl_sync_private.attach(sid integer,fid bigint,mid text,actor uuid)
returns void language plpgsql set search_path='' as $$
declare m public.v144_matches%rowtype; c jsonb; opening timestamptz;
begin
 select started_at into strict opening from public.v144_seasons where season_id=sid and status in ('active','playoffs');
 select * into strict m from public.v144_matches where season_id=sid and id=fid;
 select v into c from dfl_sync_private.jobs j cross join lateral jsonb_array_elements(j.candidates) v
 where j.season_id=sid and j.fixture_id=fid and j.version_at=m.updated_at and v->>'match_id'=mid;
 if c is null or not dfl_sync_private.valid_candidate(c,m,opening) then raise exception 'UNVERIFIED_CANDIDATE';end if;
 perform pg_advisory_xact_lock(hashtextextended('dfl-s4-official:'||mid,0));
 if exists(select from public.dfl_official_reserved_ids(array[mid])) then raise exception 'OFFICIAL_ID_RESERVED';end if;
 insert into dfl_sync_private.links(season_id,fixture_id,match_id,version_at,played_at,source,selected_by,previously_excluded)
 values(sid,fid,mid,m.updated_at,(c->>'match_date')::timestamptz,c,actor,
  exists(select from public.league_preseason_matches_v1298 where match_id=mid and excluded_official));
 update public.league_preseason_matches_v1298 set excluded_official=true where match_id=mid and excluded_official is distinct from true;
 update dfl_sync_private.jobs set state='linked',lease=null,lease_until=null,due_at=null,resume_due_at=null,
   scans='{}',candidates='[]',token=gen_random_uuid() where fixture_id=fid;
end $$;

create function public.dfl_finish_official(p_season integer,p_fixture bigint,p_lease uuid,p_candidates jsonb,p_scans jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare j dfl_sync_private.jobs%rowtype; m public.v144_matches%rowtype; opening timestamptz;
 c jsonb; eligible jsonb:='[]'; complete boolean; failed boolean; status_text text;
 delays int[]:=array[0,30,60,90,120,180,360,1440]; stamp timestamptz; retry timestamptz;
begin
 select started_at into opening from public.v144_seasons where season_id=p_season and season_id>4 and status in ('active','playoffs') for share;
 if opening is null then return 'cancelled';end if;
 select * into m from public.v144_matches where season_id=p_season and id=p_fixture and home_score is not null for update;
 if not found then return 'cancelled';end if;
 select * into j from dfl_sync_private.jobs where season_id=p_season and fixture_id=p_fixture
   and version_at=m.updated_at and lease=p_lease and lease_until>clock_timestamp() for update;
 if not found then return 'cancelled';end if;
 stamp:=clock_timestamp();
 if p_scans is null then
   update dfl_sync_private.jobs set last_scan_at=stamp,state='failed' where fixture_id=p_fixture;
   return 'failed';
 end if;
 if (p_scans#>>'{v2,scopeKey}')::jsonb is distinct from jsonb_build_array(p_season,p_fixture,j.version_at) then
   return 'cancelled';
 end if;
 failed:=jsonb_typeof(p_scans->'v2') is distinct from 'object'
   or coalesce(p_scans#>>'{v2,failed}'='true',false) or jsonb_typeof(p_candidates) is distinct from 'array';
 if not failed then
   for c in select value from jsonb_array_elements(p_candidates) loop
     if (p_scans->'v2'->'details'->(c->>'match_id')->'candidate') is distinct from c
        or not dfl_sync_private.valid_candidate(c,m,opening) then failed:=true;exit;end if;
     if not exists(select from public.dfl_official_reserved_ids(array[c->>'match_id']))
        and not exists(select from jsonb_array_elements(eligible) x where x->>'match_id'=c->>'match_id') then
       eligible:=eligible||jsonb_build_array(c);
     end if;
   end loop;
 end if;
 if failed then eligible:='[]';end if;
 complete:=not failed and coalesce(p_scans#>'{v2,complete}'='true'::jsonb,false);
 update dfl_sync_private.jobs set last_scan_at=stamp,token=gen_random_uuid(),lease=null,lease_until=null,
   candidates=eligible,scans=case when failed then j.scans else p_scans end where fixture_id=p_fixture;
 if complete and jsonb_array_length(eligible)=1 then
   perform dfl_sync_private.attach(p_season,p_fixture,eligible->0->>'match_id',null);
   return 'linked';
 end if;
 status_text:=case when jsonb_array_length(eligible)>1 then 'candidates'
                  when failed or p_scans#>>'{v2,reason}' in ('list_request_failed','detail_request_failed','missing_search_identity') then 'failed'
                  when complete then 'no_match' else 'incomplete' end;
 if status_text='candidates' then retry:=null;
 elsif status_text='incomplete' and stamp<j.registered_at+interval '24 hours' and p_scans#>>'{v2,continue_next_cron}'='true' then
   retry:=date_trunc('minute',stamp)+interval '1 minute';
 elsif j.resume_due_at>stamp then retry:=j.resume_due_at;
 elsif j.attempt<7 and stamp<j.registered_at+interval '24 hours' then
   j.attempt:=j.attempt+1;
   while j.attempt<7 and j.registered_at+make_interval(mins=>delays[j.attempt+1])<=stamp loop
     j.attempt:=j.attempt+1;
   end loop;
   retry:=greatest(stamp,j.registered_at+make_interval(mins=>delays[j.attempt+1]));
 end if;
 update dfl_sync_private.jobs set state=status_text,due_at=retry,attempt=j.attempt,
  resume_due_at=case when status_text='incomplete' and p_scans#>>'{v2,continue_next_cron}'='true' then j.resume_due_at end
 where fixture_id=p_fixture;
 return status_text;
end $$;

create function public.dfl_official_jobs(p_season integer) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select from public.league_admins where user_id=auth.uid()) then raise exception 'ADMIN_REQUIRED' using errcode='42501';end if;
 return coalesce((select jsonb_agg(jsonb_build_object(
   'fixture_id',j.fixture_id,'token',j.token,'version_at',j.version_at,
   'state',case when j.state='running' and j.lease_until<=now() then 'failed' else j.state end,
   'last_scan_at',j.last_scan_at,'retry_at',case when j.lease_until is not null then j.lease_until else j.due_at end,
   'candidates',case when j.state='candidates' then (select jsonb_agg(jsonb_build_object('match_id',v->>'match_id','match_date',v->>'match_date'))
     from jsonb_array_elements(j.candidates) v where not exists(select from public.dfl_official_reserved_ids(array[v->>'match_id']))) end))
   from dfl_sync_private.jobs j where j.season_id=p_season),'[]');
end $$;

create function public.dfl_request_official(p_season integer,p_fixture bigint,p_token uuid,p_match text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare j dfl_sync_private.jobs%rowtype; stamp timestamptz; ver timestamptz;
begin
 if not exists(select from public.league_admins where user_id=auth.uid()) then raise exception 'ADMIN_REQUIRED' using errcode='42501';end if;
 perform 1 from public.v144_seasons where season_id=p_season and season_id>4 and status in ('active','playoffs') for share;
 if not found then raise exception 'STALE_SEASON';end if;
 select updated_at into strict ver from public.v144_matches where season_id=p_season and id=p_fixture and home_score is not null for update;
 select * into j from dfl_sync_private.jobs where season_id=p_season and fixture_id=p_fixture and token=p_token and version_at=ver for update;
 if not found or j.state='linked' then raise exception 'STALE_FIXTURE';end if;
 stamp:=clock_timestamp();
 if j.lease_until>stamp then raise exception 'LOOKUP_BUSY';end if;
 if p_match is not null then
   if j.state<>'candidates' then raise exception 'UNVERIFIED_CANDIDATE';end if;
   perform dfl_sync_private.attach(p_season,p_fixture,p_match,auth.uid());
 else
   if j.requested_at>stamp-interval '1 minute' then raise exception 'LOOKUP_BUSY';end if;
   update dfl_sync_private.jobs set state='queued',requested_at=stamp,due_at=stamp,token=gen_random_uuid(),
    resume_due_at=case when j.due_at>stamp then j.due_at end,
    lease=null,lease_until=null,candidates='[]' where fixture_id=p_fixture;
   begin perform dfl_awards_private.kick_s4_sync();
   exception when others then raise warning 'Dispatch deferred: %',sqlstate;end;
 end if;
 return true;
end $$;
revoke all on all functions in schema dfl_sync_private from public,anon,authenticated,service_role;
revoke all on function public.dfl_claim_official(),public.dfl_finish_official(integer,bigint,uuid,jsonb,jsonb),
 public.dfl_official_jobs(integer),public.dfl_request_official(integer,bigint,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.dfl_claim_official(),public.dfl_finish_official(integer,bigint,uuid,jsonb,jsonb) to service_role;
grant execute on function public.dfl_official_jobs(integer),public.dfl_request_official(integer,bigint,uuid,text) to authenticated;
commit;
