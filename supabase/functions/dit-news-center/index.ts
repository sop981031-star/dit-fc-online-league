// DIT FC ONLINE LEAGUE V14.3: Image news content and permission API
// Deploy with Supabase CLI: supabase functions deploy dit-news-center
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const cors = { 'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods':'POST, OPTIONS' };
const respond=(obj:Record<string,unknown>,status=200)=>new Response(JSON.stringify(obj),{status,headers:{...cors,'Content-Type':'application/json','Cache-Control':'no-store'}});
const BUCKET='dit-news-media', DRAFTS='dit-news-drafts';
const POST='id,title,category,status,is_pinned,created_by,created_at,draft_revision';
const WITH_IMAGES=`${POST},media_news_images(path,sort_order)` as const;
// Set only through Supabase Auth administration. User metadata is untrusted.
const DRAFT_AUTOMATION_ACTIONS = new Set(['permissions', 'list_drafts', 'get_draft', 'stage_image', 'save_draft']);
const CATEGORIES=new Set(['리그','친선전','선수','공지','기타']);
const uuid=(s:unknown)=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
Deno.serve(async(req)=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:cors});
 if(req.method!=='POST')return respond({ok:false,error:'POST only'},405);
 const url=Deno.env.get('SUPABASE_URL'),anon=Deno.env.get('SUPABASE_ANON_KEY'),service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
 if(!url||!anon||!service)return respond({ok:false,error:'Missing Supabase server settings'},500);
 const token=req.headers.get('Authorization')?.replace(/^Bearer\s+/i,'').trim();
 if(!token)return respond({ok:false,error:'Login required'},401);
 const auth=createClient(url,anon,{global:{headers:{Authorization:'Bearer '+token}},auth:{persistSession:false}});
 const {data:{user},error:authError}=await auth.auth.getUser(token);
 if(authError||!user)return respond({ok:false,error:'Valid login required'},401);
 const db=createClient(url,service,{auth:{persistSession:false}});
 try{
  const payload=await req.json();const action=String(payload?.action||'');
  const [{data:a,error:adminError},{data:e,error:editorError}]=await Promise.all([
   db.from('league_admins').select('user_id').eq('user_id',user.id).maybeSingle(),
   db.from('media_news_editors').select('user_id').eq('user_id',user.id).maybeSingle()
  ]);
  const draftAutomation = user.app_metadata?.dfl_newsroom_role === 'draft_automation';
  if(draftAutomation && !DRAFT_AUTOMATION_ACTIONS.has(action))
   return respond({ok:false,error:'Action is outside the draft automation scope'},403);
  if(adminError||editorError)return respond({ok:false,error:'Permission lookup failed'},500);
  const isAdmin=!draftAutomation&&!!a,canEdit=isAdmin||!!e||draftAutomation;
  if(action==='permissions')return respond({ok:true,is_admin:isAdmin,can_edit:canEdit});
  if(!canEdit)return respond({ok:false,error:'News editor permission required'},403);
  if(action==='grant'||action==='revoke'){
   if(!isAdmin)return respond({ok:false,error:'Admin permission required'},403);
   if(!uuid(payload.user_id))return respond({ok:false,error:'Valid Auth UID required'},400);
   if(action==='grant'){
    const {data:target,error:whoError}=await db.auth.admin.getUserById(payload.user_id);
    if(whoError||!target?.user)return respond({ok:false,error:'Auth user not found'},404);
    const {error}=await db.from('media_news_editors').upsert({user_id:payload.user_id});if(error)throw error;
   }else{const {error}=await db.from('media_news_editors').delete().eq('user_id',payload.user_id);if(error)throw error;}
   return respond({ok:true});
  }
  const transaction=async(action:string,extra:Record<string,unknown>={})=>{
   const {data,error}=await db.rpc('dit_news_draft_transaction',{
    p_actor:user.id,p_admin:isAdmin,p_id:payload.id,p_action:action,p_expected:null,
    p_revision:null,p_title:null,p_category:null,p_pinned:null,p_paths:null,p_public_paths:null,...extra
   });
   if(error)throw error;
   return data;
  };
  const remove=async(bucket:string,paths:string[])=>{
   if(!paths.length)return;
   const {error}=await db.storage.from(bucket).remove(paths);
   if(error)console.error('News image cleanup:',error.message);
  };
  const ordered=(post:{media_news_images:{path:string;sort_order:number}[]})=>[...post.media_news_images].sort((a,b)=>a.sort_order-b.sort_order);
  const title=typeof payload.title==='string'?payload.title.trim():'';
  const category=String(payload.category||'기타');
  const validTitle=title.length>0&&title.length<=100&&CATEGORIES.has(category);

  if(action==='list_drafts'){
   let query=db.from('media_news_posts').select(POST).eq('status','draft').order('created_at',{ascending:false});
   if(!isAdmin)query=query.eq('created_by',user.id);
   const {data,error}=await query;
   if(error)throw error;
   return respond({ok:true,drafts:data});
  }
  if(action==='create'){
   if(!validTitle)return respond({ok:false,error:'제목과 분류를 확인해 주세요.'},400);
   const {data,error}=await db.from('media_news_posts').insert({title,category,created_by:user.id,is_pinned:!!payload.pinned,status:'draft'}).select('id').single();
   if(error)throw error;
   return respond({ok:true,id:data.id});
  }
  if(!['upload','publish','delete','set_pin','stage_image','save_draft','get_draft'].includes(action))
   return respond({ok:false,error:'Unknown action'},400);
  if(!uuid(payload.id))return respond({ok:false,error:'Invalid post ID'},400);
  const {data:post,error:findError}=await db.from('media_news_posts').select(WITH_IMAGES).eq('id',payload.id).maybeSingle();
  if(findError)throw findError;
  if(draftAutomation&&post?.status==='published')return respond({ok:false,error:'Published articles are outside the draft scope'},403);
  if(post&&!isAdmin&&post.created_by!==user.id)return respond({ok:false,error:'이 기사에 대한 편집 권한이 없습니다.'},403);
  if(!post&&!['stage_image','save_draft'].includes(action))
   return action==='delete'?respond({ok:true}):respond({ok:false,error:'기사를 찾을 수 없습니다.'},404);

  if(action==='set_pin'){
   if(!post||post.status!=='published')return respond({ok:false,error:'발행 기사만 고정할 수 있습니다.'},409);
   if(typeof payload.pinned!=='boolean')return respond({ok:false,error:'Boolean pinned flag required'},400);
   const {error}=await db.from('media_news_posts').update({is_pinned:payload.pinned}).eq('id',post.id).eq('status','published');
   if(error)throw error;
   return respond({ok:true,is_pinned:payload.pinned});
  }

  if(action==='get_draft'){
   if(!post||post.status!=='draft')return respond({ok:false,error:'미발행 기사가 아닙니다.'},409);
   const images=ordered(post);
   if(!images.length)return respond({ok:true,draft:{...post,media_news_images:[]}});
   const {data,error}=await db.storage.from(DRAFTS).createSignedUrls(images.map(x=>x.path),120);
   if(error)throw error;
   const urls=new Map(data.map(x=>[x.path,x.signedUrl]));
   return respond({ok:true,draft:{...post,media_news_images:images.map(x=>({...x,preview:urls.get(x.path)||null}))}});
  }

  if(action==='delete'){
   const result=await transaction('delete',{p_expected:payload.expected===undefined?(post?.draft_revision??null):payload.expected,p_title:payload.status??post?.status});
   if(result.ok)await remove(result.status_before==='published'?BUCKET:DRAFTS,result.cleanup||[]);
   return respond(result,result.status||200);
  }

  if(action==='save_draft'){
   const paths=payload.paths;
   if(!validTitle||!uuid(payload.revision)||(payload.expected!=null&&!uuid(payload.expected))||
      !Array.isArray(paths)||paths.length<1||paths.length>8||paths.some(x=>typeof x!=='string'||x.length>240))
    return respond({ok:false,error:'제목, 분류와 이미지 1~8장을 확인해 주세요.'},400);
   const result=await transaction('save',{p_expected:payload.expected??null,p_revision:payload.revision,
    p_title:title,p_category:category,p_pinned:!draftAutomation&&!!payload.pinned,p_paths:paths});
   if(result.ok)await remove(DRAFTS,result.cleanup||[]);
   return respond(result,result.status||200);
  }

  if(action==='upload'||action==='stage_image'){
   if(post&&post.status!=='draft')return respond({ok:false,error:'이미 발행된 기사입니다.'},409);
   const order=payload.order;
   if(!Number.isInteger(order)||order<0||order>7)return respond({ok:false,error:'Invalid order'},400);
   if(action==='stage_image'&&!uuid(payload.revision))return respond({ok:false,error:'Invalid revision'},400);
    const raw=String(payload.image_data||'');const match=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(raw);
    if(!match)return respond({ok:false,error:'JPG, PNG or WebP required'},400);
    const mime=match[1],encoded=match[2];if(encoded.length>5592500)return respond({ok:false,error:'Image too large'},413);
    let bytes:Uint8Array;try{bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))}catch{return respond({ok:false,error:'Invalid base64 image'},400)}
    if(bytes.length>4194304||bytes.length<50)return respond({ok:false,error:'Image must be <=4MB'},413);
    const isJpeg=bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
    const isPng=bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71;
    const isWebp=String.fromCharCode(...bytes.slice(0,4))==='RIFF'&&String.fromCharCode(...bytes.slice(8,12))==='WEBP';
    if(!((mime==='image/jpeg'&&isJpeg)||(mime==='image/png'&&isPng)||(mime==='image/webp'&&isWebp)))return respond({ok:false,error:'Image type mismatch'},400);
   const ext=mime==='image/jpeg'?'jpg':mime==='image/png'?'png':'webp';
   const revision=action==='stage_image'?payload.revision:crypto.randomUUID();
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))),b=>b.toString(16).padStart(2,'0')).join('');
   const path=`${user.id}/${payload.id}/${revision}/${order}-${hash}.${ext}`;
   const {error}=await db.storage.from(DRAFTS).upload(path,bytes,{contentType:mime,upsert:false});
   if(error){
    const {data:existing}=await db.storage.from(DRAFTS).exists(path);
    if(!existing)throw error;
   }
   if(action==='stage_image')return respond({ok:true,path});
   const result=await transaction('attach',{p_paths:[path],p_title:String(order)});
   if(!result.ok)await remove(DRAFTS,[path]);
   return respond(result,result.status||200);
  }

  if(action==='publish'&&post){
   if(post.status==='published')return respond({ok:true,id:post.id});
   if(payload.expected!==undefined&&payload.expected!==post.draft_revision)
    return respond({ok:false,error:'기사가 변경되었습니다. 목록을 다시 조회해 주세요.'},409);
   const images=ordered(post);
   if(!images.length||images.some((x,i)=>x.sort_order!==i))return respond({ok:false,error:'연속된 순서의 이미지를 저장한 뒤 발행해 주세요.'},400);
   const published:string[]=[];
   const publishId=crypto.randomUUID();
   let attemptedCommit=false;
   try{
    for(const [i,image] of images.entries()){
     const {data,error}=await db.storage.from(DRAFTS).download(image.path);
     if(error)throw error;
     const path=`${post.id}/${publishId}/${i}.${image.path.split('.').pop()}`;
     const {error:uploadError}=await db.storage.from(BUCKET).upload(path,data,{contentType:data.type,upsert:false,cacheControl:'3600'});
     if(uploadError)throw uploadError;
     published.push(path);
    }
    attemptedCommit=true;
    const result=await transaction('publish',{p_expected:post.draft_revision,p_paths:images.map(x=>x.path),p_public_paths:published});
    if(!result.published_now)await remove(BUCKET,published);
    else await remove(DRAFTS,result.cleanup||[]);
    return respond(result,result.status||200);
   }catch(error){
    // After an ambiguous commit response, keep the objects that could be live.
    if(!attemptedCommit)await remove(BUCKET,published);
    const {data:latest}=await db.from('media_news_posts').select('status').eq('id',post.id).maybeSingle();
    if(latest?.status==='published')return respond({ok:true,id:post.id});
    throw error;
   }
  }
  return respond({ok:false,error:'Unknown action'},400);
 }catch(error){console.error('dit-news-center',error);return respond({ok:false,error:'Server error; check function logs'},500)}
});
