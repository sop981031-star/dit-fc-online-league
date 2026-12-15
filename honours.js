// Only immutable, confirmed recipients from the settlement RPC.
window.DFLHonours=(()=>{
 const labels={regular:'정규리그',ucl:'챔피언스리그',uel:'유로파리그',supercup:'슈퍼컵',
   goals:'득점왕',ballon:'발롱도르',yashin:'야신상',bestxi:'BEST XI'};
 async function read(client){
   const {data,error}=await client.rpc('dfl_honours');
   if(error||!Array.isArray(data))throw Error('확정 기록 조회 실패');
   return data;
 }
 function render(panel,rows,owner){
   const lines=new Set(),people=[];
   panel.replaceChildren();
   function add(text,person){
     if(lines.has(text))return;
     lines.add(text);
     const p=document.createElement('p');p.className='v144-note';p.textContent=text;panel.append(p);
     if(person)people.push([p,person]);
   }
   for(const {season,regular,cups,awards} of rows){
     const prefix='시즌 '+season+' · ';
     // Career already includes team results. S4 already renders cup titles, GK and XI history.
     if(!owner)for(const [key,name] of Object.entries({regular,...(season>4?cups:{})}))
       if(name)add(prefix+labels[key]+' 우승 · '+name);
     for(const [key,list] of Object.entries(awards)){
       if(season===4&&(key==='yashin'||(owner&&key==='bestxi')))continue;
       for(const r of list){
         if(owner&&r.owner!==owner)continue;
         const detail=key==='goals'?r.goals+'골':(r.slot?r.slot+' · ':'')+'선수 '+r.person;
         add(prefix+labels[key]+' · '+r.owner+' · '+detail,r.person);
       }
     }
   }
   if(people.length)dflPlayerMetadata().then(({catalog})=>{
     const names=new Map(catalog.map(r=>[r.id%1000000,r.name]));
     for(const [p,id] of people)if(names.has(+id))p.textContent=p.textContent.replace(/선수 \d+$/,()=>names.get(+id));
   }).catch(()=>{});
 }
 async function profile(client,owner,parent){
   const panel=document.createElement('section');parent.append(panel);
   try{render(panel,await read(client),owner);}catch{panel.textContent='확정 기록 조회 실패';}
 }
 return {read,render,profile};
})();
