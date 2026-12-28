import { Capacitor, registerPlugin } from '@capacitor/core';

const NetProbe = registerPlugin('NetProbe');

function hasNativeNetProbe() {
  const headers = window.Capacitor?.PluginHeaders;
  return Array.isArray(headers) && headers.some(p => p.name === 'NetProbe');
}

export function normalizeRelayBase(raw) {
  let u = String(raw || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  u = u.replace(/\/+$/, '');
  u = u.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  return u;
}

export function buildRelayEndpoint(rawBase, path) {
  const base = normalizeRelayBase(rawBase);
  if (!base) return '';
  const suffix = path.startsWith('/') ? path : '/' + path;
  if (/\/v\d+(?:beta)?(?:\/openai)?$/i.test(base)) return base + suffix;
  return base + '/v1' + suffix;
}

export async function probeHttp({ url, method = 'GET', headers = {}, body = null, timeoutMs = 15000, maxBodyBytes = 524288, followRedirects = undefined }) {
  let targetUrl = String(url || '').trim();
  if (!targetUrl) return { ok: false, status: 0, ttfbMs: 0, totalMs: 0, body: '', headers: {}, error: '地址为空' };
  if (!/^https?:\/\//i.test(targetUrl)) targetUrl = 'https://' + targetUrl;

  const limit = Math.max(4096, Math.min(20 * 1024 * 1024, Number(maxBodyBytes) || 524288));

  if (hasNativeNetProbe()) {
    try {
      const payload = { url: targetUrl, method, headers, body, timeoutMs, maxBodyBytes: limit };
      if (typeof followRedirects === 'boolean') payload.followRedirects = followRedirects;
      return await NetProbe.request(payload);
    } catch (err) {
      return { ok: false, status: 0, ttfbMs: 0, totalMs: 0, body: '', headers: {}, error: err?.message || '请求失败' };
    }
  }

  const t0 = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const init = { method, headers, signal: ctrl.signal };
    if (followRedirects === false) init.redirect = 'manual';
    if (body && ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) init.body = body;
    const res = await fetch(targetUrl, init);
    const ttfbMs = Math.max(1, Math.round(performance.now() - t0));
    const text = method.toUpperCase() === 'HEAD' ? '' : await res.text();
    const totalMs = Math.max(ttfbMs, Math.round(performance.now() - t0));
    const respHeaders = {};
    res.headers.forEach((v, k) => { respHeaders[k.toLowerCase()] = v; });
    return {
      ok: res.ok,
      status: res.status,
      finalUrl: res.url || targetUrl,
      ttfbMs,
      totalMs,
      body: text.slice(0, limit),
      headers: respHeaders,
      error: res.ok ? '' : `HTTP ${res.status}`
    };
  } catch (err) {
    const elapsed = Math.max(1, Math.round(performance.now() - t0));
    const msg = err?.name === 'AbortError' ? `连接超时 (${timeoutMs}ms)` : (err?.message || '网络不可达');
    return { ok: false, status: 0, ttfbMs: elapsed, totalMs: elapsed, body: '', headers: {}, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeMultipart({
  url,
  headers = {},
  fields = {},
  fileField = 'image',
  fileName = 'frame1.png',
  fileMime = 'image/png',
  fileBase64 = '',
  timeoutMs = 120000,
  maxBodyBytes = 16 * 1024 * 1024
}) {
  let targetUrl = String(url || '').trim();
  if (!targetUrl) return { ok: false, status: 0, ttfbMs: 0, totalMs: 0, body: '', error: '地址为空' };
  if (!/^https?:\/\//i.test(targetUrl)) targetUrl = 'https://' + targetUrl;
  const limit = Math.max(4096, Math.min(20 * 1024 * 1024, Number(maxBodyBytes) || 16 * 1024 * 1024));

  if (hasNativeNetProbe()) {
    try {
      return await NetProbe.requestMultipart({
        url: targetUrl,
        headers,
        fields,
        fileField,
        fileName,
        fileMime,
        fileBase64,
        timeoutMs,
        maxBodyBytes: limit
      });
    } catch (err) {
      return { ok: false, status: 0, ttfbMs: 0, totalMs: 0, body: '', error: err?.message || '上传请求失败' };
    }
  }

  const t0 = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields || {})) fd.append(k, String(v ?? ''));
    if (fileBase64) {
      const bin = atob(fileBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      fd.append(fileField, new Blob([bytes], { type: fileMime }), fileName);
    }
    const cleanHeaders = { ...headers };
    delete cleanHeaders['Content-Type'];
    delete cleanHeaders['content-type'];
    const res = await fetch(targetUrl, { method: 'POST', headers: cleanHeaders, body: fd, signal: ctrl.signal });
    const ttfbMs = Math.max(1, Math.round(performance.now() - t0));
    const text = await res.text();
    const totalMs = Math.max(ttfbMs, Math.round(performance.now() - t0));
    return {
      ok: res.ok,
      status: res.status,
      ttfbMs,
      totalMs,
      body: text.slice(0, limit),
      error: res.ok ? '' : `HTTP ${res.status}`
    };
  } catch (err) {
    const elapsed = Math.max(1, Math.round(performance.now() - t0));
    const msg = err?.name === 'AbortError' ? `连接超时 (${timeoutMs}ms)` : (err?.message || '网络不可达');
    return { ok: false, status: 0, ttfbMs: elapsed, totalMs: elapsed, body: '', error: msg };
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadAuthedImageDataUrl({ url, headers = {}, timeoutMs = 180000 }) {
  let targetUrl = String(url || '').trim();
  if (!targetUrl) return { ok: false, status: 0, dataUrl: '', bytes: 0, error: '图片地址为空' };
  if (!/^https?:\/\//i.test(targetUrl)) targetUrl = 'https://' + targetUrl;

  if (hasNativeNetProbe()) {
    try {
      const res = await NetProbe.downloadBinary({ url: targetUrl, headers, timeoutMs, maxBytes: 24 * 1024 * 1024 });
      if (!res?.ok || !res.base64) return { ok: false, status: res?.status || 0, dataUrl: '', bytes: 0, error: res?.error || `HTTP ${res?.status || 0}` };
      const mime = String(res.contentType || 'image/jpeg').split(';')[0].trim() || 'image/jpeg';
      return { ok: true, status: res.status, dataUrl: `data:${mime};base64,${res.base64}`, bytes: res.bytes || 0, error: '' };
    } catch (err) {
      return { ok: false, status: 0, dataUrl: '', bytes: 0, error: err?.message || '图片下载失败' };
    }
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, { method: 'GET', headers, signal: ctrl.signal });
    if (!res.ok) return { ok: false, status: res.status, dataUrl: '', bytes: 0, error: `HTTP ${res.status}` };
    const blob = await res.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('图片读取失败'));
      reader.readAsDataURL(blob);
    });
    return { ok: true, status: res.status, dataUrl, bytes: blob.size, error: '' };
  } catch (err) {
    return { ok: false, status: 0, dataUrl: '', bytes: 0, error: err?.name === 'AbortError' ? '图片下载超时' : (err?.message || '图片下载失败') };
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadAuthedVideoUrl({ url, headers = {}, filename = 'zvid.mp4', timeoutMs = 240000 }) {
  let targetUrl = String(url || '').trim();
  if (!targetUrl) return { ok: false, status: 0, localUrl: '', revoke: () => {}, bytes: 0, error: '视频地址为空' };
  if (!/^https?:\/\//i.test(targetUrl)) targetUrl = 'https://' + targetUrl;

  if (hasNativeNetProbe()) {
    try {
      const res = await NetProbe.downloadToCache({ url: targetUrl, headers, filename, timeoutMs });
      if (!res?.ok || !res.filePath) return { ok: false, status: res?.status || 0, localUrl: '', revoke: () => {}, bytes: 0, error: res?.error || `HTTP ${res?.status || 0}` };
      const localUrl = Capacitor.convertFileSrc('file://' + res.filePath);
      return { ok: true, status: res.status, localUrl, revoke: () => {}, bytes: res.bytes || 0, error: '' };
    } catch (err) {
      return { ok: false, status: 0, localUrl: '', revoke: () => {}, bytes: 0, error: err?.message || '视频下载失败' };
    }
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, { method: 'GET', headers, signal: ctrl.signal });
    if (!res.ok) return { ok: false, status: res.status, localUrl: '', revoke: () => {}, bytes: 0, error: `HTTP ${res.status}` };
    const blob = await res.blob();
    const localUrl = URL.createObjectURL(blob);
    return { ok: true, status: res.status, localUrl, revoke: () => URL.revokeObjectURL(localUrl), bytes: blob.size, error: '' };
  } catch (err) {
    return { ok: false, status: 0, localUrl: '', revoke: () => {}, bytes: 0, error: err?.name === 'AbortError' ? '视频下载超时' : (err?.message || '视频下载失败') };
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeApiKey(raw) {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/^Bearer(?:\s+|$)/i, '')
    .replace(/\s+/g, '');
}

function extractRelayErrorDetail(body) {
  const txt = String(body || '').trim();
  if (!txt) return '';
  try {
    const obj = JSON.parse(txt);
    const msg = obj?.error?.message || obj?.message || obj?.error || '';
    if (typeof msg === 'string' && msg.trim()) return msg.trim().slice(0, 120);
  } catch { /* ignore */ }
  return txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

export async function listRelayModels(baseUrl, apiKey) {
  const headers={Accept:'application/json'};
  const cleanKey = sanitizeApiKey(apiKey);
  if (cleanKey) headers.Authorization='Bearer '+cleanKey;
  let res=await probeHttp({url:buildRelayEndpoint(baseUrl,'/models'),method:'GET',headers,timeoutMs:15000});
  if (!res.ok && res.status===404) {
    const rawBase = normalizeRelayBase(baseUrl);
    const altUrl = rawBase + '/models';
    if (altUrl !== buildRelayEndpoint(baseUrl,'/models')) {
      res = await probeHttp({url:altUrl,method:'GET',headers,timeoutMs:15000});
    }
  }
  if (!res.ok) {
    const detail = extractRelayErrorDetail(res.body);
    const suffix = detail ? `（${detail}）` : '';
    const error=res.status===401 || res.status===403 ? `API Key 认证失败（HTTP ${res.status}）${suffix}` :
      res.status===404 ? `该地址未提供模型列表（HTTP 404）${suffix}` :
      res.status ? `获取模型失败（HTTP ${res.status}）${suffix}` : `无法连接站点${res.error ? `（${res.error}）` : '，请检查网络和接口地址'}`;
    return {error};
  }
  let data;
  try {data=JSON.parse(res.body);}
  catch {return {error:'接口返回的模型列表格式有误'};}
  const rows=[data?.data,data?.models,data].find(Array.isArray) || [];
  const ids=rows.map(row=>typeof row==='string' ? row : row?.id)
    .filter(id=>typeof id==='string' && id.trim()).map(id=>id.trim());
  if (!ids.length) return {error:'接口没有返回可用模型'};
  return {models:[...new Set(ids)].sort((a,b)=>a.localeCompare(b)),totalMs:res.totalMs};
}

function contentText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(part=>typeof part?.text==='string' ? part.text : '').join('');
  return '';
}

export function extractSseDelta(jsonObj) {
  if (!jsonObj || typeof jsonObj !== 'object') return { text: '', reasoning: '', model: '', toolCalls: null, finishReason: '' };
  const model = jsonObj.model || '';
  // OpenAI chat.completions chunk
  const choice = Array.isArray(jsonObj.choices) ? jsonObj.choices[0] : null;
  if (choice) {
    const d = choice.delta || choice.message || {};
    const text = contentText(d.content) || contentText(choice.text);
    const reasoning = contentText(d.reasoning_content) || contentText(d.reasoning);
    const rawTc = Array.isArray(d.tool_calls) ? d.tool_calls : null;
    const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : '';
    return { text, reasoning, model, toolCalls: rawTc, finishReason };
  }
  // Anthropic / Responses API fallback shapes
  if (jsonObj.type === 'content_block_delta' && jsonObj.delta?.text) {
    return { text: jsonObj.delta.text, reasoning: '', model, toolCalls: null, finishReason: '' };
  }
  if (jsonObj.type === 'content_block_delta' && jsonObj.delta?.thinking) {
    return { text: '', reasoning: contentText(jsonObj.delta.thinking), model, toolCalls: null, finishReason: '' };
  }
  if (typeof jsonObj.delta === 'string') {
    return jsonObj.type?.includes('reasoning')
      ? { text: '', reasoning: jsonObj.delta, model, toolCalls: null, finishReason: '' }
      : { text: jsonObj.delta, reasoning: '', model, toolCalls: null, finishReason: '' };
  }
  return { text: '', reasoning: '', model, toolCalls: null, finishReason: '' };
}

function mergeToolCallDeltas(map, deltas) {
  if (!Array.isArray(deltas) || !deltas.length) return false;
  for (let i = 0; i < deltas.length; i++) {
    const tc = deltas[i];
    if (!tc || typeof tc !== 'object') continue;
    const baseIdx = Number.isInteger(tc.index) ? tc.index : i;
    let idx = baseIdx;
    let entry = map.get(idx);
    // Some OpenAI-compatible proxies omit `tc.index` when emitting multiple parallel tool calls in separate chunks,
    // sending a brand-new `tc.id` at i=0; allocate a fresh slot instead of corrupting the previous tool call!
    if (entry && tc.id && entry.id && tc.id !== entry.id && !Number.isInteger(tc.index)) {
      idx = map.size;
      entry = map.get(idx);
    }
    if (!entry) {
      entry = {
        id: tc.id || `call_${idx}_${Date.now().toString(36)}`,
        type: tc.type || 'function',
        function: { name: '', arguments: '' }
      };
      map.set(idx, entry);
    }
    if (tc.id) entry.id = tc.id;
    if (tc.type) entry.type = tc.type;
    if (tc.function?.name) {
      const n = String(tc.function.name);
      if (!entry.function.name) entry.function.name = n;
      else if (n !== entry.function.name && !entry.function.name.endsWith(n)) entry.function.name += n;
    }
    if (tc.function?.arguments) {
      const a = String(tc.function.arguments);
      if (entry.function.arguments && a === entry.function.arguments && a.trim().startsWith('{') && a.trim().endsWith('}')) {
        // Relay resent complete arguments object; avoid duplicating JSON!
      } else {
        entry.function.arguments += a;
      }
    }
  }
  return map.size > 0;
}

function finalizeToolCalls(map) {
  if (!map || !map.size) return [];
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v)
    .filter(v => v.function?.name);
}

// Dispatch complete SSE events, including multiline data and split CRLF boundaries.
export function createSseDecoder(onData) {
  let buffer='', data=[], first=true, sawData=false, ended=false;
  const dispatch=at=>{
    if (!data.length) return;
    const value=data.join('\n');data=[];
    if (value==='[DONE]') ended=true;
    onData(value,at);
  };
  const line=(value,at)=>{
    if (first) {value=value.replace(/^\uFEFF/,'');first=false;}
    if (!value) return dispatch(at);
    if (!value.startsWith('data:')) return;
    sawData=true;
    data.push(value.slice(5).replace(/^ /,''));
  };
  return {
    push(value,at,final=false) {
      buffer+=value;
      let boundary;
      while (!ended && (boundary=/\r\n|\r|\n/.exec(buffer))) {
        if (!final && boundary[0]==='\r' && boundary.index===buffer.length-1) break;
        line(buffer.slice(0,boundary.index),at);
        buffer=buffer.slice(boundary.index+boundary[0].length);
      }
      if (final && !ended) {if (buffer) line(buffer,at);buffer='';dispatch(at);}
    },
    get sawData(){return sawData;},get ended(){return ended;}
  };
}

export function streamRelayChat({ url, apiKey, payload, timeoutMs = 60000, onDelta, managedTimeout = false, stopAtFirstOutput = false }) {
  const requestId = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'text/event-stream'
  };
  const cleanKey = sanitizeApiKey(apiKey);
  if (cleanKey) headers['Authorization'] = `Bearer ${cleanKey}`;
  const body = JSON.stringify(payload);
  let ttftMs=0, contentMs=0, reasoningMs=0, firstEventMs=0, firstOutputKind='';
  const timings=()=>({ttftMs,contentMs,reasoningMs,firstEventMs,firstOutputKind,
    ...(stopAtFirstOutput ? {probeMode:'first-output'} : {})});
  const observe=(text,reasoning,elapsed)=>{
    const ms=Math.max(1,Math.round(elapsed));
    if (!contentMs && text.trim()) contentMs=ms;
    if (!reasoningMs && reasoning.trim()) reasoningMs=ms;
    if (!ttftMs && (text.trim() || reasoning.trim())) {
      ttftMs=ms;firstOutputKind=text.trim() ? 'content' : 'reasoning';
    }
  };

  if (hasNativeNetProbe()) {
    let listenerHandle = null;
    let streamError = '', cancelled = false, buffered = false;
    let fullText = '';
    let reasoningText = '';
    let detectedModel = '';
    let finishReason = '';
    let chunkCount = 0;
    const toolCallMap = new Map();

    const promise = (async () => {
      listenerHandle = await NetProbe.addListener('streamChunk', evt => {
        if (cancelled || !evt || evt.requestId !== requestId) return;
        const raw = String(evt.data || '').trim();
        if (!raw || raw === '[DONE]') return;
        try {
          const parsed = JSON.parse(raw);
          if (stopAtFirstOutput && ttftMs) return;
          if (!firstEventMs) firstEventMs=Math.max(1,Math.round(evt.elapsedMs));
          if (parsed.error || parsed.type==='error') {
            const em = parsed.error?.message || JSON.stringify(parsed.error || parsed);
            streamError = String(em);
            onDelta?.({ error: streamError, elapsedMs: evt.elapsedMs });
            return;
          }
          const { text, reasoning, model, toolCalls, finishReason: fr } = extractSseDelta(parsed);
          if (model) detectedModel = model;
          if (fr) finishReason = fr;
          if (reasoning) reasoningText += reasoning;
          if (text) fullText += text;
          const gotTc = mergeToolCallDeltas(toolCallMap, toolCalls);
          if (text || reasoning || gotTc) {
            if (text || reasoning) observe(text,reasoning,evt.elapsedMs);
            else if (!ttftMs) ttftMs = Math.max(1, Math.round(evt.elapsedMs));
            chunkCount++;
            onDelta?.({
              text, reasoning, fullText, reasoningText,
              toolCalls: gotTc ? finalizeToolCalls(toolCallMap) : undefined,
              model: detectedModel, elapsedMs: evt.elapsedMs, chunkCount
            });
          }
        } catch { /* ignore malformed SSE comment line */ }
      });

      try {
        if (cancelled) return {ok:false,aborted:true,ttftMs:0,totalMs:0,status:0};
        const res = await NetProbe.streamChat({ requestId, url, method: 'POST', headers, body, timeoutMs,
          totalTimeout:!managedTimeout,stopAtFirstOutput });
        // Drain any in-flight Capacitor `streamChunk` events before removing the listener so the
        // final SSE chunk (e.g. closing `tool_calls` JSON) is never lost on fast Android WebViews.
        if (!stopAtFirstOutput && res?.ok && !cancelled) {
          await new Promise(r => setTimeout(r, 25));
        }
        // Native completion can reach JavaScript before the matching listener event.
        if (stopAtFirstOutput && res.firstOutputPayload && !(fullText.trim() || reasoningText.trim())) {
          try {
            const delta=extractSseDelta(JSON.parse(res.firstOutputPayload));
            fullText=delta.text;reasoningText=delta.reasoning;detectedModel=delta.model;
            chunkCount=1;
            observe(fullText,reasoningText,res.ttftMs);
          } catch { /* A malformed payload cannot create a successful probe. */ }
        }
        if (res.firstEventMs>0) firstEventMs=res.firstEventMs;
        if (res.ttftMs>0 && (!ttftMs || stopAtFirstOutput)) {
          ttftMs=res.ttftMs;contentMs=res.contentMs || 0;reasoningMs=res.reasoningMs || 0;
          firstOutputKind=res.firstOutputKind || '';
        }
        if (res.ok && !fullText && !reasoningText && !toolCallMap.size && res.rawFallback) {
          buffered = true;
          try {
            const parsed = JSON.parse(res.rawFallback);
            if (parsed.error) {
              return { ok: false, status: res.status || 400, ttftMs, totalMs: res.totalMs, text: '', model: '', error: parsed.error.message || JSON.stringify(parsed.error) };
            }
            const { text, reasoning, model, toolCalls, finishReason: fr } = extractSseDelta(parsed);
            if (model) detectedModel = model;
            if (fr) finishReason = fr;
            if (reasoning) reasoningText += reasoning;
            if (text) fullText = text;
            mergeToolCallDeltas(toolCallMap, toolCalls);
            if (text || reasoning || toolCallMap.size) {
              onDelta?.({ text, reasoning, fullText, reasoningText, toolCalls: finalizeToolCalls(toolCallMap), model: detectedModel, elapsedMs: res.totalMs, chunkCount: 1, buffered:true });
            }
          } catch { /* non-json fallback */ }
        }
        if (!res.ok) {
          let errMsg = res.error || `HTTP ${res.status}`;
          if (res.errorBody) {
            try {
              const ej = JSON.parse(res.errorBody);
              errMsg = ej?.error?.message || ej?.message || res.errorBody.slice(0, 180);
            } catch {
              errMsg = res.errorBody.slice(0, 180) || errMsg;
            }
          }
          return { ok: false, status: res.status, ...timings(), headerMs:res.headerMs, totalMs: res.totalMs, text: fullText, reasoning: reasoningText, toolCalls: finalizeToolCalls(toolCallMap), finishReason, model: detectedModel, aborted: Boolean(res.aborted), error: errMsg, errorKind: res.errorKind };
        }
        const finalTc = finalizeToolCalls(toolCallMap);
        return {
          ok: !streamError && !res.aborted && Boolean((fullText || '').trim() || (reasoningText || '').trim() || finalTc.length),
          buffered,
          status: res.status,
          ...timings(),headerMs:res.headerMs,
          totalMs: res.totalMs,
          text: fullText,
          reasoning: reasoningText,
          toolCalls: finalTc,
          finishReason,
          model: detectedModel || payload.model,
          chunkCount,
          aborted: Boolean(res.aborted),
          error: streamError || (fullText || reasoningText || finalTc.length || res.aborted ? '' : '未收到有效的模型回复')
        };
      } finally {
        const handle = listenerHandle;
        listenerHandle = null;
        if (handle) await handle.remove().catch(() => {});
      }
    })().catch(err => ({ok:false, status:0, ...timings(), totalMs:0, aborted:cancelled, error:err?.message || '连接失败'}));

    return {
      promise,
      abort: () => { cancelled = true; if (listenerHandle) NetProbe.abortStream({ requestId }).catch(() => {}); }
    };
  }

  // Browser / Playwright fetch stream implementation
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = managedTimeout ? null : setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const t0 = performance.now();

  const promise = (async () => {
    let fullText = '';
    let reasoningText = '';
    let detectedModel = '';
    let finishReason = '';
    let headerMs=0;
    let status = 0, streamError = '';
    let chunkCount = 0;
    const toolCallMap = new Map();
    try {
      const res = await fetch(url, { method: 'POST', headers, body, signal: ctrl.signal });
      headerMs=Math.max(1,Math.round(performance.now()-t0));
      status = res.status;
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        let errMsg = `HTTP ${res.status}`;
        if (errBody) {
          try {
            const ej = JSON.parse(errBody);
            errMsg = ej?.error?.message || ej?.message || errBody.slice(0, 180);
          } catch {
            errMsg = errBody.slice(0, 180);
          }
        }
        return { ok: false, status: res.status, ttftMs: 0, totalMs: Math.round(performance.now() - t0), text: '', reasoning: '', model: '', aborted: false, error: errMsg };
      }

      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.body || ctype.includes('application/json')) {
        const raw = await res.text();
        const totalMs = Math.max(1, Math.round(performance.now() - t0));
        // Could still be event-stream text without header, or plain JSON
        if (/^data:/m.test(raw)) {
          const events=createSseDecoder(d=>{
            if (!d || d==='[DONE]') return;
            try {
              const parsed = JSON.parse(d);
              if (parsed.error) streamError = String(parsed.error.message || parsed.error);
              const { text, reasoning, model, toolCalls, finishReason: fr } = extractSseDelta(parsed);
              if (model) detectedModel = model;
              if (fr) finishReason = fr;
              if (reasoning) reasoningText += reasoning;
              if (text) fullText += text;
              mergeToolCallDeltas(toolCallMap, toolCalls);
            } catch {}
          });
          events.push(raw,totalMs,true);
          const finalTc = finalizeToolCalls(toolCallMap);
          onDelta?.({ text: fullText, reasoning: reasoningText, fullText, reasoningText, toolCalls: finalTc, model: detectedModel, elapsedMs: totalMs, chunkCount: 1, buffered:true });
          return { ok: !streamError && Boolean(fullText.trim() || reasoningText.trim() || finalTc.length), buffered: true, status: res.status, ...timings(), headerMs, totalMs, text: fullText, reasoning: reasoningText, toolCalls: finalTc, finishReason, model: detectedModel || payload.model, chunkCount: 1, aborted: false, error: streamError || (fullText || reasoningText || finalTc.length ? '' : '未收到有效的模型回复') };
        }
        const parsed = JSON.parse(raw);
        if (parsed.error) {
          return { ok: false, status: res.status, ttftMs: 0, totalMs, text: '', model: '', error: parsed.error.message || JSON.stringify(parsed.error) };
        }
        const { text, reasoning, model, toolCalls, finishReason: fr } = extractSseDelta(parsed);
        fullText = text;
        reasoningText = reasoning;
        if (fr) finishReason = fr;
        mergeToolCallDeltas(toolCallMap, toolCalls);
        const finalTc = finalizeToolCalls(toolCallMap);
        detectedModel = model || payload.model;
        onDelta?.({ text, reasoning, fullText, reasoningText, toolCalls: finalTc, model: detectedModel, elapsedMs: totalMs, chunkCount: 1, buffered:true });
        return { ok: !streamError && Boolean(fullText.trim() || reasoningText.trim() || finalTc.length), buffered: true, status: res.status, ...timings(), headerMs, totalMs, text: fullText, reasoning: reasoningText, toolCalls: finalTc, finishReason, model: detectedModel, chunkCount: 1, aborted: false, error: streamError || (fullText || reasoningText || finalTc.length ? '' : '未收到有效的模型回复') };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let raw='';
      const events=createSseDecoder((payloadStr,nowMs)=>{
        if (!payloadStr || payloadStr==='[DONE]') return;
        if (stopAtFirstOutput && (ttftMs || streamError)) return;
        try {
          const parsed=JSON.parse(payloadStr);
          if (!firstEventMs) firstEventMs=Math.max(1,nowMs);
          if (parsed.error || parsed.type==='error') {streamError=String(parsed.error?.message || parsed.error || '模型返回错误');return;}
          const {text,reasoning,model,toolCalls,finishReason:fr}=extractSseDelta(parsed);
          if (model) detectedModel=model;
          if (fr) finishReason=fr;
          fullText+=text;reasoningText+=reasoning;
          const gotTc = mergeToolCallDeltas(toolCallMap, toolCalls);
          if (text || reasoning || gotTc) {
            if (text || reasoning) observe(text,reasoning,nowMs);
            else if (!ttftMs) ttftMs=Math.max(1,Math.round(nowMs));
            chunkCount++;
            onDelta?.({text,reasoning,fullText,reasoningText,toolCalls:gotTc?finalizeToolCalls(toolCallMap):undefined,model:detectedModel,elapsedMs:nowMs,chunkCount});
          }
        } catch { /* Ignore malformed stream events. */ }
      });
      while (true) {
        const { value, done } = await reader.read();
        const text=done ? decoder.decode() : decoder.decode(value,{stream:true});
        if (!events.sawData) raw+=text;
        events.push(text,Math.max(1,Math.round(performance.now()-t0)),done);
        if (events.sawData) raw='';
        if (stopAtFirstOutput && (ttftMs || streamError)) {
          // A health probe measures first output and must not wait for stream completion.
          reader.cancel().catch(()=>{});
          ctrl.abort();
          break;
        }
        if (events.ended) {reader.cancel().catch(()=>{});break;}
        if (done) break;
      }
      const totalMs = Math.max(1, Math.round(performance.now() - t0));
      const buffered=!events.sawData;
      if (buffered && raw.trim()) {
        const parsed=JSON.parse(raw);
        if (parsed.error) streamError=String(parsed.error.message || parsed.error);
        const delta=extractSseDelta(parsed);
        fullText=delta.text;reasoningText=delta.reasoning;detectedModel=delta.model || detectedModel;
        if (delta.finishReason) finishReason=delta.finishReason;
        mergeToolCallDeltas(toolCallMap, delta.toolCalls);
        if (fullText || reasoningText || toolCallMap.size) onDelta?.({...delta,fullText,reasoningText,toolCalls:finalizeToolCalls(toolCallMap),elapsedMs:totalMs,chunkCount:1,buffered:true});
      }
      const finalTc = finalizeToolCalls(toolCallMap);
      return {
        ok: !streamError && Boolean(fullText.trim() || reasoningText.trim() || finalTc.length),
        status: res.status,
        ...timings(),headerMs,buffered,
        totalMs,
        text: fullText,
        reasoning: reasoningText,
        toolCalls: finalTc,
        finishReason,
        model: detectedModel || payload.model,
        chunkCount,
        aborted: false,
        error: streamError || (fullText || reasoningText || finalTc.length ? '' : '未收到有效的模型回复')
      };
    } catch (err) {
      const totalMs = Math.max(1, Math.round(performance.now() - t0));
      const aborted = ctrl.signal.aborted && !timedOut;
      return {
        ok: false,
        status,
        ...timings(),headerMs,
        totalMs,
        text: fullText,
        reasoning: reasoningText,
        model: detectedModel || payload.model,
        chunkCount,
        aborted,
        errorKind: timedOut ? 'timeout' : err instanceof SyntaxError ? 'format' : 'network',
        error: timedOut ? '连接超时' : aborted ? '' : (err?.message || '流式连接中断')
      };
    } finally {
      clearTimeout(timer);
    }
  })();

  return {
    promise,
    abort: () => ctrl.abort()
  };
}
