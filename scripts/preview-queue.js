// Development preview only. Jobs use a browser worker and exist for this tab's lifetime.
import { exportGif } from './test-encoder.js';

const jobs = new Map();
const sources = new Map();
let active = 0;

function pump() {
  for (const job of jobs.values()) {
    if (active >= 2) break;
    if (job.state !== 'queued') continue;
    active++;
    job.state = 'running';
    encode(job).catch(error => {
      job.state = 'failed';
      job.label = error.message;
    }).finally(() => { active--; pump(); });
  }
}

async function encode(job) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(sources.get(job.jobId));
  video.muted = true;
  try {
    await new Promise((resolve,reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('预览浏览器无法读取该视频'));
      video.src = url;
    });
    const box = job.cropBox;
    let x = video.videoWidth * box.x, y = video.videoHeight * box.y;
    let w = video.videoWidth * box.width, h = video.videoHeight * box.height;
    if (job.crop && job.side) {
      const side = Math.min(w,h);
      x += (w-side)/2; y += (h-side)/2; w = h = side;
    }
    const scale = Math.min(1, (job.side || 720) / Math.max(w,h));
    job.seconds = Math.min(job.seconds, video.duration - job.start);
    if (job.seconds < 0.29) throw new Error('视频过短，请调整片段');
    const result = await exportGif({
      ...job, video, width:job.side || Math.round(w*scale), height:job.side || Math.round(h*scale),
      seek(time) {
        if (!jobs.has(job.jobId)) throw new Error('已取消');
        if (video.currentTime === time && !video.seeking) return Promise.resolve();
        return new Promise(resolve => { video.onseeked = resolve; video.currentTime = time; });
      },
      paint(ctx,canvas,width,height) {
        const ratio = Math.min(width/w, height/h);
        ctx.fillStyle = '#000';
        ctx.fillRect(0,0,width,height);
        ctx.drawImage(video,x,y,w,h,(width-w*ratio)/2,(height-h*ratio)/2,w*ratio,h*ratio);
      },
      progress(n,label) { job.progress = n; job.label = label; }
    });
    if (jobs.has(job.jobId)) Object.assign(job, {
      state:'ready',label:'整理中',progress:100,finished:Date.now(),uri:URL.createObjectURL(result.blob),
      width:result.width,height:result.height,rate:result.rate
    });
  } finally { URL.revokeObjectURL(url); }
}

function enqueue(item,file) {
  const jobId = crypto.randomUUID();
  sources.set(jobId,file);
  jobs.set(jobId, {...item,jobId,state:'queued',progress:0,label:'等待生成'});
  return jobId;
}

export const queue = {
  async submit({jobs:batch,files}) {
    const keys = batch.map((item,i) => enqueue(item,files[i]));
    pump();
    return {keys};
  },
  async status() { return {jobs:structuredClone(Array.from(jobs.values()))}; },
  async retry({jobId}) {
    const next = enqueue(jobs.get(jobId),sources.get(jobId));
    await queue.dismiss({jobId});
    pump();
    return {jobId:next};
  },
  async dismiss({jobId}) {
    const uri = jobs.get(jobId)?.uri;
    if (uri) URL.revokeObjectURL(uri);
    jobs.delete(jobId);
    sources.delete(jobId);
  },
  async copy() { throw new Error('较小副本需在安卓端生成'); }
};
