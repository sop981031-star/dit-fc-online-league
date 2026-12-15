// Run in Deno without network or environment privileges.
import assert from 'node:assert/strict';
let handler,params;
Deno.serve=f=>{handler=f};
Deno.env.get=()=> 'mock';
globalThis.mockClient={
 auth:{getUser:()=>({data:{user:{id:'admin'}}})},
 from:()=>({select:()=>({eq:()=>({maybeSingle:()=>({data:{}})})})}),
 rpc(name,args){
  if(name==='dfl_claim_official')return {data:{fixture_id:77,season_id:5,home:'A',away:'B',home_ouid:'aa',
   home_extra:['alt'],away_ouid:'bb',home_score:2,away_score:1,started_at:'2026-12-14T05:52:20.93821+09:00',
   version_at:'2026-12-14T05:53:20.93821+09:00',lease:'test'}};
  params=args;return {data:name==='dfl_finish_official'?'linked':{player:'A'}};
 }
};
globalThis.fetch=async url=>{
 if(url.includes('id?nickname='))return Response.json({ouid:'alt'});
 if(url.includes('user/basic'))return Response.json({ouid:'alt',nickname:'verified'});
 if(url.includes('user/match'))return Response.json(['synthetic-07']);
 if(!url.includes('match-detail'))throw Error('unexpected URL');
 return Response.json({matchId:'synthetic-07',matchType:40,matchDate:'2026-12-13T20:53:20',
  matchInfo:['alt','bb'].map((ouid,i)=>({ouid,shoot:{goalTotal:2-i},matchDetail:{matchEndType:0},
  player:[{spId:42,spPosition:0,status:{spRating:8,goal:2-i}}]}))});
};
const call=body=>handler(new Request('https://mock.invalid',{method:'POST',headers:{authorization:'Bearer mock','x-friendly-sync-secret':'mock'},body:JSON.stringify(body)}));
await import('../supabase/functions/nexon-friendly-sync/index.ts');
assert.equal((await call({mode:'official'})).status,200);
assert.equal(params.p_candidates[0].home_ouid,'alt');
assert.equal(params.p_candidates[0].match_date,'2026-12-13T20:53:20.000Z');
await import('../supabase/functions/nexon-extra-coach/index.ts');
const reply=await call({action:'promote',player:'A',nickname:'verified',id:'test',ouid:'forged'});
assert.equal(reply.status,200);
assert.equal(params.p_ouid,'alt');
assert.equal(params.p_actor,'admin');
assert.equal((await reply.json()).ouid,undefined);
console.log('PASS Deno: KST to UTC scope, actual extra, verified promotion, no network');
let accept=false;
globalThis.mockClient.from=table=>{
 const data={league_admins:{},league_members:null,league_nexon_accounts_v1290:{ouid:'primary'},
  league_nexon_squad_profiles_v1294:{match_id:'old',synced_at:'2026-12-01T00:00:00Z'}}[table];
 return {select(){return this},eq(){return this},maybeSingle(){return {data}}};
};
globalThis.mockClient.rpc=(name,args)=>{
 assert.equal(name,'dfl_save_primary_squad');
 assert.equal(args.p_ouid,'primary');
 assert.equal(args.p_old_id,'old');
 assert.equal(args.p_payload.squad.length,11);
 return {data:accept};
};
globalThis.fetch=async url=>{
 if(url.pathname.endsWith('user/match')){
  assert.equal(url.searchParams.get('ouid'),'primary');
  return Response.json(['squad-07']);
 }
 return Response.json({matchId:'squad-07',matchType:40,matchDate:'2026-12-02T10:00:00',
  matchInfo:[{ouid:'primary',matchDetail:{matchEndType:0},player:Array.from({length:11},(_,i)=>({spId:10+i,spPosition:i}))}]});
};
await import('../supabase/functions/nexon-squad-profile/index.ts');
const refresh=()=>call({action:'refresh',player_name:'A',ouid:'untrusted'});
assert.equal((await refresh()).status,409);
accept=true;
assert.equal((await (await refresh()).json()).match_id,'squad-07');
console.log('PASS primary-only roster and stale update rejection');
