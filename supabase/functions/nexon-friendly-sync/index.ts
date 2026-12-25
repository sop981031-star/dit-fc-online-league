import { teamGoals } from '../_shared/score.mjs';
// V14.6.0 — Recent-only 1v1 friendly sync. Official league matches are never imported as friendlies.
// API game times are UTC. Only matches from the last 36 hours are eligible for a new import.
// IMPORTANT: This endpoint MUST retain x-friendly-sync-secret authentication. Verify JWT is OFF
// only for this cron-only function; never expose the secret in public GitHub/browser code.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { scanOfficial } from './official.mjs';
import { projectAdvancedSource } from '../_shared/advanced-stats.mjs';
import { projectGoalkeepers } from '../_shared/yashin.mjs';
import { projectTimelineSource } from '../_shared/match-timeline.mjs';
function secret(name:string){const value=Deno.env.get(name);if(!value)throw Error('Missing secret: '+name);return value;}
const respond=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json;charset=utf-8','cache-control':'no-store'}});
const n=(value:any):number|null=>value===null||value===undefined||value===''?null:Number.isFinite(Number(value))?Number(value):null;
const validMatchId=(value:any)=>typeof value==='string'&&/^[a-zA-Z0-9_-]{8,100}$/.test(value);
const WINDOW_MS=36*3600*1000,DETAIL_CAP=80,LIST_CAP=50;
function parseMatchDate(value:any):string|null{
 if(typeof value!=='string')return null;
 const s=value.trim();if(!/^\d{4}-\d{2}-\d{2}[T ]\d\d:\d\d:\d\d/.test(s))return null;
 const normalized=s.replace(' ','T');
 // FC Online matchDate is supplied in UTC; a missing timezone suffix must not be read as KST.
 const zoned=/(?:Z|[+-]\d\d:?\d\d)$/i.test(normalized)?normalized:normalized+'Z';
 const ms=Date.parse(zoned);return Number.isFinite(ms)?new Date(ms).toISOString():null;
}
function summary(p:any,other:any){return {nickname:String(p.nickname||''),goals:teamGoals(p,other),shoot_total:n(p.shoot?.shootTotal),shoot_effective:n(p.shoot?.effectiveShootTotal),possession:n(p.matchDetail?.possession),pass_total:n(p.pass?.passTry),pass_success:n(p.pass?.passSuccess),players:(Array.isArray(p.player)?p.player:[]).slice(0,30).map((s:any)=>({sp_id:n(s.spId),sp_position:n(s.spPosition),sp_grade:n(s.spGrade),rating:n(s.status?.spRating),goals:n(s.status?.goal),assists:n(s.status?.assist)})).filter((x:any)=>Number.isSafeInteger(x.sp_id)&&x.sp_id>0),timeline_source:projectTimelineSource(p)};}
async function api(path:string){const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),10000);try{const res=await fetch('https://open.api.nexon.com'+path,{headers:{'x-nxopen-api-key':secret('NEXON_OPEN_API_KEY')},signal:controller.signal});if(!res.ok)throw Error('NEXON HTTP '+res.status);return await res.json();}finally{clearTimeout(timer);}}
Deno.serve(async request=>{
 if(request.method!=='POST')return respond({ok:false,error:'POST only'},405);
 const supplied=request.headers.get('x-friendly-sync-secret')||'',expected=secret('FRIENDLY_SYNC_SECRET');
 const a=new TextEncoder().encode(supplied),b=new TextEncoder().encode(expected);
 let difference=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)difference|=(a[i]||0)^(b[i]||0);
 if(difference!==0)return respond({ok:false,error:'Forbidden'},403);
 const db=createClient(secret('SUPABASE_URL'),secret('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
 const body=await request.json().catch(()=>null);
 if(body?.mode==='yashin-backfill' || body?.mode==='advanced-backfill'){
  const targeted=body.mode==='advanced-backfill';
  if(targeted&&(!Number.isSafeInteger(body.fixture_id)||body.fixture_id<1||!validMatchId(body.match_id)))return respond({ok:false,error:'Invalid backfill target'},400);
  // An explicit operations request, separate from both scheduled sync paths.
  const {data:missing,error}=await db.rpc('dfl_s4_yashin_raw_targets');
  if(error)return respond({ok:false,error:'Raw target lookup failed'},500);
  const targets=targeted?missing.filter((t:any)=>Number(t.fixture_id)===body.fixture_id&&t.match_id===body.match_id):missing;
  const results=[];
  for(let offset=0;offset<Math.min(targets.length,24);offset+=4){
   const batch=await Promise.all(targets.slice(offset,offset+4).map(async (t:any)=>{
    if(!validMatchId(t.match_id))return {fixture_id:t.fixture_id,result:'invalid_id'};
    try{
     const raw=await api('/fconline/v1/match-detail?matchid='+encodeURIComponent(t.match_id));
     const a=raw.matchInfo?.find((side:any)=>side.ouid===t.ouid_a);
     const b=raw.matchInfo?.find((side:any)=>side.ouid===t.ouid_b);
     if(targeted&&(raw.matchId!==t.match_id||raw.matchType!==40||raw.matchInfo?.length!==2||
       a?.matchDetail?.matchEndType!==0||b?.matchDetail?.matchEndType!==0||a===b))
       return {fixture_id:t.fixture_id,result:'verification_failed'};
     const {data:saved,error:write}=await db.rpc('dfl_s4_yashin_capture_raw',{
      p_fixture:t.fixture_id,p_match:t.match_id,p_raw:raw,p_a:projectGoalkeepers(a)??[],p_b:projectGoalkeepers(b)??[]
     });
     return {fixture_id:t.fixture_id,result:write?'write_failed':saved?'saved':'verification_failed'};
    }catch(e){
     const message=e instanceof Error?e.message:'';
     return {fixture_id:t.fixture_id,result:/^NEXON HTTP [0-9]{3}$/.test(message)?message:'request_failed'};
    }
   }));
   results.push(...batch);
   if(batch.some(r=>['NEXON HTTP 401','NEXON HTTP 403','NEXON HTTP 429'].includes(r.result)))break;
  }
  return respond({ok:results.length===targets.length&&results.every(r=>r.result==='saved'),targets:targets.length,results});
 }
 if(body?.mode==='official'){
  let job;
  const finishJob=(j:any,candidates:unknown[],scans:unknown)=>{
   const params={p_fixture:j.fixture_id,p_lease:j.lease,p_candidates:candidates,p_scans:scans};
   return j.season_id>4
    ? db.rpc('dfl_finish_official',{...params,p_season:j.season_id})
    : db.rpc('dfl_s4_finish_sync',{...params,p_match:null});
  };
  try{
   let {data:claimed,error}=await db.rpc('dfl_claim_official');
   if(error?.code==='PGRST202'||error?.code==='42883'){
    ({data:claimed,error}=await db.rpc('dfl_s4_claim_sync'));
   }
   if(error)throw error;
   job=claimed;
   if(!job)return respond({ok:true,state:'idle'});
   const result=await scanOfficial(job,api,parseMatchDate,(side:any,other:any)=>({...summary(side,other),yashin_gks:projectGoalkeepers(side),advanced_source:projectAdvancedSource(side)}));
   const {data:state,error:finish}=await finishJob(job,result.candidates,result.scans);
   if(finish)throw finish;
   if(state!=='linked')console.info('Official sync deferred',JSON.stringify({
    fixture_id:job.fixture_id,state,attempt:job.attempt,candidates:result.candidates.length,
    continue_next_cron:result.scans.v2.continue_next_cron===true,...result.scanDiagnostics
   }));
   return respond({ok:true,state});
  }catch(e){
   console.error('Official match sync failed',e);
   if(job){
    const {error:recordError}=await finishJob(job,[],null);
    if(recordError)console.error('Unable to record official lookup failure',recordError);
   }
   return respond({ok:false,error:'Official sync failed'},500);
  }
 }
 let runId:number|undefined,failed=false,candidates=0,imported=0,skipped=0,errors=0,outsideWindow=0,detailsChecked=0;
 let message='';
 try{
  const run=await db.from('league_friendly_sync_runs_v1301').insert({status:'running'}).select('run_id').single();if(run.error)throw run.error;runId=run.data.run_id;
  const accountsResult=await db.rpc('dfl_active_coaches');if(accountsResult.error)throw accountsResult.error;
  const accounts=(accountsResult.data||[]).filter((x:any)=>x.player_name&&x.ouid);
  const byOuid=new Map(accounts.map((x:any)=>[x.ouid,x.player_name]));
  const lists:string[][]=[];
  for(const coach of accounts){
   try{const ids=await api('/fconline/v1/user/match?ouid='+encodeURIComponent(coach.ouid)+'&matchtype=40&offset=0&limit='+LIST_CAP);
    lists.push(Array.isArray(ids)?ids.filter(validMatchId):[]);
   }catch(e){errors++;lists.push([]);console.error('List fetch failed for participant',String(e));}
  }
  // Round-robin across coaches: one active member cannot starve every other member's latest results.
  const pool=new Set<string>();for(let rank=0;rank<LIST_CAP;rank++)for(const arr of lists)if(arr[rank])pool.add(arr[rank]);
  const ids=[...pool];candidates=ids.length;
  if(!ids.length){message='No candidates found';return respond({ok:true,imported,skipped,errors,candidates,details_checked:0,notice:message});}
  const recorded=new Set<string>(),official=new Set<string>(),rejected=new Set<string>();
  for(let pos=0;pos<ids.length;pos+=80){
   const chunk=ids.slice(pos,pos+80);
   const [known,linked,seen]=await Promise.all([
    db.from('league_preseason_matches_v1298').select('match_id').in('match_id',chunk),
    db.rpc('dfl_official_reserved_ids',{p_ids:chunk}),
    db.from('league_friendly_seen_v1460').select('match_id').in('match_id',chunk).gt('expires_at',new Date().toISOString())
   ]);
   if(known.error)throw known.error;if(linked.error)throw linked.error;if(seen.error)throw seen.error;
   for(const x of known.data||[])recorded.add(x.match_id);
   for(const x of linked.data||[])official.add(x.match_id);
   for(const x of seen.data||[])rejected.add(x.match_id);
  }
  const unseen=ids.filter(id=>!recorded.has(id)&&!official.has(id)&&!rejected.has(id));
  async function remember(id:string){
   const {error}=await db.from('league_friendly_seen_v1460').upsert({match_id:id,expires_at:new Date(Date.now()+30*86400000).toISOString()},{onConflict:'match_id'});
   if(error)console.error('Non-eligible match cache insert failed:',error.message);
  }
  for(const id of unseen.slice(0,DETAIL_CAP)){
   detailsChecked++;
   try{
    const match=await api('/fconline/v1/match-detail?matchid='+encodeURIComponent(id));
    const date=parseMatchDate(match?.matchDate),time=date?Date.parse(date):NaN,now=Date.now();
    if(!date||time<now-WINDOW_MS||time>now+10*60*1000){outsideWindow++;skipped++;await remember(id);continue;}
    const infos=Array.isArray(match?.matchInfo)?match.matchInfo:[];
    if(match?.matchId!==id||Number(match?.matchType)!==40||infos.length!==2){skipped++;await remember(id);continue;}
    const participants=infos.map((p:any)=>({name:byOuid.get(p.ouid),info:p}));
    if(!participants[0].name||!participants[1].name||participants[0].name===participants[1].name){skipped++;await remember(id);continue;}
    const first=participants[0],second=participants[1];
    const [left,right]=String(first.name).localeCompare(String(second.name),'ko')<=0?[first,second]:[second,first];
    const sa=teamGoals(left.info,right.info),sb=teamGoals(right.info,left.info);
    if(sa===null||sb===null||![sa,sb].every(v=>Number.isInteger(v)&&v>=0&&v<=99)){skipped++;await remember(id);continue;}
    // Recheck official links immediately before writing. Existing official match rows are never touched.
    const {data:nowOfficial,error:officialErr}=await db.rpc('dfl_official_reserved_ids',{p_ids:[id]});
    if(officialErr)throw officialErr;if(nowOfficial?.length){skipped++;continue;}
    const stats={match_id:id,match_type:40,match_date:date,player_a:left.name,player_b:right.name,a:summary(left.info,right.info),b:summary(right.info,left.info)};
    const save=await db.rpc('dfl_save_friendly',{p_stats:stats,p_left:left.info.ouid,p_right:right.info.ouid});
    if(save.error){if(save.error.code==='23505'){skipped++;continue;}throw save.error;}if(!save.data){skipped++;continue;}imported++;
   }catch(e){errors++;console.error('Recent match import failed',id,String(e));}
  }
  if(unseen.length>DETAIL_CAP)message='Detail cap reached; remaining unknown IDs will be revisited at next sync';
  else message='Recent-only sync; '+outsideWindow+' older/unparseable candidate(s) skipped';
  return respond({ok:errors===0,imported,skipped,errors,candidates,details_checked:detailsChecked,outside_window:outsideWindow,notice:message});
 }catch(e){failed=true;errors++;message='Sync failed: '+String(e);console.error(message);return respond({ok:false,error:'Sync failed; inspect Edge Function logs',imported,errors},500);
 }finally{
  if(runId){const {error}=await db.from('league_friendly_sync_runs_v1301').update({finished_at:new Date().toISOString(),status:failed?'failed':errors?'partial':'completed',candidates,imported,skipped,errors,detail:message.slice(0,500)}).eq('run_id',runId);if(error)console.error('Sync audit update failed',error.message);}
 }
});
