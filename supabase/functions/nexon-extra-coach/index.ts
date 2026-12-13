import { createClient } from 'npm:@supabase/supabase-js@2';
const ORIGINS=new Set(['https://dit-fc-online-league.vercel.app']);
const cors=(r:Request)=>{const origin=r.headers.get('origin')||'';return origin&&ORIGINS.has(origin)?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'authorization, apikey, x-client-info, content-type','Vary':'Origin'}:{'Vary':'Origin'};};
const respond=(r:Request,x:unknown,status=200)=>new Response(JSON.stringify(x),{status,headers:{...cors(r),'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
const env=(k:string)=>{const v=Deno.env.get(k);if(!v)throw Error(`Missing ${k}`);return v;};
const valid=(v:unknown)=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=40&&!/[\u0000-\u001f]/.test(v);
Deno.serve(async(req:Request)=>{
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors(req)});
 if(req.method!=='POST')return respond(req,{ok:false,error:'POST only'},405);
 const bearer=(req.headers.get('authorization')||'').replace(/^Bearer\s+/i,'').trim();
 if(!bearer)return respond(req,{ok:false,error:'로그인이 필요합니다.'},401);
 try{
  const url=env('SUPABASE_URL'),anon=env('SUPABASE_ANON_KEY'),service=env('SUPABASE_SERVICE_ROLE_KEY');
  const auth=createClient(url,anon,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:who,error:err}=await auth.auth.getUser(bearer);
  if(err||!who?.user)return respond(req,{ok:false,error:'인증되지 않은 세션입니다.'},401);
  const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const actor=who.user.id;
  const admin=await db.from('league_admins').select('user_id').eq('user_id',actor).maybeSingle();
  if(admin.error||!admin.data)return respond(req,{ok:false,error:'운영진 권한이 필요합니다.'},403);
  const input=await req.json().catch(()=>null);
  const action=input?.action;
  if(!['list','verify','add','disable','rename','promote'].includes(action))return respond(req,{ok:false,error:'지원하지 않는 요청입니다.'},400);
  const params:Record<string,string>={p_actor:actor,p_action:action};
  let proof='';
  if(action==='disable'||action==='promote'){
   if(!valid(input.id))return respond(req,{ok:false,error:'등록 항목을 선택하세요.'},400);
   params.p_id=input.id;
  }
  if(['verify','add','promote','rename'].includes(action)){
   if(!valid(input.player)||!valid(input.nickname))return respond(req,{ok:false,error:'참가자와 감독명을 확인하세요.'},400);
   const lookup=async(path:string)=>{
    const response=await fetch('https://open.api.nexon.com/fconline/v1/'+path,{
     headers:{'x-nxopen-api-key':env('NEXON_OPEN_API_KEY')},signal:AbortSignal.timeout(10000)
    });
    if(!response.ok)throw Error('lookup');
    return await response.json();
   };
   const nickname=input.nickname.trim();
   const {ouid}=await lookup('id?nickname='+encodeURIComponent(nickname));
   if(typeof ouid!=='string'||!ouid.trim()||ouid!==ouid.trim())throw Error('lookup');
   const basic=await lookup('user/basic?ouid='+encodeURIComponent(ouid));
   if(basic.nickname!==nickname||basic.ouid!==ouid)throw Error('lookup');
   params.p_ouid=ouid;params.p_player=input.player.trim();params.p_nickname=nickname;
   const bytes=new TextEncoder().encode(JSON.stringify([actor,params.p_player,nickname,ouid]));
   proof=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
   if(action==='add'&&proof!==input.proof)return respond(req,{ok:false,error:'계정 정보를 다시 확인하세요.'},409);
  }
  const {data,error}=await db.rpc('dfl_extra_coach',params);
  if(error)return respond(req,{ok:false,error:error.message==='IDENTITY_REVIEW'?'출전 감독을 확인하지 못한 공식 경기가 있어 변경할 수 없습니다.':error.message==='IDENTITY_MISMATCH'?'같은 참가자의 활성 감독 계정이 아닙니다.':error.message==='OUID_RESERVED'?'이미 등록되었거나 다른 참가자에게 귀속된 감독입니다.':'등록 상태를 새로고침하세요.'},409);
  return respond(req,{ok:true,...data,...(action==='verify'?{proof}:{})});
 }catch{return respond(req,{ok:false,error:'넥슨 감독 정보 또는 요청을 검증하지 못했습니다.'},502);}
});
