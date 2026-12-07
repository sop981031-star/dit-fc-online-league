import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {scanOfficial} from '../supabase/functions/nexon-friendly-sync/official.mjs';

const html = fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const browser = {};
vm.createContext(browser);
vm.runInContext(html.slice(html.indexOf('function dflMatchTime('),html.indexOf('const DATA=')),browser);
const utc = '2026-12-07T14:23:20';
for (const value of [utc,utc+'Z','2026-12-07T23:23:20+09:00']) {
  assert.equal(browser.dflMatchTime(value),Date.parse(utc+'Z'));
  assert.match(browser.dflMatchClock(value),/23:23:20 KST$/);
}
assert.match(browser.dflMatchClock('2026-12-07T15:01:00Z',true),/08/);

const first='6b16becf0f609acd33c29a61', second='match-second';
const job={registered_at:'2026-12-07T14:24:00Z',started_at:'2026-12-03T00:00:00Z',home:'A',away:'B',
  home_ouid:'home',away_ouid:'away',home_score:1,away_score:4,prior_ids:[],scans:{}};
const person=(ouid,goals,matchEndType=0)=>({ouid,goals,matchDetail:{matchEndType}});
const raw=(id=first,date=utc)=>({matchId:id,matchDate:date,matchType:40,matchInfo:[person('away',4),person('home',1)]});
const summarize=p=>({goals:p.goals,players:[{sp_id:1,rating:8}]});
const date=value=>Number.isFinite(browser.dflMatchTime(value))?new Date(browser.dflMatchTime(value)).toISOString():null;
async function run({feeds=[[first],[first]],data={[first]:raw()},previous=job}={}){
  const detailCalls=[];
  const api=async path=>{
    const args=new URL(path,'https://example.test').searchParams;
    const id=args.get('matchid');
    if(id){detailCalls.push(id);if(!data[id])throw Error('Nexon response delayed');return data[id];}
    return feeds[args.get('ouid')==='home'?0:1];
  };
  return {...await scanOfficial(previous,api,date,summarize),detailCalls};
}
assert.equal((await run()).match,first);
assert.equal((await run({previous:{...job,prior_ids:[first]}})).match,null);
assert.equal((await run({feeds:[[first],[]]})).match,null);
const unavailable=await run({data:{}});
assert.equal(unavailable.match,null);
assert.equal((await run({previous:{...job,scans:unavailable.scans}})).match,first);
const sharedLater=await run({feeds:[[first],[second,first]],data:{[first]:raw(),[second]:raw(second,'2026-12-07T14:11:00Z')}});
assert.equal(sharedLater.match,null);
assert.equal(sharedLater.candidates.length,2);
const cached=await run({previous:{...job,scans:sharedLater.scans}});
assert.equal(cached.detailCalls.length,0);
assert.equal(cached.match,null);
for(const record of [
 {...raw(),matchType:50}, {...raw(),matchInfo:[person('away',4,2),person('home',1)]},
 {...raw(),matchInfo:[person('away',4),person('wrong',1)]}, {...raw(),matchInfo:[person('away',3),person('home',1)]}
])assert.equal((await run({data:{[first]:record}})).candidates.length,0);
console.log('KST, immediate and delayed discovery, candidate ambiguity, cache and validity checks passed');
