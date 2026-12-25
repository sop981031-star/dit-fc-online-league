import { teamGoals } from '../_shared/score.mjs';
// V12.9.6 - draft fixture linking, no official score mutations.
// Secrets: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, NEXON_OPEN_API_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { projectAdvancedSource } from '../_shared/advanced-stats.mjs';
import { projectGoalkeepers } from '../_shared/yashin.mjs';
import { projectTimelineSource } from '../_shared/match-timeline.mjs';
const origins = new Set(['https://dit-fc-online-league.vercel.app']);
function cors(req:Request){const o=req.headers.get('Origin')||'';return o&&origins.has(o)?{
 'Access-Control-Allow-Origin':o,'Access-Control-Allow-Methods':'POST, OPTIONS',
 'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type',
 'Access-Control-Max-Age':'3600','Vary':'Origin'}:{'Vary':'Origin'};}
function reply(req:Request,payload:unknown,status=200){return new Response(JSON.stringify(payload),{status,headers:{...cors(req),'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});}
function env(k:string){const v=Deno.env.get(k);if(!v)throw Error('Missing server secret: '+k);return v;}
function err(req:Request,s:string,status:number){return reply(req,{ok:false,error:s},status);}
const validId=(v:unknown)=>typeof v==='string' && /^[a-zA-Z0-9_-]{8,100}$/.test(v);
const num=(v:unknown):number|null=>v===null||v===undefined||v===''?null:Number.isFinite(Number(v))?Number(v):null;
Deno.serve(async(req:Request)=>{
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors(req)});
 if(req.method!=='POST')return err(req,'POST only',405);
 const token=(req.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'').trim();
 if(!token)return err(req,'관리자 로그인 세션이 필요합니다.',401);
 try{
  const url=env('SUPABASE_URL'),anon=env('SUPABASE_ANON_KEY'),service=env('SUPABASE_SERVICE_ROLE_KEY');
  const auth=createClient(url,anon,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:ud,error:ue}=await auth.auth.getUser(token);
  if(ue||!ud.user)return err(req,'관리자 로그인 세션이 만료되었습니다.',401);
  const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:admin,error:ae}=await db.from('league_admins').select('user_id').eq('user_id',ud.user.id).maybeSingle();
  if(ae)throw ae;if(!admin)return err(req,'운영진에게만 허용됩니다.',403);
  let input:Record<string,unknown>;
  try{input=await req.json();}catch{return err(req,'잘못된 입력',400);}
  const action=String(input.action||'');if(!['list','link','unlink','test','stats'].includes(action))return err(req,'지원하지 않는 작업',400);
  // Test mode: re-verify a real NEXON match for two enrolled coaches WITHOUT ANY DB writes.
  if(action==='test'){
   const pA=String(input.player_a||'').trim(),pB=String(input.player_b||'').trim();
   if(!pA||!pB||pA===pB||!validId(input.match_id))return err(req,'서로 다른 두 참가자와 매치 ID를 입력해 주세요.',400);
   const {data:accounts,error:acE}=await db.from('league_nexon_accounts_v1290').select('player_name,ouid').in('player_name',[pA,pB]);
   if(acE)throw acE;
   const a=accounts?.find((x:any)=>x.player_name===pA),b=accounts?.find((x:any)=>x.player_name===pB);
   if(!a||!b||a.ouid===b.ouid)return err(req,'두 참가자의 서로 다른 넥슨 계정 연동이 필요합니다.',409);
   const endpoint=new URL('https://open.api.nexon.com/fconline/v1/match-detail');endpoint.searchParams.set('matchid',String(input.match_id));
   const response=await fetch(endpoint.toString(),{headers:{'x-nxopen-api-key':env('NEXON_OPEN_API_KEY')},signal:AbortSignal.timeout(12000)});
   if(!response.ok)return err(req,'넥슨 매치 검증 실패 (HTTP '+response.status+')',response.status===429?429:502);
   const record=await response.json(),infos=Array.isArray(record?.matchInfo)?record.matchInfo:[];
   const ia=infos.find((p:any)=>p?.ouid===a.ouid),ib=infos.find((p:any)=>p?.ouid===b.ouid);
   if(infos.length!==2||!ia||!ib||Number(record.matchType)!==40)return err(req,'해당 경기는 두 참가자의 스페셜 매치 클래식 1:1이 아닙니다.',409);
   const scoreA=teamGoals(ia,ib),scoreB=teamGoals(ib,ia);
   if(scoreA===null||scoreB===null)return err(req,'경기 스코어를 확인할 수 없습니다.',422);
   return reply(req,{ok:true,test_only:true,match_id:String(input.match_id),match_date:record.matchDate||null,player_a:pA,player_b:pB,score_a:scoreA,score_b:scoreB,notice:'실제 넥슨 경기 일치 검증 성공 · 저장하지 않았습니다.'});
  }
  // Calculated entirely from season fixture links. Unlinked friendly matches never count.
  if(action==='stats'){
   const {data:seasonInfo,error:seasonError}=await db.from('league_seasons_v127').select('status').eq('season_id',4).maybeSingle();
   if(seasonError)throw seasonError;
   const {data:all,error:readError}=await db.from('league_nexon_fixture_links_v1296')
    .select('fixture_num,player_a,player_b,match_id,score_a,score_b,match_stats').eq('season_id',4).order('fixture_num');
   if(readError)throw readError;
   const {data:storedState,error:stateError}=await db.from('league_season_states_v127').select('payload').eq('season_id',4).maybeSingle();
   if(stateError)throw stateError;
   const draftMatches=Array.isArray(storedState?.payload?.matches)?storedState.payload.matches:[];
   // A changed fixture/roster invalidates its previous link for statistical purposes.
   const valid=(all||[]).filter((r:any)=>{
    const f=draftMatches.find((x:any)=>Number(x.num)===Number(r.fixture_num));
    return f&&f.a===r.player_a&&f.b===r.player_b;
   });
   const invalidCount=(all||[]).length-valid.length;
   const teamMap=new Map<string,any>(),playerMap=new Map<string,any>();
   const team=(name:string)=>{if(!teamMap.has(name))teamMap.set(name,{name,played:0,win:0,draw:0,loss:0,gf:0,ga:0,points:0});return teamMap.get(name);};
   for(const r of valid){
    const a=team(r.player_a),b=team(r.player_b),sa=Number(r.score_a),sb=Number(r.score_b);
    for(const [t,goals,against] of [[a,sa,sb],[b,sb,sa]] as any[]){t.played++;t.gf+=goals;t.ga+=against;}
    if(sa===sb){a.draw++;b.draw++;a.points++;b.points++;}
    else {const winner=sa>sb?a:b,loser=sa>sb?b:a;winner.win++;winner.points+=3;loser.loss++;}
    const details=r.match_stats||{};
    const validPlayers:any[]=[];
    for(const [side,owner] of [['a',r.player_a],['b',r.player_b]] as [string,string][]){
     const players=Array.isArray(details?.[side]?.players)?details[side].players:[];
     for(const p of players){
      const sp=Number(p?.sp_id);if(!Number.isSafeInteger(sp)||sp<=0)continue;
      const key=owner+'|'+sp;
      if(!playerMap.has(key))playerMap.set(key,{owner,sp_id:sp,games:0,goals:0,assists:0,rating_sum:0,rating_games:0,mvp:0});
      const item=playerMap.get(key);item.games++;item.goals+=Number(p.goals)||0;item.assists+=Number(p.assists)||0;
      const rating=Number(p.rating);if(Number.isFinite(rating)&&rating>0){item.rating_sum+=rating;item.rating_games++;validPlayers.push({key,rating});}
     }
    }
    if(validPlayers.length){const highest=Math.max(...validPlayers.map(x=>x.rating));for(const x of validPlayers.filter(x=>x.rating===highest)){playerMap.get(x.key).mvp++;}}
   }
   const standings=[...teamMap.values()].map(t=>({...t,gd:t.gf-t.ga})).sort((a,b)=>b.points-a.points||b.gd-a.gd||b.gf-a.gf||a.name.localeCompare(b.name,'ko'));
   const players=[...playerMap.values()].map(p=>({...p,avg_rating:p.rating_games?Math.round(p.rating_sum/p.rating_games*100)/100:null})).sort((a,b)=>b.goals-a.goals||b.assists-a.assists);
   return reply(req,{ok:true,season_id:4,season_status:seasonInfo?.status||'unknown',preview_only:seasonInfo?.status==='draft',linked_matches:valid.length,stale_links:invalidCount,standings,players});
  }
  // Trust ONLY server-side saved draft fixtures, never user-provided fixture names.
  const {data:season,error:se}=await db.from('league_seasons_v127').select('status').eq('season_id',4).maybeSingle();
  const {data:stored,error:st}=await db.from('league_season_states_v127').select('payload').eq('season_id',4).maybeSingle();
  if(se||st)throw se||st;
  if(season?.status!=='draft'||!stored?.payload)return err(req,'시즌 4가 DRAFT 상태가 아닙니다. 실제 운영 상태는 수정하지 않습니다.',409);
  const fixtures=Array.isArray(stored.payload.matches)?stored.payload.matches:[];
  const table='league_nexon_fixture_links_v1296';
  if(action==='list'){
   const {data:links,error:le}=await db.from(table).select('fixture_num,player_a,player_b,match_id,match_date,score_a,score_b,linked_at').eq('season_id',4).order('fixture_num');
   if(le)throw le;
   return reply(req,{ok:true,fixtures:fixtures.map((m:any)=>({num:m.num,round:m.round,a:m.a,b:m.b,sa:m.sa??null,sb:m.sb??null})),links:links||[],status:'draft'});
  }
  const fixtureNum=Number(input.fixture_num);
  if(!Number.isSafeInteger(fixtureNum)||fixtureNum<1)return err(req,'대진 번호를 선택해 주세요.',400);
  const fixture=fixtures.find((m:any)=>m&&Number(m.num)===fixtureNum);
  if(!fixture||typeof fixture.a!=='string'||typeof fixture.b!=='string')return err(req,'DB에 저장된 시즌 4 대진이 아닙니다.',404);
  if(fixture.sa!==null&&fixture.sa!==undefined||fixture.sb!==null&&fixture.sb!==undefined)return err(req,'이미 점수가 있는 대진은 연결하지 않습니다.',409);
  if(action==='unlink'){
   const {error:e}=await db.from(table).delete().eq('season_id',4).eq('fixture_num',fixtureNum);
   if(e)throw e;return reply(req,{ok:true,notice:'연결 해제 완료. 시즌 경기 기록은 변경하지 않았습니다.'});
  }
  if(!validId(input.match_id)||input.confirm!==true)return err(req,'매치 ID와 관리자 확인이 필요합니다.',400);
  const matchId=String(input.match_id);
  const {data:accounts,error:accErr}=await db.from('league_nexon_accounts_v1290').select('player_name,ouid').in('player_name',[fixture.a,fixture.b]);
  if(accErr)throw accErr;
  const accA=accounts?.find((a:any)=>a.player_name===fixture.a),accB=accounts?.find((a:any)=>a.player_name===fixture.b);
  if(!accA||!accB||accA.ouid===accB.ouid)return err(req,'두 대진 참가자 모두 서로 다른 넥슨 계정으로 연결되어야 합니다.',409);
  const detailUrl=new URL('https://open.api.nexon.com/fconline/v1/match-detail');detailUrl.searchParams.set('matchid',matchId);
  const apiRes=await fetch(detailUrl.toString(),{headers:{'x-nxopen-api-key':env('NEXON_OPEN_API_KEY')},signal:AbortSignal.timeout(12000)});
  if(!apiRes.ok)return err(req,apiRes.status===429?'넥슨 API 조회 제한 (429)':'경기 검증 실패 (HTTP '+apiRes.status+')',apiRes.status===429?429:502);
  const detail=await apiRes.json();const infos=Array.isArray(detail?.matchInfo)?detail.matchInfo:[];
  const a=infos.find((p:any)=>p?.ouid===accA.ouid),b=infos.find((p:any)=>p?.ouid===accB.ouid);
  if(infos.length!==2||!a||!b||Number(detail.matchType)!==40)return err(req,'스페셜 매치 클래식 1:1 또는 참가자 OUID가 일치하지 않습니다.',409);
  const summarize=(p:any,other:any)=>({
   nickname:String(p.nickname||''),goals:teamGoals(p,other),shoot_total:num(p.shoot?.shootTotal),shoot_effective:num(p.shoot?.effectiveShootTotal),
   yashin_gks:projectGoalkeepers(p),timeline_source:projectTimelineSource(p),possession:num(p.matchDetail?.possession),pass_total:num(p.pass?.passTry),pass_success:num(p.pass?.passSuccess),
   players:(Array.isArray(p.player)?p.player:[]).slice(0,30).map((x:any)=>({sp_id:num(x.spId),sp_position:num(x.spPosition),sp_grade:num(x.spGrade),rating:num(x.status?.spRating),goals:num(x.status?.goal),assists:num(x.status?.assist)})).filter((x:any)=>x.sp_id!==null)
  });
  const sa=summarize(a,b),sb=summarize(b,a);
  const advanced = detail.matchId===matchId && [a,b].every(side=>side.matchDetail?.matchEndType===0);
  if(sa.goals===null||sb.goals===null||!Number.isInteger(sa.goals)||!Number.isInteger(sb.goals)||sa.goals<0||sb.goals<0||sa.goals>99||sb.goals>99)return err(req,'넥슨에서 정상적인 경기 스코어를 확인할 수 없습니다.',422);
  // Prevent a matchId being assigned to any other fixture, including concurrent requests (DB UNIQUE).
  const {data:claimed,error:ce}=await db.from(table).select('fixture_num').eq('match_id',matchId).maybeSingle();if(ce)throw ce;
  if(claimed&&Number(claimed.fixture_num)!==fixtureNum)return err(req,'이 넥슨 경기는 다른 대진에 이미 연결되었습니다.',409);
  const {error:writeError}=await db.from(table).upsert({season_id:4,fixture_num:fixtureNum,player_a:fixture.a,player_b:fixture.b,match_id:matchId,match_date:detail.matchDate||null,score_a:sa.goals,score_b:sb.goals,match_stats:{match_id:matchId,match_type:40,match_date:detail.matchDate||null,player_a:fixture.a,player_b:fixture.b,
    a:advanced?{...sa,advanced_source:projectAdvancedSource(a)}:sa,
    b:advanced?{...sb,advanced_source:projectAdvancedSource(b)}:sb},verified_by:ud.user.id,updated_at:new Date().toISOString()},{onConflict:'season_id,fixture_num'});
  if(writeError){if(writeError.code==='23505')return err(req,'동일 경기 중복 연결입니다.',409);throw writeError;}
  return reply(req,{ok:true,fixture_num:fixtureNum,match_id:matchId,score_a:sa.goals,score_b:sb.goals,notice:'넥슨 매치 연결 완료. 승점·순위·시즌 결과는 변경하지 않았습니다.'});
 }catch(e){console.error('nexon-league-fixture-link',e instanceof Error?e.message:'unknown');return err(req,'서버 오류: 테이블/함수 설정 또는 로그를 확인해 주세요.',500);}
});
