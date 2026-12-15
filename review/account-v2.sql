-- Apply once after multi-account and official-sync. No automatic identity backfill.
begin;
create table dfl_coach_private.events(
 seq bigint generated always as identity primary key, at_time timestamptz not null default clock_timestamp(),
 actor uuid not null, player text not null, action text not null, before_state jsonb not null, after_state jsonb not null);
create table dfl_coach_private.permit(
 tx bigint primary key, player text not null, target text not null, nickname text not null);
revoke all on dfl_coach_private.events,dfl_coach_private.permit from public,anon,authenticated,service_role;

create function dfl_coach_private.identity_guard() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then raise exception 'IDENTITY_REVIEW'; end if;
 if (old.player_name,old.ouid,old.nickname) is not distinct from (new.player_name,new.ouid,new.nickname) then return new;end if;
 if old.player_name is distinct from new.player_name or not exists(select from dfl_coach_private.permit
   where tx=txid_current() and player=old.player_name and target=new.ouid and nickname=new.nickname)
 then raise exception 'IDENTITY_REVIEW';end if;
 return new;
end $$;
create trigger v2_guard before update or delete on public.league_nexon_accounts_v1290
 for each row execute function dfl_coach_private.identity_guard();
-- V1 still rejects cross-owner collisions. Swap removes the promoted row inside the same transaction.
create or replace function dfl_coach_private.protect_primary() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(127314409);
 if tg_op<>'DELETE' and exists(select from dfl_coach_private.extra where ouid=new.ouid)
 then raise exception 'OUID_RESERVED';end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
-- V1 may retry an identical appearance. Never remap an existing identity.
create function dfl_coach_private.preserve() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' and old is not distinct from new then return old; end if;
 raise exception 'IDENTITY_HISTORY_LOCKED';
end $$;
create trigger lock_appearance before update or delete on dfl_coach_private.appearances
 for each row execute function dfl_coach_private.preserve();
create trigger lock_coach_log before update or delete on dfl_coach_private.events
 for each row execute function dfl_coach_private.preserve();

create function dfl_coach_private.snapshot(p text) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('primary',(select jsonb_build_array(ouid,nickname) from public.league_nexon_accounts_v1290 where player_name=p),
 'extras',(select jsonb_agg(to_jsonb(e) order by ouid) from dfl_coach_private.extra e where player_name=p))
$$;

-- Only stored appearances or the P05 verified raw candidate establish attribution.
create view dfl_coach_private.evidence as
 select m.season_id,m.id,t.player,t.ouid,v.match_id
 from public.v144_matches m left join dfl_sync_private.verified v on (v.season_id,v.fixture_id)=(m.season_id,m.id)
 left join dfl_sync_private.links l on l.fixture_id=v.fixture_id
 cross join lateral (values (m.home,l.source->>'home_ouid',m.home_score),(m.away,l.source->>'away_ouid',m.away_score)) t(player,ouid,goals)
 where m.season_id>4 and m.home_score is not null and l.source#>>'{raw,matchId}'=v.match_id
 and exists(select from jsonb_array_elements(l.source#>'{raw,matchInfo}') r
   where r->>'ouid'=t.ouid and r#>>'{shoot,goalTotal}'=t.goals::text)
 union all
 select 4,v.id,a.player_name,a.ouid,v.match_id from dfl_awards_private.s4_verified_details v
 join dfl_coach_private.appearances a on a.match_id=v.match_id and a.player_name in(v.player_a,v.player_b);

create view dfl_coach_private.review as
 select m.season_id,m.id,t.player from public.v144_matches m
 cross join lateral (values(m.home),(m.away)) t(player)
 where (m.home_score is not null or m.away_score is not null) and not exists(
 select from dfl_coach_private.evidence e where e.player=t.player and e.season_id=m.season_id and e.id=m.id
 and (exists(select from public.league_nexon_accounts_v1290 p where p.player_name=e.player and p.ouid=e.ouid)
 or exists(select from dfl_coach_private.extra x where x.player_name=e.player and x.ouid=e.ouid)))
 union all
 select l.season_id,null::bigint,t.player from public.league_nexon_fixture_links_v1296 l
 cross join lateral (values(l.player_a),(l.player_b)) t(player) where l.season_id<4
 union
 select a.season_id,null::bigint,t.player from (
   select season_id,to_jsonb(old)->'snapshot' snapshot from public.league_season_archives_v124 old
   union all select season_id,to_jsonb(modern)->'snapshot' from public.v144_archives modern
 ) a
 cross join lateral jsonb_array_elements(to_jsonb(a)#>'{snapshot,matches}') g
 cross join lateral (values(g->>'a'),(g->>'b')) t(player)
 where (g->>'sa' is not null or g->>'sb' is not null) and t.player is not null
 and (a.season_id<4 or not exists (
   select from public.v144_matches m where m.season_id=a.season_id
   and (m.home,m.away,m.phase,m.slot)=(g->>'a',g->>'b',g->>'phase',g->>'slot')
   and m.home_score::text=g->>'sa' and m.away_score::text=g->>'sb'
 ));
revoke all on dfl_coach_private.review,dfl_coach_private.evidence from public,anon,authenticated,service_role;

alter function public.dfl_extra_coach(uuid,text,text,text,text,uuid) set schema dfl_coach_private;
revoke all on function dfl_coach_private.dfl_extra_coach(uuid,text,text,text,text,uuid) from public,anon,authenticated,service_role;
create function public.dfl_extra_coach(p_actor uuid,p_action text,p_player text default null,p_nickname text default null,
 p_ouid text default null,p_id uuid default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare previous public.league_nexon_accounts_v1290%rowtype; target dfl_coach_private.extra%rowtype;
 prior jsonb; result jsonb; who text:=p_player;
begin
 if not exists(select from public.league_admins where user_id=p_actor) then raise exception 'ADMIN_REQUIRED';end if;
 perform pg_advisory_xact_lock(127314409);
 if p_action='list' then
   return dfl_coach_private.dfl_extra_coach(p_actor,'list')||jsonb_build_object(
   'review',coalesce((select jsonb_agg(to_jsonb(r)) from dfl_coach_private.review r),'[]'),
   'history',coalesce((select jsonb_agg(to_jsonb(z)) from
    (select player,action,at_time from dfl_coach_private.events order by seq desc limit 50) z),'[]'));
 end if;
 if p_action='disable' then select player_name into strict who from dfl_coach_private.extra where id=p_id;end if;
 prior:=dfl_coach_private.snapshot(who);
 if p_action in ('promote','rename') then
   select * into strict previous from public.league_nexon_accounts_v1290 where player_name=who for update;
   if nullif(btrim(p_nickname),'') is null or nullif(p_ouid,'') is null then raise exception 'IDENTITY_REQUIRED';end if;
   if p_action='promote' then
     select * into strict target from dfl_coach_private.extra where id=p_id and player_name=who and active
      and ouid=p_ouid and nickname=p_nickname for update;
     if exists(select from dfl_coach_private.review where player=who) then raise exception 'IDENTITY_REVIEW';end if;
     delete from dfl_coach_private.extra where id=p_id;
   elsif previous.ouid is distinct from p_ouid then
     update dfl_coach_private.extra set nickname=p_nickname,actor=p_actor,changed_at=clock_timestamp()
       where player_name=who and ouid=p_ouid and active;
     if not found then raise exception 'IDENTITY_MISMATCH';end if;
   end if;
   if p_action='promote' or previous.ouid=p_ouid then
     insert into dfl_coach_private.permit values(txid_current(),who,p_ouid,p_nickname);
     update public.league_nexon_accounts_v1290 set ouid=p_ouid,nickname=p_nickname,
      level=case when p_action='promote' then null else previous.level end,
      synced_at=clock_timestamp(),updated_at=clock_timestamp() where player_name=who;
     delete from dfl_coach_private.permit where tx=txid_current();
   end if;
   if p_action='promote' then
     -- Retain the previous primary as an active extra, including V1 lease invalidation.
     perform dfl_coach_private.dfl_extra_coach(p_actor,'add',who,previous.nickname,previous.ouid);
   end if;
   result:=jsonb_build_object('player',who);
 else
   result:=dfl_coach_private.dfl_extra_coach(p_actor,p_action,p_player,p_nickname,p_ouid,p_id);
 end if;
 if p_action<>'verify' then
  insert into dfl_coach_private.events(actor,player,action,before_state,after_state)
   values(p_actor,who,p_action,prior,dfl_coach_private.snapshot(who));
 end if;
 return result;
end $$;
revoke all on all functions in schema dfl_coach_private from public,anon,authenticated,service_role;
revoke all on function public.dfl_extra_coach(uuid,text,text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.dfl_extra_coach(uuid,text,text,text,text,uuid) to service_role;
-- Compare both the fetching identity and roster version while holding the account row.
create function public.dfl_save_primary_squad(p_player text,p_ouid text,p_old_id text,p_old_time timestamptz,p_payload jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.league_nexon_accounts_v1290 where player_name=p_player and ouid=p_ouid for share;
 if not found then return false;end if;
 if jsonb_array_length(p_payload->'squad') is distinct from 11 or nullif(p_payload->>'match_id','') is null
 then raise exception 'INVALID_LINEUP';end if;
 if p_old_id is null and p_old_time is null then
   insert into public.league_nexon_squad_profiles_v1294(player_name,match_id,match_date,squad,synced_at)
   values(p_player,p_payload->>'match_id',(p_payload->>'match_date')::timestamptz,p_payload->'squad',clock_timestamp())
   on conflict(player_name) do nothing;
 else
   update public.league_nexon_squad_profiles_v1294 set match_id=p_payload->>'match_id',
    match_date=(p_payload->>'match_date')::timestamptz,squad=p_payload->'squad',synced_at=clock_timestamp()
   where player_name=p_player and match_id=p_old_id and synced_at=p_old_time;
 end if;
 return found;
end $$;
revoke all on function public.dfl_save_primary_squad(text,text,text,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.dfl_save_primary_squad(text,text,text,timestamptz,jsonb) to service_role;
revoke truncate on public.league_nexon_accounts_v1290 from public,anon,authenticated,service_role;
commit;
