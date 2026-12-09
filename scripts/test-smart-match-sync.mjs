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
  assert.match(browser.dflSyncClock(value),/23:23:20 KST$/);
  assert.equal(browser.dflMatchDate(value),'2026. 12. 07.');
}
assert.equal(browser.dflMatchDate('2026-12-07T15:01:00Z'),'2026. 12. 08.');
assert.equal(browser.dflMatchDate(null),'경기 날짜 미확인');
assert(browser.dflNewestPlayed('2026-12-08T00:01:00+09:00','2026-12-07T14:59:00Z')<0);
assert(browser.dflNewestPlayed(null,'2026-12-07T14:59:00Z')>0);

const first='6b16becf0f609acd33c29a61', second='match-second', other='match-other', before='match-before';
const job={registered_at:'2026-12-08T14:24:00Z',started_at:'2026-12-03T00:00:00Z',home:'A',away:'B',
  home_ouid:'home',away_ouid:'away',home_score:1,away_score:4,scans:{}};
const person=(ouid,goals,matchEndType=0)=>({ouid,goals,matchDetail:{matchEndType}});
const raw=(id=first,date=utc)=>({matchId:id,matchDate:date,matchType:40,matchInfo:[person('away',4),person('home',1)]});
const summarize=p=>({goals:p.goals,players:[{sp_id:1,rating:8}]});
const date=value=>Number.isFinite(browser.dflMatchTime(value))?new Date(browser.dflMatchTime(value)).toISOString():null;
async function run({feeds=[[first],[first]],data={[first]:raw()},previous=job,headChange}={}){
  const detailCalls=[], pages=[];
  const api=async path=>{
    const args=new URL(path,'https://example.test').searchParams;
    const id=args.get('matchid');
    if(id){detailCalls.push(id);if(!data[id])throw Error('Nexon response delayed');return data[id];}
    const account=args.get('ouid')==='home'?0:1;
    const offset=Number(args.get('offset')),limit=Number(args.get('limit'));
    const list=account===0&&offset===0&&headChange&&pages.some(p=>p.account===0&&p.offset===0)?headChange:feeds[account];
    pages.push({account,offset});
    if(!list)throw Error('Nexon feed unavailable');
    return list.slice(offset,offset+limit);
  };
  return {...await scanOfficial(previous,api,date,summarize),detailCalls,pages};
}
const complete=r=>r.scans.v2.complete;
assert.equal(complete(await run()),true);
assert.deepEqual((await run({previous:{...job,prior_ids:[first]}})).candidates.map(c=>c.match_id),[first]);
assert.equal((await run({data:{[first]:raw(first,'2026-12-08T23:21:00Z')}})).candidates.length,1);
const nonlatest=await run({feeds:[[other,first],[other,first]],data:{[first]:raw(),[other]:{...raw(other,'2026-12-08T12:10:00Z'),matchInfo:[person('away',2),person('home',1)]}}});
assert.equal(complete(nonlatest),true);
assert.equal(nonlatest.candidates[0].match_id,first);
const asymmetric=await run({feeds:[[first],[]]});
assert.equal(complete(asymmetric),true);
assert.equal(asymmetric.candidates.length,1);
assert.equal(complete(await run({feeds:[[first],null]})),false);
assert.equal(complete(await run({headChange:[second,first]})),false);
const delayed=await run({feeds:[[first,second],[first,second]],data:{[first]:raw()}});
assert.equal(complete(delayed),false);
assert.equal(delayed.candidates.length,1);
assert.equal(delayed.scans.v2.continue_next_cron,false);
assert.equal(delayed.scanDiagnostics.reason,'detail_request_failed');
const incompleteRecord={...raw(second),matchDate:null};
const partial=await run({feeds:[[first,second],[first,second]],data:{[first]:raw(),[second]:incompleteRecord}});
assert.equal(complete(partial),false);
assert.equal(partial.candidates.length,1);
assert.equal(partial.scans.v2.continue_next_cron,true);
assert.equal(partial.scanDiagnostics.unverifiedDetails,1);
const stalled=await run({previous:{...job,scans:partial.scans},feeds:[[first,second],[first,second]],data:{[second]:incompleteRecord}});
assert.equal(stalled.scans.v2.continue_next_cron,false);
assert.deepEqual(stalled.detailCalls,[second]);

const next=await run({previous:{...job,scans:delayed.scans},feeds:[[first,second],[first,second]],data:{[second]:raw(second,'2026-12-07T14:11:00Z')}});
assert.equal(complete(next),true);
assert.equal(next.candidates.length,2);
assert.deepEqual(next.detailCalls,[second]);
for(const record of [
 {...raw(),matchType:50}, {...raw(),matchInfo:[person('away',4,2),person('home',1)]},
 {...raw(),matchInfo:[person('away',4),person('wrong',1)]}, {...raw(),matchInfo:[person('away',3),person('home',1)]},
 raw(first,'2026-12-02T10:00:00Z')
])assert.equal((await run({data:{[first]:record}})).candidates.length,0);

const extras=Array.from({length:39},(_,i)=>'other-match-'+i);
const history=[first,...extras,second,before];
const records=Object.fromEntries(extras.map(id=>[id,{...raw(id),matchInfo:[person('away',9),person('home',2)]}]));
Object.assign(records,{[first]:raw(),[second]:raw(second,'2026-12-06T12:00:00Z'),[before]:raw(before,'2026-12-02T23:59:00Z')});
const firstPage=await run({feeds:[history,history],data:records});
assert.equal(complete(firstPage),false);
assert.equal(firstPage.candidates.length,1);
assert.equal(firstPage.detailCalls.length,24);
assert.equal(firstPage.scans.v2.continue_next_cron,true);
assert.ok(firstPage.pages.some(p=>p.offset===34));
assert.ok(firstPage.pages.length+firstPage.detailCalls.length<=30);
const allPages=await run({feeds:[history,history],data:records,previous:{...job,scans:firstPage.scans}});
assert.equal(complete(allPages),true);
assert.equal(allPages.candidates.length,2);
assert.equal(allPages.detailCalls.includes(first),false);
assert.ok(allPages.pages.length+allPages.detailCalls.length<=30);
const fullHead=history.slice(0,35), nextUnverified=history[35];
const feed={ids:fullHead,end:false};
const verified=Object.fromEntries(fullHead.map(id=>[id,{time:date(utc),candidate:null}]));
const knownScan={v2:{...firstPage.scans.v2,feeds:[feed,feed],details:verified}};
const rangeOnly=await run({previous:{...job,scans:knownScan},feeds:[[...fullHead,nextUnverified],[...fullHead,nextUnverified]],data:{[nextUnverified]:{matchId:nextUnverified,matchType:40}}});
assert.equal(rangeOnly.scanDiagnostics.rangeProgress,true);
assert.equal(rangeOnly.scanDiagnostics.detailProgress,false);
assert.equal(rangeOnly.scans.v2.continue_next_cron,true);
const rangeStalled=await run({previous:{...job,scans:rangeOnly.scans},feeds:[[...fullHead,nextUnverified],[...fullHead,nextUnverified]],data:{[nextUnverified]:{matchId:nextUnverified,matchType:40}}});
assert.equal(rangeStalled.scans.v2.continue_next_cron,false);

const cutoff=await run({feeds:[[first,before,...extras],[first,before,...extras]],data:{[first]:raw(),[before]:records[before]}});
assert.equal(complete(cutoff),true);
console.log('KST, season scope, older/nonlatest candidates, failed or moving feeds, pagination, ambiguity, continuation and request caps passed');
