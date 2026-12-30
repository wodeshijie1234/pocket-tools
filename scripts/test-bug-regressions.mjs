import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Minimal browser globals for importing chat-tools.js & chat-files.js in Node
globalThis.window = globalThis.window || { Capacitor: { PluginHeaders: [] }, dispatchEvent() {} };
globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {} };

const { resolveSaveFileContent } = await import('../android-ui/src/chat-tools.js');
const { buildMessages } = await import('../android-ui/src/chat-files.js');

// === BUG 1: 10,000-char multi-format long article export (MD / DOCX / HTML) & context preservation ===
const sections = [];
for (let i = 1; i <= 32; i++) {
  sections.push(
    `## 第${i}章 系统架构与核心实现细节\n\n` +
    `- 核心模块 ${i}：负责端到端数据链路完整性校验与高并发流式缓冲控制。\n` +
    `- 关键指标 ${i}：吞吐量提升 320%，长文本零截断、跨应用状态一致。\n\n` +
    `这是第 ${i} 章的详细正文论述：在实际移动端生产环境中，长文档导出经常因为大模型在工具调用 JSON 参数中重复抄写上万字而触发输出截断、流式假死或上下文遗忘。为了从根源上解决这一整类问题，系统在客户端直接建立前文长回复索引与零损导出管道，无论导出为 Markdown、Word 还是独立 HTML，都能保证每一个章节、列表与代码块原封不动完整落地。\n\n` +
    '```js\n' + `const module_${i} = { id: ${i}, verified: true };\n` + '```\n'
  );
}
const longArticle = '# 企业级移动智能体架构全景深度指南\n\n' + sections.join('\n');
assert.ok(longArticle.length >= 10000, `Expected >=10000 chars, got ${longArticle.length}`);

// 1a. Truncated MD (only last 2 sections) -> auto-preserved to 100% original
const truncatedMd = sections.slice(-2).join('\n');
const resMd = resolveSaveFileContent(
  { filename: '架构指南.md', content: truncatedMd, docType: 'md' },
  '把上面的内容整理成md发出来',
  longArticle
);
assert.equal(resMd.preservedFromPrevious, true, 'MD truncation should trigger auto-preservation');
assert.equal(resMd.preserveReason, 'truncated');
assert.equal(resMd.content, longArticle.trim(), 'MD content must match full 100% original article');

// 1b. Word export where model hallucinated a "文档生成说明" -> auto-preserved to 100% original
const metaGuide = '# 文档生成说明\n\n本工具支持将对话内容导出为 Word(.docx)、Markdown(.md) 与 HTML 格式。操作步骤如下：1. 点击保存；2. 在下载目录查看。';
const resDocx = resolveSaveFileContent(
  { filename: '架构指南.docx', content: metaGuide, docType: 'docx' },
  '重新整理成word发出来',
  longArticle
);
assert.equal(resDocx.preservedFromPrevious, true, 'Meta-guide should trigger auto-preservation');
assert.equal(resDocx.preserveReason, 'meta_guide');
assert.equal(resDocx.content, longArticle.trim(), 'DOCX content must match full original article');

// 1c. HTML export with usePreviousContent=true (empty content) -> complete standalone HTML with all 25 chapters
const resHtml = resolveSaveFileContent(
  { filename: '架构指南.html', content: '', usePreviousContent: true, docType: 'html' },
  '把前文整理成HTML发出来',
  longArticle
);
assert.equal(resHtml.preservedFromPrevious, true);
assert.ok(resHtml.content.startsWith('<!DOCTYPE html>'), 'HTML export must wrap markdown in valid HTML');
assert.ok(resHtml.content.includes('第1章 系统架构与核心实现细节'), 'HTML must include Chapter 1');
assert.ok(resHtml.content.includes('第32章 系统架构与核心实现细节'), 'HTML must include Chapter 32');

// 1d. Context builder must NOT drop the long article even after 2 manually stopped turns and tight token window
const thread = {
  contextStart: 0,
  messages: [
    { role: 'user', content: '请写一篇10000字的企业级移动智能体架构指南' },
    { role: 'assistant', content: longArticle },
    { role: 'user', content: '整理成md' },
    { role: 'assistant', content: '', stopped: true },
    { role: 'user', content: '重新生成' },
    { role: 'assistant', content: '', stopped: true }
  ]
};
const built = await buildMessages(thread, { role: 'user', content: '整理成word发出来' }, [], '你是助手', thread.messages.length, 4096);
const hasLongArticleInCtx = built.some(m => m.role === 'assistant' && String(m.content).includes('第1章 系统架构与核心实现细节'));
assert.ok(hasLongArticleInCtx, 'buildMessages must retain latest substantive long article instead of dropping all history');
console.log('PASS Bug 1: long-doc MD/DOCX/HTML zero-loss preservation & context retention verified');

// === BUG 2 & BUG 3: Java AgentRules + FileDelivery verification ===
const javaSrc = path.join(rootDir, 'android', 'app', 'src', 'main', 'java', 'com', 'framegif', 'studio');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-bug-reg-'));
try {
  const testJava = path.join(tmpDir, 'BugRegressionTest.java');
  fs.writeFileSync(testJava, `
package com.framegif.studio;
public final class BugRegressionTest {
    private static void eq(String actual, String expected, String label) {
        if (!expected.equals(actual)) {
            throw new AssertionError(label + ": expected=[" + expected + "] actual=[" + actual + "]");
        }
    }
    private static void isTrue(boolean cond, String label) {
        if (!cond) throw new AssertionError("Expected true: " + label);
    }
    public static void main(String[] args) {
        // Bug 2: WeChat peer extraction with 找到...联系人 / 给...联系人
        eq(AgentRules.messagePeer("3分钟后打开微信找到catch联系人发送测试信息"), "catch", "find+联系人");
        eq(AgentRules.messagePeer("打开微信给catch联系人发送测试信息"), "catch", "给+联系人");
        eq(AgentRules.messagePeer("打开微信搜索张三好友然后发送你好"), "张三", "搜索+好友");
        eq(AgentRules.messagePeer("给我的好友「李四」发消息"), "李四", "引号好友");
        isTrue(FileDelivery.validSchedule("3分钟后打开微信找到catch联系人发送测试信息",
                "打开微信找到catch联系人发送测试信息", false), "validSchedule WeChat catch");

        // Bug 3: Compound note + system alarm scheduled task must NOT be downgraded to notify and MUST pass validSchedule as agent
        String noteAlarmReq = "今晚9点打开备忘录写明天穿衣建议、设置明天早上7点半闹钟提醒用户查看备忘录的穿衣建议信息";
        String noteAlarmGoal = "打开备忘录写明天穿衣建议、设置明天早上7点半闹钟提醒用户查看备忘录的穿衣建议信息";
        isTrue(FileDelivery.hasRealPhoneAction(noteAlarmReq), "hasRealPhoneAction req");
        isTrue(FileDelivery.isCompoundAlarmAction(noteAlarmGoal), "isCompoundAlarmAction goal");
        isTrue(!FileDelivery.validSchedule(noteAlarmReq, noteAlarmGoal, true), "must reject notify for note+alarm");
        isTrue(FileDelivery.validSchedule(noteAlarmReq, noteAlarmGoal, false), "must allow agent for note+alarm");
        System.out.println("PASS Bug 2 & Bug 3: AgentRules.messagePeer & FileDelivery schedule/alarm rules verified");
    }
}
`, 'utf8');
  const jdkBin = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') : '';
  const javac = jdkBin ? path.join(jdkBin, 'javac.exe') : 'javac';
  const java = jdkBin ? path.join(jdkBin, 'java.exe') : 'java';
  execFileSync(javac, ['-encoding', 'UTF-8', '-d', tmpDir,
    path.join(javaSrc, 'AgentRules.java'),
    path.join(javaSrc, 'FileDelivery.java'),
    testJava], { stdio: 'inherit' });
  execFileSync(java, ['-cp', tmpDir, 'com.framegif.studio.BugRegressionTest'], { stdio: 'inherit' });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
console.log('ALL_3_BUG_REGRESSION_TESTS_PASSED');
