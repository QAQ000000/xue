function mountStrokes(char, onInk=()=>{}){
 const svg=document.querySelector('.board svg')
 const $=s=>document.querySelector(s)
 const lines=strokeData.paths[char]
 let pen=null
 function updated(){
  const hasInk=$('#ink').childElementCount>0
  $('#undo').disabled=!hasInk
  onInk(hasInk)
 }
 function reset(){
  pen=null
  $('#ink').replaceChildren()
  $('#show').replaceChildren()
  updated()
 }
 reset()
 svg.setAttribute('stroke-width',lines.length>8?3.2:lines.length>5?4:5.5)
 $('#guide').innerHTML=lines.map(d=>'<path d="'+d+'"/>').join('')
$('#clear').onclick=reset
$('#undo').onclick=()=>{ $('#ink').lastElementChild?.remove(); updated() }
$('#play').onclick=()=>{
 const g=$('#show')
 g.replaceChildren()
 let delay=0
 for(const path of $('#guide').children){
 const p=path.cloneNode()
 g.append(p)
 const len=p.getTotalLength(),duration=Math.max(300,len*8)
 p.style.strokeDasharray=len
 p.animate([{strokeDashoffset:len},{strokeDashoffset:0}],{duration,delay,fill:'both'})
 delay+=duration+170
 }
}
function point(e){
 const {x,y}=new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse())
 return x.toFixed(2)+' '+y.toFixed(2)
}
svg.onpointerdown=e=>{
 if(!e.isPrimary||e.button!==0)return
 $('#show').replaceChildren()
 svg.setPointerCapture(e.pointerId)
 pen=document.createElementNS(svg.namespaceURI,'path')
 pen.setAttribute('d','M'+point(e)+'l.01 0')
 $('#ink').append(pen)
 updated()
}
svg.onpointermove=e=>{
 if(pen&&svg.hasPointerCapture(e.pointerId))pen.setAttribute('d',pen.getAttribute('d')+'L'+point(e))
}
svg.onlostpointercapture=()=>pen=null
}
