'use strict';
window.DFLComments=(()=>{
  // Preview has no comments database. Do not send requests to production from it.
  const preview=location.hostname.endsWith('.vercel.app')&&location.hostname!=='dit-fc-online-league.vercel.app';
  const demo=preview&&new URLSearchParams(location.search).get('comments-demo')==='1';
  const samples=new Map();
  const canWrite=()=>demo||(!preview&&v116CanWrite());
  const totals=new Map(), pending=new Set();
  const node=(tag,text,cls)=>{
    const n=document.createElement(tag);
    if(text!=null)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  };
  const button=(label,click)=>{
    const b=node('button',label);b.type='button';b.onclick=click;return b;
  };
  function paint(card){
    const key=card.dataset.v147Official, count=totals.get(key);
    const score=card.querySelector('summary .v130-score');
    if(!score||count==null||(!card.dataset.completed&&!count))return;
    let badge=score.querySelector('.mc-count');
    if(!badge){
      badge=node('span',null,'mc-count');score.append(badge);
    }
    badge.textContent=String(count);
    badge.setAttribute('aria-label','댓글 '+count+'개');
    if(!card.dataset.completed&&count>0&&!card.querySelector('.mc-thread')){
      attach(card,card.querySelector('.v130-match-body'),null);
    }
  }
  function update(key,count){
    totals.set(key,count);
    document.querySelectorAll('details[data-v147-official]').forEach(card=>{
      if(card.dataset.v147Official===key)paint(card);
    });
  }
  async function counts(){
    const keys=[...pending];pending.clear();
    if(preview){keys.forEach(k=>update(k,0));return;}
    try{
      const {data,error}=await cloudClient.from('dfl_comment_counts').select('fixture_id,total').in('fixture_id',keys);
      if(error)return;
      const map=new Map(data.map(r=>[String(r.fixture_id),r.total]));
      for(const key of keys)if(!totals.has(key))update(key,map.get(key)||0);
    }catch{ /* Never block the match list on a count request. */ }
  }
  function track(card){
    const key=card.dataset.v147Official;
    if(totals.has(key)){paint(card);return;}
    if(!pending.size)queueMicrotask(counts);
    pending.add(key);
  }
  function attach(card,view,tabs){
    const key=card.dataset.v147Official;
    if(!key)return;
    const panel=node('section',null,'mc-thread');
    const editor=node('form'),input=node('textarea'),status=node('p'),list=node('div');
    input.rows=2;input.placeholder='경기에 대한 댓글을 남겨주세요.';input.setAttribute('aria-label','댓글 작성');
    const actions=node('div',null,'mc-actions'),counter=node('small','0 / 500');
    const cancel=button('취소',reset),save=node('button','등록');save.type='submit';
    const more=button('더 보기',()=>load(true));
    let editing=null,busy=false,version=0,offset=0;
    status.setAttribute('role','status');
    actions.append(counter,cancel,save);editor.append(input,actions);
    panel.append(editor,status,list,more);view.append(panel);
    function reset(){
      editing=null;input.value='';counter.textContent='0 / 500';cancel.hidden=true;save.textContent='등록';
      editor.hidden=!card.dataset.completed||!canWrite();
    }
    if(demo)panel.prepend(node('p','검수용 · 새로고침 시 사라지며 운영에는 저장되지 않습니다.'));
    reset();more.hidden=true;
    input.oninput=()=>{counter.textContent=Array.from(input.value).length+' / 500'};
    const tab=button('댓글',()=>{
      card.dataset.matchView='comments';
      if(tabs)for(const b of tabs.children)b.setAttribute('aria-pressed',String(b===tab));
      if(!busy)load(false);
    });
    tab.dataset.matchView='comments';
    if(tabs)tabs.append(tab);
    else {view.insertBefore(tab,panel);tab.className='mc-history';}
    function item(row){
      const article=node('article'),head=node('div',null,'mc-author'),name=node('strong',row.author_name);
      if(row.author_name!=='운영진')head.insertAdjacentHTML('afterbegin',crest(row.author_name));
      head.append(name,node('time',v116When(row.created_at)));
      if(row.mine)head.append(button('수정',()=>{
        if(busy)return;
        editing=row.id;editor.hidden=false;input.value=row.body;input.oninput();
        cancel.hidden=false;save.textContent='수정 완료';input.focus();
      }));
      if(row.mine||row.moderator)head.append(button('삭제',()=>{
        if(!busy&&confirm('댓글을 삭제할까요?'))write(row.id);
      }));
      article.append(head,node('p',row.body));return article;
    }
    async function load(append){
      const ticket=++version;
      if(!editing)editor.hidden=!card.dataset.completed||!canWrite();
      if(preview){
        const rows=samples.get(key)||[];
        list.replaceChildren(...rows.map(item));
        status.textContent=demo?(rows.length?'':'아직 댓글이 없습니다.'):'미리보기 · 운영 댓글 DB 연결 전입니다.';
        update(key,rows.length);return;
      }
      if(!append){offset=0;list.replaceChildren();}
      status.textContent='댓글 조회 중…';more.hidden=true;
      try{
        const {data,error,count}=await cloudClient.from('dfl_comment_feed').select('*',{count:'exact'})
          .eq('fixture_id',key).order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+49);
        if(ticket!==version)return;
        if(error)throw error;
        list.append(...data.map(item));offset+=data.length;const total=count??offset;more.hidden=offset>=total;
        status.textContent=total?'':'아직 댓글이 없습니다.';
        update(key,total);
      }catch{if(ticket===version)status.textContent='댓글 조회 실패 · 댓글 탭을 다시 선택해 주세요.';}
    }
    async function write(remove){
      if(busy||!canWrite())return;
      const body=input.value.trim();
      if(!remove&&(!body||Array.from(input.value).length>500)){status.textContent='댓글은 1~500자로 입력해 주세요.';return;}
      const target=editing;
      if(demo){
        const rows=samples.get(key)||[];
        if(remove)samples.set(key,rows.filter(r=>r.id!==remove));
        else if(target)rows.find(r=>r.id===target).body=body;
        else samples.set(key,[{id:crypto.randomUUID(),author_name:'검수 참가자',body,created_at:new Date().toISOString(),mine:true},...rows]);
        reset();await load(false);return;
      }
      busy=true;save.disabled=cancel.disabled=input.disabled=true;++version;
      try{
        const db=cloudClient.from('dfl_match_comments');
        const op=remove?db.delete():target?db.update({body}):db.insert({fixture_id:key,body});
        const result=await (remove||target?op.eq('id',remove||target).eq('fixture_id',key):op).select('id');
        if(result.error||result.data?.length!==1)throw Error();
        if(!remove||target===remove)reset();
        await load(false);
      }catch{status.textContent='처리 실패 · 로그인, 작성 권한 및 경기 상태를 확인해 주세요.';}
      finally{busy=false;save.disabled=cancel.disabled=input.disabled=false;}
    }
    editor.onsubmit=e=>{e.preventDefault();write(null)};
    panel.addEventListener('session-change',()=>{reset();list.replaceChildren();++version;if(card.open&&card.dataset.matchView==='comments')load(false)});
  }
  cloudClient?.auth.onAuthStateChange(event=>{
    if(event==='SIGNED_OUT'||event==='SIGNED_IN')setTimeout(()=>{
      document.querySelectorAll('.mc-thread').forEach(p=>p.dispatchEvent(new Event('session-change')));
    },0);
  });
  return {track,attach};
})();
