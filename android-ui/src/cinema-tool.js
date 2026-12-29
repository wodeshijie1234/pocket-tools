import { registerPlugin } from '@capacitor/core';
import {
  CINEMA_AREAS,
  CINEMA_CATEGORIES,
  CINEMA_ORDERS,
  CINEMA_TAGS,
  CINEMA_YEARS,
  DEFAULT_CINEMA_BASE,
  askAiCinemaConcierge,
  clearAllWatchHistory,
  clearCinemaCache,
  clearSearchHistory,
  fetchCategoryList,
  fetchCinemaHome,
  fetchEpisodeBarrage,
  fetchRankingGroups,
  fetchRankingList,
  fetchRelatedVods,
  fetchVodDetail,
  getCinemaBaseUrl,
  getCinemaPrefs,
  getWatchProgress,
  isFavoriteVod,
  readCinemaStore,
  recordSearchKeyword,
  removeWatchHistory,
  resolvePlayableEpisode,
  saveWatchProgress,
  searchCinema,
  setCinemaBaseUrl,
  toggleFavoriteVod,
  updateCinemaPrefs
} from './cinema-api.js';
import './cinema.css';

const CinemaPlayer = registerPlugin('CinemaPlayer');

function hasNativeCinemaPlayer() {
  const headers = window.Capacitor?.PluginHeaders;
  return Array.isArray(headers) && headers.some(p => p.name === 'CinemaPlayer');
}

// Crisp vector icons — zero raw OS emojis in Cinema UI!
const SVG = {
  back: '<svg class="cin-ico" viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg>',
  search: '<svg class="cin-ico sm" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  x: '<svg class="cin-ico sm" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  sliders: '<svg class="cin-ico" viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="11" cy="18" r="2"/></svg>',
  play: '<svg class="cin-ico fill" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
  pause: '<svg class="cin-ico fill" viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
  next: '<svg class="cin-ico fill" viewBox="0 0 24 24"><polygon points="5 4 15 12 5 20 5 4"/><rect x="17" y="4" width="2.5" height="16" rx="1"/></svg>',
  max: '<svg class="cin-ico" viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>',
  min: '<svg class="cin-ico" viewBox="0 0 24 24"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>',
  star: '<svg class="cin-ico sm" viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  starFill: '<svg class="cin-ico sm fill" viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  sparkles: '<svg class="cin-ico sm" viewBox="0 0 24 24"><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z"/><path d="M19 3v4M21 5h-4"/></svg>',
  cast: '<svg class="cin-ico sm" viewBox="0 0 24 24"><path d="M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6"/><path d="M2 12a9 9 0 0 1 8 8M2 16a5 5 0 0 1 4 4M2 20h.01"/></svg>',
  copy: '<svg class="cin-ico sm" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  clock: '<svg class="cin-ico sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  msg: '<svg class="cin-ico sm" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  skip: '<svg class="cin-ico sm" viewBox="0 0 24 24"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>',
  lock: '<svg class="cin-ico sm" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  unlock: '<svg class="cin-ico sm" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>',
  chevron: '<svg class="cin-ico sm" viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>',
  list: '<svg class="cin-ico sm" viewBox="0 0 24 24"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>'
};

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function validScore(sc) {
  const n = Number(sc);
  return Number.isFinite(n) && n > 0 && n <= 10 ? n.toFixed(1) : '';
}

function posterCardHtml(item, extraClass = '') {
  const sc = validScore(item.score);
  return `
    <button type="button" class="cin-card ${extraClass}" data-cin-open="${item.vod_id}">
      <span class="cin-poster">
        ${item.pic
          ? `<img src="${esc(item.pic)}" alt="${esc(item.name)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />`
          : ''}
        <span class="cin-poster-ph">${esc(item.name.slice(0, 8))}</span>
        ${sc ? `<span class="cin-score">${sc}</span>` : ''}
        ${item.remarks ? `<span class="cin-remark">${esc(item.remarks)}</span>` : ''}
      </span>
      <span class="cin-card-title">${esc(item.name)}</span>
    </button>
  `;
}

export function createCinemaController({ showToast, onBentoUpdate }) {
  let mountRoot = null;
  let activeMode = 'home'; // home | catalog | rank | library | ai
  let viewStack = 'browse'; // browse | search | theater
  let showSourceModal = false;

  // Browse state
  let homeData = null;
  let homeLoading = false;
  let homeError = '';
  let heroIndex = 0;
  let heroTimer = null;

  let catFilter = { typeId: 2, area: '', year: '', order: 'hits', typeName: '', page: 1 };
  let catData = { items: [], total: 0, loading: false, error: '' };
  let showExtraFilters = false;

  let rankGroups = [];
  let activeRankId = 0;
  let rankData = { items: [], total: 0, page: 1, loading: false, error: '' };

  let libSubTab = 'history'; // history | favorites
  let searchQuery = '';
  let searchState = { items: [], total: 0, loading: false, error: '' };

  let aiPrompt = '';
  let aiState = { loading: false, error: '', result: null };

  // Theater state
  let theater = null;
  let hlsInstance = null;
  let hudTimer = null;
  let sleepTimerId = null;
  let lastProgressSaveMs = 0;
  let danmakuCursor = 0;
  let danmakuLaneIdx = 0;
  let savedBrowseScroll = 0;

  function syncBodyClasses() {
    document.body.classList.toggle('cinema-theater-open', viewStack === 'theater' && Boolean(theater));
    document.body.classList.toggle('cinema-fullscreen', Boolean(theater?.fullscreen));
  }

  async function nativeSetFullscreen(on) {
    if (hasNativeCinemaPlayer()) {
      await CinemaPlayer.setFullscreen({ fullscreen: Boolean(on) }).catch(() => {});
    }
  }

  async function nativeKeepScreenOn(on) {
    if (hasNativeCinemaPlayer()) {
      await CinemaPlayer.setKeepScreenOn({ enabled: Boolean(on) }).catch(() => {});
    }
  }

  function clearTimers() {
    if (heroTimer) { clearInterval(heroTimer); heroTimer = null; }
    if (hudTimer) { clearTimeout(hudTimer); hudTimer = null; }
    if (sleepTimerId) { clearTimeout(sleepTimerId); sleepTimerId = null; }
  }

  function destroyPlayer(saveProgress = true) {
    if (hudTimer) { clearTimeout(hudTimer); hudTimer = null; }
    if (sleepTimerId) { clearTimeout(sleepTimerId); sleepTimerId = null; }
    const vid = mountRoot?.querySelector('#cin-video');
    const pendingResume = Number(theater?.pendingResumeSec || 0);
    if (saveProgress && theater?.detail && vid && Number.isFinite(vid.currentTime) && vid.currentTime > 2
        && !(pendingResume > 2 && vid.currentTime < 3)) {
      saveWatchProgress({
        vod_id: theater.detail.vod_id,
        name: theater.detail.name,
        pic: theater.detail.pic,
        remarks: theater.detail.remarks,
        epIndex: theater.epIndex,
        epName: theater.epName,
        lineKey: theater.lineKey,
        currentTime: vid.currentTime,
        duration: vid.duration || 0
      });
      onBentoUpdate?.();
    }
    if (hlsInstance) {
      try { hlsInstance.destroy(); } catch { /* ignore */ }
      hlsInstance = null;
    }
    if (vid) {
      try {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
      } catch { /* ignore */ }
    }
    if (theater?.fullscreen) {
      theater.fullscreen = false;
      nativeSetFullscreen(false);
    }
    nativeKeepScreenOn(false);
    document.body.classList.remove('cinema-fullscreen', 'cinema-theater-open');
  }

  const onPageBackground = () => {
    const vid = mountRoot?.querySelector('#cin-video');
    if (vid && theater?.detail) persistCurrentProgress(vid, true);
  };
  const onVisibilityChange = () => {
    if (document.hidden) onPageBackground();
  };

  function unmountCinema() {
    window.removeEventListener('frame-background', onPageBackground);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    clearTimers();
    destroyPlayer(true);
    theater = null;
    viewStack = 'browse';
    showSourceModal = false;
    mountRoot = null;
    syncBodyClasses();
  }

  function cinemaBack() {
    if (showSourceModal) {
      showSourceModal = false;
      render();
      return true;
    }
    if (viewStack === 'theater') {
      if (theater?.fullscreen) {
        if (theater.locked) {
          theater.locked = false;
          updateLockDom();
          showToast?.('已解锁屏幕');
          return true;
        }
        toggleFullscreen(false);
        return true;
      }
      destroyPlayer(true);
      theater = null;
      viewStack = searchQuery ? 'search' : 'browse';
      syncBodyClasses();
      render();
      if (mountRoot) mountRoot.scrollTop = savedBrowseScroll;
      return true;
    }
    if (viewStack === 'search') {
      searchQuery = '';
      viewStack = 'browse';
      render();
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------
  // Data Loaders
  // ------------------------------------------------------------------
  async function loadHome(force = false) {
    if (homeLoading) return;
    homeLoading = true;
    homeError = '';
    render();
    try {
      homeData = await fetchCinemaHome(force);
      heroIndex = 0;
    } catch (e) {
      homeError = e?.message || '首页加载失败';
    } finally {
      homeLoading = false;
      render();
    }
  }

  async function loadCatalog(resetPage = true) {
    if (resetPage) {
      catFilter.page = 1;
      catData.items = [];
    }
    catData.loading = true;
    catData.error = '';
    render();
    try {
      const res = await fetchCategoryList({ ...catFilter, pageSize: 21 });
      catData.total = res.total;
      catData.items = resetPage ? res.items : [...catData.items, ...res.items];
    } catch (e) {
      catData.error = e?.message || '片库加载失败';
    } finally {
      catData.loading = false;
      render();
    }
  }

  async function loadRankings(rankId = 0, resetPage = true) {
    rankData.loading = true;
    rankData.error = '';
    render();
    try {
      if (!rankGroups.length) {
        rankGroups = await fetchRankingGroups();
      }
      activeRankId = rankId || activeRankId || rankGroups[0]?.id || 5;
      if (resetPage) {
        rankData.page = 1;
        rankData.items = [];
      }
      const res = await fetchRankingList(activeRankId, rankData.page);
      rankData.total = res.total;
      rankData.items = resetPage ? res.items : [...rankData.items, ...res.items];
    } catch (e) {
      rankData.error = e?.message || '榜单加载失败';
    } finally {
      rankData.loading = false;
      render();
    }
  }

  async function executeSearch(kw) {
    const clean = String(kw || '').trim();
    searchQuery = clean;
    if (!clean) {
      viewStack = 'browse';
      render();
      return;
    }
    recordSearchKeyword(clean);
    viewStack = 'search';
    searchState = { items: [], total: 0, loading: true, error: '' };
    render();
    try {
      const res = await searchCinema(clean, 1, 24);
      searchState = { items: res.items, total: res.total, loading: false, error: '' };
    } catch (e) {
      searchState = { items: [], total: 0, loading: false, error: e?.message || '搜索失败' };
    }
    render();
  }

  async function runAiConcierge(promptText) {
    const q = String(promptText || '').trim();
    if (!q) {
      showToast?.('请先描述你想看的片子口味');
      return;
    }
    aiPrompt = q;
    aiState = { loading: true, error: '', result: null };
    render();
    try {
      const result = await askAiCinemaConcierge(q);
      aiState = { loading: false, error: '', result };
    } catch (e) {
      aiState = { loading: false, error: e?.message || 'AI 找片失败', result: null };
    }
    render();
  }

  // ------------------------------------------------------------------
  // Theater Playback & Danmaku Engine
  // ------------------------------------------------------------------
  async function openVod(vodId, resumeInfo = null) {
    const id = Number(vodId);
    if (!id) return;
    if (viewStack !== 'theater' && mountRoot) {
      savedBrowseScroll = mountRoot.scrollTop || 0;
    }
    destroyPlayer(true);
    clearTimers();

    const saved = resumeInfo || getWatchProgress(id);
    const prefs = getCinemaPrefs();
    theater = {
      vodId: id,
      loadingDetail: true,
      detailError: '',
      detail: null,
      related: [],
      lineKey: saved?.lineKey || '',
      lineLabel: '',
      epIndex: Number(saved?.epIndex || 0),
      epName: saved?.epName || '',
      epReversed: false,
      epRangeIdx: 0,
      playUrl: '',
      backups: [],
      fallbackNotice: '',
      resolvingStream: true,
      streamError: '',
      resolution: '',
      resumeAtSec: saved?.currentTime > 2 ? Number(saved.currentTime) : 0,
      pendingResumeSec: saved?.currentTime > 2 ? Number(saved.currentTime) : 0,
      speed: Number(prefs.speed || 1),
      danmakuOn: Boolean(prefs.danmaku),
      skipIntroSec: Number(prefs.skipIntroSec || 0),
      autoNext: prefs.autoNext !== false,
      sleepMode: 'off',
      showDmInput: false,
      blurbExpanded: false,
      fullscreen: false,
      locked: false,
      fsDrawerOpen: false,
      barrages: []
    };
    viewStack = 'theater';
    syncBodyClasses();
    render();
    if (mountRoot) mountRoot.scrollTop = 0;

    try {
      const detail = await fetchVodDetail(id);
      if (!theater || theater.vodId !== id) return;
      theater.detail = detail;
      theater.loadingDetail = false;
      theater.epRangeIdx = Math.floor(theater.epIndex / 30);
      render();

      fetchRelatedVods(id, detail.type_id).then(rel => {
        if (theater && theater.vodId === id) {
          theater.related = rel;
          renderRelatedSlot();
        }
      });

      await startEpisodePlayback(theater.epIndex, theater.lineKey, theater.resumeAtSec);
    } catch (e) {
      if (!theater || theater.vodId !== id) return;
      theater.loadingDetail = false;
      theater.resolvingStream = false;
      theater.detailError = e?.message || '影片详情加载失败';
      render();
    }
  }

  let playbackSeq = 0;

  async function startEpisodePlayback(epIndex, preferredLineKey = '', seekToSec = 0) {
    if (!theater?.detail) return;
    const myVodId = theater.vodId;
    const mySeq = ++playbackSeq;
    theater.resolvingStream = true;
    theater.streamError = '';
    theater.fallbackNotice = '';
    theater.epIndex = Math.max(0, Number(epIndex || 0));
    const totalEps = getActiveLineObj()?.episodes?.length || 0;
    const visualIdx = (theater.epReversed && totalEps > 0) ? Math.max(0, totalEps - 1 - theater.epIndex) : theater.epIndex;
    theater.epRangeIdx = Math.floor(visualIdx / 30);
    theater.barrages = [];
    danmakuCursor = 0;
    renderTheaterBody();

    try {
      const resolved = await resolvePlayableEpisode(theater.detail, theater.epIndex, preferredLineKey);
      if (!theater || theater.vodId !== myVodId || playbackSeq !== mySeq) return;
      theater.playUrl = resolved.playUrl;
      theater.lineKey = resolved.lineKey;
      theater.lineLabel = resolved.lineLabel;
      theater.epIndex = resolved.episodeIndex;
      theater.epName = resolved.episodeName;
      theater.backups = resolved.backups || [];
      theater.fallbackNotice = resolved.fallbackNotice || '';
      theater.resolvingStream = false;
      renderTheaterBody();

      fetchEpisodeBarrage(myVodId, resolved.episodeIndex, resolved.lineKey).then(list => {
        if (theater && theater.vodId === myVodId && playbackSeq === mySeq && theater.epIndex === resolved.episodeIndex) {
          theater.barrages = list;
          danmakuCursor = 0;
        }
      });

      const targetSeek = seekToSec > 0 ? seekToSec : (theater.skipIntroSec > 0 ? theater.skipIntroSec : 0);
      theater.pendingResumeSec = seekToSec > 2 ? seekToSec : 0;
      attachStreamToVideo(resolved.playUrl, targetSeek, resolved.backups || [], mySeq);
    } catch (e) {
      if (!theater || theater.vodId !== myVodId || playbackSeq !== mySeq) return;
      theater.resolvingStream = false;
      theater.streamError = e?.message || '解析播放地址失败';
      renderTheaterBody();
    }
  }

  function attachStreamToVideo(url, initialSeekSec = 0, backupQueue = [], seq = playbackSeq) {
    const vid = mountRoot?.querySelector('#cin-video');
    if (!vid || !theater || seq !== playbackSeq) return;
    // Clear stale direct-playback handlers before attaching a new stream/HLS!
    vid.onloadedmetadata = null;
    vid.oncanplay = null;
    vid.onseeked = null;
    vid.onerror = null;
    if (hlsInstance) {
      try { hlsInstance.destroy(); } catch { /* ignore */ }
      hlsInstance = null;
    }

    const stage = mountRoot.querySelector('#cin-stage');
    const spinner = mountRoot.querySelector('#cin-spinner');
    const spinnerTxt = mountRoot.querySelector('#cin-spinner-txt');
    const showSpin = msg => {
      if (spinner) spinner.hidden = false;
      if (spinnerTxt) spinnerTxt.textContent = msg || '正在缓冲高清流…';
    };
    const hideSpin = () => { if (spinner) spinner.hidden = true; };

    showSpin(`正在连接 ${theater.lineLabel || '高清线路'}…`);
    const myVodId = theater.vodId;
    const myEp = theater.epIndex;
    const mySeq = seq;
    let appliedInitialSeek = initialSeekSec <= 0;
    let retriedOnce = false;
    const remainingBackups = [...backupQueue];

    const failoverToBackup = reason => {
      if (!theater || theater.vodId !== myVodId || theater.epIndex !== myEp || playbackSeq !== mySeq) return;
      const next = remainingBackups.shift();
      if (!next) {
        hideSpin();
        theater.streamError = `${reason}（已尝试全部可用线路，可重试或外部播放器打开）`;
        renderTheaterBody();
        return;
      }
      const keepSec = (appliedInitialSeek && Number.isFinite(vid.currentTime) && vid.currentTime > 3)
        ? vid.currentTime
        : initialSeekSec;
      theater.lineKey = next.lineKey;
      theater.lineLabel = next.lineLabel;
      theater.playUrl = next.playUrl;
      theater.fallbackNotice = `原线路波动，已自动无缝切换至「${next.lineLabel}」`;
      showToast?.(theater.fallbackNotice);
      renderTheaterBody();
      attachStreamToVideo(next.playUrl, keepSec, remainingBackups, mySeq);
    };

    const tryApplyResumeSeek = () => {
      if (playbackSeq !== mySeq || !theater) return;
      if (appliedInitialSeek || initialSeekSec <= 0) return;
      const dur = vid.duration;
      if (!Number.isFinite(dur) || dur <= 0) return;
      if (initialSeekSec >= dur - 8) {
        // 上次几乎已播完，从头播放
        appliedInitialSeek = true;
        theater.pendingResumeSec = 0;
        return;
      }
      appliedInitialSeek = true;
      theater.pendingResumeSec = 0;
      if (Math.abs((vid.currentTime || 0) - initialSeekSec) > 3) {
        try { vid.currentTime = initialSeekSec; } catch { /* ignore */ }
      }
      showToast?.(`已从上次进度 ${fmtSec(initialSeekSec)} 续播`);
    };

    const applyInitialSeekAndPlay = () => {
      if (playbackSeq !== mySeq) return;
      tryApplyResumeSeek();
      vid.playbackRate = theater?.speed || 1;
      vid.play().catch(() => {});
    };

    // 无论走 HLS 还是直链播放，都在 metadata/canplay 时兜底触发续播定位，解决 HLS MANIFEST_PARSED 时 duration 仍为 NaN 导致重头播放的问题！
    vid.onloadedmetadata = () => tryApplyResumeSeek();
    vid.oncanplay = () => tryApplyResumeSeek();
    vid.onseeked = () => {
      if (playbackSeq !== mySeq || !theater) return;
      if (appliedInitialSeek) persistCurrentProgress(vid, true);
    };

    const isM3u8 = /\.m3u8(\?|$)/i.test(url);
    if (isM3u8) {
      import('hls.js/dist/hls.light.min.mjs').then(({ default: Hls }) => {
        if (!theater || theater.vodId !== myVodId || theater.epIndex !== myEp || playbackSeq !== mySeq) return;
        if (Hls && Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            startPosition: initialSeekSec > 2 ? initialSeekSec : -1,
            maxBufferLength: 28,
            maxMaxBufferLength: 60,
            fragLoadingTimeOut: 14000,
            manifestLoadingTimeOut: 12000,
            levelLoadingTimeOut: 12000
          });
          hlsInstance = hls;
          hls.loadSource(url);
          hls.attachMedia(vid);
          hls.on(Hls.Events.MANIFEST_PARSED, () => applyInitialSeekAndPlay());
          hls.on(Hls.Events.LEVEL_LOADED, () => tryApplyResumeSeek());
          hls.on(Hls.Events.ERROR, (_, data) => {
            if (!data?.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !retriedOnce) {
              retriedOnce = true;
              showSpin('线路重试中…');
              hls.startLoad();
              return;
            }
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !retriedOnce) {
              retriedOnce = true;
              hls.recoverMediaError();
              return;
            }
            failoverToBackup('当前线路加载失败');
          });
        } else {
          vid.src = url;
          vid.onloadedmetadata = () => applyInitialSeekAndPlay();
          vid.onerror = () => failoverToBackup('视频流解码或连接失败');
        }
      }).catch(() => {
        vid.src = url;
        vid.onloadedmetadata = () => applyInitialSeekAndPlay();
        vid.onerror = () => failoverToBackup('视频流解码或连接失败');
      });
    } else {
      vid.src = url;
      vid.onloadedmetadata = () => applyInitialSeekAndPlay();
      vid.onerror = () => failoverToBackup('视频流解码或连接失败');
    }

    vid.onwaiting = () => showSpin('正在缓冲…');
    vid.onplaying = () => {
      hideSpin();
      stage?.classList.remove('is-paused');
      nativeKeepScreenOn(true);
      updateHudPlayIcon(false);
      scheduleHudHide();
      if (vid.videoWidth && vid.videoHeight && theater) {
        theater.resolution = `${vid.videoWidth}×${vid.videoHeight}`;
        const meta = mountRoot?.querySelector('#cin-hud-meta');
        if (meta) meta.textContent = `${theater.lineLabel} · ${theater.resolution}`;
      }
    };
    vid.onpause = () => {
      stage?.classList.add('is-paused');
      nativeKeepScreenOn(false);
      updateHudPlayIcon(true);
      stage?.classList.remove('hud-hidden');
      persistCurrentProgress(vid, true);
    };
    vid.ontimeupdate = () => {
      if (!theater) return;
      const cur = vid.currentTime || 0;
      const dur = vid.duration || 0;
      const seek = mountRoot?.querySelector('#cin-seek');
      const curEl = mountRoot?.querySelector('#cin-cur-time');
      const durEl = mountRoot?.querySelector('#cin-dur-time');
      if (curEl) curEl.textContent = fmtSec(cur);
      if (durEl && Number.isFinite(dur) && dur > 0) durEl.textContent = fmtSec(dur);
      if (seek && Number.isFinite(dur) && dur > 0 && !seek.dataset.dragging) {
        seek.max = String(Math.floor(dur));
        seek.value = String(Math.floor(cur));
      }
      pumpDanmaku(cur);
      persistCurrentProgress(vid, false);
    };
    vid.onended = () => {
      if (!theater) return;
      persistCurrentProgress(vid, true);
      if (theater.sleepMode === 'episode') {
        theater.sleepMode = 'off';
        showToast?.('已播完本集，定时休息~');
        return;
      }
      const line = getActiveLineObj();
      if (theater.autoNext && line && theater.epIndex + 1 < line.episodes.length) {
        showToast?.(`自动连播：${line.episodes[theater.epIndex + 1].name}`);
        startEpisodePlayback(theater.epIndex + 1, theater.lineKey, 0);
      }
    };
  }

  function persistCurrentProgress(vid, force = false) {
    if (!theater?.detail || !vid) return;
    // 续播定位尚未完成时，严禁用 00:02 覆盖掉历史保存的真实进度！
    if (Number(theater.pendingResumeSec || 0) > 2 && (!Number.isFinite(vid.currentTime) || vid.currentTime < 3)) return;
    const now = Date.now();
    if (!force && now - lastProgressSaveMs < 2000) return;
    if (!Number.isFinite(vid.currentTime) || vid.currentTime < 2) return;
    lastProgressSaveMs = now;
    saveWatchProgress({
      vod_id: theater.detail.vod_id,
      name: theater.detail.name,
      pic: theater.detail.pic,
      remarks: theater.detail.remarks,
      epIndex: theater.epIndex,
      epName: theater.epName,
      lineKey: theater.lineKey,
      currentTime: vid.currentTime,
      duration: vid.duration || 0
    });
    if (force) onBentoUpdate?.();
  }

  function pumpDanmaku(curSec) {
    if (!theater?.danmakuOn || !theater.barrages?.length) return;
    const layer = mountRoot?.querySelector('#cin-danmaku-layer');
    if (!layer) return;
    if (danmakuCursor > 0 && theater.barrages[danmakuCursor - 1]?.time > curSec + 2) {
      danmakuCursor = theater.barrages.findIndex(b => b.time >= curSec);
      if (danmakuCursor < 0) danmakuCursor = theater.barrages.length;
      layer.replaceChildren();
    }
    let spawned = 0;
    while (danmakuCursor < theater.barrages.length && theater.barrages[danmakuCursor].time <= curSec + 0.35) {
      const dm = theater.barrages[danmakuCursor++];
      if (curSec - dm.time <= 1.8 && spawned < 3) {
        spawnDanmakuNode(layer, dm.text, dm.color);
        spawned++;
      }
    }
  }

  function spawnDanmakuNode(layer, text, color = '#ffffff') {
    if (!layer) return;
    if (layer.childElementCount > 24) layer.firstElementChild?.remove();
    const el = document.createElement('span');
    el.className = 'cin-dm-item';
    el.textContent = text;
    el.style.color = color || '#ffffff';
    const lane = (danmakuLaneIdx++) % 5;
    el.style.top = `${lane * 19 + 4}%`;
    el.addEventListener('animationend', () => el.remove(), { once: true });
    layer.appendChild(el);
  }

  function updateHudPlayIcon(paused) {
    const btn = mountRoot?.querySelector('#cin-play-btn');
    if (btn) btn.innerHTML = paused ? SVG.play : SVG.pause;
  }

  function updateLockDom() {
    const lockBtn = mountRoot?.querySelector('#cin-lock-fab');
    const stage = mountRoot?.querySelector('#cin-stage');
    if (lockBtn) {
      lockBtn.hidden = !theater?.fullscreen;
      lockBtn.innerHTML = theater?.locked ? SVG.lock : SVG.unlock;
    }
    if (stage && theater?.locked) {
      stage.classList.add('hud-hidden');
    }
  }

  function scheduleHudHide() {
    if (hudTimer) clearTimeout(hudTimer);
    hudTimer = setTimeout(() => {
      const vid = mountRoot?.querySelector('#cin-video');
      const stage = mountRoot?.querySelector('#cin-stage');
      if (vid && !vid.paused && stage && !theater?.fsDrawerOpen) {
        stage.classList.add('hud-hidden');
      }
    }, 3600);
  }

  function toggleFullscreen(forceVal) {
    if (!theater) return;
    const next = typeof forceVal === 'boolean' ? forceVal : !theater.fullscreen;
    theater.fullscreen = next;
    theater.locked = false;
    theater.fsDrawerOpen = false;
    syncBodyClasses();
    const stage = mountRoot?.querySelector('#cin-stage');
    stage?.classList.toggle('is-fullscreen', next);
    const fsBtn = mountRoot?.querySelector('#cin-fs-btn');
    if (fsBtn) fsBtn.innerHTML = next ? SVG.min : SVG.max;
    const fsEpBtn = mountRoot?.querySelector('#cin-fs-ep-btn');
    if (fsEpBtn) fsEpBtn.hidden = !next;
    const drawer = mountRoot?.querySelector('#cin-fs-drawer');
    if (drawer) drawer.hidden = true;
    updateLockDom();
    nativeSetFullscreen(next);
  }

  function cycleSleepTimer() {
    if (!theater) return;
    const modes = ['off', 'episode', '30', '60'];
    const labels = { off: '定时关闭已取消', episode: '定时：播完本集自动暂停', 30: '定时：30 分钟后自动暂停', 60: '定时：60 分钟后自动暂停' };
    const next = modes[(modes.indexOf(theater.sleepMode) + 1) % modes.length];
    theater.sleepMode = next;
    if (sleepTimerId) { clearTimeout(sleepTimerId); sleepTimerId = null; }
    if (next === '30' || next === '60') {
      sleepTimerId = setTimeout(() => {
        const vid = mountRoot?.querySelector('#cin-video');
        vid?.pause();
        if (theater) theater.sleepMode = 'off';
        showToast?.('定时关闭已到点，已自动暂停播放');
      }, Number(next) * 60 * 1000);
    }
    showToast?.(labels[next]);
    renderTheaterBody();
  }

  function getActiveLineObj() {
    if (!theater?.detail?.lines?.length) return null;
    return theater.detail.lines.find(l => l.key === theater.lineKey) || theater.detail.lines[0];
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  function getTrendingKeywords() {
    const out = [];
    const seen = new Set();
    for (const s of homeData?.sections || []) {
      for (const it of s.items || []) {
        if (it.name && !seen.has(it.name)) {
          seen.add(it.name);
          out.push(it.name);
          if (out.length >= 10) return out;
        }
      }
    }
    return out.length ? out : ['谷雨', '肖申克的救赎', '嫁金钗', '狂飙', '庆余年', '三体'];
  }

  function renderSourceModalHtml() {
    if (!showSourceModal) return '';
    return `
      <div class="stk-cfg-modal" id="cin-src-modal">
        <div class="stk-cfg-sheet" role="dialog" aria-label="影院源站设置">
          <div class="card-row-between">
            <strong>影院源站与缓存设置</strong>
            <button type="button" class="text-btn subtle" id="cin-src-close">关闭</button>
          </div>
          <label class="field-group">
            <span>接口基地址（不含 /apptov5）</span>
            <input type="url" id="cin-src-input" value="${esc(getCinemaBaseUrl())}" placeholder="${esc(DEFAULT_CINEMA_BASE)}" />
          </label>
          <p class="muted-note">默认已直连免签高速片库源，自动拦截升级占位片并优先启用超清 F/L 直连流。如未来接口 IP 迁移，可在此一键切换。</p>
          <div class="dy-error-actions">
            <button type="button" class="glass-btn" id="cin-src-reset">恢复默认源</button>
            <button type="button" class="accent-sm" id="cin-src-save">保存并刷新</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderDiscoverHtml() {
    if (homeLoading && !homeData) {
      return '<div class="cin-empty">正在直连口袋影院片库…</div>';
    }
    if (homeError && !homeData) {
      return `<div class="cin-empty"><p>${esc(homeError)}</p><button type="button" class="cin-ai-btn" id="cin-retry-home">重新加载</button></div>`;
    }
    const store = readCinemaStore();
    const banners = homeData?.banners || [];
    const heroHtml = banners.length ? `
      <div class="cin-hero" id="cin-hero">
        ${banners.map((b, i) => `
          <button type="button" class="cin-hero-slide ${i === heroIndex % banners.length ? 'active' : ''}" data-cin-open="${b.vod_id}">
            <img src="${esc(b.image_url)}" alt="${esc(b.description)}" referrerpolicy="no-referrer" />
            <span class="cin-hero-scrim">
              <span class="cin-hero-kicker">${SVG.sparkles}精选大片 · 直连无广</span>
              <strong>${esc(b.description)}</strong>
              <span class="cin-hero-cta">${SVG.play}立即播放</span>
            </span>
          </button>
        `).join('')}
        <div class="cin-hero-dots">
          ${banners.map((_, i) => `<button type="button" class="${i === heroIndex % banners.length ? 'active' : ''}" data-cin-dot="${i}" aria-label="轮播 ${i + 1}"></button>`).join('')}
        </div>
      </div>
    ` : '';

    const continueHtml = store.history.length ? `
      <section class="cin-shelf">
        <div class="cin-sec-head">
          <h3>继续观看</h3>
          <button type="button" class="cin-sec-more" data-cin-mode="library">全部历史 ${SVG.chevron}</button>
        </div>
        <div class="cin-continue-strip">
          ${store.history.slice(0, 8).map(h => {
            const pct = h.duration > 30 ? Math.min(100, Math.round((h.currentTime / h.duration) * 100)) : 8;
            return `
              <button type="button" class="cin-cont-card" data-cin-open="${h.vod_id}">
                <span class="cin-cont-thumb">
                  ${h.pic ? `<img src="${esc(h.pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ''}
                  <span class="cin-cont-play">${SVG.play}</span>
                  <span class="cin-cont-prog"><i style="width:${pct}%"></i></span>
                </span>
                <span class="cin-cont-info">
                  <strong>${esc(h.name)}</strong>
                  <small>${esc(h.epName)} · ${fmtSec(h.currentTime)}</small>
                </span>
              </button>
            `;
          }).join('')}
        </div>
      </section>
    ` : '';

    const sectionsHtml = (homeData?.sections || []).map(sec => `
      <section class="cin-shelf">
        <div class="cin-sec-head">
          <h3>${esc(sec.title)}</h3>
          <button type="button" class="cin-sec-more" data-cin-more-type="${sec.typeId}" data-cin-more-area="${esc(sec.area)}">更多 ${SVG.chevron}</button>
        </div>
        <div class="cin-hstrip">
          ${sec.items.slice(0, 12).map(it => posterCardHtml(it)).join('')}
        </div>
      </section>
    `).join('');

    return heroHtml + continueHtml + sectionsHtml;
  }

  function renderCatalogHtml() {
    const filterHtml = `
      <div class="cin-filter-box">
        <div class="cin-chip-row">
          <span class="cin-chip-lbl">分类</span>
          ${CINEMA_CATEGORIES.map(c => `<button type="button" class="cin-chip ${catFilter.typeId === c.id ? 'active' : ''}" data-cat-type="${c.id}">${c.name}</button>`).join('')}
        </div>
        <div class="cin-chip-row">
          <span class="cin-chip-lbl">排序</span>
          ${CINEMA_ORDERS.map(o => `<button type="button" class="cin-chip ${catFilter.order === o.id ? 'active' : ''}" data-cat-order="${o.id}">${o.label}</button>`).join('')}
          <button type="button" class="cin-chip ${showExtraFilters || catFilter.area || catFilter.year || catFilter.typeName ? 'active' : ''}" id="cin-toggle-more-flt">
            ${SVG.sliders}${showExtraFilters ? '收起筛选' : '地区 · 年份 · 题材'}
          </button>
        </div>
        ${showExtraFilters ? `
          <div class="cin-chip-row">
            <span class="cin-chip-lbl">地区</span>
            ${CINEMA_AREAS.map(a => `<button type="button" class="cin-chip ${catFilter.area === a ? 'active' : ''}" data-cat-area="${esc(a)}">${a || '全部'}</button>`).join('')}
          </div>
          <div class="cin-chip-row">
            <span class="cin-chip-lbl">年份</span>
            ${CINEMA_YEARS.map(y => `<button type="button" class="cin-chip ${catFilter.year === y ? 'active' : ''}" data-cat-year="${esc(y)}">${y || '全部'}</button>`).join('')}
          </div>
          <div class="cin-chip-row">
            <span class="cin-chip-lbl">题材</span>
            ${CINEMA_TAGS.map(t => `<button type="button" class="cin-chip ${catFilter.typeName === t ? 'active' : ''}" data-cat-tag="${esc(t)}">${t || '全部'}</button>`).join('')}
          </div>
        ` : ''}
      </div>
    `;

    let body = '';
    if (catData.loading && !catData.items.length) {
      body = '<div class="cin-empty">正在筛选影片…</div>';
    } else if (catData.error && !catData.items.length) {
      body = `<div class="cin-empty"><p>${esc(catData.error)}</p><button type="button" class="cin-ai-btn" id="cin-retry-cat">重试</button></div>`;
    } else if (!catData.items.length) {
      body = '<div class="cin-empty">该筛选条件下暂无影片，试试放宽地区或年份</div>';
    } else {
      body = `
        <div class="cin-sec-head">
          <h3>共找到 ${catData.total || catData.items.length} 部</h3>
        </div>
        <div class="cin-grid">${catData.items.map(it => posterCardHtml(it)).join('')}</div>
        ${catData.items.length < catData.total
          ? `<button type="button" class="cin-load-more" id="cin-cat-more" ${catData.loading ? 'disabled' : ''}>${catData.loading ? '加载中…' : '加载更多影片'}</button>`
          : ''}
      `;
    }
    return filterHtml + body;
  }

  function renderRankHtml() {
    const pills = rankGroups.length ? `
      <div class="cin-chip-row">
        ${rankGroups.map(g => `<button type="button" class="cin-chip ${activeRankId === g.id ? 'active' : ''}" data-rank-id="${g.id}">${esc(g.title)}</button>`).join('')}
      </div>
    ` : '';

    if (rankData.loading && !rankData.items.length) {
      return pills + '<div class="cin-empty">正在加载高分榜单…</div>';
    }
    if (rankData.error && !rankData.items.length) {
      return pills + `<div class="cin-empty"><p>${esc(rankData.error)}</p><button type="button" class="cin-ai-btn" id="cin-retry-rank">重试</button></div>`;
    }
    return `
      ${pills}
      <div class="cin-rich-list">
        ${rankData.items.map((it, i) => `
          <button type="button" class="cin-rich-card" data-cin-open="${it.vod_id}">
            <span class="cin-rich-poster">
              ${it.pic ? `<img src="${esc(it.pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ''}
              <span class="cin-poster-ph">${esc(it.name.slice(0, 4))}</span>
              <span class="cin-rank-badge ${i < 3 ? `top-${i + 1}` : ''}">#${i + 1}</span>
            </span>
            <span class="cin-rich-body">
              <span class="cin-rich-head">
                <strong>${esc(it.name)}</strong>
                ${validScore(it.score) ? `<span class="cin-rich-score">${validScore(it.score)}</span>` : ''}
              </span>
              <span class="cin-rich-meta">${esc([it.year, it.remarks, it.actors].filter(Boolean).join(' · '))}</span>
              <p class="cin-rich-blurb">${esc(it.blurb || '点击立即高清播放')}</p>
            </span>
          </button>
        `).join('')}
      </div>
      ${rankData.items.length >= 18
        ? `<button type="button" class="cin-load-more" id="cin-rank-more" ${rankData.loading ? 'disabled' : ''}>${rankData.loading ? '加载中…' : '查看更多排名'}</button>`
        : ''}
    `;
  }

  function renderLibraryHtml() {
    const st = readCinemaStore();
    const head = `
      <div class="card-row-between">
        <div class="cin-chip-row">
          <button type="button" class="cin-chip ${libSubTab === 'history' ? 'active' : ''}" data-lib-sub="history">观看历史 (${st.history.length})</button>
          <button type="button" class="cin-chip ${libSubTab === 'favorites' ? 'active' : ''}" data-lib-sub="favorites">我的追剧 (${st.favorites.length})</button>
        </div>
        ${libSubTab === 'history' && st.history.length ? '<button type="button" class="cin-sec-more" id="cin-clear-hist">清空历史</button>' : ''}
      </div>
    `;
    if (libSubTab === 'history') {
      if (!st.history.length) return head + '<div class="cin-empty">还没有观影记录，去精选或榜单挑一部好片吧</div>';
      return head + `
        <div class="cin-rich-list">
          ${st.history.map(h => {
            const pct = h.duration > 30 ? Math.min(99, Math.round((h.currentTime / h.duration) * 100)) : 0;
            return `
              <div class="cin-rich-card" data-cin-open="${h.vod_id}">
                <span class="cin-rich-poster">
                  ${h.pic ? `<img src="${esc(h.pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ''}
                  <span class="cin-poster-ph">${esc(h.name.slice(0, 4))}</span>
                  ${(pct > 0 || h.currentTime > 2) ? `<span class="cin-cont-prog" style="z-index:2"><i style="width:${pct > 0 ? pct : 4}%"></i></span>` : ''}
                </span>
                <span class="cin-rich-body">
                  <span class="cin-rich-head"><strong>${esc(h.name)}</strong></span>
                  <span class="cin-rich-meta">看到：${esc(h.epName)} · ${fmtSec(h.currentTime)}${h.duration > 0 ? ` / ${fmtSec(h.duration)}` : ''}</span>
                  <p class="cin-rich-blurb">${pct > 0 ? `已观看 ${pct}%，点按直接从断点续播` : '点按继续播放'}</p>
                </span>
                <button type="button" class="cin-rich-del" data-del-hist="${h.vod_id}" aria-label="删除记录">${SVG.x}</button>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }
    if (!st.favorites.length) return head + '<div class="cin-empty">还没有追剧收藏，在播放页点右上角「追剧」即可收藏</div>';
    return head + `<div class="cin-grid">${st.favorites.map(f => posterCardHtml(f)).join('')}</div>`;
  }

  function renderAiHtml() {
    const presets = [
      '类似《狂飙》的高分国产悬疑扫黑剧',
      '周末一个人看，治愈轻松高分电影',
      '像《庆余年》一样的古装权谋爽剧',
      '高燃高分动漫或悬疑烧脑美剧'
    ];
    let resultHtml = '';
    if (aiState.loading) {
      resultHtml = '<div class="cin-empty">正在请 AI 私人选片师挑片，并实时校验片库直连片源…</div>';
    } else if (aiState.error) {
      resultHtml = `<div class="cin-empty">${esc(aiState.error)}</div>`;
    } else if (aiState.result) {
      resultHtml = `
        <div class="cin-ai-intro">${esc(aiState.result.intro)}</div>
        <div class="cin-rich-list">
          ${aiState.result.picks.map(p => p.vod ? `
            <button type="button" class="cin-rich-card" data-cin-open="${p.vod.vod_id}">
              <span class="cin-rich-poster">
                ${p.vod.pic ? `<img src="${esc(p.vod.pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ''}
                <span class="cin-poster-ph">${esc(p.vod.name.slice(0, 4))}</span>
              </span>
              <span class="cin-rich-body">
                <span class="cin-rich-head">
                  <strong>${esc(p.vod.name)}</strong>
                  ${validScore(p.vod.score) ? `<span class="cin-rich-score">${validScore(p.vod.score)}</span>` : ''}
                </span>
                <span class="cin-ai-reason">${esc(p.reason)}</span>
                <span class="cin-rich-meta">${esc([p.vod.year, p.vod.remarks].filter(Boolean).join(' · ') || '点击立即高清播放')}</span>
              </span>
            </button>
          ` : `
            <button type="button" class="cin-rich-card" data-cin-quick-search="${esc(p.title)}">
              <span class="cin-rich-body">
                <span class="cin-rich-head"><strong>《${esc(p.title)}》</strong></span>
                <span class="cin-ai-reason">${esc(p.reason)}</span>
                <span class="cin-rich-meta">未精确命中，点击尝试关键词搜索 ›</span>
              </span>
            </button>
          `).join('')}
        </div>
      `;
    }
    return `
      <div class="cin-ai-card">
        <div class="cin-ai-head">
          <strong>${SVG.sparkles}AI 私人选片师</strong>
          <span>直连可播匹配</span>
        </div>
        <p class="cin-ai-sub">不知道看什么？随便说心情、题材或类似剧名，AI 挑完自动匹配本片库可秒播影片。</p>
        <form class="cin-ai-form" id="cin-ai-form">
          <input type="text" id="cin-ai-input" value="${esc(aiPrompt)}" placeholder="如：想看反转多、节奏快的悬疑电影…" autocomplete="off" />
          <button type="submit" class="cin-ai-btn" ${aiState.loading ? 'disabled' : ''}>${aiState.loading ? '选片中' : '找片'}</button>
        </form>
        <div class="cin-ai-presets">
          ${presets.map(p => `<button type="button" class="cin-ai-preset" data-ai-preset="${esc(p)}">${esc(p)}</button>`).join('')}
        </div>
      </div>
      ${resultHtml}
    `;
  }

  function renderSearchHtml() {
    const st = readCinemaStore();
    const trending = getTrendingKeywords();
    if (!searchQuery) {
      return `
        ${st.searchHistory.length ? `
          <div class="cin-filter-box">
            <div class="card-row-between">
              <strong style="font-size:0.82rem;color:var(--text)">最近搜索</strong>
              <button type="button" class="cin-sec-more" id="cin-clear-search">清空</button>
            </div>
            <div class="cin-actor-chips">
              ${st.searchHistory.map(k => `<button type="button" class="cin-actor-chip" data-cin-quick-search="${esc(k)}">${esc(k)}</button>`).join('')}
            </div>
          </div>
        ` : ''}
        <div class="cin-filter-box">
          <strong style="font-size:0.82rem;color:var(--text)">热门影片直达</strong>
          <div class="cin-actor-chips">
            ${trending.map(k => `<button type="button" class="cin-actor-chip" data-cin-quick-search="${esc(k)}">${esc(k)}</button>`).join('')}
          </div>
        </div>
      `;
    }
    if (searchState.loading) return `<div class="cin-empty">正在全库搜索「${esc(searchQuery)}」…</div>`;
    if (searchState.error) return `<div class="cin-empty">${esc(searchState.error)}</div>`;
    if (!searchState.items.length) return `<div class="cin-empty">未找到「${esc(searchQuery)}」，试试缩短片名或去「AI找片」描述剧情</div>`;
    return `
      <div class="cin-sec-head">
        <h3>「${esc(searchQuery)}」共 ${searchState.total || searchState.items.length} 条结果</h3>
        <button type="button" class="cin-sec-more" id="cin-exit-search">返回影院</button>
      </div>
      <div class="cin-rich-list">
        ${searchState.items.map(it => `
          <button type="button" class="cin-rich-card" data-cin-open="${it.vod_id}">
            <span class="cin-rich-poster">
              ${it.pic ? `<img src="${esc(it.pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ''}
              <span class="cin-poster-ph">${esc(it.name.slice(0, 4))}</span>
            </span>
            <span class="cin-rich-body">
              <span class="cin-rich-head">
                <strong>${esc(it.name)}</strong>
                ${validScore(it.score) ? `<span class="cin-rich-score">${validScore(it.score)}</span>` : ''}
              </span>
              <span class="cin-rich-meta">${esc([it.type_name, it.year, it.remarks].filter(Boolean).join(' · '))}</span>
              ${it.actors ? `<span class="cin-rich-meta">主演：${esc(it.actors)}</span>` : ''}
              <p class="cin-rich-blurb">${esc(it.blurb || '点击立即高清播放')}</p>
            </span>
          </button>
        `).join('')}
      </div>
    `;
  }

  function renderTheaterBody() {
    const slot = mountRoot?.querySelector('#cin-theater-details');
    if (!slot || !theater) return;
    const d = theater.detail;
    if (!d) {
      slot.innerHTML = theater.detailError
        ? `<div class="cin-empty"><p>${esc(theater.detailError)}</p><button type="button" class="cin-ai-btn" id="cin-retry-vod">重新加载</button></div>`
        : '<div class="cin-empty">正在读取影片线路与剧集…</div>';
      slot.querySelector('#cin-retry-vod')?.addEventListener('click', () => openVod(theater.vodId));
      return;
    }

    const activeLine = getActiveLineObj();
    const eps = activeLine?.episodes || [];
    const hasNextEp = theater.epIndex + 1 < eps.length;
    const nextBtn = mountRoot?.querySelector('#cin-next-btn');
    if (nextBtn) nextBtn.hidden = !hasNextEp;

    const rangeSize = 30;
    const rangeCount = Math.ceil(eps.length / rangeSize);
    const orderedEps = theater.epReversed ? [...eps].reverse() : eps;
    const start = theater.epRangeIdx * rangeSize;
    const visibleEps = rangeCount > 1 ? orderedEps.slice(start, start + rangeSize) : orderedEps;
    const fav = isFavoriteVod(d.vod_id);
    const actors = (d.actors || '').split(/[,，/\s]+/).map(s => s.trim()).filter(Boolean).slice(0, 8);
    const sleepLabels = { off: '定时', episode: '播完本集', 30: '30分钟', 60: '60分钟' };

    const titleEl = mountRoot?.querySelector('#cin-hud-title');
    if (titleEl) titleEl.textContent = `${d.name}${theater.epName ? ` · ${theater.epName}` : ''}`;
    const metaEl = mountRoot?.querySelector('#cin-hud-meta');
    if (metaEl) metaEl.textContent = [theater.lineLabel, theater.resolution].filter(Boolean).join(' · ');

    const drawerGrid = mountRoot?.querySelector('#cin-fs-ep-grid');
    if (drawerGrid) {
      drawerGrid.innerHTML = eps.map(ep => `
        <button type="button" class="${ep.index === theater.epIndex ? 'active' : ''}" data-cin-ep="${ep.index}">${esc(ep.name)}</button>
      `).join('');
      drawerGrid.querySelectorAll('[data-cin-ep]').forEach(btn => {
        btn.onclick = () => {
          theater.fsDrawerOpen = false;
          const dr = mountRoot?.querySelector('#cin-fs-drawer');
          if (dr) dr.hidden = true;
          startEpisodePlayback(Number(btn.dataset.cinEp), theater.lineKey, 0);
        };
      });
    }

    slot.innerHTML = `
      ${theater.streamError ? `
        <div class="dy-error-card">
          <div class="dy-error-title">${esc(theater.streamError)}</div>
          <div class="dy-error-actions">
            <button type="button" class="accent-sm" id="cin-retry-stream">重试当前集</button>
            ${theater.playUrl ? '<button type="button" class="glass-btn" id="cin-ext-fallback">外部播放器打开</button>' : ''}
          </div>
        </div>
      ` : ''}
      ${theater.fallbackNotice ? `<div class="cin-notice">${esc(theater.fallbackNotice)}</div>` : ''}

      <div class="cin-detail-card">
        <div class="cin-detail-top">
          <div>
            <h2>${esc(d.name)}</h2>
            <div class="cin-detail-tags">
              ${validScore(d.score) ? `<span class="cin-tag gold">${validScore(d.score)} 分</span>` : ''}
              ${d.year ? `<span class="cin-tag">${esc(d.year)}</span>` : ''}
              ${d.area ? `<span class="cin-tag">${esc(d.area)}</span>` : ''}
              ${d.vod_class ? `<span class="cin-tag">${esc(d.vod_class)}</span>` : ''}
              ${d.remarks ? `<span class="cin-tag ok">${esc(d.remarks)}</span>` : ''}
            </div>
          </div>
          <button type="button" class="cin-fav-btn ${fav ? 'active' : ''}" id="cin-fav-btn">${fav ? SVG.starFill : SVG.star}${fav ? '已追剧' : '追剧'}</button>
        </div>

        <div class="cin-action-bar">
          <button type="button" class="cin-act-pill ${theater.danmakuOn ? 'active' : ''}" id="cin-act-dm">${SVG.msg}弹幕 ${theater.danmakuOn ? '开' : '关'}</button>
          <button type="button" class="cin-act-pill ${theater.showDmInput ? 'active' : ''}" id="cin-act-send-dm">发弹幕</button>
          <button type="button" class="cin-act-pill ${theater.skipIntroSec > 0 ? 'active' : ''}" id="cin-act-skip">${SVG.skip}跳片头 ${theater.skipIntroSec}s</button>
          <button type="button" class="cin-act-pill ${theater.sleepMode !== 'off' ? 'active' : ''}" id="cin-act-sleep">${SVG.clock}${sleepLabels[theater.sleepMode]}</button>
          <button type="button" class="cin-act-pill" id="cin-act-ext">${SVG.cast}外部播放</button>
          <button type="button" class="cin-act-pill" id="cin-act-copy">${SVG.copy}复制流</button>
        </div>

        ${theater.showDmInput ? `
          <form class="cin-dm-composer" id="cin-dm-form">
            <input type="text" id="cin-dm-input" placeholder="发一条弹幕飘过屏幕…" maxlength="45" autocomplete="off" />
            <button type="submit" class="cin-search-go" style="height:36px;padding:0 14px">发射</button>
          </form>
        ` : ''}

        <div class="cin-sec-head">
          <h3>播放线路</h3>
        </div>
        <div class="cin-line-strip">
          ${d.lines.map(l => `
            <button type="button" class="cin-line-pill ${l.need_parse ? 'is-cloud' : ''} ${l.key === theater.lineKey ? 'active' : ''}" data-cin-line="${esc(l.key)}">
              <i></i>${esc(l.label_show)} (${l.episode_count})
            </button>
          `).join('')}
        </div>

        <div class="cin-sec-head">
          <h3>选集 · 共 ${eps.length} 集</h3>
          <button type="button" class="cin-sec-more" id="cin-ep-order">${theater.epReversed ? '倒序排列' : '正序排列'}</button>
        </div>
        ${rangeCount > 1 ? `
          <div class="cin-ep-ranges">
            ${Array.from({ length: rangeCount }, (_, i) => {
              const a = theater.epReversed ? (eps.length - i * rangeSize) : (i * rangeSize + 1);
              const b = theater.epReversed ? Math.max(1, eps.length - (i + 1) * rangeSize + 1) : Math.min(eps.length, (i + 1) * rangeSize);
              return `<button type="button" class="cin-chip ${theater.epRangeIdx === i ? 'active' : ''}" data-ep-range="${i}">${a}-${b}</button>`;
            }).join('')}
          </div>
        ` : ''}
        <div class="cin-ep-grid">
          ${visibleEps.map(ep => `
            <button type="button" class="cin-ep-btn ${ep.index === theater.epIndex ? 'active' : ''}" data-cin-ep="${ep.index}">${esc(ep.name)}</button>
          `).join('')}
        </div>

        ${d.blurb ? `
          <div class="cin-sec-head">
            <h3>剧情简介</h3>
            <button type="button" class="cin-sec-more" id="cin-blurb-toggle">${theater.blurbExpanded ? '收起' : '展开'}</button>
          </div>
          <p class="cin-blurb-text">${esc(theater.blurbExpanded ? d.blurb : d.blurb.slice(0, 95) + (d.blurb.length > 95 ? '…' : ''))}</p>
        ` : ''}

        ${actors.length ? `
          <div class="cin-sec-head"><h3>主演</h3></div>
          <div class="cin-actor-chips">
            ${actors.map(a => `<button type="button" class="cin-actor-chip" data-cin-actor="${esc(a)}">${esc(a)}</button>`).join('')}
          </div>
        ` : ''}
      </div>

      <div id="cin-related-slot"></div>
    `;

    slot.querySelector('#cin-retry-stream')?.addEventListener('click', () => startEpisodePlayback(theater.epIndex, theater.lineKey, 0));
    slot.querySelector('#cin-ext-fallback')?.addEventListener('click', openInExternalPlayer);
    slot.querySelector('#cin-fav-btn')?.addEventListener('click', () => {
      const added = toggleFavoriteVod(d);
      showToast?.(added ? `已追剧收藏《${d.name}》` : `已取消追剧《${d.name}》`);
      renderTheaterBody();
    });
    slot.querySelector('#cin-act-dm')?.addEventListener('click', () => {
      theater.danmakuOn = !theater.danmakuOn;
      updateCinemaPrefs({ danmaku: theater.danmakuOn });
      if (!theater.danmakuOn) mountRoot?.querySelector('#cin-danmaku-layer')?.replaceChildren();
      renderTheaterBody();
    });
    slot.querySelector('#cin-act-send-dm')?.addEventListener('click', () => {
      theater.showDmInput = !theater.showDmInput;
      renderTheaterBody();
      if (theater.showDmInput) slot.querySelector('#cin-dm-input')?.focus();
    });
    slot.querySelector('#cin-dm-form')?.addEventListener('submit', e => {
      e.preventDefault();
      const inp = slot.querySelector('#cin-dm-input');
      const txt = inp?.value.trim();
      if (!txt) return;
      if (!theater.danmakuOn) {
        theater.danmakuOn = true;
        updateCinemaPrefs({ danmaku: true });
      }
      spawnDanmakuNode(mountRoot?.querySelector('#cin-danmaku-layer'), txt, '#38bdf8');
      inp.value = '';
      showToast?.('弹幕已发射');
    });
    slot.querySelector('#cin-act-skip')?.addEventListener('click', () => {
      const opts = [0, 60, 90, 120];
      theater.skipIntroSec = opts[(opts.indexOf(theater.skipIntroSec) + 1) % opts.length];
      updateCinemaPrefs({ skipIntroSec: theater.skipIntroSec });
      showToast?.(theater.skipIntroSec ? `已开启自动跳过片头 ${theater.skipIntroSec} 秒` : '已关闭跳过片头');
      renderTheaterBody();
    });
    slot.querySelector('#cin-act-sleep')?.addEventListener('click', cycleSleepTimer);
    slot.querySelector('#cin-act-ext')?.addEventListener('click', openInExternalPlayer);
    slot.querySelector('#cin-act-copy')?.addEventListener('click', async () => {
      if (!theater.playUrl) { showToast?.('当前流地址尚未就绪'); return; }
      try {
        await navigator.clipboard.writeText(theater.playUrl);
        showToast?.('已复制高清直链 m3u8 地址');
      } catch {
        showToast?.(theater.playUrl);
      }
    });
    slot.querySelectorAll('[data-cin-line]').forEach(btn => {
      btn.onclick = () => {
        const lk = btn.dataset.cinLine;
        const vid = mountRoot?.querySelector('#cin-video');
        const curSec = vid && Number.isFinite(vid.currentTime) ? vid.currentTime : 0;
        startEpisodePlayback(theater.epIndex, lk, curSec);
      };
    });
    slot.querySelector('#cin-ep-order')?.addEventListener('click', () => {
      theater.epReversed = !theater.epReversed;
      theater.epRangeIdx = 0;
      renderTheaterBody();
    });
    slot.querySelectorAll('[data-ep-range]').forEach(btn => {
      btn.onclick = () => {
        theater.epRangeIdx = Number(btn.dataset.epRange);
        renderTheaterBody();
      };
    });
    slot.querySelectorAll('[data-cin-ep]').forEach(btn => {
      btn.onclick = () => startEpisodePlayback(Number(btn.dataset.cinEp), theater.lineKey, 0);
    });
    slot.querySelector('#cin-blurb-toggle')?.addEventListener('click', () => {
      theater.blurbExpanded = !theater.blurbExpanded;
      renderTheaterBody();
    });
    slot.querySelectorAll('[data-cin-actor]').forEach(btn => {
      btn.onclick = () => {
        const actor = btn.dataset.cinActor;
        destroyPlayer(true);
        theater = null;
        executeSearch(actor);
      };
    });

    renderRelatedSlot();
  }

  function renderRelatedSlot() {
    const relSlot = mountRoot?.querySelector('#cin-related-slot');
    if (!relSlot || !theater?.related?.length) return;
    relSlot.innerHTML = `
      <section class="cin-shelf">
        <div class="cin-sec-head"><h3>猜你喜欢</h3></div>
        <div class="cin-hstrip">
          ${theater.related.map(it => posterCardHtml(it)).join('')}
        </div>
      </section>
    `;
    relSlot.querySelectorAll('[data-cin-open]').forEach(b => {
      b.onclick = () => openVod(Number(b.dataset.cinOpen));
    });
  }

  async function openInExternalPlayer() {
    if (!theater?.playUrl) {
      showToast?.('请等待视频地址解析完成');
      return;
    }
    const title = `${theater.detail?.name || '口袋影院'} ${theater.epName || ''}`.trim();
    if (hasNativeCinemaPlayer()) {
      try {
        await CinemaPlayer.openExternalPlayer({ url: theater.playUrl, title });
        return;
      } catch (e) {
        showToast?.(e?.message || '未找到外部播放器，已复制链接', true);
      }
    }
    try {
      await navigator.clipboard.writeText(theater.playUrl);
      showToast?.('已复制播放地址，可粘贴到 VLC / PotPlayer 打开');
    } catch {
      window.open(theater.playUrl, '_blank', 'noopener');
    }
  }

  function bindTheaterPlayerGestures() {
    const stage = mountRoot?.querySelector('#cin-stage');
    const vid = mountRoot?.querySelector('#cin-video');
    const hit = mountRoot?.querySelector('#cin-gesture-hit');
    const gBadge = mountRoot?.querySelector('#cin-gesture-badge');
    const spBadge = mountRoot?.querySelector('#cin-speed-pill');
    if (!stage || !vid || !hit) return;

    let tapTimer = null;
    let lastTapMs = 0;
    let holdTimer = null;
    let holding2x = false;
    let savedRate = 1;
    let badgeTimer = null;

    const flashGesture = text => {
      if (!gBadge) return;
      gBadge.textContent = text;
      gBadge.hidden = false;
      clearTimeout(badgeTimer);
      badgeTimer = setTimeout(() => { gBadge.hidden = true; }, 750);
    };

    hit.addEventListener('pointerdown', () => {
      if (theater?.locked) return;
      holding2x = false;
      holdTimer = setTimeout(() => {
        if (vid.paused) return;
        holding2x = true;
        savedRate = vid.playbackRate || 1;
        vid.playbackRate = 2.0;
        if (spBadge) spBadge.hidden = false;
      }, 380);
    });

    const releaseHold = () => {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      if (holding2x) {
        holding2x = false;
        vid.playbackRate = theater?.speed || savedRate || 1;
        if (spBadge) spBadge.hidden = true;
      }
    };

    hit.addEventListener('pointercancel', releaseHold);
    hit.addEventListener('pointerleave', releaseHold);
    hit.addEventListener('pointerup', e => {
      if (theater?.locked) {
        flashGesture('屏幕已锁定，点击左侧锁图标解锁');
        return;
      }
      const wasHold = holding2x;
      releaseHold();
      if (wasHold) return;

      const now = Date.now();
      const rect = hit.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);

      if (now - lastTapMs < 280) {
        clearTimeout(tapTimer);
        lastTapMs = 0;
        if (relX < 0.35) {
          vid.currentTime = Math.max(0, (vid.currentTime || 0) - 10);
          flashGesture('快退 10 秒');
        } else if (relX > 0.65) {
          vid.currentTime = Math.min(vid.duration || 99999, (vid.currentTime || 0) + 15);
          flashGesture('快进 15 秒');
        } else {
          if (vid.paused) { vid.play().catch(() => {}); flashGesture('继续播放'); }
          else { vid.pause(); flashGesture('已暂停'); }
        }
      } else {
        lastTapMs = now;
        tapTimer = setTimeout(() => {
          const hiding = !stage.classList.contains('hud-hidden');
          stage.classList.toggle('hud-hidden', hiding);
          if (!hiding) scheduleHudHide();
        }, 280);
      }
    });

    mountRoot.querySelector('#cin-hud-back')?.addEventListener('click', () => cinemaBack());
    mountRoot.querySelector('#cin-play-btn')?.addEventListener('click', () => {
      if (vid.paused) vid.play().catch(() => {});
      else vid.pause();
      scheduleHudHide();
    });
    mountRoot.querySelector('#cin-next-btn')?.addEventListener('click', () => {
      const line = getActiveLineObj();
      if (line && theater.epIndex + 1 < line.episodes.length) {
        startEpisodePlayback(theater.epIndex + 1, theater.lineKey, 0);
      }
    });
    const seek = mountRoot.querySelector('#cin-seek');
    if (seek) {
      const clearDrag = () => { delete seek.dataset.dragging; };
      seek.addEventListener('pointerdown', () => { seek.dataset.dragging = '1'; });
      seek.addEventListener('pointerup', clearDrag);
      seek.addEventListener('pointercancel', clearDrag);
      seek.addEventListener('blur', clearDrag);
      seek.addEventListener('change', () => {
        delete seek.dataset.dragging;
        vid.currentTime = Number(seek.value || 0);
        scheduleHudHide();
      });
    }
    const speeds = [0.75, 1, 1.25, 1.5, 2, 3];
    mountRoot.querySelector('#cin-speed-btn')?.addEventListener('click', e => {
      const next = speeds[(speeds.indexOf(theater.speed) + 1) % speeds.length];
      theater.speed = next;
      vid.playbackRate = next;
      updateCinemaPrefs({ speed: next });
      e.currentTarget.textContent = `${next}x`;
      flashGesture(`倍速 ${next}x`);
      scheduleHudHide();
    });
    mountRoot.querySelector('#cin-hud-dm-btn')?.addEventListener('click', e => {
      theater.danmakuOn = !theater.danmakuOn;
      updateCinemaPrefs({ danmaku: theater.danmakuOn });
      e.currentTarget.classList.toggle('active', theater.danmakuOn);
      if (!theater.danmakuOn) mountRoot.querySelector('#cin-danmaku-layer')?.replaceChildren();
      renderTheaterBody();
      scheduleHudHide();
    });
    mountRoot.querySelector('#cin-fs-btn')?.addEventListener('click', () => toggleFullscreen());
    mountRoot.querySelector('#cin-lock-fab')?.addEventListener('click', () => {
      theater.locked = !theater.locked;
      updateLockDom();
      flashGesture(theater.locked ? '已防误触锁屏' : '已解锁');
    });
    mountRoot.querySelector('#cin-fs-ep-btn')?.addEventListener('click', () => {
      theater.fsDrawerOpen = !theater.fsDrawerOpen;
      const dr = mountRoot.querySelector('#cin-fs-drawer');
      if (dr) dr.hidden = !theater.fsDrawerOpen;
    });
    mountRoot.querySelector('#cin-fs-drawer-close')?.addEventListener('click', () => {
      theater.fsDrawerOpen = false;
      const dr = mountRoot.querySelector('#cin-fs-drawer');
      if (dr) dr.hidden = true;
    });
    mountRoot.querySelector('#cin-hud-ext-btn')?.addEventListener('click', openInExternalPlayer);
  }

  function render() {
    if (!mountRoot) return;
    if (heroTimer) { clearInterval(heroTimer); heroTimer = null; }
    syncBodyClasses();

    if (viewStack === 'theater' && theater) {
      mountRoot.innerHTML = `
        <div class="cin-theater">
          <div class="cin-stage-wrap">
            <div class="cin-stage ${theater.fullscreen ? 'is-fullscreen' : ''}" id="cin-stage">
              <video class="cin-video" id="cin-video" playsinline webkit-playsinline preload="auto"></video>
              <div class="cin-danmaku-layer" id="cin-danmaku-layer"></div>
              <div class="cin-gesture-hit" id="cin-gesture-hit"></div>
              <div class="cin-gesture-badge" id="cin-gesture-badge" hidden></div>
              <div class="cin-speed-pill" id="cin-speed-pill" hidden>2.0x 快进中</div>
              <div class="cin-spinner" id="cin-spinner"><i></i><span id="cin-spinner-txt">正在解析直连高清流…</span></div>
              <button type="button" class="cin-lock-fab" id="cin-lock-fab" aria-label="锁屏防误触" hidden>${SVG.unlock}</button>
              <div class="cin-hud">
                <div class="cin-hud-top">
                  <button type="button" class="cin-hud-btn" id="cin-hud-back" aria-label="返回">${SVG.back}</button>
                  <span class="cin-hud-title" id="cin-hud-title">${esc(theater.detail?.name || '正在加载…')}</span>
                  <span class="cin-hud-meta" id="cin-hud-meta">${esc(theater.lineLabel || '直连')}</span>
                  <button type="button" class="cin-hud-btn" id="cin-hud-ext-btn" aria-label="外部播放器">${SVG.cast}</button>
                </div>
                <div class="cin-hud-bottom">
                  <div class="cin-seek-row">
                    <span class="cin-time" id="cin-cur-time">00:00</span>
                    <input type="range" class="cin-seek" id="cin-seek" min="0" max="100" value="0" aria-label="播放进度" />
                    <span class="cin-time" id="cin-dur-time">00:00</span>
                  </div>
                  <div class="cin-ctrl-row">
                    <div class="cin-ctrl-left">
                      <button type="button" class="cin-hud-btn" id="cin-play-btn" aria-label="播放暂停">${SVG.play}</button>
                      <button type="button" class="cin-hud-btn" id="cin-next-btn" aria-label="下一集" hidden>${SVG.next}</button>
                      <button type="button" class="cin-hud-btn ${theater.danmakuOn ? 'active' : ''}" id="cin-hud-dm-btn">弹</button>
                    </div>
                    <div class="cin-ctrl-right">
                      <button type="button" class="cin-hud-btn" id="cin-speed-btn">${theater.speed}x</button>
                      <button type="button" class="cin-hud-btn" id="cin-fs-ep-btn" hidden>${SVG.list}选集</button>
                      <button type="button" class="cin-hud-btn" id="cin-fs-btn" aria-label="全屏横屏">${theater.fullscreen ? SVG.min : SVG.max}</button>
                    </div>
                  </div>
                </div>
              </div>
              <aside class="cin-fs-drawer" id="cin-fs-drawer" hidden>
                <div class="card-row-between">
                  <strong>选集切换</strong>
                  <button type="button" class="cin-hud-btn" id="cin-fs-drawer-close">${SVG.x}</button>
                </div>
                <div class="cin-fs-ep-grid" id="cin-fs-ep-grid"></div>
              </aside>
            </div>
          </div>
          <div class="cin-theater-body" id="cin-theater-details"></div>
        </div>
      `;
      bindTheaterPlayerGestures();
      renderTheaterBody();
      return;
    }

    const contentHtml = viewStack === 'search'
      ? renderSearchHtml()
      : activeMode === 'home' ? renderDiscoverHtml()
        : activeMode === 'catalog' ? renderCatalogHtml()
          : activeMode === 'rank' ? renderRankHtml()
            : activeMode === 'library' ? renderLibraryHtml()
              : renderAiHtml();

    mountRoot.innerHTML = `
      <div class="cin-pane">
        <header class="cin-sticky-head">
          <div class="cin-topbar">
            <button type="button" class="cin-back-circle" id="cin-shell-back" aria-label="返回">${SVG.back}</button>
            <form class="cin-search-form" id="cin-search-form">
              ${SVG.search}
              <input type="search" id="cin-search-input" value="${esc(searchQuery)}" placeholder="搜索影片、剧集、主演…" autocomplete="off" />
              ${searchQuery ? `<button type="button" class="cin-search-clear" id="cin-search-clear" aria-label="清空">${SVG.x}</button>` : ''}
              <button type="submit" class="cin-search-go">搜索</button>
            </form>
            <button type="button" class="cin-cfg-btn" id="cin-open-cfg" aria-label="源站设置" title="源站设置">${SVG.sliders}</button>
          </div>

          ${viewStack !== 'search' ? `
            <nav class="cin-mode-tabs" aria-label="影院分区">
              <button type="button" class="${activeMode === 'home' ? 'active' : ''}" data-cin-mode="home">精选</button>
              <button type="button" class="${activeMode === 'catalog' ? 'active' : ''}" data-cin-mode="catalog">片库</button>
              <button type="button" class="${activeMode === 'rank' ? 'active' : ''}" data-cin-mode="rank">榜单</button>
              <button type="button" class="${activeMode === 'library' ? 'active' : ''}" data-cin-mode="library">追剧</button>
              <button type="button" class="${activeMode === 'ai' ? 'active' : ''}" data-cin-mode="ai">${SVG.sparkles}AI找片</button>
            </nav>
          ` : ''}
        </header>

        <div class="cin-body">
          ${contentHtml}
        </div>
      </div>
      ${renderSourceModalHtml()}
    `;

    bindBrowseEvents();
  }

  function bindBrowseEvents() {
    if (!mountRoot) return;
    mountRoot.querySelector('#cin-shell-back')?.addEventListener('click', () => {
      if (!cinemaBack()) {
        document.getElementById('tool-back')?.click();
      }
    });
    const searchInput = mountRoot.querySelector('#cin-search-input');
    mountRoot.querySelector('#cin-search-form')?.addEventListener('submit', e => {
      e.preventDefault();
      executeSearch(searchInput?.value || '');
    });
    searchInput?.addEventListener('focus', () => {
      if (viewStack !== 'search' && !searchQuery) {
        viewStack = 'search';
        render();
        mountRoot?.querySelector('#cin-search-input')?.focus();
      }
    });
    mountRoot.querySelector('#cin-search-clear')?.addEventListener('click', () => {
      searchQuery = '';
      viewStack = 'browse';
      render();
    });
    mountRoot.querySelector('#cin-exit-search')?.addEventListener('click', () => {
      searchQuery = '';
      viewStack = 'browse';
      render();
    });
    mountRoot.querySelector('#cin-open-cfg')?.addEventListener('click', () => {
      showSourceModal = true;
      render();
    });
    mountRoot.querySelector('#cin-src-close')?.addEventListener('click', () => {
      showSourceModal = false;
      render();
    });
    mountRoot.querySelector('#cin-src-modal')?.addEventListener('click', e => {
      if (e.target.id === 'cin-src-modal') { showSourceModal = false; render(); }
    });
    mountRoot.querySelector('#cin-src-reset')?.addEventListener('click', () => {
      setCinemaBaseUrl(DEFAULT_CINEMA_BASE);
      showSourceModal = false;
      homeData = null;
      showToast?.('已恢复默认影院源');
      loadHome(true);
    });
    mountRoot.querySelector('#cin-src-save')?.addEventListener('click', () => {
      const val = mountRoot.querySelector('#cin-src-input')?.value.trim();
      setCinemaBaseUrl(val || DEFAULT_CINEMA_BASE);
      showSourceModal = false;
      homeData = null;
      rankGroups = [];
      showToast?.('已保存源站并刷新片库');
      loadHome(true);
    });

    mountRoot.querySelectorAll('[data-cin-mode]').forEach(btn => {
      btn.onclick = () => {
        activeMode = btn.dataset.cinMode;
        viewStack = 'browse';
        if (activeMode === 'home' && !homeData) loadHome();
        else if (activeMode === 'catalog' && !catData.items.length) loadCatalog(true);
        else if (activeMode === 'rank' && !rankData.items.length) loadRankings();
        else render();
      };
    });

    mountRoot.querySelectorAll('[data-cin-open]').forEach(el => {
      el.onclick = e => {
        if (e.target.closest('[data-del-hist]')) return;
        openVod(Number(el.dataset.cinOpen));
      };
    });

    const banners = homeData?.banners || [];
    if (viewStack === 'browse' && activeMode === 'home' && banners.length > 1) {
      mountRoot.querySelectorAll('[data-cin-dot]').forEach(dot => {
        dot.onclick = e => {
          e.stopPropagation();
          heroIndex = Number(dot.dataset.cinDot);
          updateHeroDom();
        };
      });
      heroTimer = setInterval(() => {
        heroIndex = (heroIndex + 1) % banners.length;
        updateHeroDom();
      }, 4500);
    }

    mountRoot.querySelectorAll('[data-cin-more-type]').forEach(btn => {
      btn.onclick = () => {
        catFilter = {
          typeId: Number(btn.dataset.cinMoreType || 2),
          area: btn.dataset.cinMoreArea || '',
          year: '',
          order: 'hits',
          typeName: '',
          page: 1
        };
        activeMode = 'catalog';
        loadCatalog(true);
      };
    });

    mountRoot.querySelector('#cin-toggle-more-flt')?.addEventListener('click', () => {
      showExtraFilters = !showExtraFilters;
      render();
    });
    mountRoot.querySelectorAll('[data-cat-type]').forEach(b => {
      b.onclick = () => { catFilter.typeId = Number(b.dataset.catType); loadCatalog(true); };
    });
    mountRoot.querySelectorAll('[data-cat-order]').forEach(b => {
      b.onclick = () => { catFilter.order = b.dataset.catOrder; loadCatalog(true); };
    });
    mountRoot.querySelectorAll('[data-cat-area]').forEach(b => {
      b.onclick = () => { catFilter.area = b.dataset.catArea; loadCatalog(true); };
    });
    mountRoot.querySelectorAll('[data-cat-year]').forEach(b => {
      b.onclick = () => { catFilter.year = b.dataset.catYear; loadCatalog(true); };
    });
    mountRoot.querySelectorAll('[data-cat-tag]').forEach(b => {
      b.onclick = () => { catFilter.typeName = b.dataset.catTag; loadCatalog(true); };
    });
    mountRoot.querySelector('#cin-cat-more')?.addEventListener('click', () => {
      catFilter.page++;
      loadCatalog(false);
    });
    mountRoot.querySelector('#cin-retry-home')?.addEventListener('click', () => loadHome(true));
    mountRoot.querySelector('#cin-retry-cat')?.addEventListener('click', () => loadCatalog(true));
    mountRoot.querySelector('#cin-retry-rank')?.addEventListener('click', () => loadRankings(activeRankId, true));

    mountRoot.querySelectorAll('[data-rank-id]').forEach(b => {
      b.onclick = () => loadRankings(Number(b.dataset.rankId), true);
    });
    mountRoot.querySelector('#cin-rank-more')?.addEventListener('click', () => {
      rankData.page++;
      loadRankings(activeRankId, false);
    });

    mountRoot.querySelectorAll('[data-lib-sub]').forEach(b => {
      b.onclick = () => { libSubTab = b.dataset.libSub; render(); };
    });
    mountRoot.querySelectorAll('[data-del-hist]').forEach(b => {
      b.onclick = e => {
        e.stopPropagation();
        removeWatchHistory(Number(b.dataset.delHist));
        onBentoUpdate?.();
        render();
      };
    });
    mountRoot.querySelector('#cin-clear-hist')?.addEventListener('click', () => {
      clearAllWatchHistory();
      onBentoUpdate?.();
      showToast?.('已清空观影历史');
      render();
    });

    mountRoot.querySelector('#cin-clear-search')?.addEventListener('click', () => {
      clearSearchHistory();
      render();
    });
    mountRoot.querySelectorAll('[data-cin-quick-search]').forEach(b => {
      b.onclick = () => executeSearch(b.dataset.cinQuickSearch);
    });

    mountRoot.querySelector('#cin-ai-form')?.addEventListener('submit', e => {
      e.preventDefault();
      runAiConcierge(mountRoot.querySelector('#cin-ai-input')?.value || '');
    });
    mountRoot.querySelectorAll('[data-ai-preset]').forEach(b => {
      b.onclick = () => runAiConcierge(b.dataset.aiPreset);
    });
  }

  function updateHeroDom() {
    const hero = mountRoot?.querySelector('#cin-hero');
    if (!hero) return;
    const slides = hero.querySelectorAll('.cin-hero-slide');
    const dots = hero.querySelectorAll('[data-cin-dot]');
    slides.forEach((s, i) => s.classList.toggle('active', i === heroIndex));
    dots.forEach((d, i) => d.classList.toggle('active', i === heroIndex));
  }

  function renderCinema(root) {
    mountRoot = root;
    viewStack = 'browse';
    showSourceModal = false;
    window.removeEventListener('frame-background', onPageBackground);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('frame-background', onPageBackground);
    document.addEventListener('visibilitychange', onVisibilityChange);
    syncBodyClasses();
    render();
    if (activeMode === 'home' && !homeData) {
      loadHome(false);
    } else if (activeMode === 'catalog' && !catData.items.length) {
      loadCatalog(true);
    } else if (activeMode === 'rank' && !rankData.items.length) {
      loadRankings();
    }
  }

  return {
    renderCinema,
    unmountCinema,
    cinemaBack,
    openVodById: id => openVod(Number(id)),
    clearCache: clearCinemaCache
  };
}
