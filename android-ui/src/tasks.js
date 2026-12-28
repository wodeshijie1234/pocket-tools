import {registerPlugin, Capacitor} from '@capacitor/core';
import {archive, listGifs} from './library.js';
import './tasks.css';

const native = registerPlugin('GifQueue', import.meta.env.DEV ? {
  web: () => import('../../scripts/preview-queue.js').then(m => m.queue)
} : {});
const $ = s => document.querySelector(s);
const running = j => ['running','queued','ready'].includes(j.state);

export function initTasks({historyUI, showToast, onProgress, onResult, onStop, getFiles}) {
  let timer, busy = false, pending = false, resume = true, recentVersion = 0;
  const rows = new Map();
  const waiting = new Map();
  const errors = new Set();
  const previews = new Map();

  async function refreshRecent() {
    const token = ++recentVersion;
    try {
      const {rows: items} = await listGifs(null, 6);
      if (token !== recentVersion) return;
      const list = $('#finished-list');
      list.replaceChildren();
      for (const item of items) {
        const button = document.createElement('button');
        button.type = 'button';
        button.innerHTML = '<img alt=""><span><span class="done-name"></span><small></small></span><span>查看</span>';
        button.querySelector('img').src = item.thumb;
        button.querySelector('.done-name').textContent = item.filename;
        button.querySelector('small').textContent = item.seconds.toFixed(1) + ' 秒 · ' + item.width + ' × ' + item.height + ' · ' + Math.ceil(item.size/1024) + ' KB';
        button.onclick = () => historyUI.view(item);
        list.append(button);
      }
      $('#recent').hidden = !items.length;
    } catch { $('#recent').hidden = true; }
    $('#task-empty').hidden = rows.size > 0 || !$('#recent').hidden;
  }

  function render(jobs) {
    jobs=jobs.filter(job=>!job.preview);
    const active = jobs.filter(running);
    const count = active.length;
    const queued = active.filter(j => j.state === 'queued').length;
    $('#queue-summary').textContent = count ? (count-queued) + ' 项处理中' + (queued ? ' · ' + queued + ' 项排队' : '') : '';
    $('#job-badge').hidden = !count;
    $('#job-badge').textContent = count || '';
    const keys = new Set(jobs.map(j => j.jobId));
    for (const [id,node] of rows) {
      if (keys.has(id)) continue;
      node.remove();
      rows.delete(id);
    }
    for (const job of jobs) {
      const id = job.jobId;
      let row = rows.get(id);
      if (!row) {
        row = $('#job-template').content.firstElementChild.cloneNode(true);
        rows.set(id,row);
        $('#job-list').append(row);
      }
      row.dataset.state = job.state;
      row.querySelector('strong').textContent = job.name;
      const button = row.querySelector('button');
      button.hidden = job.state === 'ready';
      button.textContent = job.state === 'failed' ? '重试' : job.state === 'import-error' ? '重试' : '取消';
      button.onclick = async () => {
        button.disabled = true;
        try {
          if(job.state==='failed') {
            const {jobId}=await native.retry({jobId:id});
            waiting.set(jobId,{...job,jobId,state:'queued',label:'排队中',progress:0,created:Date.now()});
          } else if (job.state === 'import-error') errors.delete(id);
          else { await native.dismiss({jobId:id}); waiting.delete(id); onStop(id); }
          poll();
        } catch(error) { showToast(error.message||'操作未完成，请重试。',true); }
        finally { button.disabled = false; }
      };
      const remove=row.querySelector('.job-remove');
      remove.hidden=!['failed','import-error'].includes(job.state);
      remove.onclick=async()=>{
        remove.disabled=true;
        try { await cancel(id); } catch { showToast('移除失败，请重试。',true); }
        finally { remove.disabled=false; }
      };
      row.querySelector('.job-info span').textContent = job.label;
      row.querySelector('b').textContent = running(job) ? job.progress + '%' : '';
      const track = row.querySelector('.job-track');
      track.hidden = !running(job);
      track.setAttribute('aria-valuenow',job.progress);
      track.querySelector('i').style.width = job.progress + '%';
      if (running(job)) onProgress(job);
      else onStop(id);
    }
    $('#task-empty').hidden = rows.size>0 || !$('#recent').hidden;
    if (resume && count && !document.body.classList.contains('in-tool')) historyUI.setTab('tasks');
    resume = false;
    return count;
  }

  async function collect(job) {
    const {jobId, filename, width, height, rate, seconds, finished} = job;
    const response = await fetch(Capacitor.convertFileSrc(job.uri));
    if (!response.ok) throw new Error('Missing GIF');
    const data = await response.blob();
    const blob = data.slice(0,data.size,'image/gif');
    if(job.unchanged) {
      showToast('当前动图已经足够小，已保留原文件');
      await native.dismiss({jobId});return;
    }
    if(job.preview) {
      const callback=previews.get(jobId);
      previews.delete(jobId);
      if(callback) callback(job,blob);
      await native.dismiss({jobId});
      return;
    }
    const image = new Image();
    const url = image.src = URL.createObjectURL(blob);
    try {
      await image.decode();
      const record = await archive(blob,image,{jobId, filename, width, height, rate, seconds, created:finished,variant:job.variant,parentRecord:job.parentRecord,largeFile:job.largeFile});
      onResult(job,record,blob);
      await native.dismiss({jobId});
      historyUI.refresh();
      await refreshRecent();
    } finally { URL.revokeObjectURL(url); }
  }

  async function poll() {
    clearTimeout(timer);
    if (busy) { pending = true; return; }
    busy = true;
    let again = false;
    try {
      const {jobs} = await native.status();
      for (const job of jobs) waiting.delete(job.jobId);
      for (const [id,j] of waiting) {
        if (Date.now() - j.created < 8000) jobs.push(j);
        else { waiting.delete(id); onStop(id); showToast('任务未启动，请再试一次。',true); }
      }
      const visible = jobs.map(j => errors.has(j.jobId) ? {...j,state:'import-error',label:'写入历史失败，请检查剩余空间'} : j);
      render(visible);
      again=visible.some(running);
      for(const job of visible.filter(j=>j.preview && ['running','queued'].includes(j.state))) previews.get(job.jobId)?.(job,undefined,true);
      for(const job of visible.filter(j=>j.preview && j.state==='failed')) {
        previews.get(job.jobId)?.(job,null);previews.delete(job.jobId);
        await native.dismiss({jobId:job.jobId});
      }
      for (const job of visible.filter(j=>j.state==='ready').sort((a,b)=>a.finished-b.finished)) {
        try { await collect(job); }
        catch {
          if(job.preview) {
            previews.get(job.jobId)?.({...job,label:'预览未完成，请重试。'},null);
            previews.delete(job.jobId);
            await native.dismiss({jobId:job.jobId});
          } else errors.add(job.jobId);
        }
        pending = true;
      }
    } catch {
      $('#queue-summary').textContent = '正在重新连接任务…';
      again = true;
    } finally {
      busy = false;
      if (pending || again) timer = setTimeout(poll,pending ? 25 : 420);
      pending = false;
    }
  }

  const submitBatch = jobs => native.submit(import.meta.env.DEV ? {jobs,files:getFiles()} : {jobs});
  async function submit(jobs) {
    const {keys} = await submitBatch(jobs);
    keys.forEach((key,i) => waiting.set(key,{...jobs[i],jobId:key,created:Date.now(),state:'queued',label:'排队中',progress:0}));
    if (keys.length>1) historyUI.setTab('tasks');
    setTimeout(poll,15);
    return keys[0];
  }

  function resumeTasks() {
    resume = true;
    poll();
    refreshRecent();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) resumeTasks(); });
  window.addEventListener('pageshow', e => { if (e.persisted) resumeTasks(); });
  window.addEventListener('frame-resume',resumeTasks);
  $('#tab-tasks').addEventListener('click',() => { poll(); refreshRecent(); });
  resumeTasks();
  async function preview(job,callback) {
    const {keys}=await submitBatch([job]);
    previews.set(keys[0],callback);
    setTimeout(poll,15);
    return keys[0];
  }
  async function cancel(id) {
    previews.delete(id);errors.delete(id);waiting.delete(id);
    await native.dismiss({jobId:id});onStop(id);poll();
  }
  async function copy(options) {
    const {jobId}=await native.copy(options);
    waiting.set(jobId,{jobId,name:options.filename,filename:options.filename,state:'queued',label:'排队中',progress:0,created:Date.now()});
    setTimeout(poll,15);return jobId;
  }
  return {submit,refreshRecent,preview,cancel,copy};
}
