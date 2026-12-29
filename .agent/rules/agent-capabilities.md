# Agent 能力清单维护规则

为保证用户在 App「设置 → Agent 能力清单与反馈」中随时看到准确的能力边界（哪些已实现、哪些未实现）：

1. **唯一数据源**：`android-ui/src/agent-capabilities.js`（`AGENT_CAPABILITY_GROUPS`）。
2. **同步更新要求**：
   - 每当新增、下线或重大改造任一项 Agent 能力（包括 `NativePhoneAgentRunner.java` / `PhoneAgentAccessibilityService.java` / `VdAgent.java` / `CalcShortcut.java` 中的控机与定时能力，以及 `android-ui/src/chat-tools.js` 中的对话工具）时，**必须在同一次提交中同步更新 `agent-capabilities.js`**。
   - 若某项「规划中（`status: 'planned'`）」能力已完成实现，将其移至对应分类并改为 `status: 'ready'`，附上真实可用的示例话术。
   - 不得虚标未实现的能力为 `ready`；涉及资金/隐私安全刻意限制的能力应在 `planned` 中写明安全边界。
3. **反馈收件箱**：功能建议与 Bug 反馈默认收件邮箱维护在 `FEEDBACK_EMAILS`（当前为 `1661204908@qq.com`、`3307852286@qq.com`），Bug 反馈默认自动附带 `TaskDiagnosticLogStore` 导出的 `.txt` 诊断日志附件。
