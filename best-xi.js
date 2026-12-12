'use strict';
window.DFLBestXI = (() => {
  const rows = [['LW','ST','RW'],['MF','MF','MF'],['LB','CB','CB','RB'],['GK']];
  const cdn = 'https://fo4.dn.nexoncdn.co.kr/live/externalAssets/common/';
  const node = (tag,cls,text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  async function read() {
    const client = typeof cloudClient !== 'undefined' && cloudClient;
    if (!client) throw Error();
    const {data,error} = await client.rpc('dfl_best_xi',{p_season:4});
    if (error || !data || !Array.isArray(data.players)) throw Error();
    return data;
  }
  const value = n => Number(n).toFixed(2);
  function photo(id) {
    const pic = node('span','xi-photo','♙');
    const img = new Image(); img.alt=''; img.loading='lazy';
    img.src=cdn+'playersAction/p'+id+'.png';
    img.onerror=()=>{img.onerror=()=>img.remove();img.src=cdn+'players/p'+id+'.png';};
    pic.append(img);return pic;
  }
  function nameOf(p) {
    return (signatureCatalog||[]).find(v=>Number(v.id)===Number(p.cards[0]))?.name || '선수 '+p.person;
  }
  function classes(p) {
    return p.cards.map(id=>cardClass(id)?.className||'클래스 '+Math.floor(id/1000000)).join(' · ');
  }
  function detail(p,slot) {
    const el=node('section','xi-detail');
    const name=nameOf(p),owner=node('div','xi-owner');
    owner.innerHTML=crest(p.owner);owner.append(document.createTextNode(p.owner));
    el.append(node('h3','',name),node('p','',slot+' · '+classes(p)),owner);
    const dl=node('dl');
    for(const [k,v] of [['공식 경기 출전',p.games+'경기'],['평균 평점',value(p.average)],['출전 가산점','+'+value(p.bonus)],['평가 점수',value(p.score)]])dl.append(node('dt','',k),node('dd','',v));
    el.append(dl);return el;
  }
  function render(data,box) {
    const heading=DFLAwardsUI.heading('Team of the Season','정규리그 · 공식 컵대회 · 4-3-3');
    const status={live:'실시간 후보',final:'최종 확정',pending:'최종 확정 대기'}[data.status];
    if(status)heading.querySelector('p').append(node('strong','xi-status',status));
    const grid=node('div','xi-layout'),pitch=node('div','xi-pitch'),aside=node('aside','xi-aside');
    const occupied = new Set(data.players.map(p => p.slot+':'+p.ordinal)).size;
    const tieLabel = data.status==='final'?'공동 수상':'공동 후보';
    let tieList;
    const asideInfo=()=>{aside.replaceChildren(node('h3','','선정 현황'),node('strong','xi-count',occupied+' / 11자리 · '+data.players.length+'명'),node('p','','평균 평점 + 0.05 × 공식 경기 출전 수'),node('p','','참가자별 정규리그 예정 경기의 50% 이상 출전'),node('p','','점수·평균 평점·출전 수가 모두 같으면 공동 수상'));if(tieList)aside.prepend(tieList);};
    asideInfo();
    const ties=data.players.filter(p=>p.joint);
    if(ties.length){
      const list=node('section','grand-ties');
      list.append(node('h3','',tieLabel));
      for(const p of ties){
        const line=node('div','grand-owner');
        line.append(photo(p.cards[0]),node('span','',nameOf(p)),node('b','',value(p.score)));
        list.append(line);
      }

      tieList=list;aside.prepend(list);
    }
    function open(p,slot,button) {
      if(matchMedia('(min-width:1024px)').matches) {
        const info=detail(p,slot);info.tabIndex=-1;
        const close=node('button','','상세 닫기');close.onclick=()=>{asideInfo();button.focus();};
        aside.replaceChildren(info,close);info.focus();return;
      }
      const dlg=node('dialog','xi-sheet');dlg.setAttribute('aria-label','선수 평가 상세');
      const close=node('button','','닫기');close.onclick=()=>dlg.close();dlg.append(detail(p,slot),close);
      const overflow=document.body.style.overflow;document.body.style.overflow='hidden';document.body.append(dlg);
      dlg.onclose=()=>{document.body.style.overflow=overflow;dlg.remove();if(button.isConnected)button.focus();};
      dlg.showModal();close.focus();
    }
    const used={};
    for(const slots of rows) {
      const row=node('div','xi-row');pitch.append(row);
      for(const slot of slots){
        used[slot]=(used[slot]||0)+1;
        const selected=data.players.filter(s=>s.slot===slot&&s.ordinal===used[slot]);
        const stack=node('div','xi-slot');
        row.append(stack);
        if(!selected.length){
          const empty=node('div','xi-card xi-empty');
          empty.append(node('strong','xi-pos',slot),node('span','','미선정'));
          stack.append(empty);
        }
        for(const p of selected) {
          const card=node('button','xi-card');
          card.append(node('strong','xi-pos',slot));
          if(p.joint)card.append(node('small','xi-tie',tieLabel+' '+p.rank+'위'));
          const id=p.cards[0];card.type='button';card.onclick=()=>open(p,slot,card);
          const badge=node('span','xi-class');badge.innerHTML=classBadge(id);
          badge.append(document.createTextNode((cardClass(id)?.className||'클래스 '+Math.floor(id/1000000))+(p.cards.length>1?' +'+(p.cards.length-1):'')));
          card.append(photo(id),node('b','',nameOf(p)),badge,node('small','',p.owner),node('strong','xi-score',value(p.score)));
          stack.append(card);
        }
      }
    }
    grid.append(pitch,aside);box.replaceChildren(heading);
    if(data.checked_at)box.append(node('p','xi-note','미리보기 집계 기준 · '+new Date(data.checked_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})+' KST'));
    if(!data.players.length)box.append(node('p','xi-note',data.status==='pending'?'시즌 결산 기록을 기다리고 있습니다.':'현재 출전 조건을 충족해 선정된 선수가 없습니다.'));
    box.append(grid);
  }
  function panel(){
    const box=node('section','xi-panel dfl-awards-panel');box.setAttribute('aria-live','polite');
    async function refresh(){
      box.replaceChildren(node('p','','베스트 XI 조회 중…'));
      try {const data=await read();if(data.players.length)await signatureLoadCatalog();if(box.isConnected)render(data,box);}
      catch{if(!box.isConnected)return;const retry=node('button','','다시 조회');retry.onclick=refresh;box.replaceChildren(node('p','','베스트 XI를 불러오지 못했습니다.'),retry);}
    }
    setTimeout(refresh,0);return box;
  }
  async function history(owner,target) {
    try {
      const data=await read();if(data.status!=='final')return;
      const players=data.players.filter(p=>p.owner===owner);if(!players.length)return;
      await signatureLoadCatalog();if(!target.isConnected)return;
      target.append(node('h3','','시즌 '+data.season+' · 베스트 XI'));
      for(const p of players){const item=node('div','xi-history');item.append(photo(p.cards[0]),node('strong','',nameOf(p)),node('span','',classes(p)+' · '+p.slot+(p.joint?' · 공동 수상':'')+' · '+value(p.score)));target.append(item);}
    }catch{/* Profile remains usable when award history is unavailable. */}
  }
  return {panel,history};
})();
