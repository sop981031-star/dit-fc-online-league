'use strict';
// Match access must work independently of the season-planning migration.
async function readDflCurrentSeason(client) {
  const {data,error}=await client.from('v144_seasons')
    .select('season_id,season_name,status,participants,revision').neq('status','completed').limit(2);
  if(error || !Array.isArray(data) || data.length!==1 ||
     !['upcoming','active','playoffs'].includes(data[0]?.status))
    throw Error('현재 운영 시즌을 확인할 수 없습니다.');
  return data[0];
}

function installOperations() {
  const byId = id => document.getElementById(id);
  const entry = byId('v141AdminEntry');
  const overlay = byId('v141AdminOverlay');
  const grid = byId('v141AdminGrid');
  const close = byId('v141AdminClose');
  const trigger = byId('v118AccountTrigger');
  const operator = () => state.admin === true && !!currentUser;
  const menu = [
    ['경기 관리', [['공식 경기 관리','matches'],['넥슨 매치 검색','v1291Open']]],
    ['시즌 운영', [['현재 시즌 운영','season']]],
    ['참가자 관리', [['계정 발급·삭제·비밀번호 초기화','memberManageOpen'],['넥슨 감독 연동','v1290Open'],['추가 감독 관리','extraCoach']]],
    ['미디어 관리', [['뉴스 관리','v143NewsManage'],['방송·다시보기 관리','v147ManageButton']]],
    ['기록 및 아카이브', [['과거 시즌 관리','past'],['기록 백업·조회','v124OpenSeason']]]
  ];
  const labels = {upcoming:'개막 전',active:'정규리그 진행',playoffs:'컵대회 진행',completed:'보관 완료'};
  const element = (tag,text) => {
    const node = document.createElement(tag);
    if(text!=null) node.textContent=text;
    return node;
  };
  const button = (title,action) => {
    const node=element('button',title);
    node.type='button';
    node.onclick=action;
    return node;
  };
  const detail=element('section');
  detail.className='grand-ops-detail';
  detail.hidden=true;
  grid.after(detail);
  const heading=byId('v141AdminTitle');
  const head=heading.closest('.v141-admin-head');
  const dialog=head.parentElement;
  const desktop=window.matchMedia('(min-width:768px)');
  const back=button('‹',()=>{
    const focus=last;
    if(reset()){grid.scrollTop=scroll;focus?.focus({preventScroll:true});}
  });
  back.setAttribute('aria-label','운영 관리 목록');
  back.hidden=true;
  head.prepend(back);
  close.textContent='×';
  close.setAttribute('aria-label','닫기');
  function summary(pairs){
    const list=element('dl');
    for(const [key,value] of pairs){
      const pair=element('div');
      pair.append(element('dt',key),element('dd',value));
      list.append(pair);
    }
    return list;
  }
  let generation=0, last, scroll=0;
  function allowed(id){
    if(!operator())return false;
    if(['extraCoach','matches','season','past'].includes(id))return true;
    const source=byId(id);
    return source&&!source.hidden&&!source.disabled&&getComputedStyle(source).display!=='none';
  }
  function reset(){
    generation++;

    detail.hidden=true;
    detail.replaceChildren();
    overlay.classList.remove('in-detail');
    back.hidden=true;heading.textContent='운영 관리';
    for(const item of grid.querySelectorAll('button'))item.removeAttribute('aria-current');
    return true;
  }
  function hide(){
    if(!reset())return;
    overlay.hidden=true;
    trigger.focus();
  }
  function launch(id){
    if(!allowed(id)||!reset())return;
    overlay.hidden=true;
    byId(id).click();
  }
  async function open(id,title,source){
    if(!allowed(id)||!reset())return;
    const token=generation;
    const active=()=>token===generation&&operator()&&!overlay.hidden;
    last=source;
    scroll=grid.scrollTop;
    source.setAttribute('aria-current','true');
    heading.textContent=desktop.matches?'운영 관리':title;
    back.hidden=false;
    overlay.classList.add('in-detail');
    detail.hidden=false;
    const message=element('p','조회 중…');
    message.setAttribute('role','status');
    const caption=element('h3',title);
    detail.append(caption,message);detail.scrollTop=0;dialog.scrollTop=0;
    back.focus();
    const reload=()=>open(id,title,source);
    try{
      message.textContent='';
      if(id==='extraCoach'){
        let working=false;
        const invoke=async body=>{
          const {data,error}=await cloudClient.functions.invoke('nexon-extra-coach',{body});
          if(error){
            let reason;
            try{reason=(await error.context.json()).error;}catch{}
            throw Error(reason||'추가 감독 요청 실패');
          }
          if(!data?.ok)throw Error('추가 감독 요청 실패');
          return data;
        };
        const list=await invoke({action:'list'});
        if(!active())return;
        const select=element('select'),nick=element('input');
        select.setAttribute('aria-label','참가자 및 대표 감독');
        nick.placeholder='추가 감독 닉네임';nick.maxLength=40;
        for(const p of list.primary)select.add(new Option(p.player+' · 대표 '+p.nickname,p.player));
        const run=async task=>{
          if(working||!active())return;
          working=true;nick.disabled=select.disabled=true;
          try{await task();}catch(e){if(active())message.textContent=e.message;}
          finally{working=false;nick.disabled=select.disabled=false;}
        };
        detail.append(element('p','추가 감독은 경기 연동에만 사용합니다. 대표 감독과 선수단은 유지됩니다.'),select,nick,
          button('감독 확인',()=>run(async()=>{
            const input={player:select.value,nickname:nick.value.trim()};
            if(!input.player||!input.nickname)throw Error('참가자와 감독명을 입력하세요.');
            message.textContent='넥슨 감독 확인 중…';
            const verified=await invoke({...input,action:'verify'});
            if(!active())return;
            message.textContent=verified.nickname+' · 넥슨 계정 확인 완료';
            if(!confirm(input.player+' 참가자의 추가 감독으로 '+verified.nickname+' 계정을 등록할까요?'))return;
            await invoke({...input,action:'add',proof:verified.proof});
            if(active())await reload();
          })));
        for(const item of list.extra){
          const line=element('p',item.player+' · '+item.nickname+(item.active?' ':' · 비활성'));
          if(item.active)line.append(button('비활성화',()=>run(async()=>{
            if(!confirm(item.nickname+'의 신규 경기 연동을 중지할까요? 기존 기록은 보존됩니다.'))return;
            await invoke({action:'disable',id:item.id});
            if(active())await reload();
          })));
          detail.append(line);
        }
        return;
      }
      if(id==='past'){
        const {data,error}=await cloudClient.from('v144_archives').select('season_id').order('season_id',{ascending:false});
        if(!active())return;
        if(error)throw Error(error.message);
        const past=data.map(row=>row.season_id).filter(id=>id<=4);
        const select=element('select');
        select.setAttribute('aria-label','보관 시즌');
        const result=element('div');
        let version=0;
        for(const value of new Set([...past,3,2,1]))select.add(new Option('시즌 '+value,value));
        select.onchange=async()=>{
          const key=Number(select.value), task=++version;
          result.replaceChildren(element('p','보관 기록 · 읽기 전용'));
          if(key<=3){
            result.append(button('지난 시즌 보기',()=>{hide();window.v143Navigate('league',key===3?'home':'season'+key);}));
            if(allowed('v124OpenSeason'))result.append(button('기록 백업·조회',()=>launch('v124OpenSeason')));
            return;
          }
          const {data,error}=await cloudClient.from('v144_archives').select('season_id,snapshot').eq('season_id',key).single();
          if(!active()||task!==version)return;
          if(error||data?.season_id!==key){result.append('보관 자료 조회 실패');return;}
          result.append(element('p',(data.snapshot.matches||[]).length+'경기'),button('백업 다운로드',()=>{
            const link=element('a');
            link.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
            link.download='DFL-season-'+key+'.json';link.click();
            setTimeout(()=>URL.revokeObjectURL(link.href),1000);
          }));
        };
        detail.append(select,result);select.onchange();return;
      }
      const current=await readDflCurrentSeason(cloudClient);
      if(!active())return;
      if(current.season_id!==4 || !['active','playoffs'].includes(current.status))
        throw Error('시즌 4 운영 대상이 아닙니다.');
      for(const item of grid.querySelectorAll('[data-task=season],[data-task=matches]'))
        item.dataset.season='시즌 4';
      detail.append(summary([['시즌',current.season_name||'시즌 4'],['운영 단계',labels[current.status]],['참가자',current.participants.length+'명']]));
      const enter=async tab=>{
        const latest=await readDflCurrentSeason(cloudClient).catch(()=>null);
        if(!active())return;
        if(latest?.season_id!==4||latest.status!==current.status){
          message.textContent='대상 변경 · 새로고침해 주세요.';return;
        }
        if(tab==='v1291Open'){launch(tab);return;}
        const loaded=await window.dflEnsureSeason4();
        if(!active())return;
        if(loaded?.season?.season_id!==4||loaded.season.status!==current.status){
          message.textContent='대상 변경 · 새로고침해 주세요.';return;
        }
        hide();
        window.v143Navigate('league','season4');
        window.v148SelectTab(tab);
      };
      if(id==='season'){
        detail.append(button('공식 경기 관리',()=>enter('matches')));
        if(allowed('v1291Open'))detail.append(button('넥슨 매치 검색',()=>enter('v1291Open')));
        if(allowed('v147ManageButton'))detail.append(button('방송·다시보기 관리',()=>launch('v147ManageButton')));
        detail.append(button('시즌 진행',()=>enter('operations')));
      }else if(id==='v1291Open'){
        detail.append(button('넥슨 매치 검색',()=>enter(id)));
      }else if(id==='matches'){
        detail.append(button('경기 관리 열기',()=>enter('matches')));
      }
    }catch(error){if(active())message.textContent='조회 실패 · '+error.message;}
    if(active()){
      const refresh=button('새로고침',reload);
      refresh.className='ops-refresh';
      caption.after(refresh);
    }
  }
  function render(){
    entry.hidden=!operator();
    if(entry.hidden){generation++;overlay.hidden=true;detail.hidden=true;overlay.classList.remove('in-detail');back.hidden=true;heading.textContent='운영 관리';detail.replaceChildren();return;}
    grid.replaceChildren();
    for(const [title,items] of menu){
      const group=element('section');group.className='v141-admin-group';
      group.append(element('h3',title));
      for(const [name,id] of items){
        if(!allowed(id))continue;
        const item=button(name,()=>['extraCoach','matches','season','past','v1291Open'].includes(id)?open(id,name,item):launch(id));
        item.dataset.task=id;group.append(item);
      }
      if(group.childElementCount>1)grid.append(group);
    }
  }
  entry.onclick=()=>{render();if(!entry.hidden){overlay.hidden=false;byId('v118AccountMenu').hidden=true;close.focus();if(desktop.matches)grid.querySelector('[data-task=season]')?.click();}};
  close.onclick=hide;
  overlay.onclick=e=>{if(e.target===overlay)hide()};
  document.addEventListener('keydown',e=>{
    if(overlay.hidden)return;
    if(e.key==='Escape'){e.preventDefault();hide();}
    if(e.key==='Tab'){
      const items=[...overlay.querySelectorAll('input,select,textarea,button')].filter(n=>n.offsetWidth&&!n.disabled);
      if(e.shiftKey&&e.target===items[0]){e.preventDefault();items.at(-1)?.focus();}
      if(!e.shiftKey&&e.target===items.at(-1)){e.preventDefault();items[0]?.focus();}
    }
  });
  trigger.addEventListener('click',()=>setTimeout(render,0));
  new MutationObserver(render).observe(byId('adminStatus'),{childList:true,subtree:true,characterData:true});
  render();
}
