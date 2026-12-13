-- DFL 2.0 hotfix. Review only. No account seed or scheduler changes.
begin;
create schema dfl_coach_private;
revoke all on schema dfl_coach_private from public,anon,authenticated,service_role;
create table dfl_coach_private.extra(
 id uuid primary key default gen_random_uuid(), player_name text not null, nickname text not null,
 ouid text not null unique check(length(ouid)>0 and ouid=btrim(ouid)),
 active boolean not null default true, changed_at timestamptz not null default clock_timestamp(), actor uuid not null
);
create table dfl_coach_private.appearances(
 match_id text not null,player_name text not null,ouid text not null,primary key(match_id,player_name)
);
create unique index dfl_primary_identity on public.league_nexon_accounts_v1290(ouid) where ouid is not null and ouid<>'';
create view dfl_coach_private.active as
 select player_name,ouid from public.league_nexon_accounts_v1290 where nullif(ouid,'') is not null
 union all select e.player_name,e.ouid from dfl_coach_private.extra e where active and exists(
   select from public.league_nexon_accounts_v1290 a where a.player_name=e.player_name and nullif(a.ouid,'') is not null);
create function public.dfl_active_coaches() returns table(player_name text,ouid text)
language sql stable security definer set search_path='' as $$select * from dfl_coach_private.active$$;

-- Both ownership paths take the same lock. Inactive IDs remain reserved.
create function dfl_coach_private.protect_primary() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' and (old.player_name,old.ouid) is not distinct from (new.player_name,new.ouid) then return new;end if;
 perform pg_advisory_xact_lock(127314409);
 if tg_op<>'INSERT' and exists(select from dfl_coach_private.extra where player_name=old.player_name and active)
 then raise exception 'ACTIVE_EXTRA_EXISTS';end if;
 if tg_op='DELETE' then return old;end if;
 if exists(select from dfl_coach_private.extra where ouid=new.ouid) then raise exception 'OUID_RESERVED';end if;
 return new;
end $$;
create trigger protect_coach_identity before insert or update of player_name,ouid or delete on public.league_nexon_accounts_v1290
 for each row execute function dfl_coach_private.protect_primary();

create function public.dfl_extra_coach(p_actor uuid,p_action text,p_player text default null,p_nickname text default null,
 p_ouid text default null,p_id uuid default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare owner_name text; existing dfl_coach_private.extra%rowtype;
begin
 if not exists(select from public.league_admins where user_id=p_actor) then raise exception 'ADMIN_REQUIRED';end if;
 if p_action='list' then
  return jsonb_build_object('primary',(select coalesce(jsonb_agg(jsonb_build_object('player',player_name,'nickname',nickname)
    order by player_name),'[]') from public.league_nexon_accounts_v1290 where nullif(ouid,'') is not null),
   'extra',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'player',player_name,'nickname',nickname,'active',active)
   order by player_name,nickname),'[]') from dfl_coach_private.extra));
 end if;
 perform pg_advisory_xact_lock(127314409);
 if p_action in ('verify','add') then
  if nullif(btrim(p_ouid),'') is null or nullif(btrim(p_nickname),'') is null or
   not exists(select from public.league_nexon_accounts_v1290 where player_name=p_player and nullif(ouid,'') is not null)
   then raise exception 'IDENTITY_REQUIRED';end if;
  select * into existing from dfl_coach_private.extra where ouid=p_ouid;
  if exists(select from public.league_nexon_accounts_v1290 where ouid=p_ouid) or
     (existing.id is not null and (existing.player_name<>p_player or existing.active)) then raise exception 'OUID_RESERVED';end if;
  if p_action='verify' then return jsonb_build_object('nickname',p_nickname,'player',p_player);end if;
  owner_name:=p_player;
  insert into dfl_coach_private.extra(player_name,nickname,ouid,actor) values(p_player,p_nickname,p_ouid,p_actor)
   on conflict(ouid) do update set active=true,nickname=excluded.nickname,actor=p_actor,changed_at=clock_timestamp(),id=gen_random_uuid();
 elsif p_action='disable' then
  update dfl_coach_private.extra set active=false,actor=p_actor,changed_at=clock_timestamp()
   where id=p_id and active returning player_name into strict owner_name;
 else raise exception 'INVALID_ACTION';end if;
 -- Drop old leases and candidate lists, never touch verified fixtures or closed seasons.
 update dfl_awards_private.s4_sync_jobs j set scans='{}',candidates='[]',lease=null,lease_until=null,
  state='pending',due_at=clock_timestamp(),resume_due_at=null
 from public.v144_matches m join public.v144_seasons s using(season_id)
 where m.id=j.fixture_id and m.season_id=4 and s.status in ('active','playoffs')
 and owner_name in(m.home,m.away) and j.state<>'linked' and m.home_score is not null
 and not exists(select from dfl_awards_private.s4_verified_details v where v.id=m.id);
 return jsonb_build_object('player',owner_name);
end $$;

create function public.dfl_save_friendly(p_stats jsonb,p_left text,p_right text) returns boolean
language plpgsql security definer set search_path='' as $$
declare mid text:=p_stats->>'match_id';a text:=p_stats->>'player_a';b text:=p_stats->>'player_b';
begin
 perform pg_advisory_xact_lock(127314409);
 perform pg_advisory_xact_lock(hashtextextended('dfl-s4-official:'||mid,0));
 if a=b or p_left=p_right or p_stats->>'match_type' is distinct from '40'
 or not exists(select from dfl_coach_private.active where player_name=a and ouid=p_left)
 or not exists(select from dfl_coach_private.active where player_name=b and ouid=p_right)
 or exists(select from public.dfl_official_reserved_ids(array[mid])) then return false;end if;
 if exists(select from dfl_coach_private.extra where ouid=p_left) then
  p_stats:=jsonb_set(p_stats,'{a,extra_coach}','true');
 end if;
 if exists(select from dfl_coach_private.extra where ouid=p_right) then
  p_stats:=jsonb_set(p_stats,'{b,extra_coach}','true');
 end if;
 insert into public.league_preseason_matches_v1298(match_id,match_date,match_type,player_a,player_b,score_a,score_b,match_stats,source,verified_by)
 values(mid,(p_stats->>'match_date')::timestamptz,40,a,b,(p_stats#>>'{a,goals}')::int,(p_stats#>>'{b,goals}')::int,p_stats,'auto',null)
 on conflict do nothing;
 return found;
end $$;
revoke all on all tables in schema dfl_coach_private from public,anon,authenticated,service_role;
revoke all on all functions in schema dfl_coach_private from public,anon,authenticated,service_role;
revoke all on function public.dfl_active_coaches(),public.dfl_extra_coach(uuid,text,text,text,text,uuid),public.dfl_save_friendly(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.dfl_active_coaches(),public.dfl_extra_coach(uuid,text,text,text,text,uuid),public.dfl_save_friendly(jsonb,text,text) to service_role;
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
 'away_score',m.away_score,'started_at',s.started_at,'home_ouid',a.ouid,'away_ouid',b.ouid,
 'home_extra',(select jsonb_agg(ouid order by ouid) from dfl_coach_private.extra where player_name=m.home and active),
 'away_extra',(select jsonb_agg(ouid order by ouid) from dfl_coach_private.extra where player_name=m.away and active))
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
    not exists(select 1 from dfl_coach_private.active where player_name=m.home and ouid=c->>'home_ouid') or
    not exists(select 1 from dfl_coach_private.active where player_name=m.away and ouid=c->>'away_ouid') then return false; end if;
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
 insert into dfl_coach_private.appearances values(p_match,m.home,c->>'home_ouid'),(p_match,m.away,c->>'away_ouid')
 on conflict(match_id,player_name) do update set ouid=excluded.ouid;
 update public.league_preseason_matches_v1298 set excluded_official=true where match_id=p_match and excluded_official is distinct from true;
 update dfl_awards_private.s4_sync_jobs set state='linked',due_at=null,lease=null,lease_until=null,scans='{}',candidates='[]'
 where fixture_id=p_fixture;
 return true;
exception when unique_violation then return false;
end $$;

create or replace function public.dfl_s4_yashin_raw_targets() returns table(fixture_id bigint,match_id text,ouid_a text,ouid_b text)
language sql stable security definer set search_path='' as $$
  select m.id,v.match_id,coalesce(ha.ouid,a.ouid),coalesce(hb.ouid,b.ouid)
  from dfl_awards_private.s4_verified_details v
  join public.v144_matches m on m.id=v.id and m.season_id=4 and m.phase='regular'
  join public.league_nexon_accounts_v1290 a on a.player_name=v.player_a
  join public.league_nexon_accounts_v1290 b on b.player_name=v.player_b
  left join dfl_coach_private.appearances ha on ha.match_id=v.match_id and ha.player_name=v.player_a
  left join dfl_coach_private.appearances hb on hb.match_id=v.match_id and hb.player_name=v.player_b
  where not exists(select 1 from dfl_awards_private.s4_yashin_raw_matches r where r.match_id=v.match_id)
  order by m.id
$$;
create or replace function public.dfl_s4_yashin_backfill_targets() returns table(
  fixture_id bigint,match_id text,player_a text,player_b text,score_a integer,score_b integer,ouid_a text,ouid_b text
)
language sql stable security definer set search_path='' as $$
  select m.id,v.match_id,v.player_a,v.player_b,v.score_a,v.score_b,coalesce(ha.ouid,a.ouid),coalesce(hb.ouid,b.ouid)
  from dfl_awards_private.s4_verified_details v
  join public.v144_matches m on m.id=v.id and m.season_id=4 and m.phase='regular'
  left join public.league_nexon_accounts_v1290 a on a.player_name=v.player_a
  left join public.league_nexon_accounts_v1290 b on b.player_name=v.player_b
  left join dfl_coach_private.appearances ha on ha.match_id=v.match_id and ha.player_name=v.player_a
  left join dfl_coach_private.appearances hb on hb.match_id=v.match_id and hb.player_name=v.player_b
  where exists(select 1 from dfl_awards_private.s4_yashin_sides s where s.fixture_id=m.id and s.gks is null)
  order by m.id
$$;
create or replace view dfl_awards_private.s4_advanced_sides as
select v.id fixture_id, v.match_id, v.match_date, t.owner,
       coalesce(captured.players, archived.players) players
from dfl_awards_private.s4_verified_details v
join public.v144_matches m on m.id=v.id and m.season_id=4
  and m.phase in ('regular','ucl','uel','supercup')
cross join lateral (values
  (v.player_a,v.player_b,v.score_a,v.score_b),
  (v.player_b,v.player_a,v.score_b,v.score_a)
) t(owner,opponent,gf,ga)
left join dfl_awards_private.s4_advanced_sources captured
  on (captured.match_id,captured.owner,captured.opponent,captured.score_for,captured.score_against)=
     (v.match_id,t.owner,t.opponent,t.gf,t.ga)
left join dfl_awards_private.s4_yashin_raw_matches raw
  on captured.match_id is null and (raw.fixture_id,raw.match_id)=(v.id,v.match_id)
  and raw.payload->>'matchId'=v.match_id and raw.payload->'matchType'='40'::jsonb
left join public.league_nexon_accounts_v1290 account on account.player_name=t.owner and raw.match_id is not null
left join dfl_coach_private.appearances h on h.match_id=v.match_id and h.player_name=t.owner
left join lateral (
  select jsonb_agg(side->'player')->0 players
  from jsonb_array_elements(case when jsonb_typeof(raw.payload->'matchInfo')='array'
    then raw.payload->'matchInfo' else '[]'::jsonb end) side
  where side->>'ouid'=coalesce(h.ouid,account.ouid) and side#>>'{shoot,goalTotal}'=t.gf::text
    and side#>'{matchDetail,matchEndType}'='0'::jsonb
    and jsonb_typeof(side->'player')='array'
  having count(*)=1
) archived on true
where v.player_a<>v.player_b;
create or replace function public.dfl_s4_match_detail(p_fixture bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'match_id',v.match_id,'match_date',v.match_date,'player_a',v.player_a,'player_b',v.player_b,
    'score_a',v.score_a,'score_b',v.score_b,
    'goal_timeline',dfl_awards_private.s4_match_timeline(
      coalesce(nullif(v.match_stats#>'{a,timeline_source}','null'::jsonb),original.a),
      coalesce(nullif(v.match_stats#>'{b,timeline_source}','null'::jsonb),original.b),
      v.score_a,v.score_b
    ),'match_stats',(
      select jsonb_object_agg(side.key,jsonb_build_object(
        'goals',s->'goals','possession',s->'possession','shoot_total',s->'shoot_total',
        'shoot_effective',s->'shoot_effective','pass_total',s->'pass_total',
        'pass_success',s->'pass_success','players',(
          select jsonb_agg(
            jsonb_build_object('sp_id',p->'sp_id','sp_position',p->'sp_position','sp_grade',p->'sp_grade',
              'goals',p->'goals','assists',p->'assists','rating',p->'rating')
            || case when y.fixture_id is not null and p->'sp_position'='0'::jsonb then
              jsonb_build_object('saves',(
                -- A repeated card ID makes attribution ambiguous. Keep a known zero as zero.
                select jsonb_agg(gk->'defending')->0
                from jsonb_array_elements(coalesce(y.gks,'[]'::jsonb)) gk
                where gk->'sp_id'=p->'sp_id'
                having count(*)=1
                  and bool_and(jsonb_typeof(gk->'defending')='number' and gk->>'defending' ~ '^[0-9]{1,9}$')
              ))
            else '{}'::jsonb end order by n
          )
          from jsonb_array_elements(case when jsonb_typeof(s->'players')='array'
            then s->'players' else '[]'::jsonb end) with ordinality a(p,n)
        )
      ))
      from (values ('a',v.player_a,v.match_stats->'a'),('b',v.player_b,v.match_stats->'b')) side(key,owner,s)
      left join dfl_awards_private.s4_yashin_sides y
        on (y.fixture_id,y.match_id,y.owner)=(v.id,v.match_id,side.owner)
    )
  )
  from dfl_awards_private.s4_verified_details v
  left join dfl_awards_private.s4_yashin_raw_matches raw
    on (raw.fixture_id,raw.match_id)=(v.id,v.match_id)
  left join lateral (
    select jsonb_agg(s) filter(where s->>'ouid'=coalesce(ha.ouid,a.ouid) and s#>>'{shoot,goalTotal}'=v.score_a::text)->0 a,
      jsonb_agg(s) filter(where s->>'ouid'=coalesce(hb.ouid,b.ouid) and s#>>'{shoot,goalTotal}'=v.score_b::text)->0 b
    from jsonb_array_elements(raw.payload->'matchInfo') s
    left join public.league_nexon_accounts_v1290 a on a.player_name=v.player_a
    left join public.league_nexon_accounts_v1290 b on b.player_name=v.player_b
    left join dfl_coach_private.appearances ha on ha.match_id=v.match_id and ha.player_name=v.player_a
    left join dfl_coach_private.appearances hb on hb.match_id=v.match_id and hb.player_name=v.player_b
    where coalesce(ha.ouid,a.ouid)<>coalesce(hb.ouid,b.ouid)
    having count(*)=2
  ) original on true
  where v.id=p_fixture
$$;

commit;
