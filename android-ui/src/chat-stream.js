import {streamRelayChat} from './net-bridge.js';

const firstTokenMs = 300_000;
const idleMs = 90_000;

// Only interactive conversations use a sliding deadline. Probes keep their own budgets.
export function streamConversation({onDelta, ...request}) {
  const started = performance.now();
  let timer, finished = false, hasOutput = false, finish;
  const promise = new Promise(resolve => { finish = resolve; });
  function settle(result) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    finish(result);
  }
  function stop(aborted) {
    if (finished) return;
    // A native disconnect can complete later. Don't block the retry button on it.
    settle({
      ok:false, aborted, totalMs:Math.round(performance.now()-started),
      errorKind:aborted ? '' : hasOutput ? 'idle' : 'first'
    });
    task.abort();
  }
  function arm(ms) {
    clearTimeout(timer);
    timer = setTimeout(()=>stop(false), ms);
  }
  const task = streamRelayChat({
    ...request, timeoutMs:firstTokenMs, managedTimeout:true,
    onDelta(delta) {
      if (finished) return;
      if (delta.text?.trim() || delta.reasoning?.trim() || delta.toolCalls?.length) hasOutput = true;
      if (hasOutput && (delta.text || delta.reasoning || delta.toolCalls?.length)) arm(idleMs);
      onDelta(delta);
    }
  });
  arm(firstTokenMs);
  task.promise.then(result=>{
    if (result.errorKind==='timeout' && !hasOutput && result.totalMs>=firstTokenMs) {
      result.errorKind='first';
    }
    settle(result);
  }, error=>settle({ok:false,errorKind:'network',error:error.message}));
  return {promise, abort:()=>stop(true)};
}

export function chatFailure(result, effort, apiKey) {
  const {status, errorKind} = result;
  if (errorKind==='first') return '首字等待超时，5 分钟内没有收到模型输出。';
  if (errorKind==='idle') return '生成中断，已连续 90 秒没有新内容。已保留收到的部分。';
  if (errorKind==='timeout') return '网络连接超时，请检查网络或站点是否可用。';
  if (errorKind==='format') return '接口返回的内容无法解析，请检查接口地址和对话格式。';
  const detail=String(result.error || '').replaceAll(apiKey,'***')
    .replace(/(?:Bearer\s+|sk-)[\w.-]+/gi,'***').trim().slice(0,220);
  if (errorKind==='network' || !status) {
    if (/failed to fetch|load failed|networkerror/i.test(detail)) {
      return '网络请求失败，请检查网络和站点地址。网页预览还可能受到跨域限制。';
    }
    return '网络连接中断。'+detail;
  }
  if (effort && (/reasoning[_ .-]?effort|思考强度/i.test(detail) ||
    ([400,422].includes(status) && /^HTTP (400|422)$/.test(detail)))) {
    return '接口可能不支持该思考强度，请切回「默认」后重新发送。 '+detail;
  }
  if (status>=200 && status<300) {
    return detail && detail!=='未收到有效的模型回复'
      ? '模型返回了错误。'+detail
      : '接口已连接，但模型没有返回有效内容。请检查模型 ID 和当前服务状态。';
  }
  const hints={
    401:'接口认证失败，请检查 API Key。',
    403:'接口拒绝访问，请检查模型权限。',
    404:'接口或模型未找到，请检查地址和模型名称。',
    408:'接口等待请求超时。',
    413:'接口拒绝了过大的请求，请减少附件或缩短对话。',
    429:'接口限制了请求，请检查额度或稍后再试。',
    502:'网关无法取得有效回复。',
    503:'模型服务暂时不可用。',
    504:'网关等待上游回复超时。'
  };
  const hint=hints[status] || (status>=500 ? '模型服务异常。' : '接口返回异常。');
  return hint + (detail && detail!=='HTTP '+status ? ' '+detail : '');
}
