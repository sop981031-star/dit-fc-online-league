import {parseHTML} from 'linkedom';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const code=readFileSync('operations.js','utf8');
for(const isolated of [false,true]){
 const {document,MutationObserver}=parseHTML(`<html><body>
 <button id="v141AdminEntry"></button><div id="v141AdminOverlay"><div class="v141-admin-head"><h2 id="v141AdminTitle"></h2><button id="v141AdminClose"></button></div><div id="v141AdminGrid"></div></div>
 <button id="v118AccountTrigger"></button><div id="v118AccountMenu"></div><span id="adminStatus"></span></body></html>`);
 const current={season_id:4,status:'active',participants:Array.from('ABCDEFGH')};
 const writes=[],state={admin:true};
 const next={season_id:5,revision:null};
 const sandbox=isolated?{rpc(name,args){
  assert.equal(name,'dfl_operations');
  if(args.action!=='read')writes.push(args);
  if(args.action==='save')Object.assign(next,{revision:0,participants:args.form.participants});
  if(args.action==='fixtures')Object.assign(next,{revision:1,matches:[{a:'A',b:'B'}]});
  if(args.action==='unlock')Object.assign(next,{revision:2,matches:[]});
  return {data:{current,next}};
 }}:null;
 const cloudClient={from(){return this},select(){return this},neq(){return this},limit(){return {data:[current]}}};
 vm.runInNewContext(code+';installOperations(null,sandbox)',{document,MutationObserver,state,currentUser:{},sandbox,cloudClient,window:{matchMedia:()=>({matches:false})},confirm:()=>true});
 const find=s=>document.querySelector(s);
 find('#v141AdminEntry').click();
 const draft=find('[data-task=draft]');
 assert.equal(!!draft,isolated);
 await (draft||find('[data-task=matches]')).onclick();
 if(!isolated){assert.match(document.body.textContent,/경기 관리 열기/);continue;}
 const button=t=>[...document.querySelectorAll('button')].find(x=>x.textContent===t);
 button('기존 참가자 모두 추가').click();
 button('직전 시즌 규정 복사').click();
 const first=find('input[type=checkbox]:not([aria-label])');
 first.checked=false;first.onchange();
 assert.equal(find('textarea').value.split('\n').length,7);
 await button('준비 정보 저장').onclick();assert.equal(writes.length,0);
 button('기존 참가자 모두 추가').click();
 await button('준비 정보 저장').onclick();
 assert.deepEqual(writes.map(x=>[x.action,x.target]),[['save',5]]);
 assert.deepEqual(JSON.parse(JSON.stringify(writes[0].form.rules)),{ucl:4,uel:4,supercup:true,goals:true,yashin:true,ballon:true,bestxi:true});
 button('대진표 미리보기').click();
 assert.equal(document.querySelectorAll('li').length,28);
 assert.ok(!document.body.textContent.includes('R ·'));
 await button('대진표 확정 저장').onclick();
 assert.ok(find('textarea').disabled);
 assert.equal(button('공식 등록'),undefined);
 await button('대진표 확정 취소').onclick();
 assert.ok(!find('textarea').disabled);
 assert.equal(document.querySelectorAll('li').length,0);
 state.admin=false;
 button('준비 정보 저장').click();
 assert.equal(writes.length,3);
}
console.log('PASS default S4 and isolated draft');
// Visible archived season must never become the target of an operation.
{
 const {document,MutationObserver}=parseHTML(`<html><body>
 <select id="leagueYear"><option selected value="season4">시즌 4</option></select>
 <button id="v141AdminEntry"></button><div id="v141AdminOverlay"><div class="v141-admin-head"><h2 id="v141AdminTitle"></h2><button id="v141AdminClose"></button></div><div id="v141AdminGrid"></div></div>
 <button id="v118AccountTrigger"></button><div id="v118AccountMenu"></div><span id="adminStatus"></span></body></html>`);
 const writes=[],syncCalls=[];
 const cloudClient={rpc(name,args){
   if(name==='dfl_official_jobs'){
     assert.equal(args.p_season,6);
     return {data:[{fixture_id:8,token:'token',version_at:'stamp',state:'candidates',
      candidates:[{match_id:'candidate01',match_date:'date'}]}]};
   }
   if(name==='dfl_request_official'){syncCalls.push(args);return {data:true};}
   assert.equal(name,'dfl_operations');
   if(args.action!=='read')writes.push(args);
   return {data:{current_rules:{ucl:4,uel:4,supercup:true},current:{season_id:6,revision:7,status:'active',participants:Array.from('ABCDEFGH')},next:{season_id:7}}};
 }};
 cloudClient.from=()=>({select:()=>({eq:(key,sid)=>{
   assert.equal(sid,6);
   return {order:()=>({data:[{id:8,phase:'regular',home:'A',away:'B',home_score:2,away_score:1,updated_at:'stamp'}]})};
 }})});
 vm.runInNewContext(code+';installOperations(null,null,true)',{document,MutationObserver,state:{admin:true},currentUser:{},cloudClient,window:{matchMedia:()=>({matches:false})},confirm:()=>true});
 document.querySelector('#v141AdminEntry').click();
 await document.querySelector('[data-task=season]').onclick();
 const advance=[...document.querySelectorAll('button')].find(n=>n.textContent.includes('컵 대진 확정'));
 await advance.onclick();
 assert.deepEqual(writes.map(x=>[x.action,x.target,x.expected,x.form.stage]),[['advance',6,7,'active']]);
 await document.querySelector('[data-task=matches]').onclick();
 const btn=text=>[...document.querySelectorAll('button')].find(n=>n.textContent.includes(text));
 assert.ok(btn('결과 수정')&&btn('미완료 복원'));
 await btn('지금 기록 조회').onclick();
 await btn('candidate01').onclick();
 assert.deepEqual(syncCalls.map(x=>[x.p_season,x.p_fixture,x.p_token,x.p_match]),[[6,8,'token',null],[6,8,'token','candidate01']]);
 console.log('PASS S4 selection with S6 operations');
}
