import { Capacitor } from '@capacitor/core';

export const APP_VERSION = '5.4.0';
const SEEN_VERSION_KEY = 'pocket.seen_version.v1';

export const RELEASE_NOTES = [
  {
    version: '5.4.0',
    date: '2026-12-28',
    title: '重磅上线「对话全能工具链」：联网搜索 + 读网页 + 手机控机 + 全内置工具一句话直达',
    items: [
      '「流式对话」正式升级为全能工具调用智能体，内置 10 大实用工具：实时联网搜索、读取网页正文、GitHub AI 热榜检索、全网去水印解析、口袋影院搜片、AI 绘图生图、服务监控巡检、当前时间、倒计时管理以及跨应用手机操控',
      '支持标准多轮流式工具调用与中转站全模型兼容：不支持原生工具字段的渠道会自动降级为轻量文本工具协议，确保中转站各类模型都能稳定调用工具',
      '对话气泡内置实时工具执行进度条与富媒体结果卡片（生图直显、影院搜片卡片、无水印直链一键复制），并在输入栏新增「🔧 工具链」一键开关，随时切换纯对话模式',
      '同步包含中转站草稿自动保存防 401、监控密钥自动同步及三星/国产机型无障碍防重复弹窗修复'
    ]
  },
  {
    version: '5.1.0',
    date: '2026-12-26',
    title: '重磅上线「口袋影院」：高清无广播放 + 弹幕互动 + AI 选片',
    items: [
      '新增「口袋影院」，提供精选推荐、多维度片库筛选（含短剧分类）、高分榜单与精准搜索，支持首页续播直达',
      '内置高速直连播放与多线路自动容灾切换，支持横屏沉浸全屏、真实弹幕互动、双击快进/快退、长按 2 倍速、记忆倍速、跳过片头、追剧收藏与断点续播',
      '内置「AI 找片」私人选片师，说出心情或想看的类型即可智能匹配可播片单'
    ]
  },
  {
    version: '5.0.0',
    date: '2026-12-26',
    title: '语音控机全面升级：极速原生引擎 + 视觉精准定位 + 持续免手对话',
    items: [
      '全链路升级为独立原生语音控机引擎，切换至任意全屏应用均可后台稳定持续对话与执行，告别卡顿与断麦',
      '全新视觉定位与多步连招能力，纯图标按钮与复杂列表均可精准点选；内置本地毫秒级快捷指令（打开应用、搜索、滑动、音量与返回等）',
      '悬浮胶囊支持实时声纹动效、自动避让穿透点击、自由拖拽与敏感操作安全确认闸，交互更顺手'
    ]
  },
  {
    version: '2.0.0',
    date: '2026-12-26',
    title: '口袋妖怪 2.0：全新悬浮语音球与免 Root 语音控机',
    items: [
      '底部导航栏升级为黄金 5 格，居中常驻流光语音球，一键开启全屏持续语音对话与跨应用控机；首页顶部提供「继续对话」快捷入口',
      '支持免 Root 无障碍跨应用操控与硬件回声消除，提供按手机品牌定制的无障碍权限引导'
    ]
  },
  {
    version: '1.90',
    date: '2026-12-26',
    title: '上线「全网去水印」与远程在线更新（OTA）',
    items: [
      '新增「全网去水印」，支持抖音、小红书、快手、B站、微博等主流平台无水印视频与图集提取、多画质切换、原声提取与一键保存分享',
      '新增应用内在线检查更新（OTA）与高速下载通道，支持安全校验与一键覆盖升级'
    ]
  },
  {
    version: '1.75',
    date: '2026-12-25',
    title: '重磅上线「AI 表情包」与高帧率动图工坊',
    items: [
      '新增「AI 表情包」，支持一句话生成高清首帧图并一键转制流畅动态表情，支持自定义配文、帧率切换、全屏预览与微信/QQ 体积自适应',
      '动图工坊支持视频剪辑抽帧、画质与帧率微调、一键保存相册及分享好友'
    ]
  },
  {
    version: '1.58',
    date: '2026-12-23',
    title: '上线「文档转换」全能扫描与 PDF / Word 工具',
    items: [
      '支持 A4 自动纠偏、锐化去阴影、保留红章、试卷去手写、透视裁切、白笔涂抹、电子签名、书籍拆页与证件照模板',
      '支持 Word (.docx) 在线编辑与翻译，以及 PDF 合并、拆分、压缩、水印、转长图与 PDF / Word 互转'
    ]
  }
];

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function showChangelogModal({ auto = false } = {}) {
  try {
    const seen = localStorage.getItem(SEEN_VERSION_KEY);
    if (auto) {
      if (seen === APP_VERSION) return false;
      // Only auto-popup on native Android or when upgrading from a previously recorded version
      const isNative = Boolean(Capacitor?.isNativePlatform?.());
      if (!isNative && !seen) return false;
    }
  } catch { /* ignore */ }

  document.getElementById('app-changelog-modal')?.remove();
  const latest = RELEASE_NOTES[0];
  const older = RELEASE_NOTES.slice(1);

  const modal = document.createElement('div');
  modal.id = 'app-changelog-modal';
  modal.className = 'stk-cfg-modal';
  modal.innerHTML = `
    <div class="stk-cfg-sheet app-cl-sheet" role="dialog" aria-label="版本更新日志">
      <div class="card-row-between">
        <div class="app-cl-head">
          <span class="app-cl-badge">v${esc(latest.version)}</span>
          <h3>口袋妖怪 更新日志</h3>
        </div>
        <button type="button" class="text-btn subtle" id="app-cl-close">关闭</button>
      </div>
      <div class="app-cl-body">
        <div class="app-cl-ver">
          <div class="card-row-between">
            <strong>${esc(latest.title)}</strong>
            <small class="muted-note">${esc(latest.date)}</small>
          </div>
          <ul class="app-cl-list">
            ${latest.items.map(it => `<li>${esc(it)}</li>`).join('')}
          </ul>
        </div>
        ${older.map(rel => `
          <details class="app-cl-older">
            <summary>v${esc(rel.version)} · ${esc(rel.title)} (${esc(rel.date)})</summary>
            <ul class="app-cl-list">
              ${rel.items.map(it => `<li>${esc(it)}</li>`).join('')}
            </ul>
          </details>
        `).join('')}
      </div>
      <button type="button" class="stk-gen-primary" id="app-cl-ok">知道了</button>
    </div>
  `;
  document.body.appendChild(modal);

  const dismiss = () => {
    try { localStorage.setItem(SEEN_VERSION_KEY, APP_VERSION); } catch { /* ignore */ }
    modal.remove();
  };
  modal.addEventListener('click', e => { if (e.target === modal) dismiss(); });
  modal.querySelector('#app-cl-close').onclick = dismiss;
  modal.querySelector('#app-cl-ok').onclick = dismiss;
  return true;
}
