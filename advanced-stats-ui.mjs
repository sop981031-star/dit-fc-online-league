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
      lines.push(el('h4','야신상 집계 기준'));
      lines.push(statLine('유효 출전',show(row.yashin.games,'경기')),statLine('선방 / 실점',
        pair(row.yashin.saves,row.yashin.goals),percent(row.yashin.save_rate)),statLine('평균 평점',rating(row.yashin.average)));
    }
    return lines;
  }
  return [statLine('출전',show(row.games,'경기')),statLine('평균 평점',rating(row.average_rating)),statLine('경고',show(row.yellow_cards,'회'))];
}
export function squad(section,owner,read,metadata) {
  section.classList.add('dfl-advanced','dfl-advanced-squad');
  const coverage=el('p',null,'dfl-stat-coverage');
  const body=el('div',null,'dfl-squad-stats');
  section.replaceChildren(el('h3','선수단 누적 통계'),coverage,body);
  let request=0, activePerson, category, initialized=false;
  async function load() {
    const token=++request;
    if(!initialized) body.replaceChildren(el('p','선수 기록 조회 중…','dfl-stat-note'));
    try {
      const [data,names]=await Promise.all([read({p_owner:owner}),namesFor(metadata)]);
      if(token!==request||!section.isConnected)return;
      initialized=true;
      coverageNotice(coverage,data.coverage,true);
      if(!data.rows.length){body.replaceChildren(el('p','집계된 공식 출전 기록이 없습니다.','dfl-stat-note'));return;}
      if(activePerson===undefined) activePerson=data.rows[0].person;
      function draw(focus=false) {
        const head=el('div',null,'dfl-squad-head');
        head.append(el('span','선수 / 포지션'),el('span','출전'),el('span','평균 평점'),el('span'));
        const list=[head];
        let expanded;
        for(const row of data.rows) {
          const open=activePerson===row.person;
          const wrapper=el('article');
          const ctrl=button(null,()=>{
            activePerson=open?null:row.person;
            category=undefined;
            draw(true);
          });
          ctrl.dataset.person=row.person;
          ctrl.className='dfl-squad-row';
          ctrl.setAttribute('aria-expanded',String(open));
          if(open) ctrl.setAttribute('aria-controls','dfl-squad-detail-'+row.person);
          ctrl.append(identity(row,names,positions[row.position]||'—'),el('b',show(row.games)),el('b',rating(row.average_rating)),el('span',open?'⌃':'⌄'));
          wrapper.append(ctrl);
          if(open) {
            const available=['공격','패스','수비','공통'];
            if(row.gk_games) available.unshift('골키퍼');
            const initial=row.gk_games?'골키퍼':row.position>=1&&row.position<=8?'수비':row.position>=9&&row.position<=19?'패스':'공격';
            const detail=el('div',null,'dfl-squad-detail');
            detail.id='dfl-squad-detail-'+row.person;
            const render=next=>{
              category=next;
              const menu=tabs(available,next,value=>{render(value);detail.querySelector('[aria-pressed="true"]')?.focus();});
              detail.replaceChildren(menu,...squadLines(row,next));
            };
            render(available.includes(category)?category:initial);
            if(matchMedia('(min-width:900px)').matches) expanded=detail;
            else wrapper.append(detail);
          }
          list.push(wrapper);
        }
        const roster=el('div',null,'dfl-squad-roster');
        roster.append(...list);
        body.replaceChildren(roster,...(expanded?[expanded]:[]));
        if(focus) body.querySelector(`[data-person="${activePerson??''}"]`)?.focus();
      }
      draw();
    } catch {
      if(token===request&&section.isConnected) body.replaceChildren(el('p','선수 기록을 불러오지 못했습니다.'),button('다시 조회',load));
    }
  }
  section.addEventListener('dfl-advanced-refresh',load);
  load();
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
