// Single source of truth for Agent capabilities displayed in "设置 -> Agent 能力清单与反馈".
// Maintained per `.agent/rules/agent-capabilities.md`: update this list whenever an Agent capability is added or removed.

export const FEEDBACK_EMAILS = ['3307852286@qq.com', '1661204908@qq.com'];

export const AGENT_CAPABILITY_GROUPS = [
  {
    id: 'phone',
    title: '手机控机与系统操控',
    items: [
      { name: '打开任意本机 App', status: 'ready', desc: '通过语音或对话直接启动手机已安装应用', example: '「打开微信」「打开计算器」' },
      { name: '微信 / QQ 发消息', status: 'ready', desc: '自动搜索联系人、核对收件人并发送文字消息（适配折叠屏分栏）', example: '「给微信的张三发消息：马上到」' },
      { name: '发短信（支持选卡）', status: 'ready', desc: '打开短信应用、填入号码/正文并按指令选择卡1/卡2发送', example: '「用卡1发短信给 137xxxx：测试」' },
      { name: '多轮跨 App 连续操作', status: 'ready', desc: '读屏规划 + 视觉识图多步联动，如看淘票票再记备忘录', example: '「看下淘票票热映电影并记到备忘录」' },
      { name: '语音胶囊常驻连续聆听', status: 'ready', desc: '控机后胶囊留在当前 App 自动续听下一句，内置闲聊过滤，点停止后返回回对话页', example: '「打开计算器」→「十二乘十二」' },
      { name: '通用算术快控', status: 'ready', desc: '前台为计算器类 App 时直接无障碍逐键点按并读屏验算', example: '「十二乘十二」「108除以4」' },
      { name: '持续自动刷视频 / 翻页', status: 'ready', desc: '零 Token 消耗原生定时滑动循环，点停止随时结束', example: '「打开抖音每10秒往下滑一个视频」' },
      { name: '本机信息读屏汇总', status: 'ready', desc: '打开短信、备忘录等读取多条信息后自动整理总结或导表', example: '「把我最近十条短信汇总成 Excel」' },
      { name: '系统快捷控制', status: 'ready', desc: '音量调节、静音、返回桌面、返回上一页等 0ms 直达快控', example: '「调小音量」「静音」「回到桌面」' }
    ]
  },
  {
    id: 'schedule',
    title: '定时与后台运行',
    items: [
      { name: '定时提醒与闹钟通知', status: 'ready', desc: '支持相对延后（N 分钟后）与固定时刻（每天/明天/指定日期），清后台仍准时提醒', example: '「5分钟后提醒我喝水」「每天9点提醒开会」' },
      { name: '定时自动执行手机操作', status: 'ready', desc: '到点自动拉起控机引擎完成打开 App、发消息、整理信息等任务，并记录执行日志', example: '「明天8点打开微信给群里发早安」' },
      { name: 'Shizuku 后台虚拟屏执行', status: 'ready', desc: '安装包内置 Shizuku 13.6.0 支持设置页一键安装；选择「后台执行」仅在后台虚拟屏静默执行不切回前台，选择「全工具」由智能体自动选择前后台并在受限时自动切回前台', example: '左下角切换「后台执行」或「全工具」模式' }
    ]
  },
  {
    id: 'chat_tools',
    title: '对话助手能力（内置工具 + 远程 MCP）',
    items: [
      { name: '本地项目工作区与工具箱联动', status: 'ready', desc: '选择手机上的项目文件夹后，直接读取、搜索和编辑项目文件，生成的文档默认保存回项目目录，也能在对话中打开内置工具', example: '「读取项目里的说明，转成 Markdown 并保存回项目」' },
      { name: '对话语音输入', status: 'ready', desc: '点输入框旁的麦克风，说完后可编辑文字，点发送才会提交。需麦克风权限和系统语音识别支持。', example: '点麦克风说「帮我整理今天的计划」，核对文字后发送' },
      { name: '实时联网搜索 & 网页正文抓取', status: 'ready', desc: '查天气、新闻、排片、百科与文章总结，无需打开浏览器', example: '「查一下今天北京天气」' },
      { name: '文档与交互动画生成导出', status: 'ready', desc: '生成可预览 HTML/SVG 动画，或真实导出 Excel / Word / PDF / Markdown 到下载目录并一键分享', example: '「用 HTML+SVG 画个日落动画并保存」' },
      { name: '口袋影院搜片 & 全网去水印', status: 'ready', desc: '对话里直接搜剧播放，或粘贴抖音/小红书/B站口令解析无水印视频播放与存相册', example: '粘贴抖音分享口令直接发送' },
      { name: 'AI 绘图 & 表情包生成', status: 'ready', desc: '直接按中文描述生成高清图或表情包展示在对话里', example: '「画一张赛博朋克风格的小猫」' },
      { name: '实用随身工具联动', status: 'ready', desc: 'GitHub AI 热榜、服务/站点健康巡检、倒计时日程、二维码/Wi-Fi 码生成、牌局计分、一键跳转任意内置工具', example: '「给我的 Wi-Fi 生成二维码」「张三+20分」' },
      { name: '系统分享直达新话题', status: 'ready', desc: '从微信、QQ、文件管理或相册「转发/分享」选中口袋妖怪，自动新开对话并将文件设为附件，输入需求即可发送执行', example: '微信长按文件 → 转发/用其他应用打开 → 口袋妖怪' },
      { name: '工作副本沙箱编辑', status: 'ready', desc: '在设置 → Agent 中心开启开发工具后，助手可以在受控的工作副本里读取、检索、精确修改或新建文件，不触碰正在运行的 App；也能按需读取诊断日志与截屏', example: '「看看工作副本里有哪些项目」「把 xx 文件的标题改一下」' },
      { name: '轻应用对话直出 APK', status: 'ready', desc: '用自然语言让它写一个轻量网页/小工具，用本机密钥签名并弹出安装确认。同一设备保留主应用时可更新同一路径的项目', example: '「帮我做一个贪吃蛇小游戏并打包成 APK」' },
      { name: '自定义轻应用桌面图标', status: 'ready', desc: '直接用一句话让助手生成一张图保存到项目里，打包时自动裁成方形并替换为桌面图标，不传图标则用默认图标', example: '「给贪吃蛇画个图标，然后重新打包」' },
      { name: '本地项目文件夹（项目组 → 话题）', status: 'ready', desc: '在侧边栏新建项目并指定手机上的任意文件夹作为项目根，项目组里的话题在该文件夹内读写文件和保存图片，检查点按项目独立保存；需在 Agent 中心开启「所有文件访问权限」', example: '侧边栏「对话」→ ＋新建项目 → 填名称和文件夹路径' },
      { name: '项目规则文件 AGENTS.md / CLAUDE.md', status: 'ready', desc: '工作副本根目录放 AGENTS.md（或 CLAUDE.md），每轮对话自动带入，优先级低于系统安全边界与用户当前消息', example: '在工作副本根目录新建 AGENTS.md 写上项目约定' },
      { name: '可扩展技能包（Skills）', status: 'ready', desc: '在工作副本的 skills/<名称>/SKILL.md 放一份说明书；任务正好匹配时助手会先读取完整说明再照做，不必每轮全量注入', example: '在 skills/weekly-report/SKILL.md 放周报模板后说「写份周报」' },
      { name: '技能市场：自己找技能并安装', status: 'ready', desc: '发现缺某个技能时，助手会去公开技能索引搜索，并先评估手机上能不能用：纯说明可直接用、依赖 Python/Playwright 等但手机工具能替代的会转译成手机做法、核心依赖手机没有（如 Playwright 浏览器自动化）的不会安装并如实告知；也能按同类型找「手机能直接跑」的替代技能。安装前会把候选列给你选，卸载弹确认框；技能只是说明文字，不执行其中脚本', example: '「帮找个处理 Excel 的技能装上」「看看现在装了哪些技能」' },
      { name: '跨会话长期记忆', status: 'ready', desc: '对话里说「记住…」就追加一条写到工作副本的 MEMORY.md，新会话自动带入，重复内容自动去重；也能说「把那条改为…」「删掉那条」来修改或删除，删改前会弹确认框', example: '「记住：以后回答别超过三句话」「把关于称呼那条删掉」' },
      { name: '多步骤任务清单', status: 'ready', desc: '遇到步骤较多的任务时，助手会自动列一份待办清单并随时更新进度，以卡片形式展示并随会话保存；简单一问一答不会列', example: '「帮我整理下本周要做的事并列个清单」' },
      { name: '三种工作模式（默认 / 计划 / 问答）', status: 'ready', desc: '输入框左侧模式菜单或 Agent 中心切换：默认直接动手；计划模式先只读调研出方案，回复「批准执行」后自动切回默认模式并执行；问答模式不挂任何工具只回答', example: '模式切到「计划」→ 提需求 → 回复「批准执行」' },
      { name: '编辑前自动检查点与一键回退', status: 'ready', desc: '每个项目保留最近 20 个检查点。每轮编辑前完整备份，超过 500 个文件或 16 MB 时停止写入。确认恢复后保留原目录', example: '「刚才改乱了，回退到最近一个检查点」' },
      { name: '对话里管理话题与定时任务', status: 'ready', desc: '用一句话让助手列出/新建/改名/分组/删除话题，或查看并删除定时任务，删除前会弹出确认框由你决定；不确认就不删', example: '「在租房项目下新建一个话题叫 续租谈判」「把 8:30 的提醒删了」' },
      { name: 'Office 文档解析（Word/Excel/PPT/PDF）', status: 'ready', desc: '在项目文件夹/工作副本里直接读 .docx、旧版 .doc、.xlsx/.xls、.pptx 与 PDF 的文字（保留标题、表格、工作表分块），不用另存为 PDF/TXT；扫描件/图片型 PDF 会把页面渲染成图，交当前站点的视觉大模型（优先 PaddleOCR-VL 等 OCR 模型）识图转文字', example: '「读一下项目文件夹里的《附件1：技术规范书.docx》和《报价一览表.xlsx》，总结项目背景和技术要求」' },
      { name: 'App 自诊断（出错能自己查）', status: 'ready', desc: '每次对话 / 手机操控 / 定时任务都会写进本机诊断库（含工具入参出参、原生控机轨迹、失败原因）；说「定位这个错误」时助手用 diagnose_app 一次读齐诊断库、前端 JS 报错和去过噪音的 logcat，再下结论', example: '「刚才发微信失败了，定位下这个发送错误」「诊断下 App 刚才怎么了」' },
      { name: '远程 MCP 工具接入', status: 'ready', desc: '在「设置 → Agent 中心 → MCP 服务器」按行填写「名称=URL」接入 Streamable HTTP 的 MCP 服务器，对话时自动发现并按需调用其工具（支持 JSON 与 SSE 两种响应）；未启用或不可达时静默跳过', example: '设置 → Agent 中心 → MCP 服务器填 名称=https://example.com/mcp' }
    ]
  },
  {
    id: 'planned',
    title: '暂未实现 / 规划中',
    items: [
      { name: '后台免界面直发短信（SEND_SMS）', status: 'planned', desc: '目前通过模拟操作短信 App 发送，暂未接入系统底层直发短信接口', example: '规划中' },
      { name: '语音 TTS 语音播报回复', status: 'planned', desc: '目前结果以顶部胶囊与对话文字展示，暂未加入自动语音朗读', example: '规划中' },
      { name: '端侧离线大模型推理', status: 'planned', desc: '目前对话与控机规划需联网调用大模型接口，暂不支持纯离线大模型', example: '规划中' },
      { name: '全自动支付 / 转账免确认', status: 'planned', desc: '出于资金安全策略，付款/转账/删除等敏感操作始终需要人工确认，不开放全自动', example: '安全限制' }
    ]
  }
];

export function capabilityStats() {
  let ready = 0, planned = 0;
  for (const g of AGENT_CAPABILITY_GROUPS) {
    for (const it of g.items) {
      if (it.status === 'ready') ready++;
      else planned++;
    }
  }
  return { ready, planned, total: ready + planned };
}
