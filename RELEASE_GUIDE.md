# 口袋妖怪（Pocket Tools）版本发布完整操作指南

每次发布新版本时，严格按以下 **6 步流水线** 执行，确保「桌面安装包 + 腾讯云香港 COS 远程 OTA + GitHub 私有仓库」三端完全同步。

---

## 1. 升级版本号与更新日志（必须同步改 3 处）
1. `android/app/build.gradle`
   - `versionCode` +1（例如 `96`）
   - `versionName` 更新为新版本号（例如 `"2.1.0"`）
2. `package.json`
   - `"version"` 更新为对应版本号（例如 `"2.1.0"`）
3. `android-ui/src/release-notes.js`
   - 更新 `APP_VERSION = 'X.Y.Z'`
   - **更新日志编写规范（严格执行）**：
     - **只保留重大版本里程碑**：仅保留大功能上线或重大修复版本，清理历史上零碎的小修补堆积，保持列表简明清爽。
     - **如实写明用户反馈修复与新功能**：每次包含具体用户反馈修复或新功能的版本，在顶部条目清楚列出对应的用户反馈修复项与新功能（不要笼统只写“修复了一些问题”）；仅做无感知内部微调时才用简短维护说明。
     - **严禁暴露内部实现信息**：更新日志与界面中**禁止出现**任何内部模型名称（如 DeepSeek、Qwen、SenseVoice、gpt 等）、第三方接口商名、内部节点域名或开发术语，全部使用面向普通用户的通俗功能描述。

---

## 2. 编译前端资源并同步到 Android 工程
```powershell
Set-Location "c:\Users\33078\Desktop\codex\gif-sticker-maker"
npm run android:sync
```

---

## 3. 运行自动化回归测试（全部通过后再打包）
```powershell
node scripts/test-voice-agent.cjs
node scripts/test-douyin.cjs
node scripts/test-ota.cjs
```
（如修改了 AI 表情包 / 文档转换 / 设置，同步运行 `test-sticker.cjs`、`test-docstudio.cjs`、`test-tools.cjs`。）

---

## 4. 编译签名正式版 APK 并更新桌面安装包
```powershell
$env:JAVA_HOME = "$env:TEMP\gif-apk-tools\jdk\zulu21.50.19-ca-jdk21.0.11-win_x64"
$env:ANDROID_HOME = "$env:TEMP\gif-apk-tools\android-sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:GRADLE_USER_HOME = "$env:TEMP\gif-apk-tools\gradle-cache"
$gradle = "$env:TEMP\gif-apk-tools\gradle\gradle-9.8.2\bin\gradle.bat"
$zipalign = "$env:ANDROID_HOME\build-tools\37.0.0\zipalign.exe"
$apksigner = "$env:ANDROID_HOME\build-tools\37.0.0\apksigner.bat"

Push-Location android
& $gradle assembleRelease --offline --console=plain --no-daemon
Pop-Location

New-Item -ItemType Directory -Force -Path "release" | Out-Null
& $zipalign -f -P 16 4 "android\app\build\outputs\apk\release\app-release-unsigned.apk" "release\aligned.apk"

$outApk = "C:\Users\33078\Desktop\口袋妖怪.apk"
& $apksigner sign --ks "signing\framegif-release.jks" --ks-key-alias framegif --ks-pass "file:signing\store-password.txt" --out $outApk "release\aligned.apk"
& $apksigner verify --verbose $outApk
Remove-Item -Force -ErrorAction SilentlyContinue "release\aligned.apk"
```

---

## 5. 生成 OTA 清单并 5 秒极速发布到腾讯云香港 COS
```powershell
node scripts/prepare-ota.cjs
node scripts/upload-cos.cjs
```
- `prepare-ota.cjs` 自动读取 `build.gradle`、`release-notes.js` 与桌面 `口袋妖怪.apk`，计算 SHA-256 并生成 `ota-dist/version.json`、`pocket-tools-vX.X.X.apk`、`index.html`。
- `upload-cos.cjs` 读取本机 `signing/cos-credentials.json`（不入库、不打进 APK），先传南京 COS (`pocket-ota-1327013026`)，再 1 秒服务端跨区复制到香港 COS (`pocket-ota-hk-1327013026`)，全套发布约 5 秒。
- 校验线上清单：
```powershell
curl.exe -s "http://ota.poolcode.top/version.json"
```

---

## 6. 同步源码到 GitHub 私有仓库
```powershell
git status
git add -A
git commit -m "release: v2.1.0 - <简述更新内容>"
git -c http.version=HTTP/1.1 push origin main
```
- **仓库**：`https://github.com/yjx-git001/pocket-tools`（Private）
- `.gitignore` 已自动排除 `signing/`、`cos-credentials.json`、`ota-dist/`、`release/`、`*.apk`、`branding/` 等敏感或大文件。

---

## 7. 全安卓系统与全品牌兼容红线（每次改动与新功能必查）
- **系统版本覆盖**：所有原生 Java 插件与 WebView 交互必须同时兼容 **Android 8.0 ~ Android 15（API 26 ~ 35+）**，凡调用 API 28/29/30/31/33/34+ 接口（如 `startForeground` 服务类型、`MediaStore` `IS_PENDING`、`WindowMetrics`、`takeScreenshot`、`ACTION_IME_ENTER`、`getHintText`、`PendingIntent.FLAG_IMMUTABLE`、`POST_NOTIFICATIONS`、`FOREGROUND_SERVICE_TYPE_MICROPHONE` 等）必须做 `Build.VERSION.SDK_INT` 分级与低版本降级兜底。
- **全品牌国产 ROM 适配**：兼容小米/澎湃（HyperOS/MIUI）、华为/鸿蒙（EMUI/HarmonyOS）、荣耀（MagicOS）、OPPO/一加/真我（ColorOS）、vivo/iQOO（OriginOS）、三星（One UI）：
  - 麦克风与前台服务：无权限禁止触发 `startForegroundService`，`VOICE_COMMUNICATION` 静音自动热切 `VOICE_RECOGNITION/MIC`，后台静音自愈与回到前台自动唤醒。
  - 剪贴板与文件分享：所有 `ClipboardManager` 走主线程 `Looper`；`Intent.ACTION_SEND` 必须带 `ClipData` 与 `FLAG_GRANT_READ_URI_PERMISSION`。
  - 屏幕与无障碍：统一用物理全屏尺寸（`getCurrentWindowMetrics` / `getRealMetrics`）；输入法窗口屏蔽覆盖主流国产输入法（搜狗/百度/讯飞/微信输入法/MIUI/Gboard）；不硬编码单一厂商包名或菜单路径。
  - 相册与媒体：Android 10+ 走 `MediaStore` `IS_PENDING`，Android 8~9 降级公共目录 + `MediaScannerConnection`。
