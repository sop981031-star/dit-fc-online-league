/* Confirmed pre-league records. Kept separate from official fixtures and participant accounts. */
window.DFLLegacy = (() => {
 const standings = [
  ['박성욱', 5, 0, 1, 14, 2, 12, 15],
  ['최익재', 5, 0, 1, 12, 6, 6, 15],
  ['신현식', 4, 0, 2, 10, 5, 5, 12],
  ['송석현', 2, 1, 3, 6, 11, -5, 7],
  ['최준환', 2, 0, 4, 7, 13, -6, 6],
  ['오현석', 1, 2, 3, 2, 5, -3, 5],
  ['전진수', 0, 1, 5, 1, 10, -9, 1],
 ].map(([name,w,d,l,gf,ga,gd,points],i)=>({rank:i+1,name,w,d,l,gf,ga,gd,points}));
 const finals = ['박성욱','이승운','최익재','송석현'];
 const seasons = [
  {id:2,title:'THE INVINCIBLES',format:'8명 · 조별리그 + 토너먼트',
   participants:['최익재','정동빈','박성욱','최준환','이승운','조준희','박민수','송석현'],
   groups:[['박성욱','송석현'],['이승운','최익재']], finals,
   champion:finals[0], runnerUp:finals[1], distinction:'무패우승 · 2연패'},
  {id:1,title:'THE FIRST CHAMPIONS',format:'7명 · 단일 리그 21경기',
   participants:standings.map(row=>row.name), standings,
   champion:standings[0].name, runnerUp:standings[1].name,
   topScorer:{name:'박성욱',goals:14}},
 ];
 const roster=['앙리','피레스','융베리','외질','비에이라','프티','애슐리 콜','캠벨','메르테사커','드뷔시','시먼'];
 const names=[...new Set(seasons.flatMap(season=>season.participants))];
 const seasonTitle=id=>'제'+id+'회 대회';
 const poster=id=>'/assets/hall-of-fame/legacy-s'+id+'.webp';
 const sign=value=>value>0?'+'+value:String(value);
 function podiumCounts(name,official=[]){
  const awards=new Map();
  for(const row of [...seasons,...official.filter(row=>row.id>=3)]){
   for(const type of ['champion','runnerUp']){
    if(row[type]===name)awards.set(JSON.stringify([row.id,row.competition??'legacy',name]),type);
   }
  }
  const count=type=>[...awards.values()].filter(value=>value===type).length;
  return {champion:count('champion'),runnerUp:count('runnerUp')};
 }
 function node(tag,cls='',value){
  const item=document.createElement(tag);
  if(cls)item.className=cls;
  if(value!==undefined)item.textContent=value;
  return item;
 }
 function table(headers,rows,label){
  const wrap=node('div','dfl-legacy-scroll'),grid=node('table'),head=node('thead'),heading=node('tr'),body=node('tbody');
  wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label',label);
  for(const value of headers){const h=node('th','',value);h.scope='col';heading.append(h);}
  head.append(heading);
  for(const row of rows){const line=node('tr');for(const value of row)line.append(node('td','',value));body.append(line);}
  grid.append(head,body);wrap.append(grid);return wrap;
 }
 function honours(season){
  const records=node('dl','dfl-legacy-awards');
  const values=[['우승',season.champion+' · 아스날'+(season.distinction?' · '+season.distinction:'')],['준우승',season.runnerUp]];
  if(season.topScorer)values.push(['득점왕',season.topScorer.name+' · '+season.topScorer.goals+'골 (소급 인정)']);
  else values.push(['개인 수상','기록 유실']);
  for(const [label,value] of values){const row=node('div');row.append(node('dt','',label),node('dd','',value));records.append(row);}
  return records;
 }
 function renderArchive(root,id){
  const season=seasons.find(row=>row.id===id);
  if(!season)return;
  const card=node('article','dfl-legacy-card'),heading=node('div','dfl-legacy-heading');
  heading.append(node('small','','THE LEGACY / SEASON 0'+id),node('h3','',seasonTitle(id)),
   node('span','','정식 리그 출범 이전 대회 · '+season.format));
  const body=node('div','dfl-legacy-body');
  if(season.standings){
   body.append(node('h4','','최종 순위표'),table(['순위','참가자','승','무','패','득점','실점','득실차','승점'],
    season.standings.map(r=>[r.rank,r.name,r.w,r.d,r.l,r.gf,r.ga,sign(r.gd),r.points]),'시즌 1 최종 순위표'));
  }else{
   body.append(node('p','', '4인 2개 조에서 각 조 상위 2명이 파이널에 진출했습니다.'),node('p','',season.participants.join(' · ')),
    node('h4','','조별 진출 순위'),table(['순위','A그룹','B그룹'],season.groups.map((row,i)=>[i+1,...row]),'조별 진출 순위'),
    node('h4','','파이널 최종 순위'),table(['순위','참가자'],season.finals.map((name,i)=>[i+1,name]),'파이널 최종 순위'));
  }
  body.append(honours(season),node('p','','아스날 우승 선수단 · '+roster.join(' · ')),
   node('p','dfl-legacy-muted','미확인 세부 경기 결과 및 기타 기록은 유실됐습니다.'));
  card.append(heading,body);root.replaceChildren(card);
 }
 function renderHall(root,season){
  const card=node('article','dfl-legacy-card dfl-legacy-hall-card');
  card.append(node('h3','','THE LEGACY / '+seasonTitle(season.id)),honours(season));
  const button=node('button','v125-hof-photo');button.type='button';button.dataset.dflLegacyPoster=season.id;
  button.setAttribute('aria-label',season.title+' 우승 포스터 확대');
  const img=node('img');img.src=poster(season.id);img.alt=season.title+' · 아스날 우승 기념 포스터';
  img.loading='lazy';img.decoding='async';img.width=864;img.height=1152;
  button.append(img);card.append(button);root.replaceChildren(card);
 }
 function renderCareer(name){
  const played=seasons.filter(season=>season.participants.includes(name));
  if(!played.length)return null;
  const block=node('section','dfl-legacy-career'),card=node('div','dfl-legacy-card');
  block.append(node('h3','','과거 대회 이력'));card.append(node('strong','','THE LEGACY'));
  for(const season of played){
   const items=['참가'];
   if(season.champion===name)items.push(season.distinction||'우승');
   else if(season.runnerUp===name)items.push('준우승');
   else if(season.finals?.includes(name))items.push('파이널 '+(season.finals.indexOf(name)+1)+'위');
   else if(season.standings)items.push(season.standings.find(row=>row.name===name).rank+'위');
   if(season.topScorer?.name===name)items.push('득점왕 '+season.topScorer.goals+'골');
   const row=node('div','dfl-legacy-career-row');
   row.append(node('span','',seasonTitle(season.id)),node('span','',items.join(' · ')));
   card.append(row);
  }
  block.append(card);return block;
 }
 return {seasons,names,roster,poster,podiumCounts,renderArchive,renderHall,renderCareer};
})();
