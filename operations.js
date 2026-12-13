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

function dflSeasonPairs(names){
  return names.flatMap((a,i)=>names.slice(i+1).map(b=>({a,b,sa:null,sb:null})));
}

function installOperations(_legacyPlanner, sandbox = null, multiSeason = false) {
  const gateway=()=>sandbox||cloudClient;
  const common=!!sandbox||multiSeason;
  const byId = id => document.getElementById(id);
  const entry = byId('v141AdminEntry');
  const overlay = byId('v141AdminOverlay');
  const grid = byId('v141AdminGrid');
  const close = byId('v141AdminClose');
  const trigger = byId('v118AccountTrigger');
  const operator = () => state.admin === true && !!currentUser;
  const menu = [
    ['경기 관리', [['공식 경기 관리','matches'],['넥슨 매치 검색','v1291Open']]],
    ['시즌 운영', [['현재 시즌 운영','season'],...(common ? [['다음 시즌 준비','draft']] : [])]],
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
  let generation=0, dirty=false, busy=false, last, scroll=0;
  function allowed(id){
    if(!operator())return false;
    if(id==='draft')return common;
    if(['extraCoach','matches','season','past'].includes(id))return true;
    const source=byId(id);
    return source&&!source.hidden&&!source.disabled&&getComputedStyle(source).display!=='none';
  }
  function reset(){
    if(busy||dirty&&!confirm('저장하지 않은 입력을 닫을까요?'))return false;
    dirty=false;generation++;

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
  async function request(action='read',target=null,expected=null,form={}){
    if(!operator())throw Error('운영진 인증이 필요합니다.');
    const {data,error}=await gateway().rpc('dfl_operations',{action,target,expected,form});
    if(error)throw Object.assign(Error(error.message),{code:error.code});
    return data;
  }
  async function open(id,title,source){
    if(!allowed(id)||!reset())return;
    const token=generation, actor=currentUser;
    const active=()=>token===generation&&actor===currentUser&&operator()&&!overlay.hidden;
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
        detail.append(button('동일 계정 닉네임 갱신',()=>run(async()=>{
          const nickname=nick.value.trim(),player=select.value;
          if(!nickname)throw Error('새 감독 닉네임을 입력하세요.');
          if(!confirm(player+'의 기존 계정과 OUID가 일치할 때만 '+nickname+'으로 갱신할까요?'))return;
          await invoke({action:'rename',nickname,player});
          if(active())await reload();
        })));
        const review=list.review||[];
        for(const player of new Set(review.map(r=>r.player))){
          const refs=review.filter(r=>r.player===player).map(r=>'시즌 '+r.season_id+(r.id?' #'+r.id:''));
          detail.append(element('p',player+' · 출전 감독 검토 필요 · '+refs.join(', ')));
        }
        for(const item of list.extra){
          const line=element('p',item.player+' · '+item.nickname+(item.active?' ':' · 비활성'));
          if(item.active&&!review.some(r=>r.player===item.player))line.append(button('대표로 변경',()=>run(async()=>{
            if(!confirm(item.player+'의 대표 감독을 '+item.nickname+'으로 변경할까요? 기존 대표는 추가 감독으로 유지됩니다.'))return;
            await invoke({action:'promote',id:item.id,player:item.player,nickname:item.nickname});
            if(active())await reload();
          })));
          if(item.active)line.append(button('비활성화',()=>run(async()=>{
            if(!confirm(item.nickname+'의 신규 경기 연동을 중지할까요? 기존 기록은 보존됩니다.'))return;
            await invoke({action:'disable',id:item.id});
            if(active())await reload();
          })));
          detail.append(line);
        }
        if(list.history?.length){
          const history=element('details');
          history.append(element('summary','최근 감독 변경 이력'));
          for(const h of list.history)history.append(element('p',h.player+' · '+({add:'등록',disable:'비활성화',rename:'닉네임 갱신',promote:'대표 변경'}[h.action]||h.action)+' · '+new Date(h.at_time).toLocaleString('ko-KR')));
          detail.append(history);
        }
        return;
      }
      if(id==='past'){
        const {data,error}=await (sandbox||cloudClient).from('v144_archives').select('season_id').order('season_id',{ascending:false});
        if(!active())return;
        if(error)throw Error(error.message);
        const past=data.map(row=>row.season_id).filter(id=>common||id<=4);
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
          const {data,error}=await (sandbox||cloudClient).from('v144_archives').select('season_id,snapshot').eq('season_id',key).single();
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
      let context;
      if(common){
        try{context=await request();}
        catch(e){
          if(sandbox||id==='draft'||!['PGRST202','42883'].includes(e.code))throw e;
        }
      }
      if(!context)context={current:await readDflCurrentSeason(cloudClient)};
      if(!active())return;
      const {current,next}=context;
      if(common && next && (id==='draft'||!current||current.season_id>4)){
        if(id==='v1291Open'){message.textContent='해당 시즌 연동 검증 대기';return;}
        const submit=async (action,target,form,label)=>{
          if(action==='prepare'&&dirty){message.textContent='운영 규정을 먼저 저장하세요.';return;}
          if(target.season_id<=4||busy||!active()||!confirm('시즌 '+target.season_id+' · '+label+' 작업을 실행할까요?'))return;
          busy=true;
          const inputs=[...detail.querySelectorAll('input,textarea,button')].filter(n=>!n.disabled);
          for(const field of inputs)field.disabled=true;
          try{
            await request(action,target.season_id,target.revision,{...form,stage:target.status});
            dirty=false;
            busy=false;
            if(active()){
              await reload();
              if(multiSeason&&['start','advance','score','edit','reset','complete','prepare'].includes(action))
                window.dflRefreshCompetition?.();
            }

          }catch(error){message.textContent=({
            BRACKET_LOCKED:'다음 대진이 확정되어 승자를 변경하거나 결과를 삭제할 수 없습니다.',
            STALE_FIXTURE:'경기 결과가 변경되었습니다. 새로고침하세요.',
            SCORE_UNCHANGED:'기존 결과와 같습니다.',
            INVALID_RULES:'대회 인원과 슈퍼컵 설정을 확인하세요.',
            STALE_SEASON:'운영 단계가 변경되었습니다. 새로고침하세요.',
            REGULAR_MATCHES_UNFINISHED:'정규리그를 모두 완료해야 합니다.',
            NO_CUP_ADVANCEMENT:'진출자가 결정된 새 대진이 없습니다.',
            CUP_MATCH_REQUIRES_WINNER:'컵대회는 승패가 필요합니다.',
            CUP_MATCHES_UNFINISHED:'개최한 대회의 모든 경기를 완료하세요.',
            STALE_DRAFT:'다른 운영진이 변경했습니다. 입력 내용을 확인한 뒤 새로고침하세요.',
            ARCHIVE_REQUIRED:'이전 시즌의 종료·보관이 필요합니다.',
            ARCHIVE_MISMATCH:'보관 기록과 경기 결과가 일치하지 않습니다.'
          })[error.message]||'저장 실패 · '+error.message;}
          finally{busy=false;for(const field of inputs)field.disabled=false;}
        };
        const action=(name,target,label,form={})=>button(label,()=>submit(name,target,form,label));
        if(id==='draft'){
          const name=element('input'), roster=element('textarea'), plan=element('ul');
          name.setAttribute('aria-label','시즌 이름');roster.setAttribute('aria-label','참가자 명단');
          name.value=next.season_name||'시즌 '+next.season_id;
          roster.value=(next.participants||[]).join('\n');roster.rows=8;
          const read=()=>roster.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
          const draw=games=>plan.replaceChildren(...games.map(m=>element('li',m.a+' vs '+m.b)));
          const locked=!!next.matches?.length;
          const nameField=element('label','시즌 이름'),rosterField=element('label','참가자 명단 · 한 줄에 한 명');
          nameField.append(name);rosterField.append(roster);
          detail.append(element('h4','준비 현황'),summary([['시즌 '+next.season_id,locked?'대진 확정':next.revision==null?'미개설':'준비 중'],['참가자',(next.participants?.length||0)+'명'],['확정 대진',(next.matches?.length||0)+'경기']]),nameField,rosterField);
          name.disabled=roster.disabled=locked;
          const base={ucl:4,uel:4,supercup:true,goals:true,yashin:true,ballon:true,bestxi:true};
          const fields={},hint=element('p');
          detail.append(element('h4','시즌 운영 규정'));
          const values=()=>Object.fromEntries(Object.entries(fields).map(([k,f])=>
            [k,f.tagName==='SELECT'?Number(f.value):!!f.checked]));
          function counts(){
            const {ucl,uel}=values();
            fields.supercup.disabled=!ucl||!uel;
            if(fields.supercup.disabled)fields.supercup.checked=false;
            const games=n=>Math.max(0,n-1);
            hint.textContent='챔피언스리그 '+games(ucl)+'경기 · 유로파리그 '+games(uel)+'경기 · 컵 총 '+
              (games(ucl)+games(uel)+Number(fields.supercup.checked))+'경기';
          }
          for(const [key,title] of Object.entries({ucl:'챔피언스리그',uel:'유로파리그',supercup:'슈퍼컵',goals:'득점왕',yashin:'야신상',ballon:'발롱도르',bestxi:'시즌 베스트 XI'})){
            if(key==='goals')detail.append(hint,element('h4','개인 수상'));
            const select=key==='ucl'||key==='uel',field=element(select?'select':'input');
            field.setAttribute('aria-label',title);fields[key]=field;
            if(select)for(const n of [0,2,4,8,16,32]){
              const option=element('option',n?n+'명':'미개최');option.value=String(n);field.append(option);
            }else field.type='checkbox';
            const label=element('label',title);label.append(field);detail.append(label);
            field.onchange=()=>{dirty=true;counts();};
          }
          function fill(rules){
            for(const [key,f] of Object.entries(fields)){
              if(f.tagName==='SELECT'){
                for(const opt of f.children)opt.selected=false;
                [...f.children].find(o=>Number(o.value)===rules[key]).selected=true;
              }else f.checked=rules[key];
            }
            counts();
          }
          fill(next.rules||base);
          detail.append(button('직전 시즌 규정 복사',()=>{fill(context.previous_rules||base);dirty=true;}));
          const fits=()=>{
            const r=values();
            if(r.ucl+r.uel<=read().length)return true;
            message.textContent='양대 컵 진출 인원 합계가 참가 인원을 초과합니다.';return false;
          };
          if(locked)detail.append(button('운영 규정 저장',()=>{
            if(fits())return submit('rules',next,{rules:values()},'운영 규정 저장');
          }));
          if(!locked){
            const sourceNames=[...new Set(context.roster||current?.participants||[])];
            const choices=sourceNames.map(team=>{
              const box=element('input'),label=element('label',team);
              box.type='checkbox';box.checked=read().includes(team);
              box.onchange=()=>{
                const names=read().filter(n=>n!==team);
                if(box.checked)names.push(team);
                roster.value=names.join('\n');changed();
              };
              label.prepend(box);return {box,label,team};
            });
            const changed=()=>{
              dirty=true;plan.replaceChildren();message.textContent='';
              for(const {box,team} of choices)box.checked=read().includes(team);
            };
            name.oninput=roster.oninput=changed;
            if(choices.length){
              detail.append(element('h4','기존 참가자 선택'),...choices.map(c=>c.label),
                button('기존 참가자 모두 추가',()=>{
                  roster.value=[...new Set([...read(),...sourceNames])].join('\n');changed();
                }));
            }
            const validated=()=>{
              const names=read();
              if(!name.value.trim()||name.value.trim().length>100||names.length<8||names.length>32||
                 names.some(n=>n.length>40)||new Set(names).size!==names.length){
                message.textContent='시즌명과 중복 없는 참가자 8~32명을 확인하세요.';return;
              }
              return names;
            };
            detail.append(button('준비 정보 저장',()=>{
              const participants=validated();
              if(participants&&fits())return submit('save',next,{name:name.value.trim(),participants,rules:values()},'준비 정보 저장');
            }));
            detail.append(button('대진표 미리보기',()=>{
              const names=validated();if(!names)return;
              const games=dflSeasonPairs(names);
              message.textContent=games.length+'경기 · 인당 '+(names.length-1)+'경기 · 순서 자유';
              draw(games);
            }));
            if(next.revision!=null)detail.append(button('대진표 확정 저장',()=>{
              if(dirty||!plan.children.length){message.textContent='명단 저장 후 미리보기를 확인하세요.';return;}
              return submit('fixtures',next,{participants:read()},'대진표 확정');
            }));
          }else{
            draw(next.matches);
            detail.append(action('unlock',next,'대진표 확정 취소'));
            if(!current)detail.append(action('prepare',next,'공식 등록'));
            else detail.append(element('p','현재 시즌 종료 및 보관 후 공식 등록할 수 있습니다.'));
          }
          detail.append(plan);
        }else if(!current){
          detail.append(element('p','공식 등록 전'));
          if(id==='season'&&next.matches?.length)detail.append(action('prepare',next,'확정 명단·대진 가져오기'));
        }else{
          detail.append(summary([['시즌',current.season_name||'시즌 '+current.season_id],['운영 단계',labels[current.status]],['참가자',current.participants.length+'명']]));
          if(id==='season'){
            detail.append(element('h4',labels[current.status]),button('공식 경기 관리',()=>open('matches','공식 경기 관리',source)));
            detail.append(element('h4','시즌 진행'));
            if(current.status==='upcoming')detail.append(action('start',current,'공식 개막'));
            const rules=context.current_rules;
            if(rules){
              const hosted=[['ucl','챔피언스리그'],['uel','유로파리그']].filter(([key])=>rules[key])
                .map(([key,title])=>[title,rules[key]+'명 · '+(rules[key]-1)+'경기']);
              if(rules.supercup)hosted.push(['슈퍼컵','1경기']);
              if(hosted.length)detail.append(summary(hosted));
            }
            if(current.status==='active'){
              if(!rules)throw Error('등록 규정 확인 필요');
              detail.append(rules.ucl||rules.uel?action('advance',current,'정규리그 종료 및 컵 대진 확정'):
                action('complete',current,'정규리그 종료 및 기록 보관'));
            }
            if(current.status==='playoffs')detail.append(action('advance',current,'다음 컵 단계 생성'),action('complete',current,'시즌 종료 및 기록 보관'));
          }else{
            const {data,error}=await gateway().from('v144_matches').select('*').eq('season_id',current.season_id).order('id');
            if(!active())return;
            if(error)throw error;
            const jobs=new Map();
            if(data.some(g=>g.home_score!=null)){
              const response=await gateway().rpc('dfl_official_jobs',{p_season:current.season_id});
              if(!active())return;
              if(response.error)message.textContent='연동 상태 조회 실패';
              else for(const job of response.data||[])jobs.set(String(job.fixture_id),job);
            }
            const sync=async(job,match=null)=>{
              if(!active()||busy)return;
              if(dirty){message.textContent='입력 중인 결과를 먼저 저장하세요.';return;}
              if(match&&!confirm(match+' 경기를 공식 기록으로 연결할까요?'))return;
              busy=true;
              try{
                const {error}=await gateway().rpc('dfl_request_official',{p_season:current.season_id,
                  p_fixture:job.fixture_id,p_token:job.token,p_match:match});
                if(error)throw error;
                busy=false;
                if(active())await reload();
              }catch(e){message.textContent=e.message==='LOOKUP_BUSY'?'조회 중이거나 최근 조회 요청이 있습니다.':'요청 실패 · 새로고침 후 확인하세요.';}
              finally{busy=false;}
            };
            for(const game of data){
              const label=({regular:'정규리그',ucl:'챔피언스리그',uel:'유로파리그',supercup:'슈퍼컵'})[game.phase]+(game.phase==='regular'||game.phase==='supercup'?'':game.slot==='final'?' 결승':game.slot.startsWith('sf')?' 준결승':' '+game.slot.slice(1).split('_')[0]+'강')+' · '+game.home+' vs '+game.away;
              const line=element('section');line.append(element('strong',label));
              const done=game.home_score!=null;
              const ref={fixture:game.id,updated_at:game.updated_at};
              if(done){
                line.append(' '+game.home_score+' : '+game.away_score);
                const job=jobs.get(String(game.id));
                if(job&&job.version_at===game.updated_at){
                  const state=({queued:'조회 대기',running:'조회 중',linked:'연동 완료',failed:'조회 실패',incomplete:'추가 조회 필요',
                    no_match:'일치 없음',candidates:'후보 확인·선택',closed:'종료'})[job.state];
                  const clock=t=>window.dflSyncClock?.(t)??(t||'—');
                  line.append(element('p',state+' · 마지막 조회 '+clock(job.last_scan_at)+' · 다음 자동 재시도 '+clock(job.retry_at)));
                  for(const c of job.candidates||[])line.append(button(clock(c.match_date)+' · '+c.match_id,()=>sync(job,c.match_id)));
                  if(!['running','linked','closed'].includes(job.state))line.append(button('지금 기록 조회',()=>sync(job)));
                }
              }
              if(current.status===(game.phase==='regular'?'active':'playoffs')){
                const inputs=[game.home,game.away].map((team,i)=>{
                  const input=element('input');input.type='number';input.min=0;input.max=99;input.required=true;input.setAttribute('aria-label',team+' 득점');
                  if(done)input.value=i?game.away_score:game.home_score;
                  input.oninput=()=>{dirty=true};return input;
                });
                line.append(...inputs,button(done?'결과 수정':'결과 등록',()=>{
                  if(inputs.every(input=>input.reportValidity()))submit(done?'edit':'score',current,{...ref,home_score:+inputs[0].value,away_score:+inputs[1].value},label+(done?' 결과 수정 및 재조회':''));
                }));
                if(done)line.append(button('결과 삭제 · 미완료 복원',()=>submit('reset',current,ref,label+' 결과 삭제 및 연동 해제')));
              }
              detail.append(line);
            }
          }
        }

      }else{
        if(sandbox){message.textContent='시즌 4는 격리 검수에서 변경할 수 없습니다.';return;}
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
    if(entry.hidden){generation++;dirty=false;overlay.hidden=true;detail.hidden=true;overlay.classList.remove('in-detail');back.hidden=true;heading.textContent='운영 관리';detail.replaceChildren();return;}
    grid.replaceChildren();
    for(const [title,items] of menu){
      const group=element('section');group.className='v141-admin-group';
      group.append(element('h3',title));
      for(const [name,id] of items){
        if(!allowed(id))continue;
        const item=button(name,()=>['extraCoach','matches','season','past','draft','v1291Open'].includes(id)?open(id,name,item):launch(id));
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
