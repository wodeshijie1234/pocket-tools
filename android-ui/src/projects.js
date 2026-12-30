// 本地项目文件夹：用户指定手机上的真实目录作为项目根（需「所有文件访问权限」），
// 侧边栏按「项目组 → 话题」组织，组内话题的文件工具以该目录为根。
import { DevTools } from './agent-kit.js';
const PROJECTS_KEY = 'pocket.projects.v1';

export function listProjects() {
  try {
    const arr = JSON.parse(localStorage.getItem(PROJECTS_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter(p => p && p.id && p.dir) : [];
  } catch { return []; }
}

function saveProjects(list) {
  try { localStorage.setItem(PROJECTS_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

export function getProject(id) {
  if (!id) return null;
  return listProjects().find(p => p.id === id) || null;
}

export function findProjectByDir(dir) {
  const d = String(dir || '').trim().replace(/\/+$/, '');
  if (!d) return null;
  return listProjects().find(p => String(p.dir || '').replace(/\/+$/, '') === d) || null;
}

export function renameProject(id, name) {
  const n = String(name || '').trim();
  if (!n) return { ok: false, error: '请填写项目名称' };
  if (n.length > 40) return { ok: false, error: '项目名称请控制在 40 字以内' };
  const list = listProjects();
  const p = list.find(x => x.id === id);
  if (!p) return { ok: false, error: '项目不存在' };
  p.name = n;
  saveProjects(list);
  return { ok: true, project: p };
}

// 调系统文件夹选择器，返回手机上的真实绝对路径（只支持内部存储）
export async function pickFolder() {
  try {
    const r = await DevTools.pickFolder();
    return r && typeof r === 'object' ? r : { ok: false, error: '选择文件夹失败' };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

export function defaultProjectDir(name) {
  const slug = String(name || 'project').trim().replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project';
  return '/sdcard/Download/PocketProjects/' + slug;
}

export async function storageStatus() {
  try {
    const r = await DevTools.storageStatus();
    return r && typeof r === 'object' ? r : { ok: false, allFiles: false };
  } catch (e) {
    return { ok: false, allFiles: false, error: String(e?.message || e) };
  }
}

export async function openAllFilesSettings() {
  try {
    return await DevTools.openAllFilesSettings();
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

export async function createProject({ name, dir } = {}) {
  const n = String(name || '').trim();
  if (!n) return { ok: false, error: '请填写项目名称' };
  if (n.length > 40) return { ok: false, error: '项目名称请控制在 40 字以内' };
  const d = String(dir || '').trim() || defaultProjectDir(n);
  if (!d.startsWith('/')) return { ok: false, error: '项目文件夹要填手机上的绝对路径，例如 /sdcard/Download/PocketProjects/demo' };
  if (d.includes('..')) return { ok: false, error: '路径不能包含 ..' };
  const st = await storageStatus();
  if (!st.allFiles) {
    return { ok: false, needPermission: true, error: '还没开启「所有文件访问权限」，无法读写手机上的文件夹' };
  }
  let r;
  try {
    r = await DevTools.addProjectRoot({ dir: d, create: true });
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
  if (!r?.ok) return { ok: false, error: r?.error || '创建项目文件夹失败' };
  const list = listProjects();
  const canon = r.dir || d;
  if (list.some(p => p.dir === canon)) return { ok: false, error: '这个文件夹已经是项目了：' + canon };
  const item = {
    id: 'prj_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: n,
    dir: canon,
    createdAt: Date.now()
  };
  list.unshift(item);
  saveProjects(list);
  return { ok: true, project: item };
}

export async function removeProject(id) {
  const list = listProjects();
  const p = list.find(x => x.id === id);
  if (!p) return { ok: false, error: '项目不存在' };
  try { await DevTools.removeProjectRoot({ dir: p.dir }); } catch { /* ignore */ }
  saveProjects(list.filter(x => x.id !== id));
  return { ok: true, project: p };
}

// 工作副本（开发工具）导入 / 导出，供「设置 → Agent 中心」调用
export async function importWorkspace() {
  try {
    const r = await DevTools.importWorkspace();
    return r && typeof r === 'object' ? r : { ok: false, error: '导入失败' };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

export async function exportWorkspace() {
  try {
    const r = await DevTools.exportWorkspace();
    return r && typeof r === 'object' ? r : { ok: false, error: '导出失败' };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
