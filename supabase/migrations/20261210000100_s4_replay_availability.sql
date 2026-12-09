-- Expose replay availability through the existing fixture list projection.
create function public.dfl_has_replay(public.v144_matches)
returns boolean
language sql stable security invoker
set search_path = ''
as $$
  select $1.season_id = 4 and exists (
    select 1 from public.v147_replays replay
    where replay.kind = 'official' and replay.match_key = $1.id::text
      and replay.youtube_id is not null and replay.youtube_id <> ''
  );
$$;

revoke execute on function public.dfl_has_replay(public.v144_matches) from public;
grant execute on function public.dfl_has_replay(public.v144_matches) to anon, authenticated, service_role;
notify pgrst, 'reload schema';
