# 给 AI 开发助手的规则（每次任务开始先读本文件）

> 这份规则是写给「负责开发/优化 口袋妖怪 App 的 AI 助手（你）」的，不是 App 给手机端大模型的提示词。
> 每次接到任务：先读本文件 → 再动手 → 收尾时做一次「是否纳入系统内置」的自检（见下）。

## 1. 每次任务结束都要做的「纳入系统内置」自检

任务完成后回看本次改动/经验，逐条判断：

1. **有没有值得固化为「系统内置」的东西？**（范围：系统提示词、交付规范、常驻工具、默认行为、原生写入器样式、输出清洗、工具授权策略等）
2. **能自主判断的 → 直接纳入并告知。** 判据：通用、无破坏性、不依赖用户个人偏好、对所有新用户默认更好。纳入后必须在交付说明里写一句：**「已纳入系统内置：……」**。
3. **无法自主判断的 → 任务完成后用简短问题问用户来定。** 判据：涉及产品取舍、用户个人偏好、可能改变既有流程/安全边界。
4. **不要纳入**：一次性的、临时性的、只对某个测试项目有意义的；已经在系统内置里的不要重复内置——先核对现有内置清单。
5. 每纳入一项，同步更新验收清单（`口袋妖怪-Agent能力对齐验收清单.md`）、当日日志（`.workbuddy/memory/YYYY-MM-DD.md`）、PR 说明，并写明「新用户开箱是否生效」。

## 2. 「系统内置」与「个性化 / 记忆」的分界

- **系统内置（所有用户装完即有）**：手机 Agent 身份提示、交付规范（PPT html→pptx / Excel 公式/分表/theme、压缩包解压、不打印源码等）、常驻交付工具（write_file / list_files / html_to_pptx / extract_archive / read_office / manage_skill）、Excel 样式与公式、输出清洗（工具标签/工具结果回显/已交付代码块折叠）、工具安全边界、工作模式提示、技能市场与自诊断提示。
- **个性化 / 长期记忆（用户自己的，不写进代码）**：称呼与语气、默认配色/风格偏好、输出详略、某业务约定。
- **需要发版的代码级内置**（系统提示块、工具与原生写入器）：改动前确认不违背已有安全边界，并做真机验证。
- 交付文件默认规范不要只写在用户长期记忆里；如果用户某次提出了会被广泛复用的规范，评估后应内置。

## 3. 交付与验证（必须实测通过才算完成）

- 真机实测（SM-S9110）：改前端 `npx vite build android-ui --outDir ../android/build/frame-ui` → 手动拷贝到 `android/app/src/main/assets/public`（沙箱会拦 vite 清空 outDir：构建时临时把 `android-ui/vite.config.js` 的 `emptyOutDir` 改 `false`，构建完改回 `true`，别提交该临时改动）→ `cd android && JAVA_HOME=D:/AI/tools/jdk-21.0.13.1+2 ./gradlew.bat assembleDebug --offline -q` → `adb install -r`。
- 改 Java 必须 gradle 编译；`SpreadsheetWriter` 可本地 `javac` + `openpyxl` 离线验证。
- 调试：CDP 注入（`cdp.mjs` + `adb forward tcp:9223 localabstract:webview_devtools_remote_<pid>`）；adb 传中文/手机路径要加 `MSYS_NO_PATHCONV=1`。
- 行尾：`chat.js` 为 CRLF，其余前端/Java 多为 LF，编辑时保持原样避免整文件 diff。
- 改完提交并推 PR（PR #11 已合并；当前修复在 PR #12，分支 `work/v5.16.5-chat-fixes` → fork2 → cc-catch-org/pocket-tools main，基于 v5.16.4），更新验收清单、当日日志、PR 说明。
- 验证完成后清理测试残留（临时脚本 `_*.js`、设备上本轮解压的临时目录等），不要删用户数据/长期记忆。

## 4. 现有系统内置清单（2027-01-01 第五次更新；新加内置前先核对）

- 交付物交互：点按卡片 App 内直接渲染打开（html/svg/md/txt/csv/json、图片、docx→mammoth html、xlsx→逐表表格、pptx→按页文本、pdf→逐页渲染），不支持的格式/读取失败自动落第三方打开；长按卡片 = 系统「打开方式」；卡片右侧唯一「…」复用侧栏 more-pop（修改 / 用其他应用打开 / 分享）。
- 交付物修改模式：`chat.js` openModifyDialog（pptx/xlsx 按页/表勾选 + 解析文本长按选字、svg/图片长按拉蚂蚁线框选区域并裁剪截图、html 长按选文字）；发送 `【交付物修改请求】` 结构化消息 + 区域截图 image_url；`pptx-edit.js` replacePptxSlides 只替换标记页（其余页字节不动）；内置规范要求必须实际调用工具完成修改。
- Word 生成器与内置技能：`DocStudioPlugin.buildDocxFromText`（Markdown→docx：黑体标题自动分级序号 一、/（一）/1./（1）、宋体小四正文首行缩进 2 字符 + 1.5 倍行距、原生表格黑色细线/表头加粗/跨页重复表头、列表、styles.xml）+ 内置技能 word-templates（`agent-kit.js` BUILTIN_SKILLS，合同/报告/验收/报价函/标书/邀请函/纪要/通知等常用文体模板要求）。
- Excel 体验：`office-parse.parseXlsxGrid` 网格数据；app 内查看器/修改弹窗用仿原生表格（列标行号/合并单元格/列宽/表签），修改支持单击单元格或拖选区域标记；`save_file` 已透传 overwrite 到项目保存（可覆盖同名文件并自动备份）。
- PPT 版式引擎与内置技能：`pptx-edit.js`（统一网格/整体居中/卡片序号圆牌/图片裁边画框/KPI 条/结论胶囊）+ 内置技能 pptx-design v4（`agent-kit.js` BUILTIN_SKILLS，按版本标记自动覆盖更新工作副本）。
- 系统身份提示：`APP_AGENT_IDENTITY`（`android-ui/src/agent-kit.js`，composeAgentBlock 最前）——手机 App 内 Agent 身份与 6 条手机端准则。
- 回答呈现规范：`ANSWER_PRESENTATION_GUIDE`（`agent-kit.js`，composeAgentBlock 紧跟系统身份注入，所有会话生效）——模型自主选形式：结论先行 → 表格（3~6列）/图形统计图（```svg 或 ```html，App 渲染成预览卡片）/真实照片（`search_images` + `![](display)`）/短文字；引用网页给可点击 `[来源](url)` 并在末尾列 2~4 条来源；联网查证有节制（搜索1~2次/读1~3页）。
- 联网搜图：`search_images(query,count)`（`chat-tools.js`，只读常驻工具，`tool-policy.js` READ_ONLY 名单；Bing 图片搜索解析 display/origin/source；工具卡 `images` 网格；点图放大）；气泡图片增强：`referrerpolicy=no-referrer`、限高居中、点按大图预览（`#chat-preview`）、加载失败换占位链接；来源链接点按走系统浏览器。
- 会话体验：回答后输入推荐（`autoSuggestReplies`，回复完成后台生成 2~3 条，`.chat-suggest-chip` 点击只填入输入框不发送，新一轮清除旧推荐；标题/推荐语辅助请求走原生 probeHttp，不再被中转站 CORS 拦掉导致时有时无）；话题列表状态灯（`t.dot`=done/fail + pending → 蓝闪/绿/红，点进话题 openThread 清除，`pocket-threads-changed` 实时刷新）；右上角「对话设置」改名「模型配置」。
- 对话展示图片开关：Agent 中心 `chatImagesEnabled`（默认开；relay-monitor get/setAgentConfig 持久化；`CHAT_IMAGES_OFF_PROMPT` + 工具表剔除 search_images + Markdown 图片降级文字链接 + images 工具卡隐藏）。
- 对话图片保存/分享：联网配图（`.md-img-wrap` 右下角）、AI 生成图卡片底部、大图预览弹窗标题栏均加「保存 / 分享」；原生 `DocStudioPlugin.saveImageDataToGallery / shareImageData`（base64 直写相册 / 系统分享），前端 `saveOrShareChatImage` 统一（dataURL 直用、http 图下载）。
- 信息图/方案图：内置技能 `infographic-svg`（360 宽竖屏规范：人员/组织架构、系统架构分层、业务流程图/泳道/闭环、时间线、金字塔、漏斗、四象限、对比、KPI 信息图）；SVG/HTML 预览卡片高度上限 1600px；`renderStandaloneSvgCard` + `refreshSvgPreviews`（write_file / apply_patch 产出 .svg 时自动读回并在回复里渲染「SVG 预览」卡片）。
- 修改模式修复：`mark-editor`/底部输入区按 visualViewport 避让键盘；框选坐标屏幕↔本地换算修复横屏/缩放蚂蚁线错位（旋转重画、PPT 缩放页宽度自适应）；已发修改消息气泡直接列每处指令+整体要求（`.chat-user-imgs-inslist`），PPT 快照失败回退底图。
- 话题状态灯规则：回复完成/中断仅当用户已不在该会话内才标 绿/红；停留在会话内（含开侧栏看进度）不亮灯（蓝点仅生成中 pending 态）；点进话题或回到会话页面清灯。
- HTML/SVG 预览双指捏合缩放：`HTML_PINCH_ZOOM_JS`/`withHtmlPinchZoom` 注入预览 iframe（气泡卡片/全屏/产出物查看器；修改模式不注入）。
- 回复配图排版：连续图片聚合 `.md-img-grid`（1 张通栏、2 张并排、多张每行 2 张）；提示词默认 1~2 张。
- Excel 公式解析：`SpreadsheetWriter.parseCsv` 支持未加引号公式（按括号深度吸逗号 + 公式内引号字符串），修复 `=ROUND(...)`/`=IF(...)` 被逗号切碎导致整表错列挤在一起。
- AI 图片修改器 `edit_image`：调用模型配置的生图模型 `/images/edits`（multipart，16MB 响应）按文字改图，默认自动取对话最近一张图；需模型支持图片编辑。
- html_to_pptx v2：离屏 iframe 真实布局 + 逐元素 DOM 几何映射（背景/圆角/边框/字号字色/图片与 SVG 光栅/整页底图），转出的 PPT 与 HTML 预览一致，文字仍可编辑；失败回落旧版文本抽取。
- 追问澄清 `ask_user`：关键不确定项在输入框上方弹窗——单卡片支持 1~3 个问题（n/m 翻题、候选项/自定义输入、一次提交全部答复，3 分钟超时兜底），答复作为工具结果回传模型继续；只读名单可用；呈现规范限定 ≤2 次/轮。
- 联网查证预算：搜索类工具累计 8 次触顶 → 工具表移除搜索类 + 催办「立即开始产出」；防 PPT/文档类请求被反复搜索拖死（原 32 次搜索空手而归 → 16 次内产出文件）。
- 个性化页：所有条目的说明文字已收进标题圆圈「?」（`AGENT_HELP` persName/persStyle/persStarters/persInstructions/persPersona/persMemory 六组文案，弹窗展示），页面默认不再平铺说明；改版时别再把小字说明加回来（用户反复强调的「老毛病」）。
- 生图：`generate_image` 默认/优先用「模型配置」启用的生图模型（`runGenerateImage` 读站点 imageGen*；probeHttp maxBodyBytes=16MB 修复 b64 响应被 512KB 截断导致「生图响应解析失败」；可选 model 仅用户明确指定时覆盖）。
- 交付规范块：`composeAgentBlock` 内的「交付规范｜系统内置默认」（PPT 先 HTML 再 html_to_pptx；Excel 用 save_file(xlsx) + 真公式 + `## sheet:` 分表 + theme；解压→read_office；不打印源码/CSV；招标分析模板；read_office 大文档 20000 字指引）。
- 常驻交付工具：write_file / list_files / html_to_pptx / extract_archive / read_office / manage_skill（`tool-policy.js` 不在 DEV 名单即常驻）。
- 原生写入器：Excel 样式/主题/公式/多表（`SpreadsheetWriter.java`）、pptx（pptxgenjs + 动画 GIF）、docx/pdf/xlsx（`SimpleDocWriter`）。
- 输出清洗：`chat-markdown.js` 的 stripToolMarkup / stripToolResultEchoes；`chat.js` 的 stripDeliveredCodeBlocks；工具调用标签/占位符/工具结果 JSON 回显不再展示。
- 其它内置提示：`DEV_TOOL_GUARD_PROMPT`、`FALLBACK_TOOL_PROMPT`、`workModePrompt`、skillMarket 提示、`schedHint`、诊断与定时工具描述。
- 验收对照：`口袋妖怪-Agent能力对齐验收清单.md` 7.24–7.64。
