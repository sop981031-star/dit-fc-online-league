import assert from 'node:assert/strict';
import {selectMatch,latestLineup} from '../squad-lineup.mjs';
const players = Array.from({length:11},(_,i)=>({sp_id:100+i,sp_position:i,sp_grade:5}));
const clean = {id:'old',date:'2026-12-02T12:00:00Z',endType:0,players};
const recent = {...clean,id:'new',date:'2026-12-03T12:00:00Z',players:[...players,{sp_id:130,sp_position:28,rating:7}]};
assert.equal(selectMatch([clean,recent]).id,'old');
assert.equal(selectMatch([recent]).id,'new');
assert.equal(selectMatch([recent,{...clean,players:recent.players}]).id,'new');
const changed = {...recent,players:recent.players.map((p,i)=>i<4?{...p,sp_id:p.sp_id+500}:p)};
assert.equal(selectMatch([changed,clean]).id,'new');
for(const invalid of [{endType:1},{endType:undefined},{players:players.slice(1)},{players:[...players,{sp_id:100,sp_position:28}]},{players:players.map(p=>({...p,sp_position:1}))}]){
 assert.equal(selectMatch([{...clean,...invalid}]),null);
}
const queried=[];
async function api(path,q){
 if(path==='user/match'){queried.push(q.matchtype);return [q.matchtype];}
 const type=Number(q.matchid);
 return {matchId:q.matchid,matchType:type,matchDate:'2026-12-03T12:00:00',matchInfo:[{ouid:'o',matchDetail:{matchEndType:type===40?2:0},player:players.map(p=>({spId:p.sp_id,spPosition:p.sp_position,spGrade:p.sp_grade}))}]};
}
const {payload}=await latestLineup('o',null,api);
assert.deepEqual(queried,['40','50']);
assert.equal(payload.match_date,'2026-12-03T12:00:00Z');
assert.equal(payload.squad.length,11);
assert.equal(payload.squad[0].match_type,50);
assert.equal((await latestLineup('o',payload,api)).status,'unchanged');
assert.equal((await latestLineup('o',payload,async()=>[])).status,'no_match');
