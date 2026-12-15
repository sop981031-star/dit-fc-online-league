import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import assert from 'node:assert/strict';
import {scanOfficial} from '../supabase/functions/nexon-friendly-sync/official.mjs';
const code=readFileSync('supabase/functions/nexon-extra-coach/index.ts','utf8').replace(/^import .*$/gm,'');
let handler,admin=false,changed=false,wrong=false;
const calls=[];
const input={player:'강석규',nickname:'머빡이강석규'};
const db={auth:{getUser:async()=>({data:{user:{id:'actor'}}})},
 from:()=>({select:()=>({eq:()=>({maybeSingle:()=>({data:admin})})})}),
 rpc:(name,params)=>{assert.equal(name,'dfl_extra_coach');calls.push(params);return {data:{nickname:params.p_nickname}};}};
runInNewContext(stripTypeScriptTypes(code),{
 Deno:{serve:f=>{handler=f},env:{get:()=> 'mock'}},createClient:()=>db,
 Response,TextEncoder,AbortSignal,crypto,fetch:async url=>{
  const ouid=changed?'changed':'synthetic';
  return Response.json(url.includes('id?nickname=')?{ouid}:{ouid,nickname:wrong?'different':input.nickname});
 }
});
const run=(action,proof='',auth=true)=>handler(new Request('https://mock.invalid',{method:'POST',headers:auth?{authorization:'Bearer mock'}:{},body:JSON.stringify({...input,action,proof,ouid:'untrusted',p_actor:'other'})}));
assert.equal((await run('verify','',false)).status,401);
assert.equal((await run('verify')).status,403);admin=true;
wrong=true;assert.equal((await run('verify')).status,502);wrong=false;
assert.equal((await run('add')).status,409);
assert.equal(calls.length,0);
const result=await (await run('verify')).json();
assert.ok(result.proof&&!result.ouid);
changed=true;assert.equal((await run('add',result.proof)).status,409);
changed=false;assert.equal((await run('add',result.proof)).status,200);
assert.deepEqual(calls.map(c=>[c.p_action,c.p_actor,c.p_ouid]),[['verify','actor','synthetic'],['add','actor','synthetic']]);
assert.equal((await run('promote')).status,400);
assert.equal((await run('rename')).status,200);
assert.equal(calls.at(-1).p_ouid,'synthetic');
const job={home:'A',away:'B',home_score:2,away_score:0,home_ouid:'main',away_ouid:'other',home_extra:['alt'],away_extra:['alt2'],started_at:'2026-01-01Z'};
const ids=Array.from({length:27},(_,i)=>'fixture-'+String(i).padStart(3,'0'));
const seen=[];
const api=async url=>{
 const params=new URL(url,'https://mock.invalid').searchParams,id=params.get('matchid');
 if(!id)return params.get('ouid').startsWith('alt')?ids:[];
 seen.push(id);
 const p=(ouid,goals)=>({ouid,goals,matchDetail:{matchEndType:0}});
 return {matchId:id,matchType:40,matchDate:'2026-07-01Z',matchInfo:[p('alt2',0),p(id===ids[0]?'alt':'outsider',2)]};
};
const scan=j=>scanOfficial(j,api,d=>new Date(d).toISOString(),p=>({goals:p.goals,players:[{sp_id:2,rating:7}]}));
const first=await scan(job);
assert.equal(seen.length,24);assert.equal(first.scans.v2.complete,false);assert.equal(first.scans.v2.continue_next_cron,true);
const second=await scan({...job,scans:first.scans});
assert.equal(second.scans.v2.complete,true);assert.equal(seen.length,27);
assert.deepEqual(second.candidates.map(c=>[c.home_ouid,c.away_ouid]),[['alt','alt2']]);
assert.equal((await scan({...job,scans:second.scans,home_extra:[]})).candidates.length,0);
assert.equal((await scan({...job,home_extra:['other']})).scans.v2.complete,false);
console.log('PASS auth, identity mismatch, OUID rotation, 4 feeds, 24+3 continuation, deactivation and ambiguous ownership');
const {execFileSync}=await import('node:child_process');
const preflight=execFileSync(process.execPath,['scripts/build-coach-preflight.mjs'],{encoding:'utf8'}).replace(/^import .*$/gm,'');
const readonly={auth:db.auth,from:table=>table==='league_admins'?db.from():({select:()=>({eq:key=>key==='ouid'?{count:0}:{single:()=>({data:{nickname:'나는강석규입니다',ouid:'primary'}})}})})};
runInNewContext(stripTypeScriptTypes(preflight),{Deno:{serve:f=>{handler=f},env:{get:()=> 'mock'}},createClient:()=>readonly,
 Response,AbortSignal,fetch:async()=>Response.json({ouid:'synthetic',nickname:input.nickname})});
assert.equal((await run('verify','',false)).status,401);
assert.deepEqual(await (await run('verify')).json(),{ok:true,nickname:input.nickname,verified:true,primary_unchanged:true,distinct:true,already_registered:false});
console.log('PASS read-only admin preflight without OUID disclosure');
