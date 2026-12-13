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
    const preview=season.status==='active'||season.status==='upcoming';
    const cups=preview?[[0,3],[1,2],[4,7],[5,6]].map(([a,b],i)=>({
      phase:i<2?'ucl':'uel',slot:'sf'+(i%2+1),home:rows[a].name,away:rows[b].name
    })):matches.filter(m=>m.phase!=='regular');
    const played=regular.filter(done).length;
    return {current,selected,season,rows,played,total:regular.length,preview,cups,matches};
  }
  function table(rows){
    const wrap=node('div',null,'rank-grid'),table=node('table',null,'grand-table');
    const header=node('tr'),head=node('thead'),body=node('tbody');
    for(const label of ['순위','참가자','경기','승','무','패','득점','실점','득실차','승점','잔여'])header.append(node('th',label));
    head.append(header);
    rows.forEach((r,i)=>{
      const tr=node('tr');tr.dataset.zone=i<4?'ucl':i<8?'uel':'';
      for(const v of [i+1,r.name,r.p,r.w,r.d,r.l,r.gf,r.ga,r.gf-r.ga,r.pts,r.left])tr.append(node('td',v));
      body.append(tr);
    });
    table.append(head,body);wrap.append(table);return wrap;
  }
  function list(games,title){
    const box=node('section',null,'ui ui-list');box.append(node('h3',title));
    if(!games.length)box.append(node('p','해당 경기가 없습니다.','note'));
    for(const m of games){
      const stage=m.phase==='regular'||m.phase==='supercup'?'':m.slot==='final'?' 결승':' 준결승 '+m.slot.slice(-1);
      const line=node('div',null,'v144-card');
      line.append(node('small',phases[m.phase]+stage),node('div',m.home+'  '+(done(m)?m.home_score+' : '+m.away_score:'vs')+'  '+m.away));
      box.append(line);
    }
    return box;
  }
  const latest=games=>games.filter(done).sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at)||b.id-a.id);
  function render(root,m,view){
    const area=node('div',null,'sport-content');
    root.replaceChildren(node('h2','시즌 '+m.selected+' · '+views[view]),node('p',labels[m.season.status]+
      (m.current===m.selected?' · 운영 시즌':m.current?' · 현재 운영 시즌 '+m.current:' · 운영 시즌 없음'),'v144-note'),area);
    if(view==='standings')area.append(table(m.rows));
    if(view==='overview'){
      area.classList.add('dfl-league-overview');
      const bar=node('progress');bar.max=m.total||1;bar.value=m.played;bar.setAttribute('aria-label','정규리그 진행률');
      const progress=node('section',null,'ui');
      progress.append(node('h3','정규리그 '+m.played+' / '+m.total+'경기 · '+Math.round(100*m.played/(m.total||1))+'%'),bar,
        node('p',(m.total-m.played)+'경기 남음'));
      area.append(progress,table(m.rows.slice(0,3)),list(latest(m.matches).slice(0,3),'최근 경기 결과'));
    }
    if(view==='matches')area.append(list(m.matches.filter(g=>!done(g)),'미완료'),list(latest(m.matches),'완료'));
    if(view==='cups')area.append(list(m.cups,m.preview?'현재 순위 기준 예상 대진':'확정 대진'));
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
      for(const [id,label] of Object.entries(views)){
        const b=node('button',label);b.type='button';b.setAttribute('aria-pressed',String(id===view));
        b.onclick=()=>window.v143Navigate('league','season'+selected+'/'+id);sub.append(b);
      }
      render(root,m,view);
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
