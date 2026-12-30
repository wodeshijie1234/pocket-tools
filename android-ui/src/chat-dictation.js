// The recognizer owns only the inserted range. Manual edits and navigation end its session.
export function bindDictation({button, input, phone, showToast}) {
  let active = null;
  const cancel = () => active?.finish(true);
  input.addEventListener('input', cancel);

  button.onclick = async () => {
    if (active) {
      await active.stop();
      return;
    }
    if (input.readOnly || input.disabled) return;
    const original = input.value;
    const before = original.slice(0, input.selectionStart);
    const after = original.slice(input.selectionEnd);
    const handles = [];
    let web, started = false, stopping = false, timer;
    const session = { finish, stop };
    active = session;
    const current = () => active === session && input.isConnected;
    const observer = new MutationObserver(() => { if (!input.isConnected) finish(true); });
    observer.observe(document.body, {subtree:true, childList:true});
    const hide = () => { if (document.hidden) finish(true); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', cancel);
    button.classList.add('is-recording');
    button.setAttribute('aria-pressed', 'true');
    button.setAttribute('aria-label', '停止语音输入');

    function finish(abort = false) {
      if (active !== session) return;
      active = null;
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', cancel);
      button.classList.remove('is-recording');
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', '语音输入');
      for (const h of handles) Promise.resolve(h.remove()).catch(() => {});
      if (abort && started) {
        if (phone) phone.stopVoiceInput({cancel:true}).catch(() => {});
        else try { web.abort(); } catch {}
      }
    }

    // stopListening() returns before the final transcript arrives.
    async function stop() {
      if (!started) return finish(true);
      if (stopping) return;
      stopping = true;
      clearTimeout(timer);
      timer = setTimeout(() => finish(true), 5000);
      try {
        if (phone) await phone.stopVoiceInput();
        else web.stop();
      } catch { finish(true); }
    }

    function result(text, final) {
      if (!current()) return;
      const words = String(text || '').trim();
      if (words) {
        input.value = before + words + after;
        const end = before.length + words.length;
        input.setSelectionRange(end, end);
        input.oninput();
      }
      if (final) {
        finish();
        if (!words && input.value === original) showToast('没有听清，请再试一次');
      }
    }
    function fail(message) {
      if (!current()) return;
      finish(true);
      if (message) showToast(message, true);
    }
    try {
      if (phone) {
        const permission = await phone.requestMicPermission();
        if (!current()) return;
        if (!permission?.granted) return fail('请允许使用麦克风后再试');
        for (const [event, fn] of [
          ['voiceResult', e => result(e.text, e.final)],
          ['voiceError', e => fail(e.message || '语音识别失败，请重试')]
        ]) {
          const handle = await phone.addListener(event, fn);
          if (!current()) return handle.remove();
          handles.push(handle);
        }
        started = true;
        const response = await phone.startVoiceInput();
        if (response?.ok === false) return fail(response.error || '语音输入启动失败');
      } else {
        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Recognition) return fail('当前浏览器不支持语音输入，请在手机 App 内使用');
        web = new Recognition();
        web.lang = 'zh-CN';
        web.interimResults = true;
        web.continuous = false;
        web.onresult = e => {
          const parts = Array.from(e.results);
          result(parts.map(r => r[0]?.transcript).join(''), parts.every(r => r.isFinal));
        };
        web.onerror = e => fail(e.error === 'not-allowed' ? '请允许使用麦克风后再试'
          : e.error === 'no-speech' ? '没有听清，请再试一次' : '语音识别失败，请重试');
        web.onend = () => finish();
        started = true;
        web.start();
      }
      if (current() && !stopping) {
        timer = setTimeout(stop, 60000);
        showToast('正在聆听，请说话…');
      }
    } catch (err) { fail(err?.message || '语音输入启动失败'); }
  };
  return cancel;
}
