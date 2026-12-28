import { decryptVaultPayload, encryptVaultPayload } from './crypto-vault.js';
import { encodeQrMatrix, renderQrToCanvas, splitTextForQrStream } from './qr-encode.js';
import { playScoreTick } from './sound-engine.js';
import {bindChoices,bindDate,confirmAction} from './tool-dialogs.js';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Share } from '@capacitor/share';

const QrImage = registerPlugin('QrImage');
const DAYS_KEY = 'frame_days_v1';
const SCORE_KEY = 'frame_score_v1';
const VAULT_KEY = 'frame_aes_vault_v1';

function uid(p = 'x') {
  return p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readStore(key, fallback) {
  try {
    const r = localStorage.getItem(key);
    return r ? JSON.parse(r) : fallback;
  } catch {
    return fallback;
  }
}

function calcDayDiff(dateStr, repeat = 'none') {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length !== 3 || !parts[0]) return { days: 0, isPast: false, nextLabel: dateStr };
  const [y, m, d] = parts;

  if (repeat === 'monthly') {
    const clampDay = (yr, mo, day) => Math.min(day, new Date(yr, mo + 1, 0).getDate());
    let target = new Date(today.getFullYear(), today.getMonth(), clampDay(today.getFullYear(), today.getMonth(), d));
    if (target < today) {
      const nm = today.getMonth() + 1;
      const ny = today.getFullYear() + Math.floor(nm / 12);
      target = new Date(ny, nm % 12, clampDay(ny, nm % 12, d));
    }
    const diff = Math.round((target - today) / 86400000);
    return {
      days: diff,
      isPast: false,
      nextLabel: `每月 ${d} 日`
    };
  }

  if (repeat === 'yearly') {
    const clampDay = (yr, mo, day) => Math.min(day, new Date(yr, mo, 0).getDate());
    let target = new Date(today.getFullYear(), m - 1, clampDay(today.getFullYear(), m, d));
    if (target < today) {
      target = new Date(today.getFullYear() + 1, m - 1, clampDay(today.getFullYear() + 1, m, d));
    }
    const diff = Math.round((target - today) / 86400000);
    return {
      days: diff,
      isPast: false,
      nextLabel: `每年 ${m}月${d}日`
    };
  }

  const target = new Date(today);
  target.setFullYear(y, m - 1, d);
  const diff = Math.round((target - today) / 86400000);
  return {
    days: Math.abs(diff),
    isPast: diff < 0,
    isToday: diff === 0,
    nextLabel: `${y}.${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')}`
  };
}

export function createLifeToolsController({ showToast, onBentoUpdate }) {
  function writeStore(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; }
    catch {
      showToast('存储空间不足，最新修改未能保存。请释放空间后重试。', true);
      return false;
    }
  }
  // ---------------- 1. Anniversary & Countdown (#8) ----------------
  let daysList = readStore(DAYS_KEY, readStore('frame_days_cards_v1', []));
  if (!Array.isArray(daysList)) daysList = [];
  let showDayForm = false;
  let editingDay = null;

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pocket-days-updated', () => {
      const fresh = readStore(DAYS_KEY, []);
      if (Array.isArray(fresh)) {
        daysList = fresh;
        onBentoUpdate?.();
      }
    });
  }

  function commitDays(next) {
    if (!writeStore(DAYS_KEY,next)) return false;
    daysList=next;
    onBentoUpdate?.();
    return true;
  }

  // ---------------- 2. Scoreboard (#13) ----------------
  let scoreState = Object.assign({
    players: [
      { id: 'p1', name: '东家', score: 0 },
      { id: 'p2', name: '南家', score: 0 },
      { id: 'p3', name: '西家', score: 0 },
      { id: 'p4', name: '北家', score: 0 }
    ],
    logs: []
  }, readStore(SCORE_KEY, readStore('frame_scoreboard_v1', {})));
  if (!Array.isArray(scoreState.players) || scoreState.players.length < 2) {
    scoreState.players = ['东家','南家','西家','北家'].map(name => ({id:uid('p'),name,score:0}));
    scoreState.logs = [];
  }
  if (!Array.isArray(scoreState.logs)) scoreState.logs = [];
  let showRoundModal = false;

  // Encrypted vault
  let vaultEnvelope = readStore(VAULT_KEY, null);
  let unlockedPassword = '';
  let unlockedItems = null; // null when locked
  let showVaultItemAdd = false;
  let editingSecret = null;
  let vaultRevision = 0;

  function lockVault() {
    vaultRevision++;
    unlockedItems = null;
    unlockedPassword = '';
    editingSecret = null;
    showVaultItemAdd = false;
  }

  async function commitVault(container, password, items) {
    const revision = ++vaultRevision;
    try {
      const {salt, iv, ct} = await encryptVaultPayload(password, items);
      if (revision !== vaultRevision) return;
      const envelope = {salt, iv, ct};
      localStorage.setItem(VAULT_KEY, JSON.stringify(envelope));
      vaultEnvelope = envelope;
      unlockedItems = items;
      unlockedPassword = password;
      editingSecret = null;
      showVaultItemAdd = false;
      onBentoUpdate?.();
      renderVault(container);
      showToast('暗盒已加密保存');
    } catch {
      showToast('保存失败，请检查可用存储空间后重试', true);
    }
  }

  async function copyValue(value, label) {
    try {
      await navigator.clipboard.writeText(value);
      showToast(label);
    } catch { showToast('复制失败，请检查剪贴板权限', true); }
  }

  // ---------------- 5. Cross-Screen QR Stream (#72) ----------------
  let qrTab = 'stream';
  let qrText = '';
  let qrTheme = 'light';
  let qrFps = 1.5;
  let qrFrameIdx = 0;
  let qrPlaying = true;
  let qrTimer = null;
  let wifiSsid = '';
  let wifiPass = '';
  let wifiEnc = 'WPA';

  function getBentoSummaries() {
    const enrichedDays = daysList.map(it => ({ ...it, calc: calcDayDiff(it.date, it.repeat) }));
    const pinned = enrichedDays.find(it => it.pinned) || enrichedDays.sort((a,b) => a.calc.days - b.calc.days)[0];
    const daySummary = pinned
      ? `${Array.from(pinned.title).slice(0, 5).join('')} · ${pinned.calc.days === 0 ? '就在今天' : (pinned.calc.isPast ? `已 ${pinned.calc.days} 天` : `剩 ${pinned.calc.days} 天`)}`
      : '添加重要日子';

    const lead = scoreState.players.reduce((a,b) => a.score >= b.score ? a : b);
    const scoreSummary = scoreState.logs.length ? `${lead.name.slice(0,5)} · ${lead.score} 分` : '麻将 · 斗地主 · 桌游';
    return { daySummary, scoreSummary };
  }

  // ==================== RENDER: #8 COUNTDOWN & ANNIVERSARY ====================
  function sortedDays() {
    return daysList.map(it => ({ ...it, calc: calcDayDiff(it.date, it.repeat) }))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || a.calc.days - b.calc.days);
  }

  function refreshDays(container) {
    const items=sortedDays(), hero=items[0];
    const heading=container.querySelector('.days-hero');
    if (heading && hero) {
      heading.className='days-hero tone-'+(hero.tone || 'champagne');
      heading.querySelector('.days-tag').textContent=hero.calc.days===0 ? '今日达成' : hero.calc.isPast ? '已经走过' : '倒数计时';
      heading.querySelector('.days-date-sub').textContent=hero.calc.nextLabel;
      heading.querySelector('h2').textContent=hero.title;
      heading.querySelector('.days-giant-num strong').textContent=hero.calc.days;
      heading.querySelector('.days-giant-num span').textContent=hero.calc.days===0 ? 'TODAY' : 'DAYS';
    }
    const grid=container.querySelector('.days-grid');
    if (!grid) return;
    const tiles=new Map(Array.from(grid.children,tile=>[tile.dataset.dayId,tile]));
    items.forEach((item,index)=>{
      const tile=tiles.get(item.id);
      if (!tile) return;
      tile.querySelector('.day-tile-num span').textContent=item.calc.days===0 ? '今天' : item.calc.isPast ? '已' : '剩';
      tile.querySelector('.day-tile-num b').textContent=item.calc.days;
      tile.querySelector('.day-tile-foot').textContent=item.calc.nextLabel;
      if (grid.children[index]!==tile) grid.insertBefore(tile,grid.children[index] || null);
    });
  }

  function renderDays(container) {
    const items=sortedDays();
    const hero = items[0];

    container.innerHTML = `
      <div class="tool-pane">
        ${hero ? `
          <article class="days-hero tone-${esc(hero.tone || 'champagne')}">
            <div class="card-row-between">
              <span class="days-tag">${hero.calc.days === 0 ? '今日达成' : hero.calc.isPast ? '已经走过' : '倒数计时'}</span>
              <span class="days-date-sub">${esc(hero.calc.nextLabel)}</span>
            </div>
            <h2>${esc(hero.title)}</h2>
            <div class="days-giant-num">
              <strong>${hero.calc.days}</strong>
              <span>${hero.calc.days === 0 ? 'TODAY' : 'DAYS'}</span>
            </div>
          </article>
        ` : ''}

        <div class="card-row-between section-bar">
          <span class="sec-label">全部日子 (${items.length})</span>
          <button type="button" class="accent-sm" id="days-open-add">${showDayForm ? '收起' : '+ 新增日子'}</button>
        </div>

        ${!hero && !showDayForm ? '<div class="relay-empty-card"><h3>记下第一个日子</h3><p>选一个过去的日期累计天数，或设置下个生日的倒计时。</p></div>' : ''}
        ${showDayForm ? `
          <form class="tool-card field-stack" id="days-add-form">
            <label class="field-group">
              <span>事件标题</span>
              <input type="text" id="day-title-inp" required placeholder="例如：生日、纪念日或续费日" />
            </label>
            <div class="two-col-fields">
              <label class="field-group">
                <span>目标日期</span>
                <button type="button" id="day-date-inp" class="choice-trigger" aria-haspopup="dialog"></button>
              </label>
              <label class="field-group">
                <span>循环规则</span>
                <select id="day-repeat-inp">
                  <option value="none">不重复</option>
                  <option value="monthly">每月重复</option>
                  <option value="yearly">每年重复</option>
                </select>
              </label>
            </div>
            <div class="two-col-fields">
              <label class="field-group">
                <span>流光色调</span>
                <select id="day-tone-inp">
                  <option value="champagne">香槟暖金</option>
                  <option value="iris">暮光星紫</option>
                  <option value="coral">落日珊瑚</option>
                  <option value="emerald">极光翡翠</option>
                </select>
              </label>
              <label class="field-group switch-inline">
                <input type="checkbox" id="day-pin-inp" />
                <span>首页置顶</span>
              </label>
            </div>
            <button type="submit" class="accent-sm">保存日子</button>
          </form>
        ` : ''}

        <div class="days-grid">
          ${items.map(it => `
            <article class="day-tile tone-${esc(it.tone || 'champagne')}" data-day-id="${esc(it.id)}">
              <div class="card-row-between">
                <strong>${esc(it.title)}</strong>
                <div class="inline-btns">
                  <button type="button" class="text-btn" data-pin-day="${esc(it.id)}">${it.pinned ? '已顶' : '置顶'}</button>
                  <button type="button" class="text-btn" data-edit-day="${esc(it.id)}">编辑</button>
                  <button type="button" class="text-btn danger" data-del-day="${esc(it.id)}">删除</button>
                </div>
              </div>
              <div class="day-tile-num">
                <span>${it.calc.days === 0 ? '今天' : (it.calc.isPast ? '已' : '剩')}</span>
                <b>${it.calc.days === 0 ? '0' : it.calc.days}</b>
                <small>天</small>
              </div>
              <footer class="day-tile-foot">${esc(it.calc.nextLabel)}</footer>
            </article>
          `).join('')}
        </div>
      </div>
    `;

    container.querySelectorAll('[data-edit-day]').forEach(btn => {
      btn.onclick = () => {
        editingDay = daysList.find(d => d.id === btn.dataset.editDay);
        showDayForm = true;
        renderDays(container);
      };
    });
    container.querySelector('#days-open-add').onclick = () => {
      editingDay = null;
      showDayForm = !showDayForm;
      renderDays(container);
    };

    const form = container.querySelector('#days-add-form');
    if (form) {
      if (editingDay) {
        for (const key of ['title','date','tone','repeat']) form.querySelector('#day-' + key + '-inp').value = editingDay[key];
        form.querySelector('#day-pin-inp').checked = editingDay.pinned;
      }
      bindDate(form.querySelector('#day-date-inp'));
      bindChoices(form);
      form.scrollIntoView({block:'nearest'});
      form.onsubmit = e => {
        e.preventDefault();
        const title = container.querySelector('#day-title-inp').value.trim();
        const date = container.querySelector('#day-date-inp').value;
        const repeat = container.querySelector('#day-repeat-inp').value;
        const tone = container.querySelector('#day-tone-inp').value;
        const pinned = container.querySelector('#day-pin-inp').checked;
        if (!title) return showToast('请填写事件标题',true);
        const entry={id:editingDay?.id || uid('d'), title, date, repeat, tone, pinned};
        const next=daysList.map(day=>day.id===entry.id ? entry : {...day,pinned:pinned ? false : day.pinned});
        if (!editingDay) next.unshift(entry);
        if (!commitDays(next)) return;
        editingDay = null;
        showDayForm = false;
        renderDays(container);
        showToast('日子已保存');
      };
    }

    container.querySelectorAll('[data-pin-day]').forEach(btn => {
      btn.onclick = () => {
        if (!commitDays(daysList.map(day=>({...day,pinned:day.id===btn.dataset.pinDay})))) return;
        renderDays(container);
      };
    });

    container.querySelectorAll('[data-del-day]').forEach(btn => {
      btn.onclick = async () => {
        const item=daysList.find(d=>d.id===btn.dataset.delDay);
        if (!item || !await confirmAction('删除这个日子？',item.title,'删除后无法恢复。')) return;
        if (!commitDays(daysList.filter(d => d.id !== btn.dataset.delDay))) return;
        if (editingDay?.id === btn.dataset.delDay) { editingDay = null; showDayForm = false; }
        renderDays(container);
      };
    });
  }

  // ==================== RENDER: #13 SCOREBOARD ====================
  function copyScore() {
    return {...scoreState,players:scoreState.players.map(player=>({...player})),logs:[...scoreState.logs]};
  }

  function commitScore(next) {
    if (!writeStore(SCORE_KEY,next)) return false;
    scoreState=next;
    onBentoUpdate?.();
    return true;
  }

  function renderScore(container) {
    const maxScore = Math.max(...scoreState.players.map(p => p.score), -Infinity);

    container.innerHTML = `
      <div class="tool-pane">

          <div class="inline-btns">
            <button class="mini-pill" data-players="4">麻将 · 4 人</button>
            <button class="mini-pill" data-players="3">斗地主 · 3 人</button>
            <button class="mini-pill" data-players="2">双人</button>
            <button type="button" class="mini-pill" id="sc-add-player" ${scoreState.players.length === 8 ? 'disabled' : ''}>+ 玩家</button>
          </div>
          <div class="card-row-between section-bar">
            <div class="inline-btns">
              <button type="button" class="mini-pill" id="sc-open-round">本局批量结算</button>
            </div>
            <div class="inline-btns">
              <button type="button" class="mini-pill subtle" id="sc-undo" ${scoreState.logs.length ? '' : 'disabled'}>撤销</button>
              <button type="button" class="mini-pill danger" id="sc-reset">新局清零</button>
            </div>
          </div>

          ${showRoundModal ? `
            <form class="tool-card field-stack" id="sc-round-form">
              <div class="card-row-between">
                <h3>单局批量记分（支持正负分）</h3>
                <span class="metric-tag" id="sc-round-sum">合计: 0</span>
              </div>
              <div class="two-col-fields">
                ${scoreState.players.map(p => `
                  <label class="field-group">
                    <span>${esc(p.name)}</span>
                    <input type="number" step="1" value="0" data-round-pid="${esc(p.id)}" />
                  </label>
                `).join('')}
              </div>
              <div class="cfg-actions">
                <button type="submit" class="accent-sm">确认记入本局</button>
                <button type="button" class="glass-btn" id="sc-round-cancel">取消</button>
              </div>
            </form>
          ` : ''}

          <div class="players-grid">
            ${scoreState.players.map(p => `
              <article class="player-card ${p.score === maxScore && maxScore > 0 ? 'is-leader' : ''}">
                <div class="card-row-between">
                  <input type="text" class="player-name-inp" data-pname="${esc(p.id)}" value="${esc(p.name)}" aria-label="玩家名称" />
                  ${scoreState.players.length > 2 ? `<button type="button" class="text-btn subtle" aria-label="移除玩家" data-pdel="${esc(p.id)}">×</button>` : ''}
                </div>
                <div class="player-score ${p.score < 0 ? 'neg' : ''}">${p.score > 0 ? '+' + p.score : p.score}</div>
                <div class="score-step-btns">
                  ${[-10,-5,-1,1,5,10].map(n => `<button type="button" class="${n>0?'pos':''}" data-pstep="${esc(p.id)}:${n}">${n>0?'+':''}${n}</button>`).join('')}
                </div>
              </article>
            `).join('')}
          </div>

          <div class="tool-card">
            <h3>每局流水历史 (${scoreState.logs.length})</h3>
            <div class="score-logs">
              ${scoreState.logs.length === 0
                ? `<p class="muted-note">每次加减分和结算都会显示在这里。</p>`
                : scoreState.logs.slice().reverse().map(l => `
                  <div class="log-row">
                    <span>${esc(l.summary)}</span>
                    <small>${esc(l.time)}</small>
                  </div>
                `).join('')
              }
            </div>
          </div>
      </div>
    `;

    const nowTime = () => {
      const d = new Date();
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    };

    container.querySelectorAll('[data-players]').forEach(btn => {
      btn.onclick = async () => {
        const count = Number(btn.dataset.players);
        if (scoreState.logs.length && !await confirmAction('更换牌局预设？',btn.textContent,'当前玩家、分数和流水都将清空。','更换')) return;
        const next=copyScore();
        next.players = Array.from({length:count}, (_,i) => ({
          id:uid('p'), name: count === 4 ? ['东家','南家','西家','北家'][i] : '玩家 ' + (i + 1), score:0
        }));
        next.logs = [];
        if (!commitScore(next)) return;
        showRoundModal = false;
        renderScore(container);
      };
    });
    container.querySelector('#sc-add-player')?.addEventListener('click', () => {
      if (scoreState.players.length >= 8) return showToast('最多支持 8 位玩家同桌');
      const next=copyScore();
      next.players.push({ id: uid('p'), name: `玩家 ${scoreState.players.length + 1}`, score: 0 });
      if (!commitScore(next)) return;
      renderScore(container);
    });

    container.querySelector('#sc-open-round')?.addEventListener('click', () => {
      showRoundModal = !showRoundModal;
      renderScore(container);
    });

    container.querySelector('#sc-round-cancel')?.addEventListener('click', () => {
      showRoundModal = false;
      renderScore(container);
    });

    const roundForm = container.querySelector('#sc-round-form');
    if (roundForm) {
      const inputs = [...roundForm.querySelectorAll('[data-round-pid]')];
      const sumEl = roundForm.querySelector('#sc-round-sum');
      inputs.forEach(inp => {
        inp.oninput = () => {
          const s = inputs.reduce((acc, el) => acc + (Number(el.value) || 0), 0);
          sumEl.textContent = s === 0 ? '零和平衡: 0' : `分差合计: ${s > 0 ? '+' + s : s}`;
        };
      });
      roundForm.onsubmit = e => {
        e.preventDefault();
        const deltas = [];
        const parts = [];
        const next=copyScore();
        inputs.forEach(inp => {
          const delta = Number(inp.value) || 0;
          if (!delta) return;
          const p = next.players.find(x => x.id === inp.dataset.roundPid);
          if (p) {
            p.score += delta;
            deltas.push({ id: p.id, delta });
            parts.push(`${p.name} ${delta > 0 ? '+' + delta : delta}`);
          }
        });
        if (deltas.length) {
          next.logs.push({ deltas, summary: `整局结算：${parts.join('，')}`, time: nowTime() });
        }
        if (!commitScore(next)) return;
        if (deltas.length) playScoreTick(true);
        showRoundModal = false;
        renderScore(container);
      };
    }

    container.querySelectorAll('[data-pname]').forEach(inp => {
      inp.onchange = () => {
        const next=copyScore();
        const p = next.players.find(x => x.id === inp.dataset.pname);
        if (p) {
          p.name = inp.value.trim() || '玩家';
          if (!commitScore(next)) inp.value=scoreState.players.find(x=>x.id===p.id).name;
        }
      };
    });

    container.querySelectorAll('[data-pdel]').forEach(btn => {
      btn.onclick = async () => {
        const player=scoreState.players.find(x=>x.id===btn.dataset.pdel);
        if (!player) return;
        if (scoreState.logs.some(l => l.deltas.some(d => d.id === player.id)) &&
            !await confirmAction('移除这位玩家？',player.name,'这位玩家的当前分数也将移除。','移除')) return;
        const next=copyScore();
        next.players = next.players.filter(x => x.id !== btn.dataset.pdel);
        if (!commitScore(next)) return;
        renderScore(container);
      };
    });

    container.querySelectorAll('[data-pstep]').forEach(btn => {
      btn.onclick = () => {
        const [pid, rawDelta] = btn.dataset.pstep.split(':');
        const delta = Number(rawDelta);
        const next=copyScore();
        const p = next.players.find(x => x.id === pid);
        if (!p) return;
        p.score += delta;
        next.logs.push({
          deltas: [{ id: p.id, delta }],
          summary: `${p.name} ${delta > 0 ? '+' + delta : delta} (当前 ${p.score})`,
          time: nowTime()
        });
        if (!commitScore(next)) return;
        playScoreTick(delta > 0);
        renderScore(container);
      };
    });

    container.querySelector('#sc-undo')?.addEventListener('click', () => {
      const next=copyScore();
      const last = next.logs.pop();
      if (!last) return;
      for (const d of last.deltas) {
        const p = next.players.find(x => x.id === d.id);
        if (p) p.score -= d.delta;
      }
      if (!commitScore(next)) return;
      playScoreTick(false);
      renderScore(container);
    });

    container.querySelector('#sc-reset')?.addEventListener('click', async () => {
      if (scoreState.logs.length && !await confirmAction('开始新局？','','保留玩家，清空当前分数和全部流水。','开始新局')) return;
      const next=copyScore();
      next.players.forEach(p => { p.score = 0; });
      next.logs = [];
      if (!commitScore(next)) return;
      showRoundModal = false;
      renderScore(container);
      showToast('牌桌分数已清零');
    });

  }

  function renderVault(container) {
    container.innerHTML = `
      <div class="tool-pane vault-pane">
        ${!vaultEnvelope ? `
          <form class="tool-card field-stack" id="aes-init-form">
            <div class="relay-empty-badge">离线加密 · AES-256-GCM</div>
            <h3>创建加密暗盒</h3>
            <p class="muted-note">用主密码保护你的私密笔记。请妥善保管密码，忘记后无法恢复。</p>
            <label class="field-group">
              <span>设定主密码（至少 4 位）</span>
              <input type="password" id="aes-new-pw" required minlength="4" placeholder="输入主密码" />
            </label>
            <label class="field-group">
              <span>确认主密码</span>
              <input type="password" id="aes-new-pw2" required minlength="4" placeholder="再次输入确认" />
            </label>
            <button type="submit" class="accent-sm">创建加密暗盒</button>
          </form>
        ` : unlockedItems === null ? `
          <form class="tool-card field-stack" id="aes-unlock-form">
            <div class="relay-empty-badge">密文已锁定 · AES-256-GCM</div>
            <h3>解锁暗盒</h3>
            <p class="muted-note">离开暗盒或切到后台时会自动上锁。</p>
            <label class="field-group">
              <span>主密码</span>
              <input type="password" id="aes-unlock-pw" required placeholder="输入你的暗盒主密码" />
            </label>
            <div class="cfg-actions">
              <button type="submit" class="accent-sm">解锁</button>
              <button type="button" class="glass-btn danger" id="aes-wipe-btn">清空暗盒</button>
            </div>
          </form>
        ` : `
          <div class="card-row-between section-bar">
            <span class="sec-label">已解锁 (${unlockedItems.length} 条记录)</span>
            <div class="inline-btns">
              <button type="button" class="mini-pill" id="aes-add-toggle">${showVaultItemAdd ? '收起' : '+ 添加记录'}</button>
              <button type="button" class="mini-pill" id="aes-export-ct">复制密文备份</button>
              <button type="button" class="accent-sm" id="aes-lock-now">立即上锁</button>
            </div>
          </div>

          ${showVaultItemAdd ? `
            <form class="tool-card field-stack" id="aes-item-form">
              <label class="field-group">
                <span>标题</span>
                <input type="text" id="aes-it-title" required placeholder="例如：旅行备忘" />
              </label>
              <label class="field-group">
                <span>内容</span>
                <textarea id="aes-it-secret" spellcheck="false" autocomplete="off" rows="3" required placeholder="输入要保存的内容…"></textarea>
              </label>
              <button type="submit" class="accent-sm">加密保存</button>
            </form>
          ` : ''}

          <div class="vault-items-list">
            ${unlockedItems.length === 0 ? `<p class="muted-note centered-pad">暗盒已解锁，点击「+ 添加记录」添加你的第一条加密记录</p>` : unlockedItems.map(it => `
              <article class="tool-card vault-secret-card">
                <div class="card-row-between">
                  <strong>${esc(it.title)}</strong>
                  <div class="inline-btns">
                    <button type="button" class="text-btn" data-vedit="${esc(it.id)}">编辑</button>
                    <button type="button" class="text-btn" data-vcopy="${esc(it.id)}">复制内容</button>
                    <button type="button" class="text-btn danger" data-vdel="${esc(it.id)}">删除</button>
                  </div>
                </div>
                <pre class="vault-secret-pre">${esc(it.secret)}</pre>
              </article>
            `).join('')}
          </div>
        `}
      </div>
    `;

    container.querySelector('#aes-init-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      const pw1 = container.querySelector('#aes-new-pw').value;
      const pw2 = container.querySelector('#aes-new-pw2').value;
      if (pw1 !== pw2) return showToast('两次输入的主密码不一致', true);
      await commitVault(container, pw1, []);
    });

    container.querySelector('#aes-unlock-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      const pw = container.querySelector('#aes-unlock-pw').value;
      try {
        const revision = ++vaultRevision;
        const items = await decryptVaultPayload(pw, vaultEnvelope);
        if (revision !== vaultRevision) return;
        unlockedItems = items;
        unlockedPassword = pw;
        renderVault(container);
        showToast('解密成功');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    let confirmWipe = false;
    container.querySelector('#aes-wipe-btn')?.addEventListener('click', e => {
      if (!confirmWipe) {
        confirmWipe = true;
        e.target.textContent = '再点一次确认彻底销毁';
        return;
      }
      lockVault();
      vaultEnvelope = null;
      localStorage.removeItem(VAULT_KEY);
      onBentoUpdate?.();
      renderVault(container);
      showToast('暗盒密文已彻底清空');
    });

    container.querySelector('#aes-lock-now')?.addEventListener('click', () => {
      lockVault();
      renderVault(container);
      showToast('暗盒已上锁');
    });

    container.querySelector('#aes-add-toggle')?.addEventListener('click', () => {
      editingSecret = null;
      showVaultItemAdd = !showVaultItemAdd;
      renderVault(container);
    });

    container.querySelector('#aes-export-ct')?.addEventListener('click', async () => {
      if (vaultEnvelope) {
        await copyValue(JSON.stringify(vaultEnvelope), '已复制暗盒密文');
      }
    });

    container.querySelectorAll('[data-vedit]').forEach(btn => {
      btn.onclick = () => {
        editingSecret = unlockedItems.find(x => x.id === btn.dataset.vedit);
        showVaultItemAdd = true;
        renderVault(container);
      };
    });
    if (showVaultItemAdd && editingSecret) {
      container.querySelector('#aes-it-title').value = editingSecret.title;
      container.querySelector('#aes-it-secret').value = editingSecret.secret;
      container.querySelector('#aes-item-form').scrollIntoView({block:'nearest'});
    }
    container.querySelector('#aes-item-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      const title = container.querySelector('#aes-it-title').value.trim();
      const secret = container.querySelector('#aes-it-secret').value;
      if (!title || !secret) return showToast('请填写标题和内容',true);
      const entry = {id: editingSecret?.id || uid('sec'), title, secret, ts: Date.now()};
      const next = [entry, ...unlockedItems.filter(item => item.id !== entry.id)];
      await commitVault(container, unlockedPassword, next);
    });

    container.querySelectorAll('[data-vcopy]').forEach(btn => {
      btn.onclick = async () => {
        const item = unlockedItems?.find(x => x.id === btn.dataset.vcopy);
        if (item) {
          await copyValue(item.secret, '已复制内容');
        }
      };
    });

    container.querySelectorAll('[data-vdel]').forEach(btn => {
      btn.onclick = async () => {
        if (!await confirmAction('删除这条笔记？','','这条笔记将从暗盒中永久删除，无法恢复。') || !unlockedItems) return;
        const next = unlockedItems.filter(x => x.id !== btn.dataset.vdel);
        await commitVault(container, unlockedPassword, next);
      };
    });
  }

  // ==================== RENDER: #72 HIGH-DENSITY QR STREAM ====================
  function stopQrTimer() {
    if (qrTimer) {
      clearInterval(qrTimer);
      qrTimer = null;
    }
  }

  function buildWifiPayload(ssid, pass, enc) {
    const escWifi = s => String(s || '').replace(/([\\;,:"])/g, '\\$1');
    if (enc === 'nopass' || !pass) return `WIFI:T:nopass;S:${escWifi(ssid)};;`;
    return `WIFI:T:${enc};S:${escWifi(ssid)};P:${escWifi(pass)};;`;
  }

  function paintActiveQr(container) {
    stopQrTimer();
    const canvas = container.querySelector('#qr-canvas');
    const badge = container.querySelector('#qr-frame-badge');
    if (!canvas) return;

    const payloadText = qrTab === 'wifi'
      ? (wifiSsid ? buildWifiPayload(wifiSsid, wifiPass, wifiEnc) : '')
      : (qrText);

    const chunks = qrTab === 'wifi' ? [payloadText] : splitTextForQrStream(payloadText);
    if (qrFrameIdx >= chunks.length) qrFrameIdx = 0;

    for (const el of container.querySelectorAll('#qr-prev-frame,#qr-play-toggle,#qr-next-frame,#qr-speed')) el.hidden = chunks.length < 2;
    const ready = value => {
      canvas.closest('.qr-canvas-frame').hidden = !value;
      for (const el of container.querySelectorAll('#qr-share-btn,#qr-save-btn,#qr-theme-toggle')) el.disabled = !value;
    };
    if (!payloadText) {
      ready(false);
      badge.textContent = qrTab === 'wifi' ? '填写网络名称后生成二维码' : '输入或粘贴文字后生成二维码';
      return;
    }

    const drawFrame = () => {
      try {
        const matrix = encodeQrMatrix(chunks[qrFrameIdx], chunks.length > 1 ? 'L' : 'M');
        renderQrToCanvas(canvas, matrix, { theme: qrTheme, pixelSize: 840 });
        ready(true);
        if (badge) {
          badge.textContent = chunks.length > 1
            ? `动态二维码流 · 第 ${qrFrameIdx + 1} / ${chunks.length} 帧 (${matrix.size}×${matrix.size})`
            : `离线单码直出 · 版本 V${matrix.version} (${matrix.size}×${matrix.size})`;
        }
      } catch (err) {
        ready(false);
        if (badge) badge.textContent = err.message || '编码超限';
      }
    };

    drawFrame();
    if (chunks.length > 1 && qrPlaying) {
      qrTimer = setInterval(() => {
        qrFrameIdx = (qrFrameIdx + 1) % chunks.length;
        drawFrame();
      }, Math.round(1000 / qrFps));
    }
  }

  async function shareQrCanvas(canvas) {
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const b64 = dataUrl.split(',')[1];
      const path = `framegif/qr-${Date.now()}.png`;
      const { uri } = await Filesystem.writeFile({ path, data: b64, directory: Directory.Cache, recursive: true });
      await Share.share({ title: '跨屏传文二维码', url: uri });
    } catch (err) {
      if (!/cancel/i.test(err?.message)) showToast('无法打开分享面板，可选择保存 PNG',true);
    }
  }

  async function saveQrCanvas(canvas) {
    const url = canvas.toDataURL('image/png');
    if (Capacitor.isNativePlatform()) {
      try {
        const result = await QrImage.save({data:url.split(',')[1]});
        if (result.saved) showToast('PNG 已保存');
      } catch { showToast('保存失败，请重新选择位置',true); }
    } else {
      const link = document.createElement('a');
      link.download = 'frame-qr-' + Date.now() + '.png';
      link.href = url;
      link.click();
    }
  }

  function renderQrFlow(container) {
    stopQrTimer();

    container.innerHTML = `
      <div class="tool-pane">
        <div class="seg-tabs">
          <button type="button" class="${qrTab === 'stream' ? 'active' : ''}" data-qtab="stream">文本与网址</button>
          <button type="button" class="${qrTab === 'wifi' ? 'active' : ''}" data-qtab="wifi">Wi-Fi 连接</button>
        </div>

        <div class="qr-stage-card tool-card">
          <div class="qr-canvas-frame ${qrTheme === 'obsidian' ? 'is-dark' : ''}">
            <canvas id="qr-canvas" width="280" height="280"></canvas>
          </div>
          <div class="qr-meta-line" id="qr-frame-badge">准备编码…</div>
          <div class="cfg-actions centered">
            <button type="button" class="mini-pill" id="qr-theme-toggle">${qrTheme === 'light' ? '黑金主题' : '白底主题'}</button>
            ${qrTab === 'stream' ? `
              <button type="button" class="mini-pill" id="qr-prev-frame">上一帧</button>
              <button type="button" class="mini-pill" id="qr-play-toggle">${qrPlaying ? '暂停轮播' : '自动轮播'}</button>
              <button type="button" class="mini-pill" id="qr-next-frame">下一帧</button>
            ` : ''}
            <button type="button" class="mini-pill" id="qr-share-btn">分享</button>
            <button type="button" class="accent-sm" id="qr-save-btn">保存 PNG</button>
          </div>
        </div>

        ${qrTab === 'stream' ? `
          <div class="tool-card field-stack">
            <div class="card-row-between">
              <span>要传送的内容</span>
              <div class="inline-btns">
                <button type="button" class="text-btn" id="qr-paste-btn">粘贴</button>
                <button type="button" class="text-btn subtle" id="qr-clear-btn">清空</button>
              </div>
            </div>
            <textarea id="qr-text-inp" rows="4" placeholder="输入网址或文字。长文本会自动分帧，对方按序扫码即可。">${esc(qrText)}</textarea>
            <div class="card-row-between" id="qr-speed">
              <span class="muted-note">轮播速度</span>
              <div class="inline-btns">
                ${[1.5, 3, 5].map(fps => `
                  <button type="button" class="selectable-chip ${qrFps === fps ? 'on' : ''}" data-qrfps="${fps}">${fps} 帧/秒</button>
                `).join('')}
              </div>
            </div>
          </div>
        ` : `
          <div class="tool-card field-stack">
            <label class="field-group">
              <span>WiFi 名称 (SSID)</span>
              <input type="text" id="wifi-ssid-inp" value="${esc(wifiSsid)}" placeholder="输入家里或办公室 WiFi 名称" />
            </label>
            <div class="two-col-fields">
              <label class="field-group">
                <span>WiFi 密码</span>
                <input type="password" id="wifi-pass-inp" value="${esc(wifiPass)}" placeholder="输入连接密码" />
              </label>
              <label class="field-group">
                <span>安全协议</span>
                <select id="wifi-enc-inp">
                  <option value="WPA" ${wifiEnc === 'WPA' ? 'selected' : ''}>WPA / WPA2 / WPA3</option>
                  <option value="nopass" ${wifiEnc === 'nopass' ? 'selected' : ''}>公开无密码</option>
                </select>
              </label>
            </div>
            <p class="muted-note">客人用系统相机扫上方二维码即可一键连入 WiFi，免去口头报复杂密码。</p>
          </div>
        `}
      </div>
    `;

    bindChoices(container);
    paintActiveQr(container);

    container.querySelectorAll('[data-qtab]').forEach(btn => {
      btn.onclick = () => {
        qrTab = btn.dataset.qtab;
        qrFrameIdx = 0;
        renderQrFlow(container);
      };
    });

    container.querySelector('#qr-theme-toggle')?.addEventListener('click', () => {
      qrTheme = qrTheme === 'light' ? 'obsidian' : 'light';
      renderQrFlow(container);
    });

    container.querySelector('#qr-play-toggle')?.addEventListener('click', () => {
      qrPlaying = !qrPlaying;
      renderQrFlow(container);
    });

    container.querySelector('#qr-prev-frame')?.addEventListener('click', () => {
      qrPlaying = false;
      const chunks = splitTextForQrStream(qrText);
      qrFrameIdx = (qrFrameIdx - 1 + chunks.length) % chunks.length;
      renderQrFlow(container);
    });

    container.querySelector('#qr-next-frame')?.addEventListener('click', () => {
      qrPlaying = false;
      const chunks = splitTextForQrStream(qrText);
      qrFrameIdx = (qrFrameIdx + 1) % chunks.length;
      renderQrFlow(container);
    });

    container.querySelector('#qr-save-btn').onclick = () => saveQrCanvas(container.querySelector('#qr-canvas'));
    container.querySelector('#qr-share-btn')?.addEventListener('click', () => {
      const c = container.querySelector('#qr-canvas');
      if (c) shareQrCanvas(c);
    });

    const textInp = container.querySelector('#qr-text-inp');
    if (textInp) {
      textInp.oninput = () => {
        qrText = textInp.value;
        qrFrameIdx = 0;
        paintActiveQr(container);
      };
    }

    container.querySelector('#qr-paste-btn')?.addEventListener('click', async () => {
      try {
        const clip = await navigator.clipboard.readText();
        if (clip && container.querySelector('#qr-text-inp') === textInp) {
          qrText = clip;
          qrFrameIdx = 0;
          renderQrFlow(container);
          showToast('已粘贴剪贴板文本并生成二维码');
        }
      } catch {
        showToast('请长按输入框粘贴文本', true);
      }
    });

    container.querySelector('#qr-clear-btn')?.addEventListener('click', () => {
      qrText = '';
      qrFrameIdx = 0;
      renderQrFlow(container);
    });

    container.querySelectorAll('[data-qrfps]').forEach(btn => {
      btn.onclick = () => {
        qrFps = Number(btn.dataset.qrfps);
        renderQrFlow(container);
      };
    });

    container.querySelector('#wifi-ssid-inp')?.addEventListener('input', e => { wifiSsid = e.target.value; paintActiveQr(container); });
    container.querySelector('#wifi-pass-inp')?.addEventListener('input', e => { wifiPass = e.target.value; paintActiveQr(container); });
    container.querySelector('#wifi-enc-inp')?.addEventListener('change', e => { wifiEnc = e.target.value; paintActiveQr(container); });
  }

  function cleanupActiveTimers() {
    lockVault();
    showDayForm = showRoundModal = false;
    editingDay = null;
    wifiPass = qrText = wifiSsid = '';
    qrFrameIdx = 0;
    stopQrTimer();
  }

  return {
    reloadSavedTools() {
      daysList=readStore(DAYS_KEY,daysList);
      scoreState=readStore(SCORE_KEY,scoreState);
      onBentoUpdate?.();
    },
    renderDays,
    refreshDays,
    renderScore,
    renderVault,
    renderQrFlow,
    cleanupActiveTimers,
    onPause(container) {
      lockVault();
      if (container.querySelector('.vault-pane')) renderVault(container);
    },
    getBentoSummaries
  };
}
