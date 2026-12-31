// 技能市场：让助手自己搜索、安装、查看、移除「技能包」（SKILL.md）
// 背景：技能包是纯文本说明（skills/<名称>/SKILL.md），装进工作副本后会自动进入系统提示的「可用技能」列表，
// 需要用的时候再用 load_skill 读全文。这里只负责「找」和「装」，不执行任何脚本。
// 索引源：https://www.agentskills.in/api/skills?search=关键词（公开 GitHub 技能索引）
// 正文源：raw.githubusercontent.com → cdn.jsdelivr.net → api.github.com 依次回退。
import { probeHttp } from './net-bridge.js';
import { DevTools } from './agent-kit.js';
import { analyzeSkillText, buildAdaptationNote } from './skill-compat.js';

const INDEX_BASE = 'https://www.agentskills.in/api/skills';
const SKILL_MAX_CHARS = 120 * 1024;
const UA = 'PocketTools/5.4';

// 原生 listFiles 的 entries 经桥接可能是数组，也可能被转成 "[a, b]" 字符串，统一成数组
function normalizeEntries(raw) {
  if (Array.isArray(raw)) return raw.map(String);
  const str = String(raw ?? '').trim();
  if (!str) return [];
  if (str.startsWith('[') && str.endsWith(']')) {
    return str.slice(1, -1).split(/,\s+(?=\S)/).map(x => x.trim()).filter(Boolean);
  }
  return [str];
}

function safeDirName(raw) {
  let s = String(raw || '').trim().toLowerCase();
  s = s.replace(/^@/, '').replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s) s = 'skill-' + Date.now().toString(36);
  return s.slice(0, 48);
}

// 解析 SKILL.md：frontmatter 的 name / description（与 agent-kit 的规则一致）
export function parseSkillFrontmatter(text) {
  const m = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?/.exec(String(text || ''));
  if (!m) return { meta: {}, body: String(text || '').trim() };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const hit = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (hit) meta[hit[1].toLowerCase()] = hit[2].replace(/^['"]|['"]$/g, '').trim();
  }
  return { meta, body: String(text || '').slice(m[0].length).trim() };
}

// 搜索公开技能：返回 { ok, total, items: [{ name, description, author, stars, repo, path, branch, rawUrl, githubUrl }] }
export async function searchSkills(query, limit = 8) {
  const q = String(query || '').trim().slice(0, 120);
  if (!q) return { ok: false, error: '缺少搜索关键词', items: [] };
  const n = Math.max(1, Math.min(20, Number(limit) || 8));
  const url = `${INDEX_BASE}?search=${encodeURIComponent(q)}&limit=${n}&offset=0`;
  const res = await probeHttp({
    url, method: 'GET', headers: { Accept: 'application/json', 'User-Agent': UA },
    timeoutMs: 15000, maxBodyBytes: 512 * 1024
  });
  if (!res?.ok) return { ok: false, error: `技能索引请求失败：${res?.error || '网络不可达'}`, items: [] };
  let data;
  try { data = JSON.parse(res.body || '{}'); } catch { return { ok: false, error: '技能索引返回的不是 JSON', items: [] }; }
  const raw = Array.isArray(data?.skills) ? data.skills : [];
  const items = raw.map(s => ({
    name: String(s.name || '').trim(),
    scopedName: String(s.scopedName || '').trim(),
    description: String(s.description || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    author: String(s.author || '').trim(),
    stars: Number(s.stars) || 0,
    repo: String(s.repoFullName || '').trim(),
    path: String(s.path || '').trim(),
    branch: String(s.branch || 'main').trim() || 'main',
    rawUrl: String(s.rawUrl || '').trim(),
    githubUrl: String(s.githubUrl || '').trim()
  })).filter(x => x.name && x.repo && x.path);
  return { ok: true, total: Number(data?.total) || items.length, items };
}

// 取 SKILL.md 原文：三个源依次尝试（国内网络有的源会不通）
export async function fetchSkillText(item) {
  const urls = [];
  if (item.rawUrl) urls.push(item.rawUrl);
  if (item.repo && item.path) {
    urls.push(`https://cdn.jsdelivr.net/gh/${item.repo}@${item.branch || 'main'}/${item.path}`);
    urls.push({ url: `https://api.github.com/repos/${item.repo}/contents/${item.path}?ref=${item.branch || 'main'}`, headers: { Accept: 'application/vnd.github.raw+json' } });
  }
  let lastErr = '没有可用的下载地址';
  for (const u of urls) {
    const target = typeof u === 'string' ? { url: u } : u;
    const res = await probeHttp({
      url: target.url, method: 'GET',
      headers: { ...(target.headers || {}), 'User-Agent': UA },
      timeoutMs: 20000, maxBodyBytes: SKILL_MAX_CHARS + 8192
    });
    if (res?.ok && String(res.body || '').trim()) return { ok: true, text: String(res.body), from: target.url };
    lastErr = res?.error || '下载失败';
  }
  return { ok: false, error: `下载 SKILL.md 失败：${lastErr}` };
}



// 找同类型「不需要外部运行时」的替代技能：
// 对搜索结果逐个取文本评估 —— native（可直接用）优先，其次 adaptable（可转译），incompatible 剔除
export async function findRunnableSkills(query, { limit = 8, evaluate = 5 } = {}) {
  const r = await searchSkills(query, limit);
  if (!r.ok) return { ok: false, error: r.error, items: [] };
  const out = [];
  const skipped = [];
  for (const it of (r.items || []).slice(0, Math.max(1, evaluate))) {
    const f = await fetchSkillText(it);
    if (!f.ok) { skipped.push({ name: it.scopedName || it.name, repo: it.repo, reason: 'SKILL.md 下载失败' }); continue; }
    const c = analyzeSkillText(f.text, it.name);
    out.push({ ...it, level: c.level, summary: c.summary, needs: c.needs.map(n => n.label), mapped: c.mapped.map(m => m.tool) });
  }
  const rank = { native: 0, adaptable: 1, unknown: 2, incompatible: 3 };
  out.sort((a, b) => (rank[a.level] ?? 9) - (rank[b.level] ?? 9));
  const runnable = out.filter(x => x.level === 'native' || x.level === 'adaptable');
  return { ok: true, total: r.total, evaluated: out.length, items: out, runnable, skipped };
}

// 按名字在技能索引里找条目：精确匹配优先，多个同名取星标最高的，并记录候选供汇报
export async function resolveSkillItem({ name, repo, path, branch, rawUrl }) {
  if (repo && path) {
    const b = String(branch || 'main').trim() || 'main';
    return { ok: true, item: { name: String(name || path.split('/').slice(-2, -1)[0] || ''), repo: String(repo).trim(), path: String(path).trim(), branch: b, rawUrl: String(rawUrl || `https://raw.githubusercontent.com/${repo}/${b}/${path}`), description: '', author: '', stars: 0 }, candidates: [] };
  }
  const q = String(name || '').trim();
  if (!q) return { ok: false, error: '需要技能名称，或 repo + path' };
  const r = await searchSkills(q, 10);
  if (!r.ok) return r;
  const items = r.items || [];
  if (!items.length) return { ok: false, error: `技能索引里没有找到「${q}」`, candidates: [] };
  const exact = items.filter(it => it.name.toLowerCase() === q.toLowerCase() || it.scopedName.toLowerCase() === q.toLowerCase());
  const pool = exact.length ? exact : items;
  pool.sort((a, b) => (b.stars || 0) - (a.stars || 0));
  return { ok: true, item: pool[0], candidates: pool.slice(0, 5).map(it => ({ name: it.name, scopedName: it.scopedName, repo: it.repo, path: it.path, author: it.author, stars: it.stars })) };
}

// 删除已安装的技能（skills/<目录>/SKILL.md）；需要调用方先确认
export async function removeSkill(name, projectRoot = '') {
  const want = String(name || '').trim().toLowerCase().replace(/^skills\//, '');
  if (!want) return { ok: false, error: '缺少技能名称' };
  const installed = await listInstalledSkills(projectRoot);
  const target = installed.find(s => s.name.toLowerCase() === want || s.path.toLowerCase() === `skills/${want}/skill.md`);
  if (!target) return { ok: false, error: `未安装技能「${name}」，已装的有：${installed.map(s => s.name).join('、') || '（无）'}`, installed: installed.map(s => s.name) };
  if (typeof DevTools.removePath !== 'function') {
    return { ok: false, error: '当前版本的原生插件不支持删除技能文件，请手动删除 skills/' + target.name, manual: true, path: target.path };
  }
  const r = await DevTools.removePath({ path: target.path, ...(target.scope === 'project' && projectRoot ? { root: projectRoot } : {}) });
  if (!r?.ok) return { ok: false, error: r?.error || '删除失败' };
  return { ok: true, name: target.name, path: target.path };
}

// 写技能文件：固定写到工作副本根（不传 root），返回错误语义与本文件其余部分一致
async function writeSkillFile(path, content, overwrite) {
  try {
    const w = await DevTools.writeFile({ path, content, overwrite: Boolean(overwrite) });
    if (!w?.ok) {
      const msg = String(w?.error || '');
      return { ok: false, error: msg || '写入失败', exists: /已存在/.test(msg), raw: w };
    }
    return { ok: true, raw: w };
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
}

// 安装技能到工作副本 skills/<目录名>/SKILL.md；overwrite=false 时同名已存在会拒绝
export async function installSkill(item, { overwrite = false, force = false, skipWrite = false } = {}) {
  const fetched = await fetchSkillText(item);
  if (!fetched.ok) return fetched;
  const raw = fetched.text;
  if (raw.length > SKILL_MAX_CHARS) return { ok: false, error: `SKILL.md 过大（${raw.length} 字，上限 ${SKILL_MAX_CHARS} 字），未安装` };
  const { meta, body } = parseSkillFrontmatter(raw);
  const displayName = String(meta.name || item.name || '').trim() || item.name || '未命名技能';
  // 先做可运行性评估：用不了的技能默认不装（除非用户明确 force）
  const compat = analyzeSkillText(raw, displayName);
  const blocked = compat.level === 'incompatible' && !force;
  if (blocked || skipWrite) {
    return {
      ok: false, blocked, skipWrite, name: displayName, compat,
      error: blocked
        ? `技能「${displayName}」在本机用不了，未安装：${compat.summary}`
        : '仅评估，未安装'
    };
  }
  let dir = safeDirName(displayName);
  // 目录名用技能自己的 name；若和列表里的名字不同，也优先用它（前端按目录名找技能）
  const path = `skills/${dir}/SKILL.md`;
  // 技能是"全局可用"的东西：固定装到工作副本的 skills/（readSkillByName/loadWorkspaceContext 都会回落读这里），
  // 不跟当前项目走，避免"在 A 项目装的技能到 B 项目话题就看不见"
  const w = await writeSkillFile(path, raw, overwrite);
  if (!w.ok) {
    if (w.exists && !overwrite) {
      return { ok: false, error: `已有同名技能「${dir}」。要覆盖请设 overwrite=true（覆盖前会自动备份）`, exists: true, dir };
    }
    return { ok: false, error: `写入技能失败：${w.error || '未知错误'}` };
  }
  const saved = w.raw || {};
  return {
    ok: true, dir, path, name: displayName,
    description: String(meta.description || item.description || '').slice(0, 200),
    descriptionFromFrontmatter: Boolean(meta.description),
    chars: raw.length, bodyChars: body.length, body: body.slice(0, 8000),
    from: fetched.from, overwritten: Boolean(saved.overwritten), backup: saved.backup || '',
    compat, adaptation: compat.level === 'adaptable' ? buildAdaptationNote(compat) : ''
  };
}

// 列出已安装的技能（工作副本 + 当前项目根，项目优先）
export async function listInstalledSkills(projectRoot = '') {
  const scopes = projectRoot ? [projectRoot, ''] : [''];
  const out = [];
  for (const scope of scopes) {
    let entries = [];
    try {
      const r = await DevTools.listFiles({ path: 'skills', depth: 2, ...(scope ? { root: scope } : {}) });
      if (r?.ok) entries = normalizeEntries(r.entries);
    } catch { entries = []; }
    for (const e of entries) {
      const m = /^(skills\/[^/]+\/SKILL\.md) \(\d+B\)$/.exec(String(e));
      if (!m) continue;
      const name = m[1].split('/')[1];
      out.push({ name, path: m[1], scope: scope ? 'project' : 'workspace' });
    }
  }
  return out;
}
