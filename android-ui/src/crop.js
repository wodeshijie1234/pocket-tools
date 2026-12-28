const $ = s => document.querySelector(s);
export function initCrop({video, onChange}) {
  const dialog = $('#crop-dialog'), canvas = $('#crop-source'), box = $('#crop-box');
  let current = {x:0,y:0,width:1,height:1}, draft = {...current}, gesture;
  const clamp = (v,lo,hi) => Math.min(hi,Math.max(lo,v));
  function setCropLabel(active) {
    const label = $('#crop-button span') || $('#crop-button');
    label.textContent = active ? '调整裁剪' : '自由裁剪';
    $('#crop-button').classList.toggle('is-active', active);
  }
  function render() {
    Object.assign(box.style,{left:draft.x*100+'%',top:draft.y*100+'%',width:draft.width*100+'%',height:draft.height*100+'%'});
    const zoom = Math.min(4,1/Math.max(draft.width,draft.height));
    $('#crop-zoom').value = zoom;
    $('#crop-zoom').style.setProperty('--fill', ((zoom - 1) / 3) * 100 + '%');
    $('#crop-dimensions').textContent = Math.round(video.videoWidth*draft.width)+' × '+Math.round(video.videoHeight*draft.height);
  }
  function fit() {
    if (!video.videoWidth) return;
    const scale = Math.min((dialog.clientWidth-36)/video.videoWidth,innerHeight*.49/video.videoHeight);
    $('#crop-surface').style.width = video.videoWidth*scale+'px';
    $('#crop-surface').style.height = video.videoHeight*scale+'px';
  }
  $('#crop-button').onclick = () => {
    if (!video.videoWidth) return;
    video.pause();
    draft = {...current};
    canvas.width = Math.min(video.videoWidth,1080);
    canvas.height = Math.round(canvas.width*video.videoHeight/video.videoWidth);
    canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
    dialog.showModal(); fit(); render();
  };
  box.onpointerdown = e => {
    if (gesture) return;
    const bounds = $('#crop-surface').getBoundingClientRect();
    gesture = {id:e.pointerId,x:e.clientX,y:e.clientY,bounds,start:{...draft},corner:e.target.dataset.corner};
    box.setPointerCapture(e.pointerId); e.preventDefault();
  };
  box.onpointermove = e => {
    if (!gesture || gesture.id!==e.pointerId) return;
    const g=gesture, dx=(e.clientX-g.x)/g.bounds.width, dy=(e.clientY-g.y)/g.bounds.height;
    const s=g.start;
    if (!g.corner) draft={...s,x:clamp(s.x+dx,0,1-s.width),y:clamp(s.y+dy,0,1-s.height)};
    else {
      let l=s.x,t=s.y,r=s.x+s.width,b=s.y+s.height;
      if(g.corner.includes('w')) l=clamp(l+dx,0,r-.05); else r=clamp(r+dx,l+.05,1);
      if(g.corner.includes('n')) t=clamp(t+dy,0,b-.05); else b=clamp(b+dy,t+.05,1);
      draft={x:l,y:t,width:r-l,height:b-t};
    }
    render();
  };
  box.onpointerup = box.onpointercancel = box.onlostpointercapture = () => { gesture=null; };
  $('#crop-zoom').oninput = e => {
    const scale=1/Number(e.target.value), ratio=draft.width/draft.height;
    const width=ratio>=1 ? scale : scale*ratio, height=ratio>=1 ? scale/ratio : scale;
    draft={x:clamp(draft.x+(draft.width-width)/2,0,1-width),y:clamp(draft.y+(draft.height-height)/2,0,1-height),width,height};
    render();
  };
  $('#crop-reset').onclick = () => { draft={x:0,y:0,width:1,height:1}; render(); };
  $('#crop-cancel').onclick = () => dialog.close();
  $('#crop-apply').onclick = () => {
    current={...draft}; dialog.close(); onChange();
    setCropLabel(!isFull());
  };
  window.addEventListener('resize',()=>{if(dialog.open) fit();});
  function isFull() { return current.width>.9999 && current.height>.9999; }
  return {get:()=>({...current}),reset:()=>{ current={x:0,y:0,width:1,height:1}; setCropLabel(false); }};
}
