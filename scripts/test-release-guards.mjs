import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const html=read('index.html');
const manage=html.slice(html.indexOf('async function manageResult('),html.indexOf('async function changeResult('));
const season={season_id:4,status:'active'};
const fixture={id:9,updated_at:'2026-12-01T11:00:00Z'};
let lookup={data:[season]}, admin=true, denied=false;
const writes=[];
const client={
  from(table){assert.equal(table,'v144_seasons');return this},
  select(){return this},
  neq(key,value){assert.deepEqual([key,value],['status','completed']);return this},
  limit(n){assert.equal(n,2);return lookup},
  rpc(name,args){
    assert.equal(name,'dfl_s4_manage_result');
    writes.push({...args});
    return denied?{error:{message:'denied'}}:{};
  }
};
const save=vm.runInNewContext(read('operations.js')+'\n'+manage+'\nmanageResult',
  {season,matches:[fixture],me:()=>admin,publicClient:()=>client});
for(const [action,fields] of [['score',{p_home:1,p_away:2}],['score',{p_home:0,p_away:0}],['reset',{}]]){
  await save(fixture,action,fields);
  assert.deepEqual(writes.at(-1),{p_fixture:9,p_expected:fixture.updated_at,p_action:action,...fields});
}
admin=false;
await assert.rejects(save(fixture,'reset'),/로그인/);
admin=true;
for(const m of [{...fixture,id:10},{...fixture,updated_at:'old'},{id:9}])
  await assert.rejects(save(m,'reset'),/재확인/);
for(lookup of [{data:[]},{data:[season,season]},{error:true,data:[season]},
  {data:[{...season,season_id:5}]},{data:[{...season,status:'playoffs'}]},{data:[{...season,status:'completed'}]}])
  await assert.rejects(save(fixture,'score'),/시즌/);
assert.equal(writes.length,3);
lookup={data:[season]};
denied=true;
await assert.rejects(save(fixture,'reset'),/denied/);
const window={};
vm.runInNewContext(read('legacy.js'),{window});
const {seasons,podiumCounts}=window.DFLLegacy;
const champion=seasons[0].champion;
const cup={id:3,competition:'CL',champion};
assert.deepEqual({...podiumCounts(champion,[cup,cup,{...cup,competition:'SC'},
 {id:4,competition:'CL',runnerUp:champion}])},{champion:4,runnerUp:1});
console.log('Mock result guards and career deduplication passed');
