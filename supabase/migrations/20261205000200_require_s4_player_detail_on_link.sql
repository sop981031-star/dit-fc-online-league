create or replace function dfl_awards_private.require_s4_player_detail() returns trigger language plpgsql set search_path='' as $$
declare side text;
begin
 if tg_table_name='league_nexon_fixture_links_v1296' then
   if new.season_id<>4 then return new; end if;
 end if;
 foreach side in array array['a','b'] loop
   if not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(new.match_stats->side->'players')='array' then new.match_stats->side->'players' else '[]'::jsonb end) p
      where p->>'sp_id' ~ '^[1-9][0-9]{0,12}$' and jsonb_typeof(p->'rating')='number' and (p->>'rating')::numeric between 0.01 and 10) then
     raise exception '양 팀의 선수 상세 기록이 필요합니다. 넥슨 기록을 다시 조회하세요.' using errcode='23514';
   end if;
 end loop;
 return new;
end $$;
revoke all on function dfl_awards_private.require_s4_player_detail() from public,anon,authenticated;
create trigger require_s4_regular_detail before insert or update of match_stats on public.league_nexon_fixture_links_v1296 for each row execute function dfl_awards_private.require_s4_player_detail();
create trigger require_s4_cup_detail before insert or update of match_stats on public.dfl_s4_cup_details for each row execute function dfl_awards_private.require_s4_player_detail();
