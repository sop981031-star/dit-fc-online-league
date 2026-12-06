insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('dit-news-drafts','dit-news-drafts',false,4194304,array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

alter table public.media_news_posts add column draft_revision uuid;

-- The Edge Function authenticates the editor. The transaction enforces ownership,
-- draft version, complete image manifests and atomic changes to order and status.
create function public.dit_news_draft_transaction(
 p_actor uuid,p_admin boolean,p_id uuid,p_action text,p_expected uuid,p_revision uuid,
 p_title text,p_category text,p_pinned boolean,p_paths text[],p_public_paths text[]
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 post public.media_news_posts%rowtype;
 previous text[];
 paths text[];
 item text;
 idx integer;
begin
 perform pg_advisory_xact_lock(hashtextextended('dit-news:'||p_id::text,0));
 select * into post from public.media_news_posts where id=p_id for update;
 if found then
  if not p_admin and post.created_by<>p_actor then return jsonb_build_object('error','이 기사에 대한 편집 권한이 없습니다.','status',403); end if;
  if p_action='save' and post.status='draft' and post.draft_revision=p_revision then return jsonb_build_object('ok',true,'id',p_id,'revision',p_revision); end if;
  if p_action='publish' and post.status='published' then return jsonb_build_object('ok',true,'id',p_id); end if;
  if post.draft_revision is distinct from p_expected then return jsonb_build_object('error','기사가 변경되었습니다. 목록을 다시 열고 수정해 주세요.','status',409); end if;
  if post.status<>'draft' and p_action<>'delete' then return jsonb_build_object('error','이미 발행된 기사입니다.','status',409); end if;
  select coalesce(array_agg(path order by sort_order),'{}') into previous from public.media_news_images where post_id=p_id;
 elsif p_action='delete' then
  return jsonb_build_object('ok',true);
 elsif p_action<>'save' or p_expected is not null then
  return jsonb_build_object('error','기사를 찾을 수 없습니다.','status',404);
 end if;

 if p_action='delete' then
  if post.status is distinct from p_title then return jsonb_build_object('error','기사 상태가 변경되었습니다. 목록을 다시 조회해 주세요.','status',409); end if;
  delete from public.media_news_posts where id=p_id;
  return jsonb_build_object('ok',true,'cleanup',previous,'status_before',post.status);
 end if;

 if p_action='attach' then
  if post.draft_revision is not null then return jsonb_build_object('error','임시저장 화면에서 이미지를 수정해 주세요.','status',409); end if;
  idx:=p_title::integer;
  if not exists(select 1 from storage.objects where bucket_id='dit-news-drafts' and name=p_paths[1]) then
   return jsonb_build_object('error','이미지 업로드를 확인할 수 없습니다.','status',409);
  end if;
  insert into public.media_news_images(post_id,path,sort_order) values(p_id,p_paths[1],idx)
  on conflict(post_id,sort_order) do nothing;
  if not found then return jsonb_build_object('error','이미 사용 중인 이미지 순서입니다.','status',409); end if;
  return jsonb_build_object('ok',true);
 end if;

 if coalesce(cardinality(p_paths),0) not between 1 and 8
    or (select count(distinct path) from unnest(p_paths) path)<>cardinality(p_paths) then
  return jsonb_build_object('error','서로 다른 이미지 1~8장이 필요합니다.','status',400);
 end if;
 if p_action='save' then
  foreach item in array p_paths loop
   if not (coalesce(item=any(previous),false) or starts_with(item,p_actor::text||'/'||p_id::text||'/'||p_revision::text||'/'))
      or not exists(select 1 from storage.objects where bucket_id='dit-news-drafts' and name=item) then
    return jsonb_build_object('error','저장할 이미지가 준비되지 않았습니다. 이미지를 다시 첨부해 주세요.','status',409);
   end if;
  end loop;
  if post.id is null then
   insert into public.media_news_posts(id,title,category,is_pinned,created_by,draft_revision)
   values(p_id,p_title,p_category,p_pinned,p_actor,p_revision);
  else
   update public.media_news_posts set title=p_title,category=p_category,is_pinned=p_pinned,draft_revision=p_revision where id=p_id;
  end if;
  paths:=p_paths;
 elsif p_action='publish' then
  if previous is distinct from p_paths or cardinality(p_public_paths) is distinct from cardinality(previous)
     or (select count(*) from public.media_news_images where post_id=p_id and sort_order<cardinality(previous))<>cardinality(previous)
     or exists(select 1 from unnest(p_public_paths) path where not exists(
       select 1 from storage.objects where bucket_id='dit-news-media' and name=path)) then
   return jsonb_build_object('error','이미지 또는 순서가 변경되었습니다. 목록을 다시 조회해 주세요.','status',409);
  end if;
  update public.media_news_posts set status='published',published_at=clock_timestamp() where id=p_id;
  paths:=p_public_paths;
 else
  return jsonb_build_object('error','지원하지 않는 작업입니다.','status',400);
 end if;

 delete from public.media_news_images where post_id=p_id;
 insert into public.media_news_images(post_id,path,sort_order)
 select p_id,path,ord-1 from unnest(paths) with ordinality as image(path,ord);
 return jsonb_build_object('ok',true,'id',p_id,'revision',p_revision,'cleanup',
  array(select path from unnest(previous) path where not(path=any(paths))),
  'published_now',p_action='publish');
end $$;
revoke all on function public.dit_news_draft_transaction(uuid,boolean,uuid,text,uuid,uuid,text,text,boolean,text[],text[]) from public,anon,authenticated;
grant execute on function public.dit_news_draft_transaction(uuid,boolean,uuid,text,uuid,uuid,text,text,boolean,text[],text[]) to service_role;

-- Restrict bucket listings to assets already referenced by published articles.
-- Published images keep their existing public URLs.
alter policy dit_news_public_assets on storage.objects using (
 bucket_id='dit-news-media' and exists (
  select 1 from public.media_news_images i join public.media_news_posts p on p.id=i.post_id
  where i.path=storage.objects.name and p.status='published'
 )
);
