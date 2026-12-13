"""Local controls only. No real Supabase, login or FC Online requests."""
from playwright.sync_api import sync_playwright
from pathlib import Path
import os
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-sandbox','--disable-gpu'])
    for width in [390,1280]:
        tab=b.new_page(viewport={'width':width,'height':850})
        tab.route('**/*',lambda route:route.abort())
        tab.set_default_timeout(2500)
        tab.set_content("""<button id="v141AdminEntry"></button><div id="v141AdminOverlay" hidden><div class="v141-admin-head">
        <h2 id="v141AdminTitle"></h2><button id="v141AdminClose"></button></div><div id="v141AdminGrid"></div></div>
        <button id="v118AccountTrigger"></button><div id="v118AccountMenu"></div><span id="adminStatus"></span>""")
        tab.add_script_tag(content="""const state={admin:true},currentUser={},calls=[];
        let extra=[];
        const cloudClient={functions:{invoke:async(name,{body})=>{
          if(name!=='nexon-extra-coach')throw Error();
          calls.push(body.action);
          if(body.action==='add'&&body.proof==='test')extra=[{...body,id:'1',active:true}];
          if(body.action==='disable')extra[0].active=false;
          return {data:{ok:true,proof:'test',nickname:body.nickname,primary:[{player:'강석규',nickname:'나는강석규입니다'}],extra}};
        }}};
        window.confirm=()=>true;
        """+Path('operations.js').read_text()+';installOperations()')
        tab.locator('#v141AdminEntry').click()
        tab.locator('[data-task=extraCoach]').click()
        tab.get_by_placeholder('추가 감독 닉네임').fill('머빡이강석규')
        tab.get_by_text('감독 확인',exact=True).click()
        tab.get_by_text('대표로 변경',exact=True).click()
        tab.get_by_placeholder('추가 감독 닉네임').fill('변경된닉네임')
        tab.get_by_text('동일 계정 닉네임 갱신',exact=True).click()
        tab.get_by_text('비활성화',exact=True).click()
        tab.get_by_text('강석규 · 머빡이강석규 · 비활성',exact=True).wait_for()
        assert tab.evaluate('calls')==['list','verify','add','list','promote','list','rename','list','disable','list']
        print('PASS verify/add/promote/rename/disable UI',width)
    b.close()
