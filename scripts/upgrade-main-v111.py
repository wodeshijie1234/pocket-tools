from pathlib import Path
p=Path('android-ui/src/main.js');s=p.read_text();s="""import {readPreferences, savePreferences} from './preferences.js';
import {initCrop} from './crop.js';
import {readGif} from './library.js';
import './features.css';
"""+s;s=s.replace("const fpsInput = $('#fps-range');\nlet fps = Number(fpsInput.value);\nlet fitMode = 'crop';", """const fpsInput = $('#fps-range');
const preferences=readPreferences();
fpsInput.value=preferences.fps;
$('#size-select').value=preferences.size;
$('#limit-select').value=preferences.limit;
let fps = preferences.fps;
let fitMode = preferences.fit;
for(const button of document.querySelectorAll('[data-fit]')) { const selected=button.dataset.fit===fitMode;button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected)); }""");s=s.replace('let loadVersion = 0;', '''let loadVersion = 0;
const cropper=initCrop({video,onChange:invalidateResult});
function rememberSettings() {
  savePreferences({fps,size:$('#size-select').value,limit:$('#limit-select').value,fit:fitMode});
}''');s=s.replace("const active = $('#remove-dialog').open ? $('#remove-dialog') : $('#viewer').open ? $('#viewer') : $('#app');", "const active = [...document.querySelectorAll('dialog[open]')].at(-1) || $('#app');");s=s.replace('''  editVersion++;
  editingJob = null;
  $('#progress-box')''','''  editVersion++;
  editingJob = null;
  rememberSettings();
  $('#progress-box')''');s=s.replace('''  selection = files;
  editVersion++;''','''  selection = files;
  cropper.reset();
  editVersion++;''');s=s.replace('''  selection = [];
  editingJob''','''  selection = [];
  cropper.reset();
  editingJob''');s=s.replace('''    const trimMax = Math.min(mediaDuration, 20).toFixed(1);''','''    const trimMax = mediaDuration.toFixed(1);''');s=s.replace('''  const val = Math.min(mediaDuration, Math.max(0, Number(value) || 0));''','''  const val = Math.min(mediaDuration, Math.max(0, Number(value) || 0));''');s=s.replace('''    startRange.value = Math.min(val, maxStart).toFixed(1);''','''    startRange.value = Math.max(Number(endRange.value)-20,Math.min(val, maxStart)).toFixed(1);''');s=s.replace('''    endRange.value = Math.max(minEnd, val).toFixed(1);''','''    endRange.value = Math.min(Number(startRange.value)+20,Math.max(minEnd, val)).toFixed(1);''');s=s.replace('''  const jobs = selection.map(file => ({
    name:file.name, filename:makeOutputName(file), start, seconds, fps,
    side:Number($('#size-select').value) || 0, crop:fitMode==='crop',
    limit:Number($('#limit-select').value)*1048576
  }));''','''  const jobs = selection.map(file => ({...jobOptions(),name:file.name,filename:makeOutputName(file)}));''');s=s.replace("  if (fitMode !== button.dataset.fit) invalidateResult();\n  fitMode = button.dataset.fit;", "  fitMode = button.dataset.fit;\n  invalidateResult();");start=s.index('let sharing = false;');end=s.index("$('#share-button').addEventListener",start);s=s[:start]+'''function jobOptions() {
  return {start:Number(startRange.value),seconds:Number(endRange.value)-Number(startRange.value),fps,
    side:Number($('#size-select').value)||0,crop:fitMode==='crop',cropBox:cropper.get(),limit:Number($('#limit-select').value)*1048576};
}
let previewRequest=0, previewJob=null, previewUrl='';
const qualityDialog=$('#quality-dialog');
$('#quality-button').onclick=async()=>{
  if(!sourceFile || submitting || Number(endRange.value)-Number(startRange.value)<.2999) return;
  const request=++previewRequest;
  video.pause();
  $('#quality-image').hidden=true;
  $('#quality-status').textContent='正在生成试片…';
  qualityDialog.showModal();
  const options=jobOptions();
  const seconds=Math.min(1.2,options.seconds);
  try {
    const id=await tasks.preview({...options,seconds,limit:Math.max(16384,Math.floor(options.limit*seconds/options.seconds)),preview:true,name:'画质预览',filename:'preview.gif'},(job,blob)=>{
      if(request!==previewRequest || !qualityDialog.open) return;
      if(!blob) { $('#quality-status').textContent=job.label;return; }
      previewJob=null;
      previewUrl=URL.createObjectURL(blob);
      $('#quality-image').src=previewUrl;
      $('#quality-image').hidden=false;
      $('#quality-status').textContent=job.width+' × '+job.height+' · '+job.rate.toFixed(1)+' fps · '+job.seconds.toFixed(1)+' 秒';
    });
    if(request!==previewRequest) tasks.cancel(id); else previewJob=id;
  } catch(error) { if(request===previewRequest) $('#quality-status').textContent=error.message||'预览失败，请重试。'; }
};
$('#quality-close').onclick=$('#quality-back').onclick=()=>qualityDialog.close();
qualityDialog.addEventListener('close',()=>{
  ++previewRequest;
  if(previewJob) tasks.cancel(previewJob);
  previewJob=null;
  if(previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl='';$('#quality-image').removeAttribute('src');
});

let sharing = false;
let pendingShare = null;
const shareDialog = $('#share-dialog');
function openShare(items) {
  if(sharing || !items.length) return;
  pendingShare=items;
  $('#share-title').textContent=items.length>1 ? '分享 '+items.length+' 张动图' : '分享 GIF';
  const preferred=readPreferences().share;
  for(const [id,mode] of [['share-as-image','image'],['share-as-file','file']]) {
    $('#'+id).classList.toggle('preferred',mode===preferred);
    $('#'+id).setAttribute('aria-description',mode===preferred ? '上次使用的方式' : '');
  }
  if(!shareDialog.open) shareDialog.showModal();
}
function shareGif(blob, filename, id) { if(blob) openShare([{blob,filename,id}]); }
function shareMany(items) { openShare(items); }

async function sendGif(originalFile) {
  if (sharing || !pendingShare) return;
  const items=pendingShare;
  pendingShare = null;
  sharing = true;
  savePreferences({share:originalFile ? 'file' : 'image'});
  shareDialog.close();
  try {
    const uris=[];
    for(const item of items) {
      const blob=item.blob || await readGif(item.id);
      if(!blob?.size) throw new Error('无法读取动图，请重新打开历史。');
      const base64=await blobToBase64(blob);
      const {uri}=await Filesystem.writeFile({path:'framegif/'+(item.id||'unsaved')+'/'+item.filename,recursive:true,data:base64,directory:Directory.Cache});
      uris.push(uri);
    }
    if (originalFile) await GifFileShare.share(uris.length===1 ? {uri:uris[0]} : {uris});
    else await Share.share({title: '帧间 GIF', dialogTitle: '分享 GIF', files:uris});
  } catch (error) {
    if (!String(error?.message || '').toLowerCase().includes('cancel')) showToast(error.message || '无法打开系统分享面板。', true);
  } finally { sharing = false; }
}
$('#share-as-image').addEventListener('click', () => sendGif(false));
$('#share-as-file').addEventListener('click', () => sendGif(true));
$('#share-close').addEventListener('click', () => shareDialog.close());
shareDialog.addEventListener('close', () => { if (!sharing && !shareDialog.open) pendingShare = null; });

'''+s[end:];s=s.replace('''  shareGif, showToast, icons,''','''  shareGif, shareMany, showToast, icons,''');p.write_text(s)
p=Path('android-ui/src/tasks.js');s=p.read_text();s=s.replace('''  const errors = new Set();''','''  const errors = new Set();
  const previews = new Map();''');s=s.replace('''  function render(jobs) {
    const active''','''  function render(jobs) {
    jobs=jobs.filter(job=>!job.preview);
    const active''');s=s.replace("button.textContent = job.state === 'failed' ? '移除'", "button.textContent = job.state === 'failed' ? '重试'");s=s.replace("          if (job.state === 'import-error') errors.delete(id);", """          if(job.state==='failed') {
            const {jobId}=await native.retry({jobId:id});
            waiting.set(jobId,{...job,jobId,state:'queued',label:'排队中',progress:0,created:Date.now()});
          } else if (job.state === 'import-error') errors.delete(id);""");s=s.replace("        } catch { showToast('操作未完成，请重试。',true); }", "        } catch(error) { showToast(error.message||'操作未完成，请重试。',true); }");s=s.replace("      row.querySelector('.job-info span')", """      const remove=row.querySelector('.job-remove');
      remove.hidden=!['failed','import-error'].includes(job.state);
      remove.onclick=async()=>{
        remove.disabled=true;
        try { await cancel(id); } catch { showToast('移除失败，请重试。',true); }
        finally { remove.disabled=false; }
      };
      row.querySelector('.job-info span')""");s=s.replace('''    const image = new Image();''','''    if(job.preview) {
      const callback=previews.get(jobId);
      previews.delete(jobId);
      if(callback) callback(job,blob);
      await native.dismiss({jobId});
      return;
    }
    const image = new Image();''');s=s.replace('''      again = !!render(visible);''','''      render(visible);
      again=visible.some(running);
      for(const job of visible.filter(j=>j.preview && j.state==='failed')) {
        previews.get(job.jobId)?.(job,null);previews.delete(job.jobId);
        await native.dismiss({jobId:job.jobId});
      }''');s=s.replace('''  return {submit,refreshRecent};''','''  async function preview(job,callback) {
    const {keys}=await native.submit({jobs:[job]});
    previews.set(keys[0],callback);
    setTimeout(poll,15);
    return keys[0];
  }
  async function cancel(id) {
    previews.delete(id);errors.delete(id);waiting.delete(id);
    await native.dismiss({jobId:id});onStop(id);poll();
  }
  return {submit,refreshRecent,preview,cancel};''');p.write_text(s)
p=Path('android/app/src/main/java/com/framegif/studio/GifQueuePlugin.java');s=p.read_text().replace('batch.length() == 0 ||','batch.length() == 0 || selection.length < batch.length() ||').replace('i<selection.length','i<batch.length()');p.write_text(s)
