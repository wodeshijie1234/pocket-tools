import { buildRelayEndpoint, probeHttp, streamRelayChat } from './net-bridge.js';

const CACHE_KEY = 'pocket.github.aihot.cache.v1';
const SAVED_KEY = 'pocket.github.aihot.saved.v1';
const ZH_CACHE_KEY = 'pocket.github.aihot.zh.v1';
const RELAY_STORE_KEY = 'frame_relay_v1';
const CACHE_TTL_MS = 10 * 60 * 1000;

const TIMEFRAMES = [
  { id: 'daily', label: '今日新星', days: 3, hint: '近 72 小时新发布并快速飙升的 AI 项目' },
  { id: 'weekly', label: '本周飙升', days: 7, hint: '近 7 天新创建热度最高的 AI 开源项目' },
  { id: 'monthly', label: '本月爆款', days: 30, hint: '近 30 天全网刷屏的现象级 AI 项目' },
  { id: 'saved', label: '我的收藏', days: 0, hint: '已星标收藏的 GitHub AI 项目' }
];

const CATEGORIES = [
  { id: 'all', label: '全部 AI', query: '(ai OR llm OR agent OR mcp)' },
  { id: 'agent', label: 'Agent / MCP', query: '(agent OR mcp OR agentic OR workflow)' },
  { id: 'llm', label: '大模型 LLM', query: '(llm OR ollama OR deepseek OR transformer)' },
  { id: 'media', label: '图像 / 视频', query: '(comfyui OR diffusion OR multimodal OR video)' },
  { id: 'code', label: 'AI 编程', query: '(coding OR copilot OR codegen OR ide)' }
];

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isoDateDaysAgo(days) {
  const d = new Date(Date.now() - days * 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatStars(n) {
  const num = Number(n) || 0;
  if (num >= 10000) return (num / 1000).toFixed(1) + 'k';
  if (num >= 1000) return (num / 1000).toFixed(2).replace(/\.?0+$/, '') + 'k';
  return String(num);
}

function formatRelTime(iso) {
  if (!iso) return '';
  const diffMin = Math.max(1, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const h = Math.floor(diffMin / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  return `${d} 天前`;
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* ignore quota */ }
}

function getActiveRelayStation() {
  const state = readJson(RELAY_STORE_KEY, null) || readJson('frame_relay_studio_v1', null);
  if (!state || !Array.isArray(state.stations) || !state.stations.length) return null;
  const active = state.stations.find(s => s.id === state.activeStationId);
  if (active?.baseUrl && active?.apiKey) return active;
  return state.stations.find(s => s.baseUrl && s.apiKey) || null;
}

export function createGithubAiHotController({ showToast }) {
  let root = null;
  let timeframe = 'daily';
  let category = 'all';
  let loading = false;
  let errorMsg = '';
  let items = [];
  let updatedAt = 0;
  let cacheMap = readJson(CACHE_KEY, {});
  let zhCache = readJson(ZH_CACHE_KEY, {});
  if (!zhCache || typeof zhCache !== 'object') zhCache = {};
  let savedList = readJson(SAVED_KEY, []);
  if (!Array.isArray(savedList)) savedList = [];
  let aiNotes = {}; // repo full_name -> { loading, text, error }
  let translatingSet = new Set();

  function hasChinese(str) {
    return /[\u4e00-\u9fff]/.test(String(str || ''));
  }

  function getCachedZh(repo) {
    if (!repo?.description || repo.description === '暂无英文简介' || repo.description === '暂无简介') return '';
    if (hasChinese(repo.description)) return '';
    const entry = zhCache[repo.full_name];
    return entry && entry.en === repo.description ? entry.zh : '';
  }

  function saveZhEntry(fullName, en, zh) {
    if (!zh || !zh.trim()) return;
    zhCache[fullName] = { en, zh: zh.trim(), ts: Date.now() };
    const keys = Object.keys(zhCache);
    if (keys.length > 200) {
      keys.sort((a, b) => (zhCache[a]?.ts || 0) - (zhCache[b]?.ts || 0))
        .slice(0, keys.length - 200)
        .forEach(k => delete zhCache[k]);
    }
    writeJson(ZH_CACHE_KEY, zhCache);
  }

  function patchZhDom(fullName, zhText) {
    if (!root || !zhText) return;
    const el = root.querySelector(`[data-zh-for="${CSS.escape(fullName)}"]`);
    if (el) {
      el.textContent = zhText;
      el.classList.remove('is-pending');
      el.hidden = false;
    }
  }

  async function translateSingleFree(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 480);
    if (!clean) return '';
    // Primary: Youdao Mobile translate (fast, China-accessible, no 429; uses Vite dev proxy in PC preview, direct NetProbe in Android APK)
    try {
      const ydUrl = (import.meta.env?.DEV && !window.Capacitor?.PluginHeaders?.some(p => p.name === 'NetProbe'))
        ? `${location.origin}/__translate_yd`
        : 'https://m.youdao.com/translate';
      const r1 = await probeHttp({
        url: ydUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `inputtext=${encodeURIComponent(clean)}&type=EN2ZH_CN`,
        timeoutMs: 6000
      });
      if (r1?.ok && r1.body) {
        const m = r1.body.match(/<ul[^>]*id=["']translateResult["'][^>]*>[\s\S]*?<li[^>]*>([\s\S]*?)<\/li>/i);
        const t = m ? m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim() : '';
        if (t && hasChinese(t)) return t;
      }
    } catch { /* fallback */ }
    // Backup 1: MyMemory free API
    try {
      const u2 = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=en|zh-CN&de=pockettools@users.noreply.github.com`;
      const r2 = await probeHttp({ url: u2, method: 'GET', timeoutMs: 5000 });
      if (r2?.ok && r2.body) {
        const parsed = JSON.parse(r2.body);
        const t = parsed?.responseData?.translatedText || '';
        if (t && hasChinese(t) && !t.includes('MYMEMORY WARNING') && !t.includes('QUERY LENGTH LIMIT')) {
          return t.trim();
        }
      }
    } catch { /* fallback */ }
    // Backup 2: Google Translate free endpoint
    try {
      const u3 = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=${encodeURIComponent(clean)}`;
      const r3 = await probeHttp({ url: u3, method: 'GET', timeoutMs: 3500 });
      if (r3?.ok && r3.body) {
        const parsed = JSON.parse(r3.body);
        const joined = Array.isArray(parsed?.[0]) ? parsed[0].map(seg => seg?.[0] || '').join('') : '';
        if (joined && hasChinese(joined)) return joined.trim();
      }
    } catch { /* ignore */ }
    return '';
  }

  async function autoTranslateList(list, onProgress) {
    if (typeof window.__mockGithubTranslate === 'function') {
      for (const r of list) {
        if (!r?.description || hasChinese(r.description) || getCachedZh(r)) continue;
        const zh = await window.__mockGithubTranslate(r);
        if (zh) {
          saveZhEntry(r.full_name, r.description, zh);
          patchZhDom(r.full_name, zh);
        }
      }
      onProgress?.();
      return;
    }

    const pending = list.filter(r =>
      r?.description &&
      r.description !== '暂无英文简介' &&
      r.description !== '暂无简介' &&
      !hasChinese(r.description) &&
      !getCachedZh(r) &&
      !translatingSet.has(r.full_name)
    );
    if (!pending.length) return;
    pending.forEach(r => translatingSet.add(r.full_name));

    try {
      // Strictly free translation channels, 3 concurrent workers for fast progressive paint
      let cursor = 0;
      const workerCount = Math.min(3, pending.length);
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (cursor < pending.length) {
          const repo = pending[cursor++];
          const zh = await translateSingleFree(repo.description);
          if (zh) {
            saveZhEntry(repo.full_name, repo.description, zh);
            patchZhDom(repo.full_name, zh);
            onProgress?.();
          } else if (root) {
            const el = root.querySelector(`[data-zh-for="${CSS.escape(repo.full_name)}"]`);
            if (el && el.classList.contains('is-pending')) el.hidden = true;
          }
        }
      }));
    } finally {
      pending.forEach(r => translatingSet.delete(r.full_name));
    }
  }

  function cacheKey(tf = timeframe, cat = category) {
    return `${tf}:${cat}`;
  }

  function isSaved(fullName) {
    return savedList.some(r => r.full_name === fullName);
  }

  function toggleSave(repo) {
    if (isSaved(repo.full_name)) {
      savedList = savedList.filter(r => r.full_name !== repo.full_name);
      showToast('已移出收藏');
    } else {
      savedList = [{ ...repo, savedAt: Date.now() }, ...savedList].slice(0, 60);
      showToast('已收藏该开源项目');
    }
    writeJson(SAVED_KEY, savedList);
    renderIfMounted();
  }

  async function fetchRanking(force = false) {
    if (timeframe === 'saved') {
      items = savedList;
      errorMsg = '';
      renderIfMounted();
      return;
    }

    const key = cacheKey();
    const cached = cacheMap[key];
    if (!force && cached && Array.isArray(cached.items) && cached.items.length && (Date.now() - cached.ts < CACHE_TTL_MS)) {
      items = cached.items;
      updatedAt = cached.ts;
      errorMsg = '';
      renderIfMounted();
      void autoTranslateList(items);
      return;
    }

    loading = true;
    errorMsg = '';
    renderIfMounted();

    const tfObj = TIMEFRAMES.find(t => t.id === timeframe) || TIMEFRAMES[0];
    const catObj = CATEGORIES.find(c => c.id === category) || CATEGORIES[0];
    const sinceDate = isoDateDaysAgo(tfObj.days);
    const q = `${catObj.query} created:>=${sinceDate}`;
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=25`;

    try {
      let res;
      if (typeof window.__mockGithubAiHot === 'function') {
        res = await window.__mockGithubAiHot({ timeframe, category, url });
      } else {
        res = await probeHttp({
          url,
          method: 'GET',
          headers: { 'Accept': 'application/vnd.github+json' },
          timeoutMs: 15000
        });
      }

      if (!res?.ok) {
        if (cached?.items?.length) {
          items = cached.items;
          updatedAt = cached.ts;
          errorMsg = res?.status === 403
            ? 'GitHub 接口触发频率限制，当前展示最近缓存榜单，请 1 分钟后再试'
            : `刷新失败 (${res?.error || 'HTTP ' + (res?.status || 0)})，已保留上次缓存`;
        } else {
          items = [];
          errorMsg = res?.status === 403
            ? 'GitHub 公开接口暂时限流，请 1 分钟后点击右上角刷新'
            : `获取榜单失败：${res?.error || '请检查网络连接后重试'}`;
        }
        return;
      }

      const parsed = typeof res.body === 'string' ? JSON.parse(res.body) : res.body;
      const list = Array.isArray(parsed?.items) ? parsed.items : [];
      const normalized = list.map(r => ({
        id: r.id,
        full_name: r.full_name,
        name: r.name,
        owner: r.owner?.login || '',
        avatar: r.owner?.avatar_url || '',
        description: r.description || '暂无英文简介',
        stars: r.stargazers_count || 0,
        forks: r.forks_count || 0,
        language: r.language || '',
        topics: Array.isArray(r.topics) ? r.topics.slice(0, 4) : [],
        created_at: r.created_at || '',
        pushed_at: r.pushed_at || '',
        html_url: r.html_url || `https://github.com/${r.full_name}`
      }));

      items = normalized;
      updatedAt = Date.now();
      cacheMap[key] = { ts: updatedAt, items: normalized };
      // Trim cache to latest 12 buckets
      const keys = Object.keys(cacheMap);
      if (keys.length > 12) {
        keys.sort((a, b) => (cacheMap[a]?.ts || 0) - (cacheMap[b]?.ts || 0))
          .slice(0, keys.length - 12)
          .forEach(k => delete cacheMap[k]);
      }
      writeJson(CACHE_KEY, cacheMap);
      void autoTranslateList(normalized);
    } catch (err) {
      errorMsg = '解析榜单数据失败：' + (err?.message || '网络异常');
    } finally {
      loading = false;
      renderIfMounted();
    }
  }

  async function summarizeWithAi(repo) {
    const station = getActiveRelayStation();
    if (!station) {
      aiNotes[repo.full_name] = { loading: false, text: '', error: '尚未配置中转站 API 地址与 Key，请先在底部「对话」页配置后再试。' };
      showToast('请先在底部「对话」页配置中转站地址与 API Key', true);
      renderIfMounted();
      return;
    }
    if (aiNotes[repo.full_name]?.loading) return;
    aiNotes[repo.full_name] = { loading: true, text: '', error: '' };
    renderIfMounted();

    try {
      const endpoint = buildRelayEndpoint(station.baseUrl, '/chat/completions');
      const prompt = `用精炼的中文（不超过 90 字，分 2 句）介绍这个 GitHub 热门 AI 开源项目：
项目名：${repo.full_name}
主要语言：${repo.language || '未知'}
Stars：${repo.stars}
标签：${(repo.topics || []).join(', ')}
英文简介：${repo.description}
要求：第一句说明它解决什么问题，第二句说明核心亮点或适合什么场景使用。`;

      const task = streamRelayChat({
        url: endpoint,
        apiKey: station.apiKey,
        timeoutMs: 30000,
        payload: {
          model: station.activeModel || 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 220,
          temperature: 0.4,
          stream: true
        },
        onDelta(delta) {
          if (delta?.fullText) {
            aiNotes[repo.full_name] = { loading: true, text: delta.fullText, error: '' };
            const box = root?.querySelector(`[data-ai-box="${CSS.escape(repo.full_name)}"]`);
            if (box) box.textContent = delta.fullText;
          }
        }
      });

      const res = await task.promise;
      if (!res?.ok) throw new Error(res?.error || `HTTP ${res?.status || 0}`);
      const content = String(res.text || aiNotes[repo.full_name]?.text || '').trim();
      if (!content) throw new Error('模型未返回有效文本');
      aiNotes[repo.full_name] = { loading: false, text: content, error: '' };
    } catch (err) {
      aiNotes[repo.full_name] = { loading: false, text: '', error: err?.message || 'AI 速读失败' };
      showToast('AI 速读失败：' + (err?.message || '请检查中转站配置'), true);
    } finally {
      renderIfMounted();
    }
  }

  function renderIfMounted() {
    if (root) renderAiHot(root);
  }

  function renderAiHot(container) {
    root = container;
    const tfObj = TIMEFRAMES.find(t => t.id === timeframe) || TIMEFRAMES[0];
    const displayList = timeframe === 'saved' ? savedList : items;
    const hasRelay = Boolean(getActiveRelayStation());

    container.innerHTML = `
      <div class="tool-pane aihot-pane">
        <div class="seg-tabs" role="tablist" aria-label="热榜时间维度">
          ${TIMEFRAMES.map(t => `
            <button type="button" class="${timeframe === t.id ? 'active' : ''}" data-hot-tf="${t.id}">
              ${t.label}${t.id === 'saved' && savedList.length ? ` (${savedList.length})` : ''}
            </button>
          `).join('')}
        </div>

        ${timeframe !== 'saved' ? `
          <div class="tool-card aihot-filter-card">
            <div class="card-row-between">
              <span class="sec-label">${esc(tfObj.hint)}</span>
              <button type="button" class="mini-pill" id="aihot-refresh-btn" ${loading ? 'disabled' : ''}>${loading ? '拉取中…' : '刷新榜单'}</button>
            </div>
            <div class="aihot-cats" role="group" aria-label="AI 细分赛道">
              ${CATEGORIES.map(c => `
                <button type="button" class="selectable-chip ${category === c.id ? 'on' : ''}" data-hot-cat="${c.id}">${c.label}</button>
              `).join('')}
            </div>
            ${updatedAt ? `<p class="muted-note aihot-updated">更新时间：${new Date(updatedAt).toLocaleTimeString('zh-CN', { hour12: false })} · 共 ${displayList.length} 个热门项目</p>` : ''}
            ${errorMsg ? `<p class="dy-error-note" role="alert">${esc(errorMsg)}</p>` : ''}
          </div>
        ` : ''}

        <div class="aihot-list">
          ${loading && !displayList.length ? `
            <div class="tool-card aihot-loading">
              <strong>正在实时拉取 GitHub AI 热榜…</strong>
              <p class="muted-note">正在按 Stars 增速聚合最热开源项目</p>
            </div>
          ` : displayList.length === 0 ? `
            <div class="relay-empty-card">
              <div class="relay-empty-badge">${timeframe === 'saved' ? '我的开源收藏夹' : 'GitHub 实时热榜'}</div>
              <h3>${timeframe === 'saved' ? '还没有收藏项目' : '暂时没有拉取到项目'}</h3>
              <p>${timeframe === 'saved' ? '在热榜里点一下「收藏」，感兴趣的 AI 开源项目就会留在这里方便回看。' : '点击上方「刷新榜单」重新连接 GitHub 获取今日 AI 热门仓库。'}</p>
            </div>
          ` : displayList.map((repo, idx) => {
            const rank = idx + 1;
            const note = aiNotes[repo.full_name];
            const saved = isSaved(repo.full_name);
            return `
              <article class="tool-card aihot-repo-card">
                <div class="aihot-repo-head">
                  <span class="aihot-rank ${rank <= 3 && timeframe !== 'saved' ? 'top-' + rank : ''}">#${rank}</span>
                  <div class="aihot-repo-title">
                    <strong>${esc(repo.name)}</strong>
                    <small>${esc(repo.owner)}</small>
                  </div>
                  <span class="aihot-stars" title="Stars 数量">★ ${formatStars(repo.stars)}</span>
                </div>

                <p class="aihot-desc">${esc(repo.description)}</p>
                ${(() => {
                  const zh = getCachedZh(repo);
                  const needZh = repo.description && repo.description !== '暂无英文简介' && repo.description !== '暂无简介' && !hasChinese(repo.description);
                  if (!needZh) return '';
                  return `<p class="aihot-desc-zh ${zh ? '' : 'is-pending'}" data-zh-for="${esc(repo.full_name)}" ${zh || translatingSet.has(repo.full_name) ? '' : 'hidden'}>${zh ? esc(zh) : '正在翻译中文简介…'}</p>`;
                })()}

                ${note ? `
                  <div class="aihot-ai-box ${note.error ? 'is-err' : ''}" data-ai-box="${esc(repo.full_name)}">
                    ${note.text ? esc(note.text) : note.loading ? '正在调用你的中转站生成中文速读…' : esc(note.error)}
                  </div>
                ` : ''}

                <div class="aihot-meta-row">
                  ${repo.language ? `<span class="dy-chip">${esc(repo.language)}</span>` : ''}
                  <span class="dy-chip">Forks ${formatStars(repo.forks)}</span>
                  ${repo.created_at ? `<span class="dy-chip">创建于 ${formatRelTime(repo.created_at)}</span>` : ''}
                  ${(repo.topics || []).slice(0, 2).map(tp => `<span class="dy-chip topic">#${esc(tp)}</span>`).join('')}
                </div>

                <div class="aihot-actions">
                  <a class="mini-pill" href="${esc(repo.html_url)}" target="_blank" rel="noopener noreferrer">打开 GitHub</a>
                  <button type="button" class="mini-pill" data-hot-copy="${esc(repo.html_url)}">复制链接</button>
                  <button type="button" class="mini-pill ${saved ? 'active-auto' : ''}" data-hot-save="${esc(repo.full_name)}">${saved ? '已收藏' : '收藏'}</button>
                  <button type="button" class="mini-pill" data-hot-ai="${esc(repo.full_name)}" ${note?.loading ? 'disabled' : ''} title="${hasRelay ? '用你的中转站 AI 中文解读' : '需先配置中转站 API'}">AI 速读</button>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      </div>
    `;

    bindEvents(container, displayList);
  }

  function bindEvents(container, displayList) {
    container.querySelectorAll('[data-hot-tf]').forEach(btn => {
      btn.onclick = () => {
        timeframe = btn.dataset.hotTf;
        fetchRanking(false);
      };
    });

    container.querySelectorAll('[data-hot-cat]').forEach(btn => {
      btn.onclick = () => {
        category = btn.dataset.hotCat;
        fetchRanking(false);
      };
    });

    container.querySelector('#aihot-refresh-btn')?.addEventListener('click', () => {
      fetchRanking(true);
    });

    container.querySelectorAll('[data-hot-copy]').forEach(btn => {
      btn.onclick = async () => {
        const u = btn.dataset.hotCopy;
        if (u) {
          await navigator.clipboard?.writeText(u).catch(() => {});
          showToast('已复制 GitHub 仓库链接');
        }
      };
    });

    container.querySelectorAll('[data-hot-save]').forEach(btn => {
      btn.onclick = () => {
        const repo = displayList.find(r => r.full_name === btn.dataset.hotSave);
        if (repo) toggleSave(repo);
      };
    });

    container.querySelectorAll('[data-hot-ai]').forEach(btn => {
      btn.onclick = () => {
        const repo = displayList.find(r => r.full_name === btn.dataset.hotAi);
        if (repo) summarizeWithAi(repo);
      };
    });
  }

  function mountAiHot(container) {
    root = container;
    renderAiHot(container);
    if (timeframe !== 'saved') {
      fetchRanking(false).then(() => {
        if (items.length) void autoTranslateList(items);
      });
    } else if (savedList.length) {
      void autoTranslateList(savedList);
    }
  }

  async function loadTopPreview(limit = 3, onTranslated) {
    const enrich = arr => arr.slice(0, limit).map(r => ({ ...r, zhDescription: getCachedZh(r) }));
    const key = 'daily:all';
    const cached = cacheMap[key];
    if (cached && Array.isArray(cached.items) && cached.items.length && (Date.now() - cached.ts < CACHE_TTL_MS)) {
      const top = cached.items.slice(0, limit);
      void autoTranslateList(top, () => onTranslated?.(enrich(top)));
      return { items: enrich(top), ts: cached.ts, ok: true };
    }
    const sinceDate = isoDateDaysAgo(3);
    const q = `${CATEGORIES[0].query} created:>=${sinceDate}`;
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=10`;
    try {
      let res;
      if (typeof window.__mockGithubAiHot === 'function') {
        res = await window.__mockGithubAiHot({ timeframe: 'daily', category: 'all', url });
      } else {
        res = await probeHttp({
          url,
          method: 'GET',
          headers: { 'Accept': 'application/vnd.github+json' },
          timeoutMs: 12000
        });
      }
      if (!res?.ok) {
        if (cached?.items?.length) return { items: enrich(cached.items), ts: cached.ts, ok: true };
        return { items: [], ts: 0, ok: false };
      }
      const parsed = typeof res.body === 'string' ? JSON.parse(res.body) : res.body;
      const list = Array.isArray(parsed?.items) ? parsed.items : [];
      const normalized = list.map(r => ({
        id: r.id,
        full_name: r.full_name,
        name: r.name,
        owner: r.owner?.login || '',
        avatar: r.owner?.avatar_url || '',
        description: r.description || '暂无简介',
        stars: r.stargazers_count || 0,
        forks: r.forks_count || 0,
        language: r.language || '',
        topics: Array.isArray(r.topics) ? r.topics.slice(0, 4) : [],
        created_at: r.created_at || '',
        pushed_at: r.pushed_at || '',
        html_url: r.html_url || `https://github.com/${r.full_name}`
      }));
      cacheMap[key] = { ts: Date.now(), items: normalized };
      writeJson(CACHE_KEY, cacheMap);
      const top = normalized.slice(0, limit);
      void autoTranslateList(top, () => onTranslated?.(enrich(top)));
      return { items: enrich(top), ts: cacheMap[key].ts, ok: true };
    } catch {
      if (cached?.items?.length) return { items: enrich(cached.items), ts: cached.ts, ok: true };
      return { items: [], ts: 0, ok: false };
    }
  }

  return {
    renderAiHot: mountAiHot,
    loadTopPreview,
    unmountAiHot() {
      root = null;
    }
  };
}
