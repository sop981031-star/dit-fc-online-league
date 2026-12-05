create table dfl_awards_private.s4_result_history (
 id bigint generated always as identity primary key,
 changed_at timestamptz not null default clock_timestamp(),
 actor uuid,
 source text not null,
 operation text not null,
 before_result jsonb,
 after_result jsonb
);
alter table dfl_awards_private.s4_result_history enable row level security;
revoke all on dfl_awards_private.s4_result_history from public, anon, authenticated;

-- Score changes made through either the existing registration RPC or the correction RPC
-- must invalidate incompatible official links in the same transaction.
create function dfl_awards_private.s4_score_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if old.phase <> 'regular' and old.home_score is not null and
    (new.home_score is null or (old.home_score > old.away_score) is distinct from (new.home_score > new.away_score)) then
  if exists (
   select 1 from public.v144_matches d where d.season_id=4 and
   ((old.slot in ('sf1','sf2') and d.phase=old.phase and d.slot='final')
    or (old.slot='final' and old.phase in ('ucl','uel') and d.phase='supercup'))
  ) then
   raise exception '이 결과로 다음 라운드 대진이 확정되어 승자 변경 또는 결과 삭제가 제한됩니다.';
  end if;
 end if;

 if new.phase='regular' then
  delete from public.league_nexon_fixture_links_v1296 l
   where l.season_id=4
   and ((l.player_a=new.home and l.player_b=new.away) or (l.player_b=new.home and l.player_a=new.away))
   and (new.home_score is null or new.away_score is null
     or new.home_score is distinct from (case when l.player_a=new.home then l.score_a else l.score_b end)
     or new.away_score is distinct from (case when l.player_a=new.home then l.score_b else l.score_a end));
 else
  delete from public.dfl_s4_cup_details l where l.fixture_id=new.id
   and (new.home_score is null or new.away_score is null
     or new.home_score is distinct from (case when l.player_a=new.home then l.score_a else l.score_b end)
     or new.away_score is distinct from (case when l.player_a=new.home then l.score_b else l.score_a end));
 end if;

 insert into dfl_awards_private.s4_result_history(actor,source,operation,before_result,after_result)
 values(auth.uid(),tg_table_name,case when new.home_score is null then 'reset' when old.home_score is null then 'register' else 'edit' end,
        to_jsonb(old),to_jsonb(new));
 return new;
end $$;
revoke all on function dfl_awards_private.s4_score_changed() from public,anon,authenticated;
create trigger dfl_s4_score_changed after update of home_score,away_score on public.v144_matches
 for each row when (new.season_id=4 and
  (old.home_score is distinct from new.home_score or old.away_score is distinct from new.away_score))
 execute function dfl_awards_private.s4_score_changed();

-- Keep the previous official association (including its snapshot) for audit.
create function dfl_awards_private.s4_link_history() returns trigger
language plpgsql security definer set search_path='' as $$
declare prior jsonb; replacement jsonb;
begin
 if tg_op <> 'INSERT' then prior:=to_jsonb(old); end if;
 if tg_op <> 'DELETE' then replacement:=to_jsonb(new); end if;
 if tg_table_name='league_nexon_fixture_links_v1296'
    and coalesce(replacement->>'season_id',prior->>'season_id') <> '4' then return null; end if;
 insert into dfl_awards_private.s4_result_history(actor,source,operation,before_result,after_result)
 values(coalesce(auth.uid(),(replacement->>'verified_by')::uuid),tg_table_name,lower(tg_op),prior,replacement);
 return null;
end $$;
revoke all on function dfl_awards_private.s4_link_history() from public,anon,authenticated;
create trigger dfl_s4_regular_link_history after insert or update or delete on public.league_nexon_fixture_links_v1296
 for each row execute function dfl_awards_private.s4_link_history();
create trigger dfl_s4_cup_link_history after insert or update or delete on public.dfl_s4_cup_details
 for each row execute function dfl_awards_private.s4_link_history();

create function public.dfl_s4_manage_result(
 p_fixture bigint, p_expected timestamptz, p_action text,
 p_home integer default null, p_away integer default null, p_match text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.v144_matches%rowtype;
 season_status text;
 started timestamptz;
 l public.league_nexon_fixture_links_v1296%rowtype;
begin
 if auth.uid() is null or not exists(select 1 from public.league_admins where user_id=auth.uid()) then
  raise exception 'ADMIN_REQUIRED' using errcode='42501';
 end if;

 select status, started_at into strict season_status, started
 from public.v144_seasons where season_id=4 for update;
 select * into strict m from public.v144_matches where id=p_fixture and season_id=4 for update;
 if m.updated_at is distinct from p_expected then
  raise exception '다른 운영진이 결과를 변경했습니다. 새로고침 후 다시 확인하세요.';
 end if;
 if (m.phase='regular' and season_status<>'active') or
    (m.phase<>'regular' and season_status<>'playoffs') then
  raise exception '현재 시즌 단계에서는 이 경기 결과를 변경할 수 없습니다.';
 end if;

 if p_action='reset' then
  if m.home_score is null or m.away_score is null then raise exception '이미 미완료 경기입니다.'; end if;
  update public.v144_matches set home_score=null,away_score=null,updated_at=clock_timestamp() where id=m.id;
  return jsonb_build_object('ok',true);
 end if;

 if p_action='apply_link' and m.phase='regular' then
  select * into strict l from public.league_nexon_fixture_links_v1296
   where season_id=4 and match_id=p_match and match_date>=started
   and ((player_a=m.home and player_b=m.away) or (player_b=m.home and player_a=m.away))
   for update;
  if p_home is distinct from (case when l.player_a=m.home then l.score_a else l.score_b end)
     or p_away is distinct from (case when l.player_a=m.home then l.score_b else l.score_a end) then
   raise exception '연결 기록이 변경되었습니다. 다시 확인하세요.';
  end if;
 elsif p_action is distinct from 'score' then
  raise exception 'INVALID_ACTION';
 end if;

 if p_home is null or p_away is null then raise exception 'SCORES_REQUIRED'; end if;
 return public.v144_season_action('score',4,jsonb_build_object(
  'phase',m.phase,'slot',m.slot,'home_score',p_home,'away_score',p_away));
end $$;
revoke all on function public.dfl_s4_manage_result(bigint,timestamptz,text,integer,integer,text) from public,anon;
grant execute on function public.dfl_s4_manage_result(bigint,timestamptz,text,integer,integer,text) to authenticated;

-- The individual link stores already enforce uniqueness within their own table.
-- Serialize cross-store claims of the same Nexon match.
create function dfl_awards_private.s4_unique_official_link() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='league_nexon_fixture_links_v1296' then
  if new.season_id<>4 then return new; end if;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('dfl-s4-official:'||new.match_id,0));
 if tg_table_name='league_nexon_fixture_links_v1296' then
  if exists(select 1 from public.dfl_s4_cup_details where match_id=new.match_id) then
   raise exception '이미 공식 컵대회에 연결된 넥슨 경기입니다.' using errcode='23505';
  end if;
 elsif exists(select 1 from public.league_nexon_fixture_links_v1296 where match_id=new.match_id) then
  raise exception '이미 정규리그에 연결된 넥슨 경기입니다.' using errcode='23505';
 end if;
 return new;
end $$;
revoke all on function dfl_awards_private.s4_unique_official_link() from public,anon,authenticated;
create trigger dfl_s4_regular_unique_link before insert or update of match_id on public.league_nexon_fixture_links_v1296
 for each row execute function dfl_awards_private.s4_unique_official_link();
create trigger dfl_s4_cup_unique_link before insert or update of match_id on public.dfl_s4_cup_details
 for each row execute function dfl_awards_private.s4_unique_official_link();
