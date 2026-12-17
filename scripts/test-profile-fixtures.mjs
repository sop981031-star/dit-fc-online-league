// Dependency-free fixture-model / DOM-output regression tests (no production access).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync('index.html','utf8');
class Element {
 constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attrs={};this.style={};this.className='';this.text='';}
 append(...items){this.children.push(...items);}
 replaceChildren(...items){this.children=items;}
 setAttribute(key,value){this.attrs[key]=value;}
 set textContent(value){this.text=String(value);this.children=[];}
 get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
}
const document={createElement:t=>new Element(t)};
const window={};
const code=html.slice(html.indexOf('(function v142ArchiveCareer(){'),html.indexOf('window.v142LoadCareer=show;')+'window.v142LoadCareer=show;'.length)
 +'\nwindow.test={remainingSchedule,fixtureStage,seasonView};})();';
let call;
window.dflOpenProfileFixture=(...args)=>{call=args};
vm.runInNewContext(code,{window,document,crest:n=>'crest '+n,dflNewestPlayed:()=>0,dflMatchDate:()=>''});
const {remainingSchedule,fixtureStage,seasonView}=window.test;
const match=(id,phase,slot,a,b,sa=null,sb=null)=>({id,phase,slot,a,b,sa,sb,date:''});
const matches=[
 match(1,'regular','0001','A','B',0,0),
 match(2,'regular','0002','C','A'),
 match(3,'regular','0003','A','D'),
 match(4,'regular','0004','C','D'),
 match(5,'ucl','sf1','A','B'),
 match(6,'uel','final','A','C',1,0),
 match(7,'supercup','final','A','TBD'),
 match(8,'regular','0008','A','D',2,1),
 match(9,'unknown','final','A','B'),
 match(10,'ucl','r8_2','A','C')
];
const season={season_id:5,participants:['A','B','C','D'],status:'playoffs'};
const walk=(n,p)=>[...(p(n)?[n]:[]),...n.children.flatMap(x=>walk(x,p))];
const rows=n=>walk(n,x=>x.className==='dfl-profile-fixture-row');
let panel=remainingSchedule(season,matches,'A');
assert.equal(rows(panel).length,4);
assert.equal(panel.textContent.includes('TBD'),false);
assert.match(panel.textContent,/정규리그2경기/);
assert.match(panel.textContent,/챔피언스리그2경기/);
assert.match(panel.textContent,/MATCH #0002/);
assert.match(panel.textContent,/준결승 1/);
assert.match(panel.textContent,/8강 2경기/);
const [first]=rows(panel);
assert.equal(first.children[0].dataset.profile,'C');
first.children[1].onclick();assert.deepEqual(call,[5,2,'A']);
assert.equal(fixtureStage(match(1,'supercup','final','A','B')),'결승');
matches[1].sa=0;matches[1].sb=0;
assert.equal(rows(remainingSchedule(season,matches,'A')).length,3);
matches[1].sa=null;matches[1].sb=null;
assert.equal(rows(remainingSchedule(season,matches,'A')).length,4);
for(const status of ['upcoming','active','playoffs','completed']){
 const body=new Element('section');
 seasonView(body,{...season,status},matches,'A');
 const sections=walk(body,x=>x.className==='dfl-profile-fixtures');
 assert.equal(sections.length,status==='completed'?0:1);
 if(sections.length)assert.equal(body.children[2],sections[0]);
}
const past=new Element('section');
seasonView(past,{...season,season_id:3,status:'completed'},matches,'A');
assert.equal(walk(past,x=>x.className==='dfl-profile-fixtures').length,0);
const absent=new Element('section');
seasonView(absent,season,matches,'E');
assert.equal(walk(absent,x=>x.className==='dfl-profile-fixtures').length,0);
const done=matches.map(m=>({...m,sa:0,sb:0}));
const empty=remainingSchedule(season,done,'A');
assert.equal(rows(empty).length,0);assert.match(empty.textContent,/현재 확정된 잔여 일정이 없습니다/);
console.log('PASS: home/away, 0:0 completed, reset, grouping, real slots, unknown opponent, inactive phase, empty, archive, opponent and match actions');

// Exercise the actual navigation function with isolated route, filters and target cards.
const source=html.slice(html.indexOf(' let officialScope='),html.indexOf(' const isCompleted=m=>'));
for(const sid of [4,5]){
 let renderCount=0,loaded=0,scrolled=0,focused=0;
 const profile={style:{display:'flex'}};
 const row={tagName:sid===4?'DETAILS':'DIV',dataset:sid===4?{v147Official:'42'}:{fixtureId:'42'},
  classList:{add(v){assert.equal(v,'dfl-profile-fixture-target')},remove(){}},
  querySelector(){return sid===4?{focus(){focused++}}:null},focus(){focused++},scrollIntoView(){scrolled++}};
 const location={hash:''};
 const window={v143Navigate(section,route){assert.equal(section,'league');location.hash='#/league/'+route;}};
 const sandbox={window,location,document:{getElementById:()=>profile,querySelectorAll:()=>[row]},
  fixtureView:'done',view:'matches',load:async()=>{loaded++},season4Visible:()=>true,render:()=>{renderCount++},setTimeout:()=>{}};
 vm.runInNewContext(source+'\nwindow.filters=()=>[officialScope,officialPlayer,officialOpponent,fixtureView]',sandbox);
 await window.dflOpenProfileFixture(sid,42,'A');
 assert.equal(profile.style.display,'none');
 assert.equal(location.hash,'#/league/season'+sid+'/matches');
 assert.equal(scrolled,1);assert.equal(focused,1);
 if(sid===4){assert.equal(row.open,true);assert.equal(renderCount,1);assert.equal(loaded,1);assert.deepEqual(Array.from(window.filters()),['all','A','','all']);}
}
console.log('PASS: S4 and S5+ exact fixture navigation and S4 filter reset');

const cups=['ucl','uel','supercup'].map((phase,i)=>match(20+i,phase,'final','A','B'));
const cupPanel=remainingSchedule(season,cups,'A');
assert.equal(rows(cupPanel).length,3);
for(const label of ['챔피언스리그','유로파리그','슈퍼컵'])assert.ok(cupPanel.textContent.includes(label));
assert.equal(rows(remainingSchedule({...season,status:'active'},cups,'A')).length,0);
