const $=s=>document.querySelector(s), main=$('main'), modal=$('dialog')
const icons={
 home:'M3 10L12 3L21 10V21H15V14H9V21H3Z',
 user:'M16 7A4 4 0 1 1 8 7A4 4 0 1 1 16 7M4 21Q4 14 12 14T20 21Z',
 book:'M12 6Q8 2 2 5V20Q8 17 12 21Q16 17 22 20V5Q16 2 12 6V21',
 grid:'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z',
 fire:'M10 2C15 6 14 10 17 11L19 7C26 20 13 26 6 20Q0 15 7 8L8 12Q12 9 10 2Z',
 pen:'M3 21L5 15L17 3Q22 2 21 7L9 19ZM14 6L18 10M4 21H21',
 sound:'M3 9H7L12 4V20L7 15H3ZM16 8Q20 12 16 16M19 5Q25 12 19 19',
 arrow:'M9 5L16 12L9 19',lock:'M5 10H19V21H5ZM8 10V7A4 4 0 0 1 16 7V10',
 close:'M5 5L19 19M19 5L5 19',pair:'M3 5H10V16H3ZM14 8H21V19H14Z'
}
const icon=k=>`<svg class="ico" aria-hidden="true" viewBox="0 0 24 24" fill="${k==='fire'?'#ffad45':'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[k]}"/></svg>`
const btn=(label,action,cls='soft')=>`<button class="${cls}" onclick="${action}">${label}</button>`
const primary=(label,action)=>btn(label,action,'primary')
const kana='あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもや ゆ よらりるれろわ   をん'
const roma='a i u e o ka ki ku ke ko sa shi su se so ta chi tsu te to na ni nu ne no ha hi fu he ho ma mi mu me mo ya - yu - yo ra ri ru re ro wa - - - wo n'.split(' ')
const strokes=[
 ['M20 30Q42 32 70 23','M45 12Q27 58 48 81','M63 37C56 69 14 98 17 71C20 47 69 29 82 56Q94 80 61 89'],
 ['M17 22Q12 68 33 77L42 58','M62 25Q81 36 84 62'],
 ['M37 12L61 20','M21 44C91 6 80 75 39 89'],
 ['M37 12L60 19','M24 40L72 31L17 85Q49 54 55 72Q54 89 85 82'],
 ['M12 33Q34 34 54 26','M36 11L36 78Q36 91 15 72C10 60 75 35 82 62Q86 85 59 82','M67 20Q79 24 87 35'],
 ['M11 40Q49 29 54 36Q65 45 49 81Q46 87 34 77','M39 13Q31 55 12 80','M68 26Q82 37 88 54'],
 ['M19 32Q50 29 76 20','M18 51Q52 49 80 38','M38 10Q49 43 71 61L55 58','M27 63Q15 88 66 85'],
 ['M67 11Q50 32 30 46Q26 50 31 54Q55 72 68 89'],
 ['M20 17Q12 59 21 78L29 61','M37 39L87 33','M65 13Q77 75 50 88'],
 ['M23 25Q53 22 75 28','M20 60Q7 85 81 76']
]
let state={done:[],dates:[],run:null},run,alt=false,pen=false
try{state=JSON.parse(localStorage.getItem('hiyori.preview'))||state}catch{}
function save(){try{localStorage.setItem('hiyori.preview',JSON.stringify(state))}catch{}}
const date=n=>{let d=new Date();d.setDate(d.getDate()+n);return d}
const studied=n=>state.dates.includes(date(n).toDateString())
const narrow=matchMedia('(max-width:880px)')
let currentTab=0
function updateTabs(){
 const tabs=narrow.matches
  ? [['home','首页','home()'],['grid','50音','chart()'],['pen','练习','practice()'],['user','我的','profile()']]
  : [['book','学习','home()'],['grid','五十音图','chart()']]
 $('nav').innerHTML=tabs.map(([key,label,action],i)=>btn(icon(key)+label,action,i===currentTab?'active':'')).join('')
 $('nav .active')?.setAttribute('aria-current','page')
}
narrow.addEventListener('change',()=>{
 if(!narrow.matches&&currentTab>1&&!$('.lesson'))home()
 else updateTabs()
})
function nav(page){
 window.speechSynthesis?.cancel()
 if(modal.open)modal.close()
 window.scrollTo(0,0)
 let n=studied(0)?0:1
 while(studied(-n))n++
 $('#days').innerHTML=icon('fire')+(n-(studied(0)?0:1))+' 天'
 currentTab=page
 updateTabs()
}
function home(){
 nav(0)
 const next=state.done.includes(0)?1:0
 main.innerHTML=`<div class="home"><div><div class="hero"><svg viewBox="0 0 420 200"><use href="#land"/></svg>
 <section><span class="pill">一年级　·　第一阶段</span><h1>平假名入门</h1>听一听，描一描，读出第一个词。</section></div>
 <div class="path"><svg class="road" viewBox="0 0 500 496" preserveAspectRatio="none"><path d="M112 62 C112 124 207 124 207 186 S112 248 112 310 S207 372 207 434" fill="none" stroke="#d4e4dc" stroke-dasharray="6 14" stroke-linecap="round" stroke-width="8"/></svg>
 ${['读出第一个词','找到车站的标记','さ行 · 认识食物','た行 · 继续拼读'].map((t,i)=>{
 const done=state.done.includes(i),locked=i>next
 return `<div class="stop"><button class="node ${done?'done':locked?'':'current'}" aria-label="第${i+1}关" ${locked?'disabled':'onclick="start('+i+')"'}>${done?'✓':kana[i*5]}</button>
 <div><small>第 ${i+1} 关　${kana.slice(i*5,i*5+5)}</small><h3>${t}</h3>
 ${locked?'<small>'+icon('lock')+(i===1?' 完成上一关解锁':' 后续课程')+'</small>':primary((state.run?.level===i?'继续学习':done?'再练一次':'开始学习')+icon('arrow'),'start('+i+')')}</div></div>`}).join('')}</div></div>
 <aside>${weeklyCard()}${practiceCard()}
 <small>体验版 · 开放あ行与か行<br>进度仅保存在当前浏览器中</small></aside></div>`
}
function weeklyCard(){
 const mon=(date(0).getDay()+6)%7
 return `<div class="card"><div class="line between"><h3>本周打卡</h3><small>${date(0).getMonth()+1} 月</small></div>
 <div class="week">${[...'一二三四五六日'].map((v,i)=>`<div>${v}<b class="${i===mon?'today':''} ${studied(i-mon)?'yes':''}">${studied(i-mon)?'✓':date(i-mon).getDate()}</b></div>`).join('')}</div>
 <div class="muted">${studied(0)?'今天已打卡，明天见！':'完成一关，点亮今天的日历。'}</div></div>`
}
function practiceCard(){
 const tool=(i,t,d,a)=>btn(`<span>${icon(i)}</span><div>${t}<small>${d}</small></div>${icon('arrow')}`,a,'tool')
 return `<div class="card"><h3>专项练习</h3>${tool('pen','手写描摹','跟着笔顺慢慢写','drill(0)')}${tool('sound','听音选字','听一听，选出对应假名','drill(1)')}${tool('pair','假名配对','把假名和读音连起来','drill(2)')}</div>`
}
function practice(){
 nav(2)
 main.innerHTML=`<section class="mobilePage"><h1>练习</h1><p class="muted">平假名 · ${state.done.includes(0)?'か行':'あ行'}</p>
 ${practiceCard()}</section>`
}
function profile(){
 nav(3)
 main.innerHTML=`<section class="mobilePage">
 <div class="card account"><div class="line">
 <svg width="72" height="72" aria-hidden="true"><use href="#dog"/></svg>
 <div><h2>小林 <span class="pill">示例账号</span></h2><small>账号　@kobayashi</small></div></div>
 <div class="line between"><b>一年级 · 平假名入门</b><small>已通关 ${state.done.length} 关</small></div></div>
 ${weeklyCard()}<small>体验版 · 学习记录仅保存在当前浏览器中</small></section>`
}
const voice=()=>window.speechSynthesis?.getVoices().find(v=>v.lang.toLowerCase().startsWith('ja'))
function say(text){
 const v=voice()
 if(!v){if($('#audioNote'))$('#audioNote').textContent='未检测到日语语音，请参考读音提示。';return}
 speechSynthesis.cancel()
 const sound=new SpeechSynthesisUtterance(text)
 sound.lang='ja-JP';sound.voice=v;sound.rate=.82
 sound.onerror=e=>{if(!['canceled','interrupted'].includes(e.error)&&$('#audioNote'))$('#audioNote').textContent='播放失败，请使用提示。'}
 speechSynthesis.speak(sound)
}
function chart(k=false){
 nav(1);alt=k
 main.innerHTML=`<div class="lesson"><div class="line between"><h2>五十音图</h2><div>${btn('平假名','chart(false)',k?'soft':'primary')} ${btn('片假名','chart(true)',k?'primary':'soft')}</div></div>
 <p class="muted">点字听读音 · あ行与か行可练习描写</p><div class="grid">${[...kana].map((c,i)=>c===' '?'<span></span>':btn((k?String.fromCharCode(c.charCodeAt(0)+96):c)+'<small>'+roma[i]+'</small>','lookup('+i+')','option')).join('')}</div></div>`
}
function lookup(i){
 const c=alt?String.fromCharCode(kana.charCodeAt(i)+96):kana[i]
 modal.innerHTML=`<div class="big">${c}</div><h2>${roma[i]}</h2><p id="audioNote"></p><div class="action">${btn('关闭','modal.close()')}${btn(icon('sound')+' 重听',"say('"+c+"')")}${!alt&&i<10?primary('描写','drill(0,'+i+')'):''}</div>`
 modal.showModal();say(c)
}
const idx=x=>roma.indexOf(x)
const question=([kind,key,...choices])=>({kind,i:idx(key),choices:choices.map(idx)})
function start(level){
 if(state.run?.level!==level){
 if(state.run&&!confirm('切换关卡会结束暂存的练习，继续吗？'))return
 const steps=[]
 for(const a of pilot.lessons[level].activities){
 if(a.items)for(const x of a.items)steps.push({kind:'trace',i:idx(x)})
 if(a.questions){
 const questions=a.questions.map(question)
 if(a.type==='review'&&state.review?.length){
 questions.forEach((q,i)=>{
   const target=state.review[i]
   if(target===undefined)return
   const other=q.choices.find(c=>c!==target)
   q.i=target
   q.choices=i?[other,target]:[target,other]
 })
 }
 steps.push(...questions)
 }
 if(a.optionalInput)steps.push({kind:'pair'},{kind:'word',word:a.optionalInput})
 if(a.type==='word')steps.push(question(['beat',a.answer,...a.choices]))
 }
 state.run={level,steps,pos:0,help:[],correct:0,written:[]};save()
 }
 run=state.run;render()
}
function drill(type,i){
 const level=i!==undefined?Math.floor(i/5):state.done.includes(0)?1:0
 const steps=i!==undefined?[{kind:'trace',i}]:type===0?[0,1,2,3,4].map(n=>({kind:'trace',i:n+level*5})):type===1?pilot.lessons[level].activities.find(a=>a.type==='challenge').questions.slice(0,5).map(question):[{kind:'pair'}]
 run={level,steps,pos:0,help:[],correct:0,written:[],practice:true,chart:i!==undefined};render()
}
function leave(){run.chart?chart():run.practice&&narrow.matches?practice():home()}
function advance(){
 run.pos++
 if(!run.practice)save()
 render()
}
function render(){
 nav(run.chart?1:run.practice&&narrow.matches?2:0)
 const s=run.steps[run.pos]
 if(!s)return result()
 main.innerHTML=`<div class="lesson"><div class="line">${btn(icon('close')+' 退出','leave()','')}<progress max="${run.steps.length}" value="${run.pos}"></progress><small>${run.pos+1} / ${run.steps.length}</small></div><section class="card" id="task"></section><p id="audioNote" class="muted"></p></div>`
 $('.lesson button').style.whiteSpace='nowrap'
 if(s.kind==='trace')trace(s.i)
 else if(s.kind==='pair')pair()
 else if(s.kind==='word')word(s.word)
 else quiz(s)
}
function trace(i){
 $('#task').innerHTML=`<h1>跟着描一描</h1><p class="muted">第 ${i%5+1} 个假名 · ${strokes[i].length} 画　${btn(icon('sound')+' '+kana[i]+' · '+roma[i],"say('"+kana[i]+"')",'')}</p>
 <div class="board"><svg viewBox="0 0 100 100" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="6">${strokes[i].map(d=>'<path stroke="#c7dbd7" d="'+d+'"/>').join('')}<g id="demo"></g></svg><canvas width="800" height="800" aria-label="描写区"></canvas></div>
 <div class="center">${btn('演示笔顺','animateStrokes()')}${btn('重写','resetPen()')}</div><div class="action"><small>可以一直看着范字</small>${primary('下一步','advance()')}</div>`
 say(kana[i]);pen=false
 const canvas=$('canvas'),ctx=canvas.getContext('2d')
 ctx.lineWidth=38;ctx.lineCap='round';ctx.strokeStyle='#087f70'
 function point(e){const r=canvas.getBoundingClientRect();return [(e.clientX-r.x)*800/r.width,(e.clientY-r.y)*800/r.height]}
 canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);pen=e.pointerId;ctx.beginPath();ctx.moveTo(...point(e));$('#demo').replaceChildren()}
 canvas.onpointermove=e=>{if(pen!==e.pointerId)return;ctx.lineTo(...point(e));ctx.stroke();if(!run.written.includes(i))run.written.push(i)}
 canvas.onlostpointercapture=()=>pen=false
}
function resetPen(){const c=$('canvas');c.getContext('2d').clearRect(0,0,800,800);$('#demo').replaceChildren()}
function animateStrokes(){
 const g=$('#demo');g.replaceChildren()
 document.querySelectorAll('.board svg>path').forEach((p,i)=>{
 const q=p.cloneNode();g.append(q);const n=q.getTotalLength()
 q.style.stroke='#ef9351';q.style.strokeDasharray=n
 q.animate([{strokeDashoffset:n},{strokeDashoffset:0}],{duration:850,delay:i*1000,fill:'both'})
 })
}
function quiz(s){
 const listen=s.kind==='listen',beat=s.kind==='beat',w=run.level?'えき':'いえ'
 const target=beat?w:kana[s.i]
 $('#task').innerHTML=`<h1>${listen?'听到的是哪个假名？':beat?'第二拍是哪一个？':'这个假名怎么读？'}</h1>
 <div class="big">${listen?(voice()?'':roma[s.i]):target}</div>
 ${btn(icon('sound')+' '+(listen?'重听':'听读音'),"say('"+target+"')")}
 <div class="center" style="margin:28px 0">${s.choices.map(x=>btn(listen||beat?kana[x]:roma[x],'answer('+x+',this)','option')).join('')}</div>
 <div id="feedback">${btn('看提示','answer(-1)','')}</div>`
 if(listen)say(target)
}
function answer(x,el){
 const s=run.steps[run.pos],ok=x===s.i
 const opts=document.querySelectorAll('.option')
 opts.forEach((b,j)=>{b.disabled=true;if(s.choices[j]===s.i)b.classList.add('right')})
 if(el&&!ok)el.classList.add('wrong')
 const c=kana[s.i];say(c)
 $('#feedback').innerHTML=`<div class="notice">${ok?'答对了！':s.retry?'跟着读一遍就可以继续。':'一起读一遍，稍后再试。'}　${c} · ${roma[s.i]}</div><div class="action">${primary('继续','finishQuestion('+ok+')')}</div>`
}
function finishQuestion(ok){
 const s=run.steps[run.pos]
 if(!ok){
 if(!run.help.includes(s.i))run.help.push(s.i)
 if(!s.retry)run.steps.push({...s,retry:true,choices:[...s.choices.slice(1),s.choices[0]]})
 }else if(!s.retry)run.correct++
 advance()
}
function pair(){
 const items=[0,1,2,3,4].map(x=>x+run.level*5)
 $('#task').innerHTML=`<h1>把假名和读音配成对</h1><p class="muted">先选假名，再点对应的读音。</p><div class="center">${items.map(x=>btn(kana[x],'','option')).join('')}</div>
 <div class="center">${[2,4,1,0,3].map(x=>btn(roma[items[x]],'','option')).join('')}</div><div class="notice" id="feedback">还剩 5 对</div><div class="action">${btn('稍后再练','advance()','')}</div>`
 const all=[...document.querySelectorAll('.option')]
 let selected,left=5
 all.forEach((b,j)=>b.onclick=()=>{
 if(j<5){selected=j;all.slice(0,5).forEach(t=>t.classList.toggle('right',t===b));say(kana[items[j]]);return}
 if(selected===undefined)return
 if(b.textContent!==roma[items[selected]]){$('#feedback').textContent='提示　'+kana[items[selected]]+' 读 '+roma[items[selected]];return}
 b.disabled=all[selected].disabled=true;b.classList.add('right');selected=undefined
 $('#feedback').textContent=--left?'还剩 '+left+' 对':'全部配对成功'
 if(!left)$('.action').innerHTML=primary('继续','advance()')
 })
}
function word(key){
 const w=pilot.words[key],letters=[...w.input].map(c=>roma[kana.indexOf(c)]).join('')
 $('#task').innerHTML=`<h1>读一读，再试着拼出来</h1><div class="big">${btn(w.display,"say('"+w.display+"')",'')}</div><h2>${w.zh}　${icon('sound')}</h2><p class="muted">依次输入 ${letters.toUpperCase().split('').join(' · ')}，可使用物理键盘。</p>
 <div id="typed" class="notice">＿ ＿</div><div class="center" style="margin-top:18px">${[...new Set('aiueo'+letters)].map(c=>btn(c,'','option')).join('')}</div><div class="action">${btn('跳过','advance()','')}${btn('重写',"word('"+key+"')")}</div>`
 let typed=''
 document.querySelectorAll('.option').forEach(b=>b.onclick=()=>{
 if(typed===letters)return
 if(!letters.startsWith(typed+b.textContent)){$('#typed').textContent='下一个按键是 '+letters[typed.length];return}
 typed+=b.textContent
 $('#typed').textContent=typed.replace('ki','き').replace('e','え').replace('i','い')
 if(typed===letters){say(w.display);$('.action').innerHTML=primary('继续','advance()')}
 })
 say(w.display)
}
document.onkeydown=e=>{if($('#typed')&&!e.ctrlKey&&!e.metaKey&&!e.altKey)[...document.querySelectorAll('.option')].find(b=>b.textContent===e.key.toLowerCase())?.click()}
function result(){
 if(!run.practice){
 if(run.level===0)state.review=run.help.slice()
 if(!state.done.includes(run.level))state.done.push(run.level)
 if(!studied(0))state.dates.push(date(0).toDateString())
 state.run=null;save();nav(0)
 }
 main.innerHTML=`<div class="lesson"><div class="card"><svg width="148" height="148"><use href="#dog"/></svg><h1>${run.practice?'专项练习完成':kana[run.level*5]+'行通关，今天已打卡！'}</h1>
 <p class="muted">本次描写 ${run.written.length} 个字 · 首次独立答对 ${run.correct} 题</p>
 ${run.help.length?'<div class="notice">下次再看看　'+run.help.map(i=>kana[i]).join('　')+'</div>':''}
 <div class="action">${btn(run.chart?'返回五十音图':run.practice&&narrow.matches?'返回练习':'返回地图','leave()')}${!run.practice&&!run.level?primary('进入か行','start(1)'):primary('查看五十音图','chart()')}</div></div></div>`
}
home()
