import { Capacitor } from '@capacitor/core';

export const APP_VERSION = '5.6.5';
const SEEN_VERSION_KEY = 'pocket.seen_version.v1';

export const RELEASE_NOTES = [
  {
    version: '5.6.5',
    date: '2026-12-28',
    title: '关于页面升级 Contributions 贡献者列表 + 手机模式体验优化',
    items: [
      '「设置 → 关于应用」升级为 Contributions 贡献者模块，实时同步 GitHub 仓库贡献者头像与 commits 提交数，点击直达开发者主页',
      '优化「📱手机」模式开关对比度（关闭灰框、开启亮蓝底），补齐暂停/停止按钮与实时进度回显，并恢复内置极速规划引擎优先'
    ]
  },
  {
    version: '5.6.0',
    date: '2026-12-28',
    title: '重磅合并升级：对话 ↔ 原生控机双通道闭环 + 离线图片识字 + Excel/Word 产出',
    items: [
      '流式对话与原生控机内核全面打通：新增「📱手机」直控开关、一次性后台执行与真实结果回传，支持忙时自动排队',
      '新增端侧离线中文 OCR「图片识字」（多图批量离线识别，图片不出手机），文档转换优先离线识字；控机内核支持联网搜索与自动生成真实 Excel / Word 文件并一键分享',
      '悬浮胶囊支持一键「隐藏」切换为 24dp 后台迷你圆点与状态栏实时进度'
    ]
  },
  {
    version: '5.5.4',
    date: '2026-12-28',
    title: '鸿蒙 5 免无障碍全能语音模式 + 6 大品牌精准权限引导',
    items: [
      '新增鸿蒙 5 兼容容器自动识别与「免无障碍直接用」持久化开关，不依赖无障碍也能语音问答、联网搜索、影院点播、管理倒计时与调音量',
      '按品牌独立调度荣耀/华为/小米/OPPO/vivo/三星无障碍与防后台关闭跳转，并逐一校对最新系统真实菜单名称'
    ]
  },
  {
    version: '5.4.7',
    date: '2026-12-28',
    title: '对话 10 大全能工具链 + 富媒体内嵌直显直播',
    items: [
      '流式对话接入 10 大工具（联网搜索、读网页、GitHub、全网去水印、口袋影院搜片、AI 生图、服务监控、倒计时、时间与手机操控）',
      '去水印直接在气泡内嵌可播放无水印视频/九宫格图集/音频；影院搜片支持海报卡片一键点播；搜索来源卡片默认折叠不刷屏'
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
