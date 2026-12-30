// 轻量 MCP 客户端（Streamable HTTP / JSON-RPC 2.0）
// 参考：modelcontextprotocol 规范（initialize → notifications/initialized → tools/list → tools/call）
// 与官方 SDK（github.com/modelcontextprotocol/java-sdk，MIT）的会话流程；
// 手机端只需要远程 HTTP 服务器，这里用 fetch 直接实现，不引入重依赖。
const TTL = 5 * 60 * 1000;
const RETRY_GAP = 30 * 1000;
const RPC_TIMEOUT = 15000;

const sessions = new Map(); // url -> {sessionId, tools, ts, error}
const registry = new Map(); // 模型可见工具名 -> {url, serverName, toolName}

function hostOf(url) {
  try { return new URL(url).host; } catch { return 'mcp'; }
}

// 设置页里每行一个：名称=https://example.com/mcp，或直接写 URL
export function parseMcpServers(st) {
  const out = [];
  const seen = new Set();
  for (const rawLine of String(st?.mcpServers || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    let name = '';
    let url = line;
    const eq = line.indexOf('=');
    if (eq > 0 && !/^https?:/i.test(line.slice(0, eq).trim())) {
      name = line.slice(0, eq).trim();
      url = line.slice(eq + 1).trim();
    }
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ name: name || hostOf(url), url });
  }
  return out;
}

function parseSse(text, wantId) {
  const events = [];
  let dataLines = [];
  const flush = () => {
    if (!dataLines.length) return;
    const raw = dataLines.join('\n').trim();
    dataLines = [];
    if (!raw || raw === '[DONE]') return;
    try { events.push(JSON.parse(raw)); } catch { /* 忽略无法解析的事件 */ }
  };
  for (const line of String(text || '').split(/\r?\n/)) {
    if (line === '') flush();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  }
  flush();
  if (wantId != null) {
    const hit = events.find(e => e && e.id === wantId);
    if (hit) return hit;
  }
  return events.find(e => e && (e.result !== undefined || e.error !== undefined)) || events[0] || null;
}

async function postRpc(url, sessionId, message) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), RPC_TIMEOUT);
  try {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(message), signal: ctrl.signal });
    const sid = res.headers.get('Mcp-Session-Id') || sessionId || '';
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, sid, error: `HTTP ${res.status} ${text.slice(0, 120)}` };
    if (message.id == null) return { ok: true, sid, envelope: null };
    let envelope = null;
    if (contentType.includes('text/event-stream')) envelope = parseSse(text, message.id);
    else { try { envelope = text.trim() ? JSON.parse(text) : null; } catch { envelope = null; } }
    if (!envelope) return { ok: false, sid, error: '服务器没有返回 JSON-RPC 响应' };
    return { ok: true, sid, envelope };
  } catch (e) {
    const msg = e?.name === 'AbortError' ? '连接超时' : (e?.message || String(e));
    return { ok: false, sid: sessionId || '', error: msg };
  } finally {
    clearTimeout(timer);
  }
}

async function ensureServer(server) {
  const cached = sessions.get(server.url);
  if (cached && Date.now() - cached.ts < TTL + (cached.error ? RETRY_GAP - TTL : 0)) return cached;
  const entry = { sessionId: '', tools: [], ts: Date.now(), error: '' };
  try {
    const init = await postRpc(server.url, '', {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'pocket-tools', version: '1.0' } }
    });
    if (!init.ok || init.envelope?.error) throw new Error(init.error || init.envelope?.error?.message || 'initialize 失败');
    entry.sessionId = init.sid || '';
    await postRpc(server.url, entry.sessionId, { jsonrpc: '2.0', method: 'notifications/initialized' });
    const list = await postRpc(server.url, entry.sessionId, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    if (!list.ok || list.envelope?.error) throw new Error(list.error || list.envelope?.error?.message || 'tools/list 失败');
    const tools = list.envelope?.result?.tools;
    entry.tools = Array.isArray(tools) ? tools : [];
  } catch (e) {
    entry.error = String(e?.message || e);
    entry.ts = Date.now() - TTL; // 失败后 RETRY_GAP 内不重试，但本轮仍返回空
  }
  sessions.set(server.url, entry);
  return entry;
}

function cleanIdent(s) {
  return String(s || '').replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
}

function sanitizeSchema(schema) {
  let s = schema;
  if (!s || typeof s !== 'object' || Array.isArray(s)) s = {};
  const out = { ...s };
  delete out.$schema;
  if (!out.type) out.type = 'object';
  if (out.type === 'object' && (!out.properties || typeof out.properties !== 'object')) out.properties = {};
  return out;
}

// 读取所有已配置服务器的工具，返回 OpenAI function schema 列表（失败则跳过该服务器）
export async function listMcpTools(st) {
  registry.clear();
  const servers = parseMcpServers(st);
  if (!servers.length) return [];
  const out = [];
  const usedNames = new Set();
  for (let i = 0; i < servers.length; i++) {
    const server = servers[i];
    const entry = await ensureServer(server);
    if (!entry.tools.length) continue;
    let slug = cleanIdent(server.name).toLowerCase().slice(0, 12) || `srv${i}`;
    if (usedNames.has(slug)) slug = `${slug}${i}`;
    usedNames.add(slug);
    for (const tool of entry.tools) {
      const toolName = String(tool?.name || '').trim();
      if (!toolName) continue;
      const prefix = `mcp_${slug}_`;
      const visible = (prefix + cleanIdent(toolName)).slice(0, 64);
      if (registry.has(visible)) continue;
      registry.set(visible, { url: server.url, serverName: server.name, toolName });
      const desc = String(tool?.description || tool?.title || toolName).replace(/\s+/g, ' ').trim();
      out.push({
        type: 'function',
        function: {
          name: visible,
          description: `[MCP 服务器：${server.name}] ${desc}`.slice(0, 480),
          parameters: sanitizeSchema(tool?.inputSchema)
        }
      });
    }
  }
  return out;
}

export function isMcpToolName(name) {
  return registry.has(String(name || ''));
}

export async function callMcpTool(name, args) {
  const info = registry.get(String(name || ''));
  if (!info) return { ok: false, summary: `未找到 MCP 工具：${name}`, result: { error: `Unknown MCP tool: ${name}` } };
  const server = { name: info.serverName, url: info.url };
  const entry = await ensureServer(server);
  if (entry.error && !entry.tools.length) {
    return { ok: false, summary: `MCP 服务器「${info.serverName}」不可用：${entry.error}`, result: { error: entry.error } };
  }
  const rpc = await postRpc(info.url, entry.sessionId, {
    jsonrpc: '2.0', id: Date.now() % 1000000000, method: 'tools/call',
    params: { name: info.toolName, arguments: args && typeof args === 'object' ? args : {} }
  });
  if (!rpc.ok || rpc.envelope?.error) {
    const msg = rpc.error || rpc.envelope?.error?.message || '调用失败';
    return { ok: false, summary: `MCP「${info.toolName}」调用失败：${String(msg).slice(0, 160)}`, result: { error: msg } };
  }
  if (rpc.sid && rpc.sid !== entry.sessionId) entry.sessionId = rpc.sid;
  const result = rpc.envelope?.result || {};
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts.map(p => {
    if (!p || typeof p !== 'object') return '';
    if (p.type === 'text') return String(p.text || '');
    if (p.type === 'image') return '[图片结果]';
    if (p.type === 'resource') return String(p.resource?.text || p.resource?.uri || '[资源]');
    if (p.type === 'resource_link') return String(p.uri || '[链接]');
    return '';
  }).filter(Boolean).join('\n').trim();
  if (result.isError) {
    return { ok: false, summary: `MCP「${info.toolName}」返回错误：${(text || '未知错误').replace(/\s+/g, ' ').slice(0, 140)}`, result: { error: text || 'MCP tool error' } };
  }
  const summary = text ? text.replace(/\s+/g, ' ').slice(0, 120) : 'MCP 工具已返回结果';
  return { ok: true, summary, result: { ok: true, text, structured: result.structuredContent || undefined } };
}
