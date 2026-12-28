"""Publish evidence for the tested APK without implying physical-device acceptance."""
import datetime, hashlib, json, re, statistics, zipfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'release/acceptance-v115'
DESKTOP=ROOT.parent.parent
regression=json.loads((OUT/'regression.json').read_text(encoding='utf-8'))
assert len(regression['tests'])==24 and all(r['passed'] for r in regression['tests'])
pipeline=json.loads((OUT/'pipeline-verification.json').read_text())
copy=json.loads((OUT/'copy-performance.json').read_text())
share=json.loads((OUT/'large-share.json').read_text())
assert pipeline['outputsVerified']==34 and share['bytes']>50*1048576
apk=ROOT/'release/帧间.apk'
digest=hashlib.sha256(apk.read_bytes()).hexdigest()
assert digest==hashlib.sha256((DESKTOP/'帧间.apk').read_bytes()).hexdigest()
assert digest=='94f3cdc6d4fa81cefc72591c40a81f277f27901fccff379b485927e43027dd81'
with zipfile.ZipFile(apk) as package:
    assert package.testzip() is None
    assert not any(n.startswith('lib/') and n.endswith('.so') for n in package.namelist())
assert 'cf6e55584e40fc365cc32b97c58d3f9e2cb28466da5dc8a8ca69eb7bddfb2aec' in (OUT/'signature.log').read_text(encoding='utf-8-sig')
assert 'Verification successful' in (OUT/'alignment.log').read_text(encoding='utf-8-sig')

names={'motion':'动态测试画面','still-text':'静态风景与大小文字','dark':'暗部画面','portrait':'竖屏动态画面','low-rate':'低帧率小视频','burst':'中途突发复杂画面'}
rows=[]
for r in pipeline['performance']:
    rows.append(f"| {names[r['name']]} | {r['seconds']:g} 秒 | {r['width']} × {r['height']} / {r['rate']:g} fps | {r['bytes']/1048576:.2f} | {r['medianMs']/1000:.3f} 秒 | {r['maxMs']/1000:.3f} 秒 | {r['attempts']} |")
copyrows=[]
for name in ['text-still','complex-20s']:
    rs=[r['result'] for r in copy if r['source']==name]
    assert len(rs)==3
    r=rs[0]
    copyrows.append(f"| {'静态文字 6 秒' if name=='text-still' else '极高复杂度压力样本 20 秒'} | {r['width']} × {r['height']} / {r['rate']:g} fps | {r['bytes']/1048576:.2f} | {statistics.median(x['elapsedMs'] for x in rs)/1000:.3f} 秒 | {max(x['elapsedMs'] for x in rs)/1000:.3f} 秒 | {r['attempts']} |")
maes=[s['mae'] for q in pipeline['quality'] for s in q['samples']]
date=datetime.datetime.now().astimezone().isoformat(timespec='seconds')
summary=dict(version='1.15',versionCode=16,generatedAt=date,apkSha256=digest,desktopApkMatches=True,
    status='desktop_accepted_device_acceptance_pending',regressionSuites=24,regressionFailed=0,
    integrationAssertions=182,integrationOutputs=34,performance=pipeline['performance'],share=share,
    deviceTested=False,receiverTested=False,productionCodeChangedDuringAcceptance=False)
(OUT/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')

report=f'''# 帧间 1.15 验收报告

验收记录生成于 {date}。

## 结论

**桌面可执行的验收已通过，安卓真机验收尚未完成。** 24 组总回归均通过，导出入口新增 182 项断言，34 个导出结果由 Pillow 和 FFmpeg 独立解码复核。没有发现需要修改当前 APK 生产代码的故障，本轮增加了测试与证据记录，桌面 APK 保持 1.15。

当前电脑没有连接安卓设备。因此不能宣称手机上的速度、硬件解码、安装、锁屏后台和 QQ、微信接收端已经全部通过。

## 被测安装包

- 名称为帧间，版本 1.15，versionCode 16，包名 `com.framegif.studio`。
- 桌面文件与 `release/帧间.apk` 的 SHA-256 一致。
- SHA-256 为 `{digest}`。
- APK ZIP 完整性、v2/v3 签名、API 26–37 的签名校验及 16 KiB 页对齐检查通过。
- 沿用原签名，证书 SHA-256 为 `cf6e55584e40fc365cc32b97c58d3f9e2cb28466da5dc8a8ca69eb7bddfb2aec`。
- 最低 API 26。包内没有架构专用 `.so` 文件。不同手机上的安装结果仍需实测。
- APK 内 9 个前端资源文件与被测资源一致。Release 构建通过，Lint 为 0 错误、21 警告。

## 测试范围与结果

| 范围 | 证据与结果 | 限制 |
| --- | --- | --- |
| 智能导出 | 静态、动态、暗部、竖屏、低帧率、突发复杂度均通过。常规尺寸 480–720 长边，小源不放大 | 使用控制素材，没有真人实拍视频 |
| 比例与片段 | 原比例、裁剪、90 度旋转元数据、四方向像素转换、0.3 秒、20 秒、起点截取和片尾截断通过 | Android 平台旋转与 HDR 映射尚未实测 |
| 帧率与时长 | 自动识别 7 fps 源并保留低帧率，60 fps 源受 30 上限约束。手动 10、23、30 fps 通过。34 次导出的总时长精确到 GIF 的 10 毫秒时间单位 | 播放软件可能有各自的计时策略 |
| 体积与重试 | 突发复杂画面两轮完成。原有压力样本在 480 × 480、15 fps、20 秒下生成 88.91 MiB，未触发旧 50 MiB 失败 | 15 MiB 是软目标，无法保证所有内容低于该值 |
| 缓存与回退 | 关闭缓存、部分解码失败与完全失败回退都通过。低帧率样本的输出 SHA-256 一致 | 解码失败由测试替身注入 |
| 并发与清理 | 两个线程执行四项编码，文件一致、缓存隔离。取消分析、取消编码、取消副本、空间不足和非法参数通过 | Android 前台服务调度与系统杀进程待真机 |
| 历史与界面 | 默认 5 秒、折叠设置、预览不入历史、收藏、多选、批量删除、失败重试、任务恢复、320 像素小屏通过 | 浏览器模拟 Android 回调 |
| 分享 | 原文件与动图两种方式、单个/多个、Unicode 文件名、MIME、读取授权和部分写入失败清理通过 | Android 的 MediaStore 与接收应用待真机 |
| 真实大 GIF 数据传输 | 93,223,849 字节分成 23 块，每块最多 4 MiB，重组 SHA-256 与原文件一致。该 GIF 可在测试页面加载、归档和发起分享 | 桥接方法使用测试替身，未发给联系人 |
| GIF 编解码 | 独立逐帧解码验证循环、局部更新、透明恢复、空变化帧、总时长。损坏和截断 GIF 被拒绝 | 设备上损坏 MP4、HEVC、HDR、可变帧率待实测 |

## 导出速度

环境为 Windows 桌面、AMD Ryzen 9 8945HX、32 逻辑处理器，JDK 21，Java 堆上限 768 MiB。每类重复 3 次，报告中位数与最大值。没有用 3 个样本推算 P95。

视频先由 FFmpeg 解码成 YUV。计时包括生产导出代码的分析、像素转换、缓存、缩放与 GIF 编码，Android 媒体解码和图形接口由桌面替身提供。**这些数字不等于手机上的总耗时，也不包含导入历史和系统分享时间。**

| 素材 | 时长 | 输出尺寸与帧率 | 大小 MiB | 中位耗时 | 最大耗时 | 编码轮数 |
| --- | --- | --- | --- | --- | --- | --- |
{chr(10).join(rows)}

六类素材的三次输出均逐字节一致。每次测试都检查了临时帧缓存是否清理。

## 画质

原始解码画面先按输出尺寸缩放，再与 GIF 对应帧比较。5 类素材各取开头、四分之一、中间、四分之三和末帧，共 25 张。RGB 平均绝对误差范围为 {min(maes):.3f}–{max(maes):.3f}，以 0–255 通道值计。此数值包含颜色转换、缩放和 GIF 调色板误差，只用于回归监测，不能代替真人观看评价。

人工查看了源画面与输出对照、大小文字、暗部，以及 320 像素界面截图。当前样本未发现此前整幅马赛克式失真，文字可辨认。渐变和细小纹理仍有 GIF 调色板带来的差异。智能原比例保留宽高关系，输出分辨率通常低于高清视频，不能理解为保留原始像素的无损输出。

源图、缩放参考与 GIF 字体细节分别保存在 `text-source.png`、`text-resized.png`、`text-export.png`。画面对照见 [质量对照图]({(OUT/'quality-contact.png').as_posix()})。

## 生成较小副本

每类重复 3 次。使用生产 `GifCopy`，Android 图形调用由 AWT 替身提供。原文件 SHA-256 保持不变，输出时长保持不变，取消副本任务也不会改动原图。

| 素材 | 副本尺寸与帧率 | 大小 MiB | 中位耗时 | 最大耗时 | 编码轮数 |
| --- | --- | --- | --- | --- | --- |
{chr(10).join(copyrows)}

**已知的性能边界** 是极高复杂度的长 GIF 可能需要三轮重新编码，桌面测试也需十几秒，手机可能更慢。该压力样本的副本仍约 26.37 MiB。为保持已经约定的质量底线，本轮没有继续降低尺寸、帧率或截短内容。副本会比清晰原版更糊，原版始终保留。

## 尚未完成的真机验收

- 干净安装、覆盖安装及历史保留。
- 真人视频的肤色、发丝、小字幕，以及用户实际问题视频。
- H.264、HEVC、HDR、可变帧率、不同相册来源和损坏视频的系统解码。
- 手机实际生成与分享耗时、内存峰值、温升及多次连续任务。
- 两项任务并发、锁屏、最小化、系统杀进程后重新进入。
- QQ 和微信收到后打开、播放、保存，再核对文件头、帧数与字节摘要。

接收方显示静图的问题不能仅凭分享前预览会动来判定修复。当前通过的是文件内容和分享参数检查。

## 其余风险与警告

- Lint 的 21 项警告涉及资源整理、图标配置、Manifest 顺序、备份规则、资源压缩和可分配存储查询建议。本轮未通过隐藏警告改变结果，也未为了消除警告修改已签名的 APK。
- 普通分享在 Android 10 及以上可能保留系统相册副本，取消分享或删除应用历史也不会删除该副本。
- 进程被系统终止后支持恢复任务记录并重试，不支持逐帧续算。
- 尚无目标手机上的速度和画质基线，所以本报告不承诺固定秒数或所有视频的清晰度。

## 复测与证据

在项目根目录运行 `python scripts/acceptance-regression.py --full`。需要 Pillow、NumPy、FFmpeg、Node，以及项目使用的 Java 与 Android SDK。所有 UI 测试通过浏览器请求路由加载资源，没有启动电脑网页服务。

- [总回归记录]({(OUT/'regression.json').as_posix()})
- [完整导出流程日志]({(OUT/'full-pipeline.log').as_posix()})
- [独立画质和性能数据]({(OUT/'pipeline-verification.json').as_posix()})
- [副本测速数据]({(OUT/'copy-performance.json').as_posix()})
- [大文件分享数据摘要]({(OUT/'large-share.json').as_posix()})
- [签名验证]({(OUT/'signature.log').as_posix()})
- [对齐验证]({(OUT/'alignment.log').as_posix()})

结论仍是桌面验收通过、真机待验收。正式宣称 QQ 或微信兼容前，需要补齐接收端证据。
'''
(OUT/'验收报告.md').write_text(report,encoding='utf-8')
(DESKTOP/'帧间-验收报告.md').write_text(report,encoding='utf-8')
print(json.dumps(summary,ensure_ascii=False,indent=2))
