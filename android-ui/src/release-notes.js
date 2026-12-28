import { Capacitor } from '@capacitor/core';

export const APP_VERSION = '5.4.5';
const SEEN_VERSION_KEY = 'pocket.seen_version.v1';

export const RELEASE_NOTES = [
  {
    version: '5.4.5',
    date: '2026-12-28',
    title: '全盘加固 10 大对话工具参数容错、日期智能解析与倒计时实时同步',
    items: [
      '彻底修复对话添加倒计时报「标题或日期格式无效」的问题：全面兼容单数字日期（2027-1-5）、斜杠/点号/中文日期（2027年1月5日 / 1月5日）、相对日期（明天/后天/3天后）、别名字段（name/target_date/create）及删除倒计时；新增倒计时后实时热同步到首页与倒计时页，无需重启且绝不丢失',
      '全盘加固全部 10 大工具参数解析：自动解包部分中转模型返回的双层转义 JSON 字符串、Markdown 代码块与尾随逗号，并为全部 10 个工具补齐常见参数别名容错（含 AI 生图横竖屏自动映射分辨率）',
      '包含真接口实测修复的抖音无水印直链提取、口袋影院搜片、Bing 联网搜索、生图卡片自动压缩防爆存及点击大图预览'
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
