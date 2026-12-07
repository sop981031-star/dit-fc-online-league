create table dfl_awards_private.s4_sync_jobs (
 fixture_id bigint primary key references public.v144_matches(id) on delete cascade,
 registered_at timestamptz not null,
 attempt integer not null default 0,
 due_at timestamptz,
 lease uuid,
 lease_until timestamptz,
 state text not null default 'pending' check(state in ('pending','review','linked')),
 candidates jsonb not null default '[]',
 scans jsonb not null default '{}'
);
revoke all on dfl_awards_private.s4_sync_jobs from public,anon,authenticated;

alter table public.dfl_s4_cup_details add column match_date timestamptz;
alter table public.league_nexon_fixture_links_v1296 alter column verified_by drop not null;
create or replace view dfl_awards_private.s4_verified_details as  with links as (
 select m.id,l.match_id,l.player_a,l.player_b,l.score_a,l.score_b,l.match_stats,l.match_date
 from public.v144_matches m join public.league_nexon_fixture_links_v1296 l
 on m.season_id=l.season_id and m.phase='regular' and m.season_id=4
 and ((m.home=l.player_a and m.away=l.player_b) or (m.home=l.player_b and m.away=l.player_a))
 join public.v144_seasons se on se.season_id=m.season_id and l.match_date>=se.started_at
 union all
 select fixture_id,match_id,player_a,player_b,score_a,score_b,c.match_stats,coalesce(c.match_date,(select max(s.match_date) from public.league_preseason_matches_v1298 s where s.match_id=c.match_id)) from public.dfl_s4_cup_details c
 ), unique_links as (
 select l.*,count(*) over(partition by match_id) as uses,count(*) over(partition by id) as options from links l
 ), verified as (
 select l.* from unique_links l join public.v144_matches m using(id)
 where uses=1 and options=1 and m.season_id=4 and
 ((m.home=l.player_a and m.away=l.player_b and m.home_score=l.score_a and m.away_score=l.score_b)
 or (m.home=l.player_b and m.away=l.player_a and m.home_score=l.score_b and m.away_score=l.score_a))
 ) select * from verified;

-- The scheduled job and the score trigger share the existing cron endpoint and Vault secret.
create function dfl_awards_private.kick_s4_sync() returns void
language plpgsql security definer set search_path='' as $$
declare endpoint text;
begin
 if not exists(select 1 from cron.job where jobname='dit-official-smart-sync-v1' and active) then return; end if;
 if not exists(select 1 from dfl_awards_private.s4_sync_jobs where state='pending'
  and due_at<=clock_timestamp() and (lease_until is null or lease_until<=clock_timestamp())) then return; end if;
 if exists(select 1 from dfl_awards_private.s4_sync_jobs where lease_until>clock_timestamp()) then return; end if;
 select substring(command from 'url\s*:=\s*''([^'']+)''')
 into endpoint from cron.job where jobname='dit-friendly-daily-v1301';
 if endpoint is null then raise exception 'Friendly sync endpoint not configured'; end if;
 perform net.http_post(url:=endpoint,
 headers:=jsonb_build_object('Content-Type','application/json','x-friendly-sync-secret',
 (select decrypted_secret from vault.decrypted_secrets where name='friendly_sync_token_v1301')),
 body:='{"mode":"official"}'::jsonb,timeout_milliseconds:=65000);
end $$;

create function dfl_awards_private.queue_s4_sync() returns trigger
language plpgsql security definer set search_path='' as $$
declare registered timestamptz:=clock_timestamp();
begin
 delete from dfl_awards_private.s4_sync_jobs where fixture_id=new.id;
 if new.home_score is not null and new.away_score is not null
  and not exists(select 1 from dfl_awards_private.s4_verified_details where id=new.id) then
  insert into dfl_awards_private.s4_sync_jobs(fixture_id,registered_at,due_at)
  values(new.id,registered,registered);
  -- pg_net delivers after the score transaction commits. Cron recovers a failed dispatch.
  begin
   perform dfl_awards_private.kick_s4_sync();
  exception when others then
   raise warning 'Official sync dispatch deferred to cron: %',sqlstate;
  end;
 end if;
 return new;
end $$;
create trigger dfl_s4_sync_on_score after update of home_score,away_score on public.v144_matches
for each row when (new.season_id=4 and
 (old.home_score is distinct from new.home_score or old.away_score is distinct from new.away_score))
execute function dfl_awards_private.queue_s4_sync();

create function public.dfl_s4_claim_sync() returns jsonb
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
 order by q.due_at,q.fixture_id limit 1 for update skip locked;
 if not found then return null; end if;
 update dfl_awards_private.s4_sync_jobs set lease=gen_random_uuid(),lease_until=now()+interval '2 minutes'
 where fixture_id=target returning * into j;
 select to_jsonb(j)||jsonb_build_object('home',m.home,'away',m.away,'home_score',m.home_score,
 'away_score',m.away_score,'started_at',s.started_at,'home_ouid',a.ouid,'away_ouid',b.ouid,
 'prior_ids',coalesce((select jsonb_agg(f.match_id) from public.league_preseason_matches_v1298 f
    where f.match_type=40 and f.created_at<j.registered_at
    and f.match_date>=j.registered_at-interval '3 hours'
    and ((f.player_a=m.home and f.player_b=m.away) or (f.player_b=m.home and f.player_a=m.away))), '[]'))
 into result from public.v144_matches m join public.v144_seasons s using(season_id)
 left join public.league_nexon_accounts_v1290 a on a.player_name=m.home
 left join public.league_nexon_accounts_v1290 b on b.player_name=m.away where m.id=j.fixture_id;
 return result;
end $$;

-- Both paths lock the official fixture before the sync row, the same order as score changes.
create function dfl_awards_private.link_s4_sync(p_fixture bigint,p_match text) returns boolean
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
 if lifecycle='completed' or started is null or match_time<started or
    match_time<j.registered_at-interval '3 hours' or match_time>j.registered_at+interval '30 seconds' or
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

create function public.dfl_s4_finish_sync(p_fixture bigint,p_lease uuid,p_candidates jsonb,p_scans jsonb,p_match text default null)
returns text language plpgsql security definer set search_path='' as $$
declare j dfl_awards_private.s4_sync_jobs%rowtype;
 delays int[]:=array[0,30,60,90,120,180,360,1440]; next_attempt integer; next_due timestamptz;
begin
 perform 1 from public.v144_seasons where season_id=4 for share;
 perform 1 from public.v144_matches where id=p_fixture for update;
 select * into j from dfl_awards_private.s4_sync_jobs where fixture_id=p_fixture and lease=p_lease and lease_until>now() for update;
 if not found then return 'cancelled'; end if;
 if exists(select 1 from dfl_awards_private.s4_verified_details where id=p_fixture) then
  update dfl_awards_private.s4_sync_jobs set state='linked',due_at=null,lease=null,lease_until=null,scans='{}',candidates='[]' where fixture_id=p_fixture;
  return 'linked';
 end if;
 select coalesce(jsonb_agg(c order by c->>'match_date' desc),'[]') into p_candidates
 from jsonb_array_elements(p_candidates) c
 where not exists(select 1 from public.league_nexon_fixture_links_v1296 where match_id=c->>'match_id')
   and not exists(select 1 from public.dfl_s4_cup_details where match_id=c->>'match_id');
 update dfl_awards_private.s4_sync_jobs set candidates=p_candidates,scans=p_scans where fixture_id=p_fixture;
 if p_match is not null and dfl_awards_private.link_s4_sync(p_fixture,p_match) then return 'linked'; end if;
 next_attempt:=j.attempt+1;
 -- After an outage, skip elapsed intermediate slots instead of issuing bursts.
 while next_attempt<7 and j.registered_at+make_interval(mins=>delays[next_attempt+1])<=now() loop
  next_attempt:=next_attempt+1;
 end loop;
 if j.attempt=7 or now()>=j.registered_at+interval '24 hours' or jsonb_array_length(p_candidates)>1 then
  update dfl_awards_private.s4_sync_jobs set state='review',due_at=null,lease=null,lease_until=null,scans='{}' where fixture_id=p_fixture;
  return 'review';
 end if;
 next_due:=greatest(now(),j.registered_at+make_interval(mins=>delays[next_attempt+1]));
 update dfl_awards_private.s4_sync_jobs set attempt=next_attempt,due_at=next_due,lease=null,lease_until=null where fixture_id=p_fixture;
 return 'pending';
end $$;

create function public.dfl_s4_sync_candidates(p_fixture bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select 1 from public.league_admins where user_id=auth.uid()) then raise exception 'ADMIN_REQUIRED' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('match_id',c->'match_id','match_date',c->'match_date',
 'shots_a',c#>'{match_stats,a,shoot_total}','shots_b',c#>'{match_stats,b,shoot_total}',
 'possession_a',c#>'{match_stats,a,possession}','possession_b',c#>'{match_stats,b,possession}') order by c->>'match_date' desc)
 from dfl_awards_private.s4_sync_jobs j cross join lateral jsonb_array_elements(j.candidates) c
 where j.fixture_id=p_fixture), '[]'::jsonb);
end $$;
create function public.dfl_s4_confirm_sync(p_fixture bigint,p_match text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.league_admins where user_id=auth.uid()) then raise exception 'ADMIN_REQUIRED' using errcode='42501'; end if;
 return dfl_awards_private.link_s4_sync(p_fixture,p_match);
end $$;

create function public.dfl_s4_sync_status() returns table(fixture_id bigint,sync_state text,played_at timestamptz,played_at_kst text)
language sql stable security definer set search_path='' as $$
 select m.id,case when v.id is not null then 'linked' when q.state='pending' then 'pending' else 'review' end,
 v.match_date,to_char(v.match_date at time zone 'Asia/Seoul','YYYY-MM-DD"T"HH24:MI:SS"+09:00"')
 from public.v144_matches m left join dfl_awards_private.s4_sync_jobs q on q.fixture_id=m.id
 left join dfl_awards_private.s4_verified_details v on v.id=m.id
 where m.season_id=4 and m.home_score is not null and m.away_score is not null order by m.id
$$;
revoke all on function dfl_awards_private.kick_s4_sync(),dfl_awards_private.queue_s4_sync(),dfl_awards_private.link_s4_sync(bigint,text) from public,anon,authenticated;
revoke all on function public.dfl_s4_claim_sync(),public.dfl_s4_finish_sync(bigint,uuid,jsonb,jsonb,text),
 public.dfl_s4_sync_status(),public.dfl_s4_sync_candidates(bigint),public.dfl_s4_confirm_sync(bigint,text) from public,anon,authenticated;
grant execute on function public.dfl_s4_claim_sync(),public.dfl_s4_finish_sync(bigint,uuid,jsonb,jsonb,text) to service_role;
grant execute on function public.dfl_s4_sync_status() to anon,authenticated;
grant execute on function public.dfl_s4_sync_candidates(bigint),public.dfl_s4_confirm_sync(bigint,text) to authenticated;

-- Keep the friendly cache exclusion in sync for both types of official links.
create trigger dfl_s4_cup_friendly_exclusion after insert or update of match_id or delete on public.dfl_s4_cup_details
for each row execute function public.v1301_flag_official_link();

create function public.dfl_official_reserved_ids(p_ids text[]) returns table(match_id text)
language sql stable security definer set search_path='' as $$
 select l.match_id from public.league_nexon_fixture_links_v1296 l where l.match_id=any(p_ids)
 union select c.match_id from public.dfl_s4_cup_details c where c.match_id=any(p_ids)
$$;
revoke all on function public.dfl_official_reserved_ids(text[]) from public,anon,authenticated;
grant execute on function public.dfl_official_reserved_ids(text[]) to service_role;
