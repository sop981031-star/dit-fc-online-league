-- V1 candidate only. Run once after approval. No change to fixtures or auth.
begin;
create schema dfl_comments_private;
revoke all on schema dfl_comments_private from public,anon,authenticated;
-- Preserve legacy keys without guessing a v144 id, including after auth cascades.
create table dfl_comments_private.legacy_snapshot as
 select c.*,case when exists (
   select 1 from public.league_season_archives_v124 a
   cross join lateral jsonb_array_elements(a.snapshot->'matches') m
   where a.season_id=3 and c.created_at<a.archived_at
    and m->>'num'=c.match_num::text and m->>'sa' is not null and m->>'sb' is not null
 ) then 3 end as archived_season from public.league_match_comments c;
revoke all on dfl_comments_private.legacy_snapshot from public,anon,authenticated;

create function dfl_comments_private.staff() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from public.league_admins where user_id=auth.uid())
$$;
create function dfl_comments_private.writer() returns text
language sql stable security definer set search_path='' as $$
 select coalesce((select nullif(btrim(player_name),'') from public.league_members
    where auth_user_id=auth.uid() and enabled),
    case when dfl_comments_private.staff() then '운영진' end)
$$;
-- UUID snapshot, no FK to disposable credentials. No client-supplied identity.
create table public.dfl_match_comments(
 id uuid primary key default gen_random_uuid(),
 fixture_id bigint not null references public.v144_matches(id) on delete restrict,
 author_uid uuid not null default auth.uid(),
 author_name text not null,
 body text not null check(char_length(body) between 1 and 500 and body ~ '[^[:space:]]'),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index dfl_comments_order on public.dfl_match_comments(fixture_id,created_at desc,id desc);
create function dfl_comments_private.stamp() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
   perform 1 from public.v144_matches where id=new.fixture_id
     and phase in ('regular','ucl','uel','supercup')
     and home_score is not null and away_score is not null for share;
   if not found then raise exception 'Completed official fixture required'; end if;
   new.author_uid:=auth.uid();
   new.author_name:=dfl_comments_private.writer();
 end if;
 new.updated_at:=now();
 return new;
end $$;
revoke all on all functions in schema dfl_comments_private from public,anon,authenticated;
grant execute on function dfl_comments_private.staff(), dfl_comments_private.writer() to anon,authenticated;
create trigger stamp_comment before insert or update on public.dfl_match_comments
 for each row execute function dfl_comments_private.stamp();
alter table public.dfl_match_comments enable row level security;
revoke all on public.dfl_match_comments from public,anon,authenticated;
grant select(id,fixture_id,author_name,body,created_at,updated_at) on public.dfl_match_comments to anon,authenticated;
grant insert(fixture_id,body),update(body),delete on public.dfl_match_comments to authenticated;
create policy read_comments on public.dfl_match_comments for select to anon,authenticated using(true);
create policy post_comments on public.dfl_match_comments for insert to authenticated
 with check(author_uid=auth.uid() and author_name=dfl_comments_private.writer()
  and exists(select from public.v144_matches m where m.id=fixture_id
  and m.phase in ('regular','ucl','uel','supercup') and m.home_score is not null and m.away_score is not null));
create policy edit_comments on public.dfl_match_comments for update to authenticated
 using(author_uid=auth.uid() and dfl_comments_private.writer() is not null)
 with check(author_uid=auth.uid() and dfl_comments_private.writer() is not null);
create policy delete_comments on public.dfl_match_comments for delete to authenticated
 using(dfl_comments_private.staff() or (author_uid=auth.uid() and dfl_comments_private.writer() is not null));
-- Read-only projections of public comments. Never send auth UUIDs to the browser.
create view public.dfl_comment_feed with (security_barrier=true) as
 select id,fixture_id,author_name,body,created_at,updated_at,
 coalesce(author_uid=auth.uid() and dfl_comments_private.writer() is not null,false) as mine,
 dfl_comments_private.staff() as moderator from public.dfl_match_comments;
create view public.dfl_comment_counts with (security_invoker=true) as
 select fixture_id,count(*) as total from public.dfl_match_comments group by fixture_id;
revoke all on public.dfl_comment_feed,public.dfl_comment_counts from public,anon,authenticated;
grant select on public.dfl_comment_feed,public.dfl_comment_counts to anon,authenticated;
commit;
