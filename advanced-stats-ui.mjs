const metrics = {
  '공격': {shots:'전체 슈팅',shots_on_target:'유효슈팅',shot_accuracy:'유효슈팅률',goal_conversion:'득점 전환율'},
  '패스': {passes_attempted:'패스 시도',passes_completed:'패스 성공',pass_accuracy:'패스 성공률'},
  '수비': {tackles_attempted:'태클 시도',tackles_won:'태클 성공',tackle_accuracy:'태클 성공률',
    blocks_attempted:'블록 시도',blocks_completed:'블록 성공',block_accuracy:'블록 성공률'},
};
const rates = new Set(['shot_accuracy','goal_conversion','pass_accuracy','tackle_accuracy','block_accuracy','save_rate']);
const positions = 'GK SW RWB RB RCB CB LCB LB LWB RDM CDM LDM RM RCM CM LCM LM RAM CAM LAM RF CF LF RW RS ST LS LW'.split(' ');
function el(tag, text, cls) {
  const node=document.createElement(tag);
  if(text!=null) node.textContent=text;
  if(cls) node.className=cls;
  return node;
}
function button(label, action) {
  const node=el('button',label);
  node.type='button';
  node.addEventListener('click',action);
  return node;
}
function photo(card) {
  const img=el('img');
  const base='https://fo4.dn.nexoncdn.co.kr/live/externalAssets/common/';
  img.src=base+'playersAction/p'+Number(card)+'.png';
  img.addEventListener('error',()=>{ img.src=base+'players/p'+Number(card)+'.png'; },{once:true});
  img.alt='';
  img.loading='lazy';
  img.width=48;
  img.height=48;
  return img;
}
const number=(value,digits=0)=>Number(value).toLocaleString('ko-KR',{maximumFractionDigits:digits});
const show=(value,suffix='')=>value==null?'미산정':number(value)+suffix;
const rating=value=>value==null?'미산정':Number(value).toFixed(2);
const percent=value=>value==null?'미산정':number(value*100,1)+'%';
const namesFor=metadata=>metadata().then(result=>result.names).catch(()=>new Map());
function coverageNotice(target,{covered,linked},always=false) {
  target.hidden=!always&&covered>=linked;
  target.replaceChildren();
  if(covered<linked) target.append(el('strong','일부 경기 미집계'));
  target.append(el('span',`원본 ${covered} / 연동 ${linked}경기`));
}
function tabs(items, selected, select) {
  const group=el('div',null,'dfl-stat-tabs');
  group.setAttribute('role','group');
  group.setAttribute('aria-label','통계 분류');
  for(const item of items) {
    const control=button(item,()=>select(item));
    control.setAttribute('aria-pressed',String(item===selected));
    group.append(control);
  }
  return group;
}
function identity(row,names,sub,badge) {
  const wrapper=el('span',null,'dfl-stat-identity');
  const text=el('span');
  const subtitle=el('small');
  if(badge) subtitle.append(badge);
  subtitle.append(document.createTextNode(sub));
  text.append(el('strong',names.get(Number(row.card))||'SPID '+row.card),subtitle);
  wrapper.append(photo(row.card),text);
  return wrapper;
}
function statLine(label,value,rate) {
  const row=el('div',null,'dfl-stat-line');
  row.append(el('span',label),el('strong',value),el('b',rate||''));
  return row;
}
const pair=(success,attempt)=>`${show(success)} / ${show(attempt,'회')}`;
function squadLines(row,category) {
  if(category==='공격') return [
    statLine('득점 / 도움',`${show(row.goals,'골')} / ${show(row.assists,'도움')}`),
    statLine('유효슈팅 / 슈팅',pair(row.shots_on_target,row.shots),percent(row.shot_accuracy)),
    statLine('득점 / 슈팅',pair(row.goals,row.shots),percent(row.goal_conversion)),
  ];
  if(category==='패스') return [statLine('패스 성공 / 시도',pair(row.passes_completed,row.passes_attempted),percent(row.pass_accuracy))];
  if(category==='수비') return [
    statLine('태클 성공 / 시도',pair(row.tackles_won,row.tackles_attempted),percent(row.tackle_accuracy)),
    statLine('블록 성공 / 시도',pair(row.blocks_completed,row.blocks_attempted),percent(row.block_accuracy)),
  ];
  if(category==='골키퍼') {
    const lines=[statLine('GK 출전',show(row.gk_games,'경기')),statLine('선방',show(row.saves,'회'))];
    if(row.yashin) {
      lines.push(el('h4','정규리그 유효 기록'));
      lines.push(statLine('유효 출전',show(row.yashin.games,'경기')),statLine('선방 / 실점',
        pair(row.yashin.saves,row.yashin.goals),percent(row.yashin.save_rate)),statLine('평균 평점',rating(row.yashin.average)));
    }
    return lines;
  }
  return [statLine('출전',show(row.games,'경기')),statLine('평균 평점',rating(row.average_rating)),statLine('경고',show(row.yellow_cards,'회'))];
}
export function squad(section,owner,read,metadata) {
  section.classList.add('dfl-advanced','dfl-advanced-squad');
  const panel=section.closest('[data-v1402-panel]')||section;
  const formation=panel.querySelector('.dfl-squad-formation');
  const coverage=el('p',null,'dfl-stat-coverage');
  const roster=el('div',null,'dfl-squad-roster');
  const dialog=el('dialog',null,'grand-player');
  dialog.setAttribute('aria-labelledby','grand-player-title');
  const header=el('div',null,'dfl-section-head');
  header.append(el('h3','선수단'));
  section.replaceChildren(header,coverage,roster,dialog);
  if(formation){
    formation.open=true;
    section.insertBefore(formation,roster);
    const choose=next=>{
      formation.hidden=next!=='포메이션';
      roster.hidden=!formation.hidden;
      for(const control of header.querySelectorAll('button'))control.setAttribute('aria-pressed',String(control.textContent===next));
    };
    header.append(tabs(['포메이션','목록'],'포메이션',choose));
    choose('포메이션');
  }
  let request=0, players=new Map(), names=new Map();
  function openPlayer(card,trigger){
    const row=players.get(Number(card)%1000000);
    const title=el('h3',names.get(Number(card))||trigger.querySelector('.v12941-name')?.textContent||'SPID '+card);
    title.id='grand-player-title';
    const close=button('닫기',()=>dialog.close());
    const top=el('div',null,'dfl-section-head');
    top.append(photo(card),title,close);
    dialog.replaceChildren(top);
    if(row){
      const available=['공격','패스','수비','공통'];
      if(row.gk_games)available.unshift('골키퍼');
      const detail=el('div',null,'dfl-squad-detail');
      const render=category=>{
        const menu=tabs(available,category,value=>{render(value);detail.querySelector('[aria-pressed=true]').focus()});
        detail.replaceChildren(menu,...squadLines(row,category));
      };
      render(row.gk_games?'골키퍼':row.position>=1&&row.position<=8?'수비':row.position>=9&&row.position<=19?'패스':'공격');
      dialog.append(el('p',owner+' · '+show(row.games,'경기')+' · 평점 '+rating(row.average_rating)),detail);
    }else dialog.append(el('p','공식 출전 기록을 확인할 수 없습니다.'));
    if(trigger.setCaptain)dialog.append(button('대표 선수로 지정',()=>{dialog.close();trigger.setCaptain()}));
    dialog.onclose=()=>trigger.focus({preventScroll:true});
    dialog.showModal();
  }
  panel.addEventListener('click',event=>{
    const card=event.target.closest('[data-squad-card]');
    if(card&&panel.contains(card))openPlayer(card.dataset.squadCard,card);
  });
  let season=4;
  const picker=el('select');
  picker.setAttribute('aria-label','선수단 통계 시즌');
  const selectSeason=()=>{
    season=Number(picker.value);
    if(dialog.open)dialog.close();
    players.clear();
    coverage.textContent='';
    roster.replaceChildren(el('p','조회 중…'));
    load();
  };
  picker.onchange=selectSeason;
  async function init(){
    if(typeof cloudClient!=='undefined'&&cloudClient){
      try{
        const {data,error}=await cloudClient.from('v144_seasons').select('season_id,status,participants');
        if(error)throw error;
        const seasons=data.filter(s=>s.season_id>=4&&s.participants?.includes(owner)).sort((a,b)=>b.season_id-a.season_id);
        if(seasons.length){
          for(const s of seasons){
            const option=el('option','시즌 '+s.season_id);
            option.value=s.season_id;picker.append(option);
          }
          header.append(picker);
          picker.value=(seasons.find(s=>s.status!=='completed')||seasons[0]).season_id;
          return selectSeason();
        }
      }catch{header.append(el('span','시즌 목록 조회 실패 · 시즌 4'));}
    }
    load();
  }
  async function load(){
    const token=++request;
    try{
      const [data,metadataNames]=await Promise.all([season===4?read({p_owner:owner}):seasonRead(cloudClient,season,{p_owner:owner}),namesFor(metadata)]);
      if(token!==request||!section.isConnected)return;
      names=metadataNames;
      players=new Map(data.rows.map(row=>[Number(row.person),row]));
      coverageNotice(coverage,data.coverage);
      const head=el('div',null,'dfl-squad-head');
      for(const label of ['선수 / 포지션','출전','평균 평점',''])head.append(el('span',label));
      roster.replaceChildren(head);
      for(const row of data.rows){
        const control=button(null,()=>openPlayer(row.card,control));
        control.className='dfl-squad-row';
        control.append(identity(row,names,positions[row.position]||'—'),el('b',show(row.games)),el('b',rating(row.average_rating)),el('span','›'));
        roster.append(control);
      }
      if(season>4){
        const selected=season;
        roster.prepend(button('시즌 '+selected+' 기록 보기',()=>window.v143Navigate('league','season'+selected+'/overview')));
        if(data.career)roster.prepend(el('p','정규리그 '+data.career.place+'위 · '+[
          ...data.career.titles.map(k=>({ucl:'챔피언스리그',uel:'유로파리그',supercup:'슈퍼컵'})[k]+' 우승'),
          ...data.career.awards.map(k=>({goals:'득점왕',ballon:'발롱도르',yashin:'야신상',bestxi:'BEST XI'})[k])
        ].join(' · ')+(data.career.pending?' · 일부 수상 검토 중':'')));
      }
      if(!data.rows.length)roster.append(el('p','집계된 공식 출전 기록이 없습니다.'));
    }catch{
      if(token===request)roster.replaceChildren(button('선수 기록 다시 조회',load));
    }
  }
  section.addEventListener('dfl-advanced-refresh',load);
  init();
}
function leagueTable(rows,names,metric,title,crest) {
  const table=el('table',null,'dfl-stat-table');
  const header=table.createTHead().insertRow();
  for(const label of ['순위','선수 / 소유 참가자','출전',title]) {
    const th=el('th',label);
    th.scope='col';
    header.append(th);
  }
  const body=table.createTBody();
  for(const row of rows) {
    const tr=body.insertRow();
    tr.insertCell().textContent=row.place;
    tr.insertCell().append(identity(row,names,row.owner,crest?.(row.owner)));
    tr.insertCell().textContent=row.games;
    const value=tr.insertCell();
    value.textContent=rates.has(metric)?percent(row.value):show(row.value,'회');
    if(rates.has(metric)) value.append(el('small',row.attempts+'회 시도'));
  }
  return table;
}
let leagueMetric='shots', leagueCategory='공격';
export function league(section,read,metadata,crest) {
  section.classList.add('dfl-advanced','dfl-advanced-league');
  const coverage=el('p',null,'dfl-stat-coverage');
  coverage.hidden=true;
  const controls=el('div',null,'dfl-stat-controls');
  const result=el('div');
  const policy=el('aside',null,'dfl-stat-policy');
  section.replaceChildren(coverage,controls,result,policy);
  let request=0;
  function filters() {
    const select=el('select',null,'field');
    select.setAttribute('aria-label','기록 지표');
    for(const [key,label] of Object.entries(metrics[leagueCategory])) {
      const option=el('option',label);
      option.value=key;
      select.append(option);
    }
    select.value=leagueMetric;
    select.onchange=()=>{leagueMetric=select.value;load();};
    const line=el('div',null,'dfl-stat-filter');
    line.append(select,el('span','많은 순'));
    controls.replaceChildren(tabs(Object.keys(metrics),leagueCategory,next=>{
      leagueCategory=next;
      leagueMetric=Object.keys(metrics[next])[0];
      filters();
      controls.querySelector('[aria-pressed="true"]')?.focus();
      load();
    }),line);
  }
  async function load(offset=0) {
    const token=++request;
    const metric=leagueMetric;
    result.setAttribute('aria-busy','true');
    result.replaceChildren(el('p','순위 조회 중…','dfl-stat-note'));
    try {
      const data=await read({p_metric:metric,p_offset:offset});
      if(token!==request||!section.isConnected)return;
      coverageNotice(coverage,data.coverage);
      const m=data.rate_minimums||{};
      const criteria=[['슈팅',m.shot_accuracy],['패스',m.pass_accuracy],['태클',m.tackle_accuracy],['블록',m.block_accuracy]];
      policy.replaceChildren();
      if(criteria.every(([,min])=>min>0)) policy.append(el('h3','성공률 순위 기준'),
        el('p',criteria.map(([name,min])=>name+' '+min+'회').join(' / ')+' 이상'),
        el('p','최소 시도는 성공률 순위에만 적용합니다.'));
      if(data.status==='pending_minimum'){result.replaceChildren(el('p','성공률 순위를 준비 중입니다.','dfl-stat-note'));return;}
      if(!data.rows.length){result.replaceChildren(el('p','집계된 기록이 없습니다.','dfl-stat-note'));return;}
      const names=await namesFor(metadata);
      if(token!==request||!section.isConnected)return;
      const title=metric==='shots'?'슈팅':metrics[leagueCategory][metric];
      result.replaceChildren(leagueTable(data.rows,names,metric,title,crest));
      const pages=el('div',null,'dfl-stat-pages');
      if(offset>0) pages.append(button('이전 50명',()=>load(offset-50)));
      if(data.next_offset!=null) pages.append(button('다음 50명',()=>load(data.next_offset)));
      if(pages.childNodes.length) result.append(pages);
    } catch {
      if(token===request&&section.isConnected) result.replaceChildren(el('p','순위를 불러오지 못했습니다.'),button('다시 조회',()=>load(offset)));
    } finally {
      if(token===request) result.removeAttribute('aria-busy');
    }
  }
  filters();
  load();
}

export async function seasonRead(client,season,args){
  const {data,error}=await client.rpc('dfl_season_stats',{...args,p_season:season});
  if(error||data?.season!==season)throw Error('시즌 통계 조회 실패');
  return data;
}
