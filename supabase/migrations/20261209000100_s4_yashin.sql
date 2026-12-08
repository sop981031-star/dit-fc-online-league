-- Backfilled GK projections are separate from the existing match snapshots.
create table dfl_awards_private.s4_yashin_backfill (
  match_id text not null,
  owner text not null,
  opponent text not null,
  score_for int not null,
  score_against int not null,
  gks jsonb not null check(jsonb_typeof(gks)='array'),
  primary key(match_id,owner)
);
-- Reviewed corrections are tied to the current official link, side and score.
create table dfl_awards_private.s4_yashin_review (
  fixture_id bigint not null,
  match_id text not null,
  owner text not null,
  opponent text not null,
  score_for int not null,
  score_against int not null,
  gk jsonb not null,
  previous_gks jsonb,
  evidence text not null,
  reviewed_at timestamptz not null default now(),
  primary key(fixture_id,match_id,owner,opponent,score_for,score_against)
);
create table dfl_awards_private.s4_yashin_final (
  season_id integer primary key check(season_id=4),
  result jsonb not null
);
revoke all on dfl_awards_private.s4_yashin_backfill,dfl_awards_private.s4_yashin_review,dfl_awards_private.s4_yashin_final from public,anon,authenticated;

create view dfl_awards_private.s4_yashin_sides as
select m.id fixture_id,v.match_id,t.owner,t.opponent,t.gf,t.ga,coalesce(
  case when r.gk is not null then jsonb_build_array(r.gk) end, nullif(t.stats->'yashin_gks','null'::jsonb), b.gks
) gks
from public.v144_matches m
left join dfl_awards_private.s4_verified_details v on v.id=m.id
cross join lateral (values
  (m.home,m.away,m.home_score,m.away_score,v.match_stats->case when m.home=v.player_a then 'a' else 'b' end),
  (m.away,m.home,m.away_score,m.home_score,v.match_stats->case when m.away=v.player_a then 'a' else 'b' end)
) t(owner,opponent,gf,ga,stats)
left join dfl_awards_private.s4_yashin_backfill b
  on (b.match_id,b.owner,b.opponent,b.score_for,b.score_against)=(v.match_id,t.owner,t.opponent,t.gf,t.ga)
left join dfl_awards_private.s4_yashin_review r
  on (r.fixture_id,r.match_id,r.owner,r.opponent,r.score_for,r.score_against)=(m.id,v.match_id,t.owner,t.opponent,t.gf,t.ga)
where m.season_id=4 and m.phase='regular' and m.home_score is not null and m.away_score is not null;
revoke all on dfl_awards_private.s4_yashin_sides from public,anon,authenticated;

create function dfl_awards_private.s4_yashin_live() returns jsonb
language sql stable security definer set search_path='' as $$
  with source as (
    select *,case when jsonb_typeof(gks)='array' then jsonb_array_length(gks) end as gk_count,
      gks->0->>'sp_id' card,gks->0->>'defending' saves,gks->0->>'rating' rating
    from dfl_awards_private.s4_yashin_sides
  ), classified as (
    select *,case
      when match_id is null then 'unlinked'
      when gk_count>1 then 'multiple_gk'
      when gk_count=1 and card ~ '^[1-9][0-9]{0,12}$' and mod(card::bigint,1000000)>0
        and saves ~ '^[0-9]{1,9}$' and jsonb_typeof(gks->0->'defending')='number'
        and jsonb_typeof(gks->0->'rating')='number' and rating::numeric between 0 and 10 then 'eligible'
      else 'missing_gk_data' end as state
    from source
  ), eligible as (
    select owner,mod(card::bigint,1000000) person,card::bigint card,fixture_id,match_id,
      saves::integer saves,ga goals,rating::numeric rating
    from classified where state='eligible'
  ), aggregate as (
    select owner,person,count(*) games,sum(saves) saves,sum(goals) goals,avg(rating) average,
      array_agg(distinct card order by card) cards
    from eligible group by owner,person
  ), rates as (
    select *,saves::numeric/nullif(saves+goals,0) as save_rate
    from aggregate
  ), scored as (
    select *,coalesce(saves*sqrt(save_rate)*(1+0.05*(average-6.5)),0) score
    from rates
  ), ranked as (
    select *,rank() over(order by score desc,save_rate desc nulls last,saves desc) as place from scored where games>=6
  )
  select jsonb_build_object('season',4,'status','live','minimum_games',6,
    'coverage',coalesce((select jsonb_object_agg(state,n) from (select state,count(*) n from classified group by state) s),'{}'),
    'review',coalesce((select jsonb_agg(jsonb_build_object('fixture_id',fixture_id,'owner',owner,'reason',state)
      order by fixture_id,owner) from classified where state<>'eligible'),'[]'),
    'players',coalesce((select jsonb_agg(to_jsonb(r) order by place,owner,person) from ranked r),'[]'),
    'unqualified',coalesce((select jsonb_agg(to_jsonb(r)-'score' order by games desc,owner,person)
      from rates r where games<6),'[]'),
    'winners','[]'::jsonb)
$$;
revoke all on function dfl_awards_private.s4_yashin_live() from public,anon,authenticated;

-- Save official winners only when completed fixture records have complete GK coverage.
-- An unresolved side never yields an irreversible award for that archive.
create function dfl_awards_private.finalize_s4_yashin() returns void
language plpgsql security definer set search_path='' as $$
declare result jsonb:=dfl_awards_private.s4_yashin_live();
begin
  if jsonb_array_length(result->'review')<>0 then return; end if;
  insert into dfl_awards_private.s4_yashin_final(season_id,result)
  values(4,result||jsonb_build_object('status','final','finalized_at',now(),
    'winners',coalesce((select jsonb_agg(p) from jsonb_array_elements(result->'players') p where p->>'place'='1'),'[]')))
  on conflict(season_id) do nothing;
end $$;
revoke all on function dfl_awards_private.finalize_s4_yashin() from public,anon,authenticated;

create function dfl_awards_private.archive_s4_yashin() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.season_id=4 then perform dfl_awards_private.finalize_s4_yashin(); end if;
  return new;
end $$;
revoke all on function dfl_awards_private.archive_s4_yashin() from public,anon,authenticated;
create trigger dfl_archive_yashin after insert on public.v144_archives
for each row execute function dfl_awards_private.archive_s4_yashin();

-- Shared by the rankings tab, home card, profiles and career history.
create function public.dfl_s4_yashin() returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce((select result from dfl_awards_private.s4_yashin_final where season_id=4),
    dfl_awards_private.s4_yashin_live() ||
      case when exists(select 1 from public.v144_archives where season_id=4)
           then '{"status":"pending_review"}'::jsonb else '{}'::jsonb end)
$$;
revoke all on function public.dfl_s4_yashin() from public,anon,authenticated;
grant execute on function public.dfl_s4_yashin() to anon,authenticated;

-- A service-only manifest omits fixtures or sides already covered by a raw projection.
create function public.dfl_s4_yashin_backfill_targets() returns table(
  fixture_id bigint,match_id text,player_a text,player_b text,score_a integer,score_b integer,ouid_a text,ouid_b text
)
language sql stable security definer set search_path='' as $$
  select m.id,v.match_id,v.player_a,v.player_b,v.score_a,v.score_b,a.ouid,b.ouid
  from dfl_awards_private.s4_verified_details v
  join public.v144_matches m on m.id=v.id and m.season_id=4 and m.phase='regular'
  left join public.league_nexon_accounts_v1290 a on a.player_name=v.player_a
  left join public.league_nexon_accounts_v1290 b on b.player_name=v.player_b
  where exists(select 1 from dfl_awards_private.s4_yashin_sides s where s.fixture_id=m.id and s.gks is null)
  order by m.id
$$;

create function public.dfl_s4_apply_yashin_backfill(p_fixture bigint,p_match text,p_a jsonb,p_b jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare v record;
begin
  perform 1 from public.v144_matches where id=p_fixture and season_id=4 and phase='regular' for update;
  if not found then return false; end if;
  select * into v from public.dfl_s4_yashin_backfill_targets()
  where fixture_id=p_fixture and match_id=p_match;
  if not found or coalesce(jsonb_typeof(p_a),'')<>'array' or coalesce(jsonb_typeof(p_b),'')<>'array' then return false; end if;

  insert into dfl_awards_private.s4_yashin_backfill(match_id,owner,opponent,score_for,score_against,gks)
  values (p_match,v.player_a,v.player_b,v.score_a,v.score_b,p_a),
         (p_match,v.player_b,v.player_a,v.score_b,v.score_a,p_b)
  on conflict(match_id,owner) do nothing;
  if exists(select 1 from public.v144_archives where season_id=4) then
    perform dfl_awards_private.finalize_s4_yashin();
  end if;
  return true;
end $$;
revoke all on function public.dfl_s4_yashin_backfill_targets(),public.dfl_s4_apply_yashin_backfill(bigint,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.dfl_s4_yashin_backfill_targets(),public.dfl_s4_apply_yashin_backfill(bigint,text,jsonb,jsonb) to service_role;

-- A reviewer may only confirm a single GK for the whole side and match.
-- Leave genuinely split appearances pending until an attribution policy is approved.
create function public.dfl_s4_resolve_yashin_side(
  p_fixture bigint,p_match text,p_owner text,p_card bigint,p_saves integer,p_rating numeric,p_evidence text
) returns boolean language plpgsql security definer set search_path='' as $$
declare side record;
begin
  if p_card is null or p_card not between 1 and 9999999999999 or mod(p_card,1000000)=0
    or p_saves is null or p_saves not between 0 and 999999999
    or p_rating is null or p_rating not between 0 and 10
    or coalesce(length(trim(p_evidence)),0)=0 then return false; end if;

  perform 1 from public.v144_matches where id=p_fixture and season_id=4 and phase='regular' for update;
  if not found or not exists(
    select 1 from jsonb_array_elements(dfl_awards_private.s4_yashin_live()->'review') j
    where j->>'fixture_id'=p_fixture::text and j->>'owner'=p_owner and j->>'reason'<>'unlinked'
  ) then return false; end if;

  select * into side from dfl_awards_private.s4_yashin_sides
  where fixture_id=p_fixture and match_id=p_match and owner=p_owner;
  if not found then return false; end if;

  insert into dfl_awards_private.s4_yashin_review
    (fixture_id,match_id,owner,opponent,score_for,score_against,gk,previous_gks,evidence)
  values (side.fixture_id,side.match_id,side.owner,side.opponent,side.gf,side.ga,
    jsonb_build_object('sp_id',p_card,'defending',p_saves,'rating',p_rating),side.gks,trim(p_evidence))
  on conflict do nothing;
  if not found then return false; end if;
  if exists(select 1 from public.v144_archives where season_id=4) then
    perform dfl_awards_private.finalize_s4_yashin();
  end if;
  return true;
end $$;
revoke all on function public.dfl_s4_resolve_yashin_side(bigint,text,text,bigint,integer,numeric,text) from public,anon,authenticated;
grant execute on function public.dfl_s4_resolve_yashin_side(bigint,text,text,bigint,integer,numeric,text) to service_role;
