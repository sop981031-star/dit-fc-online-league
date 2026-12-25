import { teamGoals } from '../_shared/score.mjs';
// Supabase Edge Function: nexon-account-link
// Requires secrets NEXON_OPEN_API_KEY, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';

// Browser requests include a CORS preflight (OPTIONS). Only allow the league site.
const allowedOrigins = new Set(['https://dit-fc-online-league.vercel.app']);
function corsHeaders(req: Request): Record<string,string> {
 const origin=req.headers.get('Origin')||'';
 return origin && allowedOrigins.has(origin) ? {
  'Access-Control-Allow-Origin':origin,
  'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type',
  'Access-Control-Max-Age':'3600',
  'Vary':'Origin',
 } : {'Vary':'Origin'};
}
const json=(req:Request,payload:unknown,status=200)=>new Response(JSON.stringify(payload),{status,headers:{...corsHeaders(req),'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
const env=(name:string)=>{const v=Deno.env.get(name);if(!v)throw Error(`Missing server secret: ${name}`);return v;};
const isSafe=(s:unknown)=>typeof s==='string'&&s.trim().length>0&&s.trim().length<=40&& !/[\u0000-\u001f]/.test(s);
const validAction=new Set(['list','link','unlink','find_matches','match_preview','confirm_match','verified_matches','verified_stats']);
function fail(req:Request,message:string,status:number){return json(req,{ok:false,error:message},status);}
Deno.serve(async (req:Request)=>{
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:corsHeaders(req)});
 if(req.method!=='POST')return fail(req,'POST only',405);
 const token=(req.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'').trim();
 if(!token)return fail(req,'로그인이 필요합니다.',401);
 try{
  const url=env('SUPABASE_URL'),anon=env('SUPABASE_ANON_KEY'),service=env('SUPABASE_SERVICE_ROLE_KEY');
  // Verify the request token with Supabase Auth. Never trust browser admin flags.
  const authClient=createClient(url,anon,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:userData,error:userError}=await authClient.auth.getUser(token);
  if(userError||!userData?.user)return fail(req,'인증되지 않은 세션입니다.',401);
  const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:admin,error:adminError}=await db.from('league_admins').select('user_id').eq('user_id',userData.user.id).maybeSingle();
  if(adminError)return fail(req,'관리자 권한 확인 실패',500);
  if(!admin)return fail(req,'관리자만 사용할 수 있습니다.',403);
  let body:Record<string,unknown>;
  try{body=await req.json();}catch{return fail(req,'잘못된 요청 본문',400);}
  const action=String(body.action||'');if(!validAction.has(action))return fail(req,'지원하지 않는 작업',400);
  const table='league_nexon_accounts_v1290';
  if(action==='find_matches'){
   // V12.9.1: READ ONLY. No match result, season state or archive writes.
   if(!isSafe(body.player_a)||!isSafe(body.player_b))return fail(req,'참가자 두 명을 선택하세요.',400);
   const playerA=String(body.player_a).trim(),playerB=String(body.player_b).trim();
   if(playerA===playerB)return fail(req,'서로 다른 참가자를 선택하세요.',400);
   const {data:accounts,error:lookupError}=await db.from(table)
     .select('player_name,nickname,ouid').in('player_name',[playerA,playerB]);
   if(lookupError)throw lookupError;
   const a=accounts?.find(x=>x.player_name===playerA);
   const b=accounts?.find(x=>x.player_name===playerB);
   if(!a||!b)return fail(req,'두 참가자 모두 먼저 넥슨 계정을 연결해야 합니다.',400);
   if(a.ouid===b.ouid)return fail(req,'두 참가자의 OUID가 같습니다. 계정 연결을 확인하세요.',400);
   const key=env('NEXON_OPEN_API_KEY');
   const nxHeaders={'x-nxopen-api-key':key};
   const matchtype=40; // 사용자 확인: 스페셜 매치 클래식 1:1
   const getList=async(ouid:string)=>{
     const u=new URL('https://open.api.nexon.com/fconline/v1/user/match');
     u.searchParams.set('ouid',ouid);u.searchParams.set('matchtype',String(matchtype));
     u.searchParams.set('offset','0');u.searchParams.set('limit','50');
     const res=await fetch(u.toString(),{headers:nxHeaders,signal:AbortSignal.timeout(12000)});
     if(!res.ok){if(res.status===429)throw Error('넥슨 API 호출 제한(429)');throw Error('넥슨 매치 목록 조회 실패 ('+res.status+')');}
     const data=await res.json();if(!Array.isArray(data))throw Error('넥슨 매치 목록 형식 오류');
     return data.filter((x:unknown):x is string=>typeof x==='string' && /^[a-zA-Z0-9_-]{8,100}$/.test(x));
   };
   const [listA,listB]=await Promise.all([getList(a.ouid),getList(b.ouid)]);
   const common=listA.filter((id:string)=>listB.includes(id)).slice(0,10);
   const candidates=[];
   for(const matchId of common){
     const u=new URL('https://open.api.nexon.com/fconline/v1/match-detail');u.searchParams.set('matchid',matchId);
     const res=await fetch(u.toString(),{headers:nxHeaders,signal:AbortSignal.timeout(12000)});
     if(!res.ok){if(res.status===429)throw Error('넥슨 API 호출 제한(429)');continue;}
     const detail=await res.json();
     const participants=Array.isArray(detail?.matchInfo)?detail.matchInfo:[];
     const left=participants.find((x:any)=>x?.ouid===a.ouid);
     const right=participants.find((x:any)=>x?.ouid===b.ouid);
     // Match must be exactly 1:1 and contain both verified account OUIDs.
     if(participants.length!==2||!left||!right||Number(detail?.matchType)!==matchtype)continue;

     candidates.push({match_id:matchId,match_date:detail.matchDate||null,match_type:detail.matchType,
       a:{player_name:playerA,nickname:left.nickname||a.nickname,goals:teamGoals(left,right),result:left.matchDetail?.matchResult||null,shoot_total:left.shoot?.shootTotal??null,shoot_effective:left.shoot?.effectiveShootTotal??null},
       b:{player_name:playerB,nickname:right.nickname||b.nickname,goals:teamGoals(right,left),result:right.matchDetail?.matchResult||null,shoot_total:right.shoot?.shootTotal??null,shoot_effective:right.shoot?.effectiveShootTotal??null}});
   }
   return json(req,{ok:true,matchtype,players:[playerA,playerB],searched:{a:listA.length,b:listB.length,common:common.length},candidates,notice:'읽기 전용 검색입니다. 리그 결과 및 시즌 DB는 변경되지 않았습니다.'});
  }
  // V12.9.2: admin-only staging of API-verified match details.
  // Season 4 is still DRAFT. This NEVER mutates the legacy league_state,
  // season fixtures, cup brackets, scorer totals, or archives.
  // V12.9.5: aggregate only verified staging records; never write official fixtures.
  // Server-side auth/admin verification above protects this endpoint.
  if(action==='verified_stats'){
   type RatingEntry={sp_id:number;coach:string;rating:number};
   const roster=new Map<string,{sp_id:number,coach:string,goals:number,assists:number,appearances:number,rating_sum:number,mvp:number}>();
   const coaches=new Map<string,{name:string,matches:number,wins:number,draws:number,losses:number,goals_for:number,goals_against:number}>();
   let totalMatches=0, countedPlayers=0, missingRatings=0;
   // PostgREST defaults to a capped row set; paginate rather than silently
   // presenting the most recent 30 as full-season totals.
   const pageSize=500;
   for(let start=0;start<10000;start+=pageSize){
    const {data:rows,error}=await db.from('league_nexon_verified_matches_v1292')
      .select('match_id,player_a,player_b,score_a,score_b,stats')
      .eq('season_id',4).order('match_id',{ascending:true}).range(start,start+pageSize-1);
    if(error)throw error;
    for(const row of rows||[]){
     const m=row.stats||{};
     if(!m.a||!m.b||m.player_a!==row.player_a||m.player_b!==row.player_b)continue;
     totalMatches++;
     const sideData=[{coach:row.player_a,score:Number(row.score_a),concede:Number(row.score_b),stats:m.a},
                     {coach:row.player_b,score:Number(row.score_b),concede:Number(row.score_a),stats:m.b}];
     const ratings:RatingEntry[]=[];
     for(const team of sideData){
      const coach=coaches.get(team.coach)||{name:team.coach,matches:0,wins:0,draws:0,losses:0,goals_for:0,goals_against:0};
      coach.matches++;
      if(team.score>team.concede)coach.wins++;
      else if(team.score===team.concede)coach.draws++;
      else coach.losses++;
      coach.goals_for+=team.score;coach.goals_against+=team.concede;
      coaches.set(team.coach,coach);
      for(const item of Array.isArray(team.stats?.players)?team.stats.players:[]){
       const sp=Number(item?.sp_id);
       if(!Number.isSafeInteger(sp)||sp<=0)continue;
       const key=team.coach+':'+sp;
       const player=roster.get(key)||{sp_id:sp,coach:team.coach,goals:0,assists:0,appearances:0,rating_sum:0,mvp:0};
       const goals=Number(item?.goals),assists=Number(item?.assists);
       if(item?.goals!==null&&item?.goals!==undefined&&Number.isFinite(goals)&&goals>=0)player.goals+=goals;
       if(item?.assists!==null&&item?.assists!==undefined&&Number.isFinite(assists)&&assists>=0)player.assists+=assists;
       const rating=Number(item?.rating);
       if(item?.rating!==null&&item?.rating!==undefined&&Number.isFinite(rating)&&rating>0){
        player.appearances++;player.rating_sum+=rating;ratings.push({sp_id:sp,coach:team.coach,rating});
       }else missingRatings++;
       roster.set(key,player);countedPlayers++;
      }
     }
     if(ratings.length){
      const best=Math.max(...ratings.map(r=>r.rating));
      for(const top of ratings.filter(r=>r.rating===best)){
       const key=top.coach+':'+top.sp_id;const found=roster.get(key);if(found)found.mvp++;
      }
     }
    }
    if(!rows||rows.length<pageSize)break;
    if(start+pageSize>=10000)return fail(req,'검증 보관 경기가 10,000건 이상입니다. 집계 범위를 조정해야 합니다.',413);
   }
   const players=[...roster.values()].map(v=>({sp_id:v.sp_id,coach:v.coach,goals:v.goals,assists:v.assists,
     appearances:v.appearances,avg_rating:v.appearances?Math.round(v.rating_sum/v.appearances*100)/100:null,mvp:v.mvp}));
   return json(req,{ok:true,season_id:4,scope:'verified_staging',match_count:totalMatches,
     rating_note:'평점이 0 또는 미제공인 선수는 평균 계산에서 제외; 공동 최고평점 모두 카운트',
     players,coaches:[...coaches.values()],missing_ratings:missingRatings});
  }
  if(action==='verified_matches'){
   const {data,error}=await db.from('league_nexon_verified_matches_v1292')
     .select('match_id,season_id,player_a,player_b,match_date,score_a,score_b,stats,verified_at')
     .eq('season_id',4).order('verified_at',{ascending:false}).limit(30);
   if(error)throw error;
   return json(req,{ok:true,rows:data||[]});
  }
  if(action==='match_preview'||action==='confirm_match'){
   if(!isSafe(body.player_a)||!isSafe(body.player_b)||!isSafe(body.match_id))return fail(req,'참가자와 경기 ID가 필요합니다.',400);
   const playerA=String(body.player_a).trim(),playerB=String(body.player_b).trim(),matchId=String(body.match_id).trim();
   if(playerA===playerB||!/^[a-zA-Z0-9_-]{8,100}$/.test(matchId))return fail(req,'참가자 또는 매치 ID 형식 오류',400);
   const {data:accounts,error:accErr}=await db.from(table).select('player_name,nickname,ouid').in('player_name',[playerA,playerB]);
   if(accErr)throw accErr;
   const a=accounts?.find(x=>x.player_name===playerA),b=accounts?.find(x=>x.player_name===playerB);
   if(!a||!b||a.ouid===b.ouid)return fail(req,'서로 다른 두 연동 계정이 필요합니다.',400);
   const url=new URL('https://open.api.nexon.com/fconline/v1/match-detail');url.searchParams.set('matchid',matchId);
   const r=await fetch(url.toString(),{headers:{'x-nxopen-api-key':env('NEXON_OPEN_API_KEY')},signal:AbortSignal.timeout(12000)});
   if(!r.ok)return fail(req,r.status===429?'넥슨 API 호출 제한입니다.':'넥슨 상세 기록 조회 실패 ('+r.status+')',r.status===429?429:502);
   const detail=await r.json(), infos=Array.isArray(detail?.matchInfo)?detail.matchInfo:[];
   const left=infos.find((x:any)=>x?.ouid===a.ouid),right=infos.find((x:any)=>x?.ouid===b.ouid);
   if(infos.length!==2||!left||!right||Number(detail.matchType)!==40)return fail(req,'스페셜 매치 클래식 1:1 또는 계정 일치 검증 실패',409);
   const num=(x:unknown)=>x===null||x===undefined||x===''?null:Number.isFinite(Number(x))?Number(x):null;
   const summary=(x:any,other:any)=>({
     goals:teamGoals(x,other),shoot_total:num(x?.shoot?.shootTotal),shoot_effective:num(x?.shoot?.effectiveShootTotal),
     possession:num(x?.matchDetail?.possession),pass_total:num(x?.pass?.passTry),pass_success:num(x?.pass?.passSuccess),
     match_result:String(x?.matchDetail?.matchResult||''),
     players:(Array.isArray(x?.player)?x.player:[]).slice(0,30).map((p:any)=>({
       sp_id:num(p?.spId),sp_position:num(p?.spPosition),sp_grade:num(p?.spGrade),
       rating:num(p?.status?.spRating),goals:num(p?.status?.goal),assists:num(p?.status?.assist),
       shots:num(p?.status?.shoot),passes:num(p?.status?.passTry),
     })).filter((p:any)=>p.sp_id!==null)
   });
   const sa=summary(left,right),sb=summary(right,left);
   if(sa.goals===null||sb.goals===null)return fail(req,'스코어를 확인할 수 없는 경기입니다.',422);
   const payload={match_id:matchId,match_type:40,match_date:detail?.matchDate||null,
     player_a:playerA,player_b:playerB,
     a:{nickname:left.nickname||a.nickname,...sa},b:{nickname:right.nickname||b.nickname,...sb}};
   if(action==='match_preview')return json(req,{ok:true,match:payload,notice:'넥슨 최신 상세 기록 재조회 완료. 아직 DB에 저장하지 않았습니다.'});
   if(body.confirm!==true)return fail(req,'운영진 확인 절차가 필요합니다.',400);
   const {data:previous,error:prevErr}=await db.from('league_nexon_verified_matches_v1292')
     .select('match_id').eq('match_id',matchId).maybeSingle();
   if(prevErr)throw prevErr;
   if(previous)return fail(req,'이미 확정 보관된 넥슨 경기 ID입니다. 중복 저장할 수 없습니다.',409);
   const {error:saveErr}=await db.from('league_nexon_verified_matches_v1292').insert({
     match_id:matchId,season_id:4,player_a:playerA,player_b:playerB,
     match_date:detail?.matchDate||null,score_a:sa.goals,score_b:sb.goals,stats:payload,
     verified_by:userData.user.id,
   });
   if(saveErr){if(saveErr.code==='23505')return fail(req,'이미 확정된 경기입니다.',409);throw saveErr;}
   return json(req,{ok:true,match:payload,notice:'시즌 4 경기 상세 기록을 별도 검증 저장소에 보관했습니다. 정규리그 점수·승점은 미변경입니다.'});
  }
  if(action==='list'){
   const {data,error}=await db.from(table).select('player_name,nickname,level,synced_at').order('player_name');
   if(error)throw error;
   return json(req,{ok:true,rows:data||[]});
  }
  if(!isSafe(body.player_name))return fail(req,'참가자 이름은 1~40자로 입력하세요.',400);
  const player_name=(body.player_name as string).trim();
  if(action==='unlink'){
   const {error}=await db.from(table).delete().eq('player_name',player_name);if(error)throw error;
   return json(req,{ok:true});
  }
  if(!isSafe(body.nickname))return fail(req,'FC 온라인 닉네임은 1~40자로 입력하세요.',400);
  const nickname=(body.nickname as string).trim();
  const apiKey=env('NEXON_OPEN_API_KEY');
  const headers={'x-nxopen-api-key':apiKey};
  const lookup=await fetch('https://open.api.nexon.com/fconline/v1/id?nickname='+encodeURIComponent(nickname),{headers});
  if(!lookup.ok){
   if(lookup.status===404)return fail(req,'해당 FC 온라인 감독 닉네임을 찾지 못했습니다.',404);
   if(lookup.status===429)return fail(req,'넥슨 API 호출 제한입니다. 잠시 후 다시 시도하세요.',429);
   return fail(req,'넥슨 감독 조회 실패 (HTTP '+lookup.status+')',502);
  }
  const ident=await lookup.json();
  const ouid=ident?.ouid;
  if(typeof ouid!=='string'||!ouid.trim())return fail(req,'넥슨 응답에서 OUID를 받지 못했습니다.',502);
  // Prevent linking one Nexon identity to multiple league participants.
  const {data:duplicate,error:dupError}=await db.from(table).select('player_name').eq('ouid',ouid).maybeSingle();
  if(dupError)throw dupError;
  if(duplicate&&duplicate.player_name!==player_name)return fail(req,'이미 다른 DIT 참가자에 등록된 넥슨 계정입니다.',409);
  // Protect accidental reassignment: unlink old record deliberately first.
  const {data:existing,error:existingError}=await db.from(table).select('ouid').eq('player_name',player_name).maybeSingle();
  if(existingError)throw existingError;
  if(existing&&existing.ouid!==ouid)return fail(req,'기존 넥슨 계정이 연결되어 있습니다. 기존 연결을 해제한 후 다시 등록하세요.',409);
  let level:number|null=null;
  const basic=await fetch('https://open.api.nexon.com/fconline/v1/user/basic?ouid='+encodeURIComponent(ouid),{headers});
  if(basic.ok){const data=await basic.json();if(Number.isInteger(data?.level))level=data.level;}
  const {data:row,error}=await db.from(table).upsert({player_name,nickname,ouid,level,synced_at:new Date().toISOString(),updated_at:new Date().toISOString()},{onConflict:'player_name'}).select('player_name,nickname,level,synced_at').single();
  if(error)throw error;
  return json(req,{ok:true,row});
 }catch(err){
  console.error('nexon-account-link error',err instanceof Error?err.message:'unknown');
  return fail(req,'서버 처리 실패: DB 설치 및 서버 환경변수를 확인하세요.',500);
 }
});
