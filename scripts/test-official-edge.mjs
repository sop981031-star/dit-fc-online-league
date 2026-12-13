// Execute the real handler with injected local RPC and empty candidate feeds.
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {scanOfficial} from '../supabase/functions/nexon-friendly-sync/official.mjs';
const source=readFileSync('supabase/functions/nexon-friendly-sync/index.ts','utf8').replace(/^import .*$/gm,'');
for(const season of [4,6,'legacy']){
 let handler;
 const calls=[];
 const rpc=async(name,args)=>{
   calls.push([name,args]);
   if(name==='dfl_claim_official'&&season==='legacy')return {error:{code:'PGRST202'}};
   if(name.includes('claim'))return {data:{fixture_id:17,lease:'test',home:'A',away:'B',home_ouid:'a',away_ouid:'b',
    home_score:2,away_score:1,started_at:'2026-01-01T00:00:00Z',version_at:'stamp',season_id:season===6?6:undefined}};
   return {data:'no_match'};
 };
 runInNewContext(stripTypeScriptTypes(source),{
   Deno:{serve:f=>{handler=f},env:{get:()=> 'mock'}},createClient:()=>({rpc}),scanOfficial,
   Response,TextEncoder,AbortController,setTimeout,clearTimeout,fetch:async()=>Response.json([])
 });
 const run=key=>handler(new Request('https://mock.invalid',{method:'POST',headers:{'x-friendly-sync-secret':key},body:'{"mode":"official"}'}));
 assert.equal((await run('wrong')).status,403);assert.equal(calls.length,0);
 assert.equal((await run('mock')).status,200);
 assert.equal(calls[0][0],'dfl_claim_official');
 if(season==='legacy')assert.equal(calls[1][0],'dfl_s4_claim_sync');
 const [name,args]=calls.at(-1);
 assert.equal(name,season===6?'dfl_finish_official':'dfl_s4_finish_sync');
 assert.equal(args.p_season,season===6?6:undefined);
 assert.equal(args.p_scans.v2.complete,true);
}
console.log('PASS worker auth, S4, legacy fallback and common RPC routing');
