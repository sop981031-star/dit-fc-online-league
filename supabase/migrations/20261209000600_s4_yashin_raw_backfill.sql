create table dfl_awards_private.s4_yashin_raw_matches (
  match_id text primary key,
  fixture_id bigint not null,
  captured_at timestamptz not null default now(),
  payload jsonb not null check (jsonb_typeof(payload)='object')
);
revoke all on dfl_awards_private.s4_yashin_raw_matches from public,anon,authenticated;

create function public.dfl_s4_yashin_raw_targets() returns table(fixture_id bigint,match_id text,ouid_a text,ouid_b text)
language sql stable security definer set search_path='' as $$
  select m.id,v.match_id,a.ouid,b.ouid
  from dfl_awards_private.s4_verified_details v
  join public.v144_matches m on m.id=v.id and m.season_id=4 and m.phase='regular'
  join public.league_nexon_accounts_v1290 a on a.player_name=v.player_a
  join public.league_nexon_accounts_v1290 b on b.player_name=v.player_b
  where not exists(select 1 from dfl_awards_private.s4_yashin_raw_matches r where r.match_id=v.match_id)
  order by m.id
$$;

create function public.dfl_s4_yashin_capture_raw(p_fixture bigint,p_match text,p_raw jsonb,p_a jsonb,p_b jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare v record; raw_a jsonb; raw_b jsonb;
begin
  perform 1 from public.v144_matches where id=p_fixture and season_id=4 and phase='regular' for update;
  if not found then return false; end if;
  select t.*,d.score_a,d.score_b into v from public.dfl_s4_yashin_raw_targets() t
    join dfl_awards_private.s4_verified_details d on d.id=t.fixture_id and d.match_id=t.match_id
    where t.fixture_id=p_fixture and t.match_id=p_match;
  if not found or v.ouid_a=v.ouid_b or p_raw->>'matchId' is distinct from p_match
      or p_raw->>'matchType' is distinct from '40' or jsonb_typeof(p_raw->'matchInfo') is distinct from 'array'
      or jsonb_typeof(p_a) is distinct from 'array' or jsonb_typeof(p_b) is distinct from 'array'
      or jsonb_array_length(p_raw->'matchInfo')<>2 then return false; end if;
  select s into raw_a from jsonb_array_elements(p_raw->'matchInfo') s where s->>'ouid'=v.ouid_a;
  select s into raw_b from jsonb_array_elements(p_raw->'matchInfo') s where s->>'ouid'=v.ouid_b;
  if raw_a is null or raw_b is null or raw_a#>>'{shoot,goalTotal}' is distinct from v.score_a::text
      or raw_b#>>'{shoot,goalTotal}' is distinct from v.score_b::text then return false; end if;
  perform public.dfl_s4_apply_yashin_backfill(p_fixture,p_match,p_a,p_b);
  insert into dfl_awards_private.s4_yashin_raw_matches(match_id,fixture_id,payload) values(p_match,p_fixture,p_raw)
    on conflict(match_id) do nothing;
  return found;
end $$;
revoke all on function public.dfl_s4_yashin_raw_targets(),public.dfl_s4_yashin_capture_raw(bigint,text,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.dfl_s4_yashin_raw_targets(),public.dfl_s4_yashin_capture_raw(bigint,text,jsonb,jsonb,jsonb) to service_role;
