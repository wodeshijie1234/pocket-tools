import workerUrl from 'gif.js/dist/gif.worker.js?url';

// gif.js workers return pages for a single frame. Stream them in order so a
// long clip never retains hundreds of full-resolution RGBA arrays.
function writeFrame(worker, task) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('编码超时，请尝试较小的尺寸。')), 45000);
    worker.onerror = worker.onmessageerror = () => {
      clearTimeout(timeout);
      reject(new Error('GIF 编码失败，请重试。'));
    };
    worker.onmessage = ({data: frame}) => {
      clearTimeout(timeout);
      const pages = frame.data;
      pages[pages.length - 1] = pages[pages.length - 1].subarray(0, frame.cursor);
      resolve(new Blob(pages));
    };
    worker.postMessage({...task, repeat: 0, dither: false, transparent: null, canTransfer: true}, [task.data.buffer]);
  });
}

// Choose one crisp sample per display interval when input sampling is faster
// than GIF playback. Rank tiny previews using horizontal and vertical edges.
function detail(context, source) {
  context.drawImage(source, 0, 0, 64, 48);
  const rgba = context.getImageData(0, 0, 64, 48).data;
  let score = 0;
  for (let i = 257; i < rgba.length; i += 4) {
    if (i % 256 === 1) continue;
    score += Math.abs(rgba[i] - rgba[i-4]) + Math.abs(rgba[i] - rgba[i-256]);
  }
  return score;
}

export async function exportGif({video, start, seconds, fps, width, height, limit, seek, paint, progress}) {
  // GIF stores delays in centiseconds. Keep each delay >= 2 ticks to avoid
  // players stretching 10 ms frames to 100 ms. Round boundaries, not delays.
  const ticks = Math.round(seconds * 100);
  const samples = Math.round(seconds * fps);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  const probe = document.createElement('canvas');
  probe.width = 64;
  probe.height = 48;
  const scout = probe.getContext('2d', {willReadFrequently: true});
  const scores = new Map();
  const worker = new Worker(workerUrl);
  const scales = [1];
  try {
    for (const [attempt, scale] of scales.entries()) {
      const w = canvas.width = Math.max(1, Math.round(width * scale));
      const h = canvas.height = Math.max(1, Math.round(height * scale));
      const rate = Math.min(50, fps) * Math.pow(.79, Math.max(0, attempt - 1));
      const count = Math.max(2, Math.min(Math.floor(ticks / 2), Math.round(rate * seconds)));
      const parts = [];
      let bytes = 0;
      for (let i = 0; i < count; i++) {
        const lo = Math.floor(i * samples / count);
        const hi = Math.floor((i + 1) * samples / count);
        let best = lo, bestScore = -1;
        // Cache just the scores on retries. Only seek the winning timestamp
        // again when it isn't the current frame.
        for (let j = lo; j < hi && hi > lo + 1; j++) {
          if (!scores.has(j)) {
            await seek(start + seconds * j / samples);
            scores.set(j, detail(scout, video));
          }
          if (scores.get(j) > bestScore) {
            best = j;
            bestScore = scores.get(j);
          }
        }
        await seek(start + seconds * best / samples);
        paint(ctx, canvas, w, h);
        const delay = (Math.round((i+1) * ticks / count) - Math.round(i * ticks / count)) * 10;
        const part = await writeFrame(worker, {
          index: i, last: i === count - 1, delay, width: w, height: h, quality: 10 + attempt * 3,
          data: ctx.getImageData(0, 0, w, h).data
        });
        parts.push(part);
        bytes += part.size;
        progress(Math.round(99 * (i + 1) / count), attempt ? '正在压缩 · 第 ' + attempt + ' 次' : '正在生成动图');
        if (bytes > limit) throw new Error('所选上限不足以保留清晰度');
      }
      if (bytes <= limit || attempt === scales.length - 1) {
        return {blob: new Blob(parts, {type: 'image/gif'}), width: w, height: h, rate: count / seconds};
      }
    }
  } finally {
    worker.terminate();
    canvas.width = canvas.height = 1;
  }
}
