import { Capacitor } from '@capacitor/core';

export const APP_VERSION = '5.9.9';
const SEEN_VERSION_KEY = 'pocket.seen_version.v1';

export const RELEASE_NOTES = [
  {
    version: '5.9.9',
    date: '2026-12-29',
    title: '统一完结回应用与悬浮球自动收起 + 持续刷视频循环模式 + 短信防重复死循环',
    items: ['统一语音与对话控机收尾逻辑：完结汇报类自动回应用展示并隐藏悬浮球，留在目标 App/保持前台类不强行拉回且完结自动收起，语音反问自动开麦续听；新增零消耗原生持续定时滑动循环（如每 10 秒自动下滑刷视频）；移除 48 步操作上限并加入两步往返死循环与防重复点开相同短信拦截。']
  },
  {
    version: '5.9.8',
    date: '2026-12-29',
    title: '定时任务新增执行结果记录与可展开失败日志',
    items: ['定时任务自动触发与手动「试跑」现均会持久化记录执行时间、耗时、成功/失败原因摘要与逐步执行日志，任务卡片直接展示失败原因并支持一键展开查看完整日志。']
  },
  {
    version: '5.9.7',
    date: '2026-12-29',
    title: '语音操控全链路体验根治 + 定时任务试跑/暂停与复合指令修复 + 对话界面全面升级',
    items: ['全面优化语音收音停顿与防干扰分级、恢复对话控机顶部悬浮胶囊并新增完结/报错清晰提示；修复复合定时任务与闹钟提醒创建、我的文件打开分享及多项授权/备份隐患；新增智能体欢迎快捷页、精简参数胶囊、任务耗时与完成时间、定时任务试跑/暂停、侧边栏「我的文件」及站点卡片一键测速。']
  },
  {
    version: '5.9.6',
    date: '2026-12-29',
    title: '切后台不断流 + 纠偏发送 + 完成态绿勾彩球 + 语音收音分段重构',
    items: ['新增后台流式保活、推理/过程标题吸顶、上滑停跟与回底小箭头、输出中纠偏发送；悬浮胶囊支持「收起」成彩球，聊天控机完成后彩球转绿勾完成态并自动还原屏幕；同步升级语音 PCM 收音分段与防干扰引擎。']
  },
  {
    version: '5.9.5',
    date: '2026-12-29',
    title: '语音收音分段与防干扰重构 + 多行对话框发送修复 + 文件交付与选词优化',
    items: ['执行期间隐藏底部语音条消除遮挡发送按钮与误触关闭问题；重构语音收音策略、分段器、外放防干扰与文件交付/分享链路，优化定时任务时间解析、对话长按选词追问与离线头像缓存。']
  },
  {
    version: '5.9.4',
    date: '2026-12-28',
    title: '全栈 20+ 项核心 Bug 集中根治（发送提交 / 定时重排 / 防干扰校准 / 多选分组）',
    items: ['修复语音写入多行对话框只停留不发送、卡在「正在收音」、关 AGC 近场门限过严、每日定时重排失效、重启丢失闹钟、前台服务与监听器泄漏等 20+ 项前后端核心问题，会话多选支持「全选对话 / 全选语音」独立勾选。']
  },
  {
    version: '5.9.3',
    date: '2026-12-28',
    title: '默认极强语音防干扰 + 清空对话重置标题 + 影院搜索框排版修复',
    items: ['语音收音永久默认启用极强防干扰（关闭硬件自动增益 AGC + 严格近场双门限 + 本地语义拦截旁人闲聊）；修复清空当前对话后顶部残留旧标题以及口袋影院搜索框输入时双边框与双清除按钮错位问题。']
  },
  {
    version: '5.9.2',
    date: '2026-12-28',
    title: '模型上下文窗口选择（32K–1M）+ 会话列表 5 条折叠 + 定时时间精准解析',
    items: ['对话新增按模型记忆的上下文 Token 窗口选择（32K/64K/128K/256K/512K/1M/不限）并按预算自动裁剪历史；左侧边栏对话与语音默认展示 5 条其余折叠进「更多」；修复首页仍显示已删定时任务以及对话创建定时任务的时间解析不准问题。']
  },
  {
    version: '5.9.1',
    date: '2026-12-28',
    title: 'Codex 左侧边栏会话列表 + 产出文件直存手机 + 完工停麦与定时修复',
    items: ['会话列表升级为 Codex 风格左侧边栏（定时任务/对话/语音竖向可折叠排列）；新增 save_file 工具与 HTML/SVG 卡片一键保存到手机「下载/口袋妖怪」；任务彻底完成后立即停麦收起胶囊；修复语音设「每天 HH:mm」定时任务与首页「最近动态」真实事件倒序展示。']
  },
  {
    version: '5.9.0',
    date: '2026-12-28',
    title: '查消息自动回应用汇总 + 语音近场防干扰 + 折叠屏适配 + 定时滚轮',
    items: ['查短信/消息汇总完成后自动返回应用在对话内直接展示结果且不再虚报文档；新增硬件降噪与近场防旁人干扰滤波；点胶囊「返回」立即收起停麦；修复折叠屏输入法与坐标偏移；定时任务升级为「年-月-日-时-分」滑动滚轮与分段胶囊。']
  },
  {
    version: '5.8.9',
    date: '2026-12-28',
    title: '修复工具页 4 列宫格被旧样式覆盖为单列的问题',
    items: ['修复 #tool-directory 旧 flex 样式权重覆盖 .tgrid 导致工具页排成单列及分类胶囊换行的问题，恢复标准 4 列精致圆角宫格。']
  },
  {
    version: '5.8.8',
    date: '2026-12-28',
    title: '全新「3D 层次混排」首页与 4 列工具宫格布局',
    items: ['按 3D 层次混排方案重构首页（定时任务色块大卡+细行、最近动态双列方卡、AI 开源风向标金银铜徽章行，一屏尽览）；工具页升级为搜索 + 分类胶囊 + 4 列精致圆角宫格。']
  },
  {
    version: '5.8.7',
    date: '2026-12-28',
    title: '修复授权管理中多余的悬浮窗权限项',
    items: ['悬浮胶囊与彩球直接走无障碍覆盖层无需单独悬浮窗权限，移除授权管理中找不到的悬浮窗项，精简为 5 项真实必需权限。']
  },
  {
    version: '5.8.6',
    date: '2026-12-28',
    title: '清理设置页冗余「免无障碍语音模式」开关',
    items: ['移除设置页与说明中不再需要的「免无障碍语音模式」开关，进一步精简设置首页。']
  },
  {
    version: '5.8.5',
    date: '2026-12-28',
    title: '系统级设置全部收归「系统与授权管理」',
    items: ['精简设置首页，将全部 6 项核心权限、后台自启动/保活、检查更新/自动更新/更新日志以及启动偏好与触觉反馈全部统一收归「系统与授权管理」页面。']
  },
  {
    version: '5.8.4',
    date: '2026-12-28',
    title: '设置新增一站式「授权管理」中心',
    items: ['在「设置 → 授权管理」集中整合无障碍、麦克风、悬浮窗、精确闹钟、通知与电池防杀全部 6 项核心权限，实时显示开启进度并支持一键直跳与返回自动刷新。']
  },
  {
    version: '5.8.3',
    date: '2026-12-28',
    title: '全安卓机型通用零大模型唤醒待命（移除厂商语音弹窗）',
    items: ['移除依赖厂商系统语音引擎的 SpeechRecognizer 方案（消除小米等机型授权弹窗与系统进程崩溃），改用全机型通用本地录音 + 免费轻量语音唤醒校验，待命期间零大模型调用、零厂商弹窗。']
  },
  {
    version: '5.8.2',
    date: '2026-12-28',
    title: '唤醒词待命切换为纯系统本地语音监听（零大模型/零云端调用）',
    items: ['唤醒词待命监听改用安卓系统内置 SpeechRecognizer（优先离线），待命期间完全不调用大模型和云端语音接口，听到自定义唤醒词后再唤醒高精度连续控机。']
  },
  {
    version: '5.8.1',
    date: '2026-12-28',
    title: '悬浮条停止自动保活唤醒 + 用户气泡引用卡片与链接可点',
    items: ['点击悬浮条「停止」后若开启了唤醒词模式将自动退回后台静默待命（不再杀掉唤醒服务）；优化用户消息气泡内的划词追问引用卡片与网址点击跳转，并同步私有组织仓库信息。']
  },
  {
    version: '5.8.0',
    date: '2026-12-28',
    title: '唤醒后永久持续对话（移除超时倒计时）',
    items: ['移除唤醒后的 30 秒倒计时限制，喊醒后保持持续监听对话不断线，说「退下 / 退出语音」或关闭悬浮条即自动退回后台静默唤醒待命。']
  },
  {
    version: '5.7.9',
    date: '2026-12-28',
    title: '控机防乱滑动熔断 + 扩展步骤记忆与克制收工纪律',
    items: ['将控机规划上下文记忆从 6 步扩展到 16 步，新增连续滑动视觉纠偏与过度滑动自动收手保护，避免找商品/浏览列表时无止境反复上下乱滑。']
  },
  {
    version: '5.7.8',
    date: '2026-12-28',
    title: '修复唤醒后连续对话中断问题（延长并自动续期连续对话窗口）',
    items: ['修复唤醒词触发任务后因 12 秒窗口在执行期间过期导致下一句断掉的问题，改为每次任务完成自动续期 30 秒连续对话窗口，确保流畅多轮对话不断线。']
  },
  {
    version: '5.7.7',
    date: '2026-12-28',
    title: '常驻后台语音唤醒（免点语音球直接喊醒）',
    items: ['开启「语音唤醒词模式」后自动启动后台静默常驻监听（打开 App 自动挂起，切到桌面/其他应用也生效），无需点击语音球，随时喊自定义唤醒词即可震动弹条执行并支持中文同音容错。']
  },
  {
    version: '5.7.6',
    date: '2026-12-28',
    title: '定时任务 + 全量 MD 渲染 + 划词追问 + 语音双栏话题 & 自定义唤醒词',
    items: ['合并定时任务（精确闹钟执行 + 对话创建与管理面板）；升级全量 Markdown/表格渲染、长按划词追问与统一「▸ 过程」日志；新增语音自动话题与「对话 / 语音」双栏会话、自定义语音唤醒词、取消步数上限及控机单次熔断防二次跳出。']
  },
  {
    version: '5.7.5',
    date: '2026-12-28',
    title: '对话支持 HTML / SVG 自动实时渲染预览',
    items: ['AI 对话输出 HTML 或 SVG 代码完成后自动在安全沙箱中实时渲染，支持「预览 / 代码」切换、自适应高度、全屏交互预览及一键复制代码。']
  },
  {
    version: '5.7.4',
    date: '2026-12-28',
    title: '修复手机助手任务完成后卡「执行中」问题',
    items: ['恢复原生事件同步监听注册并补全耗时基准变量 startedAt，彻底解决控机/文档交付任务完成后无法回显结果与「过程」日志的问题。']
  },
  {
    version: '5.7.3',
    date: '2026-12-28',
    title: '底部导航「监控」改为「智能体」+ 完善文档交付直连与过程日志',
    items: ['底部导航栏第二个标签由「监控」改为「智能体」（一键直达 AI 对话，监控入口保留在首页）；补全「md交付 / excel交付 / 简报」直连原生控机并同步透传「过程」折叠步骤日志。']
  },
  {
    version: '5.7.2',
    date: '2026-12-28',
    title: '会话列表支持多选批量删除',
    items: ['会话列表新增「多选」模式，支持勾选/全选后一键批量删除会话并同步清理关联附件。']
  },
  {
    version: '5.7.1',
    date: '2026-12-28',
    title: '对话工具与手机控机合二为一（极简单开关）',
    items: ['合并底部工具与手机模式为单一「🔧」全能开关（开=自动调用工具+控机，关=纯聊天），明确控机与文档交付指令 0ms 直通原生控机内核，完整保留「过程」日志、Siri 彩球与交付闭环。']
  },
  {
    version: '5.7.0',
    date: '2026-12-28',
    title: '手机 Agent 交付物闭环 + 中断恢复 + Siri 彩球',
    items: ['修复生成 Excel 打开空白问题并新增 open_file 直开 WPS 与 Markdown 简报交付；支持锁屏/登录中断挂起恢复、完成后悬浮条保留继续/返回按钮、后台 Siri 彩球动效及聊天「过程」步骤折叠查看。']
  },
  {
    version: '5.6.9',
    date: '2026-12-28',
    title: '悬浮胶囊新增独立文字透明度调节 + 清理冗余适配',
    items: ['长按悬浮胶囊新增「文字透明度」独立滑块（20%–100%），胶囊背景与文字透明度互不影响；清理未使用的鸿蒙容器检测逻辑。']
  },
  {
    version: '5.6.8',
    date: '2026-12-28',
    title: '设置与使用说明文案精简优化',
    items: ['精简设置项、语音引导按钮及使用说明文案，表达更通用清爽。']
  },
  {
    version: '5.6.7',
    date: '2026-12-28',
    title: '重写「使用说明」覆盖全部核心功能',
    items: ['重写「关于应用」中的使用说明，完整涵盖 AI 对话工具链与手机模式、语音控机与鸿蒙 5 适配、口袋影院与离线 OCR 创作工具、后台保活及数据备份。']
  },
  {
    version: '5.6.6',
    date: '2026-12-28',
    title: '系统设置全面重构',
    items: ['重构系统设置首页：新增顶部应用状态卡片（一键检查更新/更新日志/模型配置），将深色模式、免无障碍语音模式、自动更新与触觉反馈提至一级页直控，整体更紧凑清爽。']
  },
  {
    version: '5.6.5',
    date: '2026-12-28',
    title: 'Contributions 贡献者页 + 手机模式优化',
    items: ['「关于应用」升级为实时同步 GitHub 的 Contributions 贡献者列表；优化「📱手机」开关高对比蓝底、补齐停止按钮与实时进度回显，并恢复极速规划引擎优先。']
  },
  {
    version: '5.6.0',
    date: '2026-12-28',
    title: '对话控机双通道 + 离线 OCR + 文档产出',
    items: ['聊天新增「📱手机」直控开关与后台一次性执行回传；新增端侧离线中文「图片识字」、控机生成 Excel/Word 自动分享，以及胶囊「隐藏」迷你圆点后台模式。']
  },
  {
    version: '5.5.4',
    date: '2026-12-28',
    title: '鸿蒙 5 免无障碍模式 + 全品牌权限精准引导',
    items: ['新增鸿蒙 5 兼容环境免无障碍全能语音模式（不依赖无障碍可语音问答、联网、搜影院、管倒计时与调音量），并按 6 大品牌独立调度无障碍跳转与最新菜单路径。']
  },
  {
    version: '5.4.7',
    date: '2026-12-28',
    title: '对话 10 大工具链 + 富媒体内嵌直显',
    items: ['流式对话接入联网、读网页、GitHub、去水印、影院搜片、AI 生图、监控、倒计时、时间与控机 10 大工具，支持无水印视频/图集直显直播与影院一键点播。']
  },
  {
    version: '5.1.0',
    date: '2026-12-26',
    title: '上线「口袋影院」',
    items: ['新增高清无广「口袋影院」，支持多线路容灾播放、横屏沉浸全屏、真实弹幕互动、倍速与断点续播，以及「AI 找片」智能选片。']
  },
  {
    version: '5.0.0',
    date: '2026-12-26',
    title: '极速原生语音控机引擎',
    items: ['全面升级为独立原生语音控机引擎，支持后台持续免手对话、视觉精准定位、本地毫秒级快捷指令与敏感操作安全确认。']
  },
  {
    version: '2.0.0',
    date: '2026-12-26',
    title: '口袋妖怪 2.0 悬浮语音球',
    items: ['底部导航升级为 5 格并居中常驻流光语音球，支持免 Root 跨应用操控与硬件回声消除。']
  },
  {
    version: '1.90',
    date: '2026-12-26',
    title: '全网去水印与在线更新（OTA）',
    items: ['新增主流平台无水印视频/图集/原声解析提取，并上线应用内 OTA 自动检查与一键覆盖升级。']
  },
  {
    version: '1.75',
    date: '2026-12-25',
    title: 'AI 表情包与高帧率动图工坊',
    items: ['新增「AI 表情包」生图转流畅动图与自定义配文，动图工坊支持视频剪辑抽帧与画质帧率微调。']
  },
  {
    version: '1.58',
    date: '2026-12-23',
    title: '文档转换与扫描工具',
    items: ['新增全能文档扫描（A4 纠偏、去阴影、试卷去手写、电子签名）以及 Word 编辑翻译与 PDF 合并拆分压缩互转。']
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
