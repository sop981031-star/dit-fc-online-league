-- Review candidate. Apply to an isolated test database only.
-- The original result, archive and tournament functions retain their business rules.
create or replace function public.dfl_operations(
  action text default 'read', target integer default null, expected bigint default null,
  form jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  live public.v144_seasons%rowtype;
  draft public.league_seasons_v127%rowtype;
  state_row public.league_season_states_v127%rowtype;
  next_id integer;
  draft_ids integer[];
  teams jsonb;
  names text[];
  plan jsonb := '[]';
  game public.v144_matches%rowtype;
  n integer;
  i integer;
  round_no integer;
  past jsonb;
begin
  if auth.uid() is null or not exists(select 1 from public.league_admins where user_id=auth.uid()) then
    raise exception 'ADMIN_REQUIRED' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(1273144);
  if (select count(*) from public.v144_seasons where status<>'completed')>1 then
    raise exception 'AMBIGUOUS_SEASON';
  end if;
  select * into live from public.v144_seasons where status<>'completed' for update;
  select coalesce(max(season_id),3)+1 into next_id from public.v144_seasons;
  select array_agg(s.season_id) into draft_ids from public.league_seasons_v127 s
    where s.status='draft' and not exists(select 1 from public.v144_seasons v where v.season_id=s.season_id);
  if cardinality(draft_ids)>1 then raise exception 'AMBIGUOUS_DRAFT'; end if;
  if draft_ids[1] is not null then
    if draft_ids[1]<next_id then raise exception 'INVALID_DRAFT'; end if;
    next_id:=draft_ids[1];
    select * into strict draft from public.league_seasons_v127 where season_id=next_id and status='draft' for update;
    select * into strict state_row from public.league_season_states_v127 where season_id=next_id for update;
  end if;
  if action='read' then
    select coalesce(jsonb_agg(season_id order by season_id desc),'[]') into past from public.v144_archives;
    return jsonb_build_object('current',case when live.season_id is not null then to_jsonb(live) end,
      'past',past,'next',jsonb_build_object('season_id',next_id,'season_name',draft.season_name,
      'revision',state_row.revision,'participants',state_row.payload->'teams','matches',state_row.payload->'matches'));
  end if;
  if target is null or target not between 4 and 999 then raise exception 'INVALID_TARGET';end if;
  if action in ('save','fixtures','prepare') then
    if target<>next_id or expected is distinct from state_row.revision then raise exception 'STALE_DRAFT'; end if;
    if action='save' then
      if jsonb_typeof(form->'participants') is distinct from 'array' or
         coalesce(length(trim(form->>'name')),0) not between 1 and 100 then raise exception 'INVALID_FORM';end if;
      select jsonb_agg(trim(value) order by ordinality) into teams
        from jsonb_array_elements_text(form->'participants') with ordinality;
      if coalesce(jsonb_array_length(teams),0) not between 8 and 32 or
         (select count(distinct value) from jsonb_array_elements_text(teams) where length(value) between 1 and 40)<>jsonb_array_length(teams)
         or exists(select from jsonb_array_elements(form->'participants') where jsonb_typeof(value)<>'string')
      then raise exception 'INVALID_ROSTER'; end if;
      if draft.season_id is null then
        insert into public.league_seasons_v127(season_id,season_name,status) values(target,trim(form->>'name'),'draft');
        insert into public.league_season_states_v127(season_id,payload,revision)
          values(target,jsonb_build_object('schema_version',1,'season_id',target,'teams',teams,'matches',plan,
            'brackets','{}'::jsonb,'scorers','{}'::jsonb,'playerClubs','{}'::jsonb),0);
      else
        if state_row.payload->'matches' is distinct from plan then raise exception 'FIXTURES_LOCKED';end if;
        update public.league_seasons_v127 set season_name=trim(form->>'name') where season_id=target;
        update public.league_season_states_v127 set payload=jsonb_set(payload,'{teams}',teams),
          revision=revision+1,updated_at=now() where season_id=target;
      end if;
    elsif action='fixtures' then
      teams:=state_row.payload->'teams';
      if teams is distinct from form->'participants' or state_row.payload->'matches' is distinct from plan
        or jsonb_array_length(teams) not between 8 and 32 then raise exception 'ROSTER_CHANGED';end if;
      select array_agg(value order by ordinality) into names from jsonb_array_elements_text(teams) with ordinality;
      if cardinality(names)%2=1 then names:=array_append(names,null);end if;
      n:=cardinality(names);
      for round_no in 1..n-1 loop
        for i in 1..n/2 loop
          if names[i] is not null and names[n+1-i] is not null then
            plan:=plan||jsonb_build_array(jsonb_build_object('round',round_no,'num',jsonb_array_length(plan)+1,
              'a',names[i],'b',names[n+1-i],'sa',null,'sb',null));
          end if;
        end loop;
        names:=array[names[1],names[n]]||names[2:n-1];
      end loop;
      update public.league_season_states_v127 set payload=jsonb_set(payload,'{matches}',plan),
        revision=revision+1,updated_at=now() where season_id=target;
    else
      if live.season_id is not null or coalesce(jsonb_array_length(state_row.payload->'matches'),0)=0 then
        raise exception 'NOT_READY';
      end if;
      return public.v144_season_action('prepare',target,jsonb_build_object('season_name',draft.season_name,
        'participants',state_row.payload->'teams','matches',state_row.payload->'matches'));
    end if;
    return jsonb_build_object('season_id',target);
  end if;
  if target is distinct from live.season_id or expected is distinct from live.revision or
     form->>'stage' is distinct from live.status then raise exception 'STALE_SEASON'; end if;
  if action in ('start','advance','complete') then
    return public.v144_season_action(action,target,'{}');
  end if;
  if action='score' and target>4 then
    if coalesce(form->>'home_score','') !~ '^[0-9]{1,2}$' or
       coalesce(form->>'away_score','') !~ '^[0-9]{1,2}$' or
       jsonb_typeof(form->'home_score') is distinct from 'number' or
       jsonb_typeof(form->'away_score') is distinct from 'number' then
      raise exception 'INVALID_SCORE';
    end if;
    select * into strict game from public.v144_matches where season_id=target and id=(form->>'fixture')::bigint for update;
    if game.updated_at is distinct from (form->>'updated_at')::timestamptz or game.home_score is not null or game.away_score is not null then
      raise exception 'STALE_FIXTURE';
    end if;
    return public.v144_season_action(action,target,jsonb_build_object('phase',game.phase,'slot',game.slot,
      'home_score',form->'home_score','away_score',form->'away_score'));
  end if;
  raise exception 'UNSUPPORTED_ACTION';
end $$;
revoke all on function public.dfl_operations(text,integer,bigint,jsonb) from public,anon;
grant execute on function public.dfl_operations(text,integer,bigint,jsonb) to authenticated;
