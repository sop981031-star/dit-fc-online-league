import {latestLineup} from '../_shared/squad-lineup.mjs';
// V12.9.4 independent function; original nexon-account-link remains untouched.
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
  const [{data:member,error:memberErr},{data:admin,error:adminErr}]=await Promise.all([
   db.from('league_members').select('player_name,enabled').eq('auth_user_id',who.user.id).eq('enabled',true).maybeSingle(),
   db.from('league_admins').select('user_id').eq('user_id',who.user.id).maybeSingle()
  ]);
  if(memberErr||adminErr)throw Error('Role lookup failed');
  const body=await req.json().catch(()=>null);
  const action=body?.action;
  if(action!=='refresh'&&action!=='captain')return respond(req,{ok:false,error:'지원하지 않는 작업입니다.'},400);
  const table='league_nexon_squad_profiles_v1294';
  if(action==='captain'){
   // Participant may update only their own captain; authenticated operator may update any linked participant.
   // Both paths must select a card actually present in that participant's stored squad.
   const requestedName=valid(body.player_name)?String(body.player_name).trim():'';
   const playerName=admin?requestedName:(member?.player_name||'');
   if(!playerName)return respond(req,{ok:false,error:admin?'참가자 이름을 입력해 주세요.':'참가자 로그인이 필요합니다.'},403);
   if(!admin&&requestedName&&requestedName!==playerName)return respond(req,{ok:false,error:'본인 대표 선수만 변경할 수 있습니다.'},403);
   const spid=Number(body.sp_id);
   if(!Number.isSafeInteger(spid)||spid<=0)return respond(req,{ok:false,error:'유효하지 않은 선수 식별번호입니다.'},400);
   const {data:profile,error:pe}=await db.from(table).select('squad').eq('player_name',playerName).maybeSingle();
   if(pe)throw pe;
   if(!profile||!Array.isArray(profile.squad)||!profile.squad.some((p:{sp_id:number})=>Number(p.sp_id)===spid))return respond(req,{ok:false,error:'해당 참가자의 최근 스쿼드에 있는 선수만 대표 선수로 지정할 수 있습니다.'},409);
   const {error:saveErr}=await db.from(table).update({captain_spid:spid,captain_updated_at:new Date().toISOString()}).eq('player_name',playerName);
   if(saveErr)throw saveErr;
   return respond(req,{ok:true,player_name:playerName,captain_spid:spid});
  }
  if(!valid(body.player_name))return respond(req,{ok:false,error:'참가자 이름을 입력해 주세요.'},400);
  const playerName=String(body.player_name).trim();
  if(member?.player_name!==playerName&&!admin)return respond(req,{ok:false,error:'자기 계정 또는 운영진만 갱신할 수 있습니다.'},403);
  const {data:acc,error:ae}=await db.from('league_nexon_accounts_v1290').select('ouid').eq('player_name',playerName).maybeSingle();
  if(ae)throw ae;
  if(!acc?.ouid)return respond(req,{ok:false,error:'FC 온라인 감독 닉네임이 아직 연결되지 않았습니다.'},404);
  const key=env('NEXON_OPEN_API_KEY'),headers={'x-nxopen-api-key':key};
  const {data:old,error:oe}=await db.from(table).select('match_id,match_date,synced_at,squad').eq('player_name',playerName).maybeSingle();
  if(oe)throw oe;
  async function api(path:string,query:Record<string,string>){
   const u=new URL(path,'https://open.api.nexon.com/fconline/v1/');u.search=new URLSearchParams(query).toString();
   const response=await fetch(u,{headers,signal:AbortSignal.timeout(12000)});
   if(!response.ok)throw Error('Nexon HTTP '+response.status);
   return response.json();
  }
  const {status,payload}=await latestLineup(acc.ouid,old,api);
  if(status==='unchanged'||(status==='no_match'&&old))return respond(req,{ok:true,player_name:playerName,match_id:old.match_id});
  if(status!=='valid')return respond(req,{ok:false,error:'갱신 가능한 최신 선발 기록이 없습니다.'},409);
  let write=old?db.from(table).update(payload).eq('player_name',playerName):db.from(table).insert({player_name:playerName,...payload});
  if(old)for(const key of ['match_id','synced_at'])write=old[key]===null?write.is(key,null):write.eq(key,old[key]);
  const {data:saved,error:se}=await write.select('match_id').maybeSingle();if(se)throw se;
  if(!saved)return respond(req,{ok:false,error:'경기 기록이 변경되었습니다. 다시 조회해 주세요.'},409);
  return respond(req,{ok:true,player_name:playerName,match_id:saved.match_id,players:11});
 }catch(e){console.error('nexon-squad-profile',e instanceof Error?e.message:'unexpected');return respond(req,{ok:false,error:'서버 처리 실패. 함수 로그와 SQL 설치 상태를 확인해 주세요.'},500);}
});
