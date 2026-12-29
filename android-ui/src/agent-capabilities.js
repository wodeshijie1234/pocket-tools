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
    title: '对话内置工具（15 项直调）',
    items: [
      { name: '实时联网搜索 & 网页正文抓取', status: 'ready', desc: '查天气、新闻、排片、百科与文章总结，无需打开浏览器', example: '「查一下今天北京天气」' },
      { name: '文档与交互动画生成导出', status: 'ready', desc: '生成可预览 HTML/SVG 动画，或真实导出 Excel / Word / PDF / Markdown 到下载目录并一键分享', example: '「用 HTML+SVG 画个日落动画并保存」' },
      { name: '口袋影院搜片 & 全网去水印', status: 'ready', desc: '对话里直接搜剧播放，或粘贴抖音/小红书/B站口令解析无水印视频播放与存相册', example: '粘贴抖音分享口令直接发送' },
      { name: 'AI 绘图 & 表情包生成', status: 'ready', desc: '直接按中文描述生成高清图或表情包展示在对话里', example: '「画一张赛博朋克风格的小猫」' },
      { name: '实用随身工具联动', status: 'ready', desc: 'GitHub AI 热榜、服务/站点健康巡检、倒计时日程、二维码/Wi-Fi 码生成、牌局计分、一键跳转任意内置工具', example: '「给我的 Wi-Fi 生成二维码」「张三+20分」' },
      { name: '系统分享直达新话题', status: 'ready', desc: '从微信、QQ、文件管理或相册「转发/分享」选中口袋妖怪，自动新开对话并将文件设为附件，输入需求即可发送执行', example: '微信长按文件 → 转发/用其他应用打开 → 口袋妖怪' }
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
