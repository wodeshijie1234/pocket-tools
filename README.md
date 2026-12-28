# 口袋妖怪 · Pocket Tools

<p align="center">
  <strong>全能本地优先的 Android AI 助手、免 Root 语音控机与随身效率工具箱</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-v5.7.6-405a4f?style=flat-square" alt="Version" />
  <img src="https://img.shields.io/badge/Android-8.0%2B-3DDC84?style=flat-square&logo=android&logoColor=white" alt="Android 8.0+" />
  <img src="https://img.shields.io/badge/Capacitor-9.2-119EFF?style=flat-square&logo=capacitor&logoColor=white" alt="Capacitor 9" />
  <img src="https://img.shields.io/badge/Java-21-ED8B00?style=flat-square" alt="Java 21" />
</p>

---

## 核心特性

### 1. 智能体流式对话 & 10 大工具链
- 底部导航一键直达 **「智能体」**，兼容任意 OpenAI 协议站点，支持多站点管理、模型拉取、思考强度切换、推理内容折叠与多格式附件上传（图片 / PDF / Office / 文本 / 文件夹）。
- **全能模式极简单开关（`🔧`）**：开启 = 自动调用工具 + 原生控机（明确控机与文档交付指令 0ms 直连原生内核，单轮熔断防误二次跳出）；关闭 = 纯大模型聊天。
- **内置 11 大自动调用工具**：联网实时搜索、网页正文读取、GitHub 项目检索、全网无水印解析（对话内嵌可播放视频/图集）、口袋影院搜片一键点播、AI 生图、服务状态查询、倒计时管理、**定时任务（精确闹钟自动执行）**、实时时间与跨应用手机操控。
- **全量 Markdown 实时渲染 & HTML/SVG 自动预览**：支持表格、加粗/斜体/高亮、多级标题、任务清单、引用提示块，以及 HTML/SVG 代码块完成后自动沙箱渲染、代码/预览切换与全屏交互。
- **高效交互与会话管理**：支持**长按部分划词追问**、统一的 **`▸ 过程`** 折叠日志（`🧠` 思考耗时 + `🌐` 工具轨迹与来源链接）、**「对话 / 语音」双栏会话列表**与**多选批量删除**。

### 2. 免 Root 语音控机 & 自定义唤醒词
- 独立原生 Java 控机内核，支持跨应用免手连续语音对话、视觉辅助定位、多步连招、**不限步数长任务执行**（无活动看门狗防误超时）与敏感操作安全确认。
- **语音任务自动归档话题**：每次语音触发的任务完成后自动在会话列表的「**语音**」分栏生成独立话题，保留完整结果与过程日志，随时可点开复盘或追问。
- **自定义语音唤醒词**：在「设置 → 快捷设置」开启唤醒词模式并自定义一个或多个唤醒词（默认「小袋小袋」），过滤环境杂音，唤醒后 12 秒内免重复喊词。
- 支持 **中断恢复**（锁屏 / 登录 / 验证码自动挂起等待）、**联网搜索 + Excel / Word / Markdown 真实文档产出** 与 `open_file` 直开 WPS / 系统分享。
- 悬浮胶囊支持拖拽、长按独立调节 **背景透明度 / 文字透明度 / 大小**，并可一键切换为后台 Siri 彩球指示；同时提供「免无障碍语音模式」与主流安卓机型权限引导。

### 3. 随身效率与创作工具箱
| 模块 | 核心能力 |
|---|---|
| **图片识字（离线 OCR）** | 端侧离线中文识别（ML Kit），多图批量识字、复制、分享，图片不出手机 |
| **口袋影院** | 多维度片库筛选、多线路容灾播放、横屏沉浸全屏、真实弹幕、断点续播与 AI 找片 |
| **全网去水印** | 主流短视频与图文平台无水印视频、图集、原声提取与保存分享 |
| **AI 表情包 & 动图工坊** | 文生图转动态表情、自定义配文、视频剪辑抽帧与智能压缩编码 |
| **文档转换** | A4 自动纠偏、去阴影、试卷去手写、电子签名、Word 编辑翻译与 PDF 合并/拆分/压缩 |
| **服务状态监控** | AI 模型首字耗时（TTFT）与网站可用性定时巡检，支持原生后台调度与异常通知 |
| **日常与隐私工具** | 纪念与倒数日、牌局计分器、AES 加密暗盒、跨屏快传二维码、加密备份与在线 OTA 更新 |

---

## 技术架构

- **前端 UI**：Vite 6 + 原生 ES Modules + Lucide Icons + HLS.js（`android-ui/`）
- **原生桥接**：Capacitor 9 Android + 自定义 Java 原生插件（`android/app/src/main/java/com/framegif/studio/`）
  - `PhoneAgentPlugin` / `PhoneAgentAccessibilityService` / `NativePhoneAgentRunner`：免 Root 无障碍控机与音频采集引擎
  - `NetProbePlugin`：原生 HTTP / SSE 流式通道与大文件下载
  - `OcrPlugin`：端侧离线中文文字识别（ML Kit）
  - `SimpleDocWriter` / `DocStudioPlugin`：零重型依赖的 `.xlsx` / `.docx` / `.md` 文档生成与扫描处理
  - `CinemaPlayerPlugin` / `DouyinMediaPlugin` / `GifQueuePlugin` / `OtaUpdaterPlugin` / `PocketSettingsPlugin`

---

## 目录结构

```text
.
├── android-ui/              # 前端页面、样式与业务逻辑（Vite 构建）
│   └── src/
│       ├── chat.js          # 流式对话、工具链、单开关调度与双栏会话列表
│       ├── chat-markdown.js # 全量 Markdown 实时渲染与 HTML/SVG 沙箱预览
│       ├── chat-tools.js    # 10 大内置工具实现
│       ├── voice-agent.js   # 语音助手、自定义唤醒词与免无障碍模式
│       ├── cinema-tool.js   # 口袋影院
│       ├── ocr-tool.js      # 离线图片识字
│       ├── doc-studio.js    # 文档扫描与转换
│       ├── douyin-tool.js   # 全网去水印
│       ├── sticker-studio.js# AI 表情包
│       ├── settings.js      # 系统设置与 Contributions
│       └── ...
├── android/                 # Android Capacitor 原生工程（Gradle + Java）
├── scripts/                 # 自动化回归测试、OTA 打包与签名脚本
└── package.json
```

---

## 本地开发与构建

### 环境要求
- Node.js 20+
- JDK 21
- Android SDK（Build Tools 37.0.0）
- Gradle 9.x

### 1. 安装依赖与浏览器预览
```bash
npm install
node scripts/preview.mjs
```
启动后访问 `http://127.0.0.1:5210/` 即可预览界面（无障碍控机、原生录音、离线 OCR、系统分享等能力需真机运行）。

### 2. 本地密钥配置（不入库）
内置语音与默认服务密钥通过本地未入库的 `signing/local-secrets.json` 在构建时注入（也可留空并在 App 内「模型配置」中自行填写）：
```json
{
  "DEEPSEEK_KEY": "",
  "SILICONFLOW_KEY": "",
  "RELAY_KEY": "",
  "ZIMAGE_KEY": ""
}
```

### 3. 构建并签名 Release APK
```bash
# 1. 构建前端并同步到 Android 工程
npm run android:sync

# 2. 编译 Release APK
cd android
./gradlew assembleRelease

# 3. 16KB 页对齐并使用自己的 Keystore 签名
zipalign -f -P 16 4 app/build/outputs/apk/release/app-release-unsigned.apk app-aligned.apk
apksigner sign --ks <your.jks> --out pocket-tools-signed.apk app-aligned.apk
```

### 4. 运行自动化测试
```bash
npm run android:test:chat-stream
npm run android:test:chat-context
npm run android:test:storage
npm run android:test:timing
node scripts/test-voice-agent.cjs
```

---

## 参与贡献

欢迎通过 Issue 或 Pull Request 一起完善本项目：
1. Fork 本仓库并从 `main` 创建功能分支（如 `feat/your-feature`）。
2. 提交前请确保不引入任何本地密钥、签名文件或个人路径，并统一使用 LF 换行符。
3. 提交 PR 并附简明的改动说明与验证结果。

## Contributions

感谢所有为本项目提交代码的开发者：  
查看完整贡献者列表：[Contributors · cc-pocket/pocket-tools](https://github.com/cc-pocket/pocket-tools/graphs/contributors)
