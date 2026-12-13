'use strict';
// Public, read-only competition. No write target, draft data or S4-specific calls.
const DFLCompetition=(()=>{
  const views={overview:'리그 홈',standings:'순위표',matches:'일정·결과',cups:'컵대회'};
  const phases={regular:'정규리그',ucl:'챔피언스리그',uel:'유로파리그',supercup:'슈퍼컵'};
  const labels={upcoming:'개막 전',active:'정규리그 진행',playoffs:'컵대회 진행',completed:'종료 · 읽기 전용'};
  const route=/^(current|season(?:[5-9]|[1-9]\d{1,2}))(?:\/(overview|standings|matches|cups))?$/;
  const done=m=>m.home_score!=null&&m.away_score!=null;
  const node=(tag,text,cls='')=>{
    const n=document.createElement(tag);n.className=cls;
    if(text!=null)n.textContent=text;
    return n;
  };
  function select(catalog,requested){
    const live=catalog.filter(s=>s.status!=='completed');
    if(live.length>1||catalog.some(s=>!Object.hasOwn(labels,s.status)))throw Error('시즌 상태 확인 필요');
    const current=live[0]?.season_id??null;
    const selected=requested??current??Math.max(...catalog.map(s=>s.season_id));
    if(!catalog.some(s=>s.season_id===selected))throw Error('등록되지 않은 시즌입니다.');
    return {current,selected};
  }
  function model({catalog,season,matches},requested){
    const {current,selected}=select(catalog,requested);
    if(season?.season_id!==selected||matches.some(m=>m.season_id!==selected))throw Error('조회 시즌 불일치');
    const regular=matches.filter(m=>m.phase==='regular');
    const rows=season.participants.map(name=>({name,p:0,w:0,d:0,l:0,gf:0,ga:0,pts:0,left:0}));
    const byName=new Map(rows.map(r=>[r.name,r]));
    for(const m of regular){
      const a=byName.get(m.home),b=byName.get(m.away);
      if(!a||!b||a===b)throw Error('공식 참가자 확인 필요');
      if(!done(m)){a.left++;b.left++;continue;}
      a.p++;b.p++;a.gf+=m.home_score;b.gf+=m.away_score;a.ga+=m.away_score;b.ga+=m.home_score;
      if(m.home_score===m.away_score){a.d++;b.d++;a.pts++;b.pts++;}
      else{const [winner,loser]=m.home_score>m.away_score?[a,b]:[b,a];winner.w++;winner.pts+=3;loser.l++;}
    }
    // Stable sort retains the server's name order on a complete tie.
    rows.sort((a,b)=>b.pts-a.pts||(b.gf-b.ga)-(a.gf-a.ga)||b.gf-a.gf);
    const rules=season.rules;
    if(!rules)throw Error('등록된 시즌 규정을 확인할 수 없습니다.');
    const hasCup=!!(rules.ucl||rules.uel);
    rows.forEach((r,i)=>{r.zone=i<rules.ucl?'ucl':i<rules.ucl+rules.uel?'uel':'';});
    const preview=season.status==='active'||season.status==='upcoming';
    const cups=[];
    const counts={};
    for(const phase of ['ucl','uel']){
      const size=rules[phase];
      if(!size)continue;
      counts[phase]=size-1;
      if(!preview)continue;
      let order=[1];
      for(let width=2;width<=size;width*=2)order=order.flatMap(seed=>[seed,width+1-seed]);
      const at=i=>rows[(phase==='uel'?rules.ucl:0)+order[i]-1].name;
      for(let i=0;i<size;i+=2){
        const slot=size===2?'final':size===4?'sf'+(i/2+1):'r'+size+'_'+(i/2+1);
        cups.push({phase,slot,home:at(i),away:at(i+1)});
      }
    }
    if(rules.supercup)counts.supercup=1;
    if(!preview)for(const game of matches)if(counts[game.phase])cups.push(game);
    const played=regular.filter(done).length;
    return {current,selected,season,rows,played,total:regular.length,preview,cups,matches,counts,hasCup};
  }
  function table(rows){
    const wrap=node('div',null,'rank-grid'),table=node('table',null,'grand-table');
    const header=node('tr'),head=node('thead'),body=node('tbody');
    for(const label of ['순위','참가자','경기','승','무','패','득점','실점','득실차','승점','잔여'])header.append(node('th',label));
    head.append(header);
    rows.forEach((r,i)=>{
      const tr=node('tr');if(r.zone){tr.dataset.zone=r.zone;tr.title=phases[r.zone]+' 진출권';}
      for(const v of [i+1,r.name,r.p,r.w,r.d,r.l,r.gf,r.ga,r.gf-r.ga,r.pts,r.left])tr.append(node('td',v));
      body.append(tr);
    });
    table.append(head,body);wrap.append(table);return wrap;
  }
  function list(games,title){
    const box=node('section',null,'ui ui-list');box.append(node('h3',title));
    if(!games.length)box.append(node('p','해당 경기가 없습니다.','note'));
    for(const m of games){
      const stage=m.phase==='regular'||m.phase==='supercup'?'':m.slot==='final'?' 결승':m.slot.startsWith('sf')?' 준결승 '+m.slot.slice(-1):' '+m.slot.slice(1).replace('_','강 ');
      const line=node('div',null,'v144-card');
      if(m.id)line.dataset.fixtureId=String(m.id);
      line.append(node('small',phases[m.phase]+stage),node('div',m.home+'  '+(done(m)?m.home_score+' : '+m.away_score:'vs')+'  '+m.away));
      box.append(line);
    }
    return box;
  }
  const latest=games=>games.filter(done).sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at)||b.id-a.id);
  const awards={goals:'득점왕',yashin:'야신상',ballon:'발롱도르',bestxi:'시즌 베스트 XI'};
  function choice(title,run){
    const b=node('button',title,'v144-btn');b.type='button';b.onclick=run;return b;
  }
  async function awardsPanel(client,m,box,home){
    const keys=Object.keys(awards).filter(k=>m.season.rules[k]);
    if(!keys.length)return;
    box.replaceChildren(node('h3',m.season.status==='completed'?'시즌 결산':home?'수상 경쟁':'개인 수상'));
    try{
      const {data,error}=await client.rpc('dfl_season_awards',{p_season:m.selected});
      if(error||data?.season!==m.selected||keys.some(k=>!data.awards?.[k]))throw Error();
      const names=new Map();
      if(data.awards.ballon?.length){
        try{for(const p of (await dflPlayerMetadata()).catalog)names.set(p.id%1000000,p.name);}catch{}
      }
      if(!box.isConnected)return;
      const who=p=>p.person?(names.get(p.person)||window.dflOfficialPlayerName?.(p.cards?.[0]||p.person)||'선수 '+p.person)+' · '+p.owner:p.owner;
      if(data.settlement==='final')box.append(node('p','시즌 종료 · 최종 확정','v144-note'));
      if(data.settlement==='pending')box.append(node('p','최종 확정 대기 · '+(data.held||keys).map(k=>awards[k]).join(', '),'v144-note'));
      if(data.unlinked_ids?.length)box.append(node('p','검토 경기 #'+data.unlinked_ids.join(', #')));
      if(data.held?.includes('yashin'))for(const r of data.awards.yashin.review)
        box.append(node('p','#'+r.fixture_id+' · '+r.owner+' · '+({unlinked:'미연동',multiple_gk:'복수 GK',missing_gk_data:'GK 기록 누락'}[r.reason]||'검토 필요')));
      if(data.unlinked)box.append(node('p','미연동 '+data.unlinked+'경기 · 연동 선수 통계에서 제외','v144-note'));
      const details=node('div'),menu=node('div');
      const show=key=>{
        const rows=data.awards[key];
        for(const b of menu.children)b.setAttribute('aria-pressed',String(b.dataset.award===key));
        if(key==='bestxi')return details.replaceChildren(DFLBestXI.panel(rows));
        if(key==='yashin')return details.replaceChildren(DFLYashin.panel(rows));
        const goals=key==='goals';
        const card=node('article',null,'v144-card dfl-awards-panel');
        card.append(DFLAwardsUI.heading(awards[key],(goals?'참가자 누적 득점':'TOP 10')+' · 정규리그 및 공식 컵대회'));
        if(!rows.length)card.append(node('p','집계 조건을 충족한 기록이 없습니다.'));
        else card.append(DFLAwardsUI.table(awards[key]+' 순위',['순위',goals?'참가자':'선수 / 참가자',goals?'득점':'점수'],
          rows.map(p=>({rank:p.rank,identity:node('span',who(p)),value:goals?p.goals:Number(p.score).toFixed(2),
            detail:goals?null:node('p',p.count+'경기 · 평균 '+Number(p.average).toFixed(2)+' · 타이틀 +'+p.titleBonus),detailLabel:who(p)}))));
        details.replaceChildren(card);
      };
      for(const key of keys){
        let title=awards[key]+(data.held?.includes(key)?' (잠정)':'');
        if(home){
          const rows=data.awards[key].players||data.awards[key];
          const leaders=rows.filter(p=>(p.rank??p.place)===1&&(key!=='goals'||p.goals>0));
          title+=' · '+(key==='bestxi'?rows.length+'명':leaders.map(p=>who(p)+' '+(p.goals??Number(p.score).toFixed(2))).join(', ')||'집계 대기');
        }
        const b=choice(title,()=>show(key));b.dataset.award=key;menu.append(b);
      }
      box.append(menu,details);
      if(!home)show(keys[0]);
    }catch{box.append(choice('수상 기록 다시 조회',()=>awardsPanel(client,m,box,home)));}
  }
  function rankingTabs(area,m,client){
    const tableNodes=[...area.childNodes],menu=node('div'),body=node('div');
    area.replaceChildren(menu,body);
    function selectTab(key){
      for(const b of menu.children)b.setAttribute('aria-pressed',String(b.dataset.rank===key));
      const pane=node('div');body.replaceChildren(pane);
      if(key==='team')return pane.append(...tableNodes);
      if(key==='awards')return awardsPanel(client,m,pane,false);
      if(!document.getElementById('dflAdvancedStyle')){
        const style=node('link');style.id='dflAdvancedStyle';style.rel='stylesheet';style.href='./advanced-stats-ui.css';document.head.append(style);
      }
      import('./advanced-stats-ui.mjs').then(view=>{
        if(pane.isConnected)view.league(pane,args=>view.seasonRead(client,m.selected,args),dflPlayerMetadata);
      }).catch(()=>pane.replaceChildren(choice('선수 기록 다시 조회',()=>selectTab(key))));
    }
    for(const [key,label] of Object.entries({team:'팀 순위',stats:'선수 세부 기록',awards:'개인 수상'})){
      if(key==='awards'&&!Object.keys(awards).some(k=>m.season.rules[k]))continue;
      const b=choice(label,()=>selectTab(key));b.dataset.rank=key;menu.append(b);
    }
    selectTab('team');
  }
  function render(root,m,view,client=globalThis.cloudClient){
    const area=node('div',null,'sport-content');
    root.replaceChildren(node('h2','시즌 '+m.selected+' · '+views[view]),node('p',labels[m.season.status]+
      (m.current===m.selected?' · 운영 시즌':m.current?' · 현재 운영 시즌 '+m.current:' · 운영 시즌 없음'),'v144-note'),area);
    if(view==='standings'){
      const ranges=['ucl','uel'].filter(k=>m.counts[k]).map(k=>{
        const start=m.rows.findIndex(row=>row.zone===k)+1;
        return phases[k]+' '+start+'~'+(start+m.counts[k])+'위';
      });
      if(ranges.length)area.append(node('p',ranges.join(' · '),'v144-note'));
      area.append(table(m.rows));
      rankingTabs(area,m,client);
    }
    if(view==='overview'){
      area.classList.add('dfl-league-overview');
      const bar=node('progress');bar.max=m.total||1;bar.value=m.played;bar.setAttribute('aria-label','정규리그 진행률');
      const progress=node('section',null,'ui');
      progress.append(node('h3','정규리그 '+m.played+' / '+m.total+'경기 · '+Math.round(100*m.played/(m.total||1))+'%'),bar,
        node('p',(m.total-m.played)+'경기 남음'));
      area.append(progress,table(m.rows.slice(0,3)),list(latest(m.matches).slice(0,3),'최근 경기 결과'));
    }
    if(view==='overview'&&Object.keys(awards).some(k=>m.season.rules[k])){
      const box=node('section',null,'ui');area.append(box);
      awardsPanel(client||cloudClient,m,box,true);
    }
    if(view==='matches')area.append(list(m.matches.filter(g=>!done(g)),'미완료'),list(latest(m.matches),'완료'));
    if(view==='cups'&&m.hasCup){
      area.append(node('h3',m.preview?'현재 순위 기준 예상 대진':'확정 대진'));
      for(const [phase,total] of Object.entries(m.counts)){
        const games=m.cups.filter(g=>g.phase===phase);
        const final=games.find(g=>g.slot==='final'&&done(g));
        const winner=final?(final.home_score>final.away_score?final.home:final.away):null;
        area.append(list(games,phases[phase]+' · '+games.filter(done).length+' / '+total+'경기'+(winner?' · 우승 '+winner:'')));
      }
    }
  }
  let ticket=0;
  async function open(client,tab,legacy){
    const token=++ticket,root=document.getElementById('dflCompetition'),sub=document.getElementById('v140Sub');
    const [,key,view='overview']=route.exec(tab);
    root.textContent='공식 시즌 조회 중…';sub.replaceChildren();
    try{
      const requested=key==='current'?null:Number(key.slice(6));
      const {data,error}=await client.rpc('dfl_competition',{p_season:requested});
      if(token!==ticket)return;
      if(error){
        // S4 remains accessible before the review RPC is installed.
        if(!requested&&(error.code==='PGRST202'||error.code==='42883')){
          const rows=await client.from('v144_seasons').select('season_id,status');
          if(token!==ticket)return;
          if(!rows.error&&select(rows.data,null).selected===4)return legacy(view);
        }
        throw Error('공식 시즌 조회 실패');
      }
      const {selected}=select(data.catalog||[],requested);
      updatePicker(data.catalog);
      if(selected===4)return legacy(view);
      const m=model(data,requested);
      document.getElementById('leagueYear').value='season'+selected;
      const shown=view==='cups'&&!m.hasCup?'overview':view;
      for(const [id,label] of Object.entries(views)){
        if(id==='cups'&&!m.hasCup)continue;
        const b=node('button',label);b.type='button';b.setAttribute('aria-pressed',String(id===shown));
        b.onclick=()=>window.v143Navigate('league','season'+selected+'/'+id);sub.append(b);
      }
      render(root,m,shown,client);
    }catch(e){if(token===ticket)root.textContent=e.message||'조회 실패';}
  }
  function updatePicker(catalog){
    const picker=document.getElementById('leagueYear');
    for(const {season_id:id} of [...catalog].sort((a,b)=>a.season_id-b.season_id)){
      if(id<=4||picker.querySelector('[value="season'+id+'"]'))continue;
      const option=node('option','시즌 '+id);option.value='season'+id;picker.prepend(option);
    }
  }
  return {route,select,model,render,open,updatePicker,cancel(){ticket++;}};
})();
