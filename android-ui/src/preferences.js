const key = 'framegif.preferences.v1';
export function readPreferences() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key)) || {}; } catch {}
  return {
    fps: Number.isInteger(saved.fps) && saved.fps >= 10 && saved.fps <= 30 ? saved.fps : 20,
    fpsMode: saved.fpsModeVersion === 1 && saved.fpsMode === 'manual' ? 'manual' : 'auto',
    fpsModeVersion: 1,
    size: ['original','240','320','480'].includes(saved.size) ? saved.size : 'original',
    limit: saved.limitVersion === 2 && ['auto','1','2','5','10','20','50'].includes(saved.limit) ? saved.limit : 'auto',
    limitVersion: 2,
    fit: saved.fit === 'contain' ? 'contain' : 'crop',
    share: saved.share === 'file' ? 'file' : 'image'
  };
}
export function savePreferences(change) {
  try { localStorage.setItem(key, JSON.stringify({...readPreferences(), ...change})); } catch {}
}
