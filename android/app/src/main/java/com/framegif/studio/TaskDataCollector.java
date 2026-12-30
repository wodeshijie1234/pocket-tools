package com.framegif.studio;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Universal, app-agnostic multi-page data collection, overlap-aware deduplication,
 * date-group binding, BigDecimal calculation, and finish completeness validation engine.
 *
 * Works across arbitrary Android apps (finance/bills, orders, messages, notes, feeds, lists)
 * without hardcoding any specific app package or layout.
 */
final class TaskDataCollector {
    enum TaskKind { SIMPLE, DATA_READ, FULL_COLLECTION }
    enum Phase { LAUNCH_APP, NAVIGATE, COLLECT_DATA, READ_DETAIL, VALIDATE, COMPLETED, PARTIAL }

    static final class Record {
        final String dateGroup;
        final String text;
        final String normKey;
        final BigDecimal signedAmount; // null if no monetary amount detected
        final int screenIndex;
        final int stepIndex;

        Record(String dateGroup, String text, String normKey, BigDecimal signedAmount, int screenIndex, int stepIndex) {
            this.dateGroup = dateGroup == null ? "" : dateGroup;
            this.text = text;
            this.normKey = normKey;
            this.signedAmount = signedAmount;
            this.screenIndex = screenIndex;
            this.stepIndex = stepIndex;
        }

        String displayLine() {
            if (!dateGroup.isEmpty() && !text.contains(dateGroup)) {
                return "[" + dateGroup + "] " + text;
            }
            return text;
        }
    }

    static final class ScreenSnapshot {
        final int screenIndex;
        final int visibleCount;
        final int overlapCount;
        final int addedCount;
        final int totalCollected;
        final boolean reachedBottomCue;
        final String activeDateGroup;
        final int detectedExpectedTotal;

        ScreenSnapshot(int screenIndex, int visibleCount, int overlapCount, int addedCount,
                       int totalCollected, boolean reachedBottomCue, String activeDateGroup, int detectedExpectedTotal) {
            this.screenIndex = screenIndex;
            this.visibleCount = visibleCount;
            this.overlapCount = overlapCount;
            this.addedCount = addedCount;
            this.totalCollected = totalCollected;
            this.reachedBottomCue = reachedBottomCue;
            this.activeDateGroup = activeDateGroup;
            this.detectedExpectedTotal = detectedExpectedTotal;
        }
    }

    static final class ValidationResult {
        final boolean complete;
        final boolean canRecover;
        final String statusTag; // COMPLETE / PARTIAL / REJECT
        final String reason;

        ValidationResult(boolean complete, boolean canRecover, String statusTag, String reason) {
            this.complete = complete;
            this.canRecover = canRecover;
            this.statusTag = statusTag;
            this.reason = reason;
        }
    }

    private static final Pattern FULL_COLLECTION_RE = Pattern.compile(
            "(?is).*(?:全部|所有|完整|逐条|逐笔|逐个|每一条|从头到尾|一直读取|直到最后|本月账单|上个月账单|所有账单|全部订单|全部短信|全部消息|汇总.*(?:账单|明细|数据|记录|订单)|统计.*(?:账单|消费|支出|明细)).*");
    private static final Pattern DATA_READ_RE = Pattern.compile(
            "(?is).*(?:账单|统计|汇总|总结|占比|明细|排行|消费|支出|收入|数据|分析|报表|图表|有哪些|列表|全部|记录|详情|备忘录|订单|短信|通知).*");
    private static final Pattern DATE_HEADER_RE = Pattern.compile(
            "^(?:20\\d{2}[-/年])?(?:0?\\d|1[0-2])[-/月](?:0?\\d|[12]\\d|3[01])日?(?:\\s*(?:周[一二三四五六日天]|星期[一二三四五六日天]|今天|昨天|前天))?$");
    private static final Pattern BOTTOM_CUE_RE = Pattern.compile(
            "(?i).*(?:没有更多了|已加载全部|已经到底了|到底了|无更多数据|全部加载完成|no more|end of list).*");
    private static final Pattern EXPECTED_TOTAL_RE = Pattern.compile(
            "(?:共|合计|总计|账单明细共|明细共)\\s*(\\d{1,4})\\s*(?:笔|条|项|单|个)");
    private static final Pattern SIGNED_AMOUNT_RE = Pattern.compile(
            "([+-])?\\s*[¥￥$]\\s*(\\d{1,3}(?:,\\d{3})*(?:\\.\\d{1,2})?|\\d+(?:\\.\\d{1,2})?)");
    private static final Pattern PLAIN_SIGNED_NUM_RE = Pattern.compile(
            "(?:^|\\s)([+-]\\d{1,3}(?:,\\d{3})*(?:\\.\\d{1,2})?)(?:\\s|$|元)");
    private static final Pattern NAV_NOISE_RE = Pattern.compile(
            "^(?:首页|账单|统计|明细|我的|设置|返回|关闭|取消|确定|确认|搜索|清除|全部|全部月份|全部收支|展开筛选.*|收起筛选.*|本月|本年|类型|分类|回首页|更多|编辑|删除|分享|导出|刷新)$");
    private static final Pattern SUMMARY_HEADER_RE = Pattern.compile(
            "^(?:收入|支出|结余|净支出|总支出|总收入|本月比上月|环比|预算|剩余预算).*");

    final TaskKind kind;
    private Phase phase = Phase.LAUNCH_APP;
    private final List<Record> records = new ArrayList<>();
    private List<Record> lastScreenRows = new ArrayList<>();
    private String carriedDateGroup = "";
    private int screenCount = 0;
    private int detectedExpectedTotal = 0;
    private boolean sawBottomCue = false;
    private int consecutiveNoProgressScrolls = 0;
    private int totalScrolls = 0;
    private int finishRejects = 0;
    private String lastStopReason = "";

    TaskDataCollector(String goal, String request) {
        String merged = ((goal == null ? "" : goal) + " " + (request == null ? "" : request)).trim();
        if (FULL_COLLECTION_RE.matcher(merged).matches()) {
            this.kind = TaskKind.FULL_COLLECTION;
        } else if (DATA_READ_RE.matcher(merged).matches()) {
            this.kind = TaskKind.DATA_READ;
        } else {
            this.kind = TaskKind.SIMPLE;
        }
    }

    boolean isDataTask() { return kind != TaskKind.SIMPLE; }
    boolean isFullCollection() { return kind == TaskKind.FULL_COLLECTION; }
    Phase getPhase() { return phase; }
    void setPhase(Phase p) { if (p != null) this.phase = p; }
    int size() { return records.size(); }
    int getScreenCount() { return screenCount; }
    int getExpectedTotal() { return detectedExpectedTotal; }
    boolean hasReachedBottom() { return sawBottomCue || (consecutiveNoProgressScrolls >= 2 && totalScrolls >= 3); }
    int getNoProgressScrolls() { return consecutiveNoProgressScrolls; }
    int getTotalScrolls() { return totalScrolls; }
    String getLastStopReason() { return lastStopReason; }
    void setLastStopReason(String r) { if (r != null && !r.isEmpty()) this.lastStopReason = r; }

    String getLastAnchor() {
        return records.isEmpty() ? "" : records.get(records.size() - 1).displayLine();
    }

    /**
     * Ingest one screen's Accessibility nodes (sorted top-to-bottom), bind date group headers,
     * align overlapping suffix/prefix rows with the previous screen so identical real records
     * (e.g. multiple "早餐 -¥3.00" or two gas bills) are preserved while overlapping screen rows
     * are accurately deduplicated!
     */
    ScreenSnapshot ingestScreen(JSONArray nodes, int stepIndex) {
        if (!isDataTask() || nodes == null || nodes.length() == 0) {
            return new ScreenSnapshot(screenCount, 0, 0, 0, records.size(), sawBottomCue, carriedDateGroup, detectedExpectedTotal);
        }
        List<JSONObject> sorted = new ArrayList<>(nodes.length());
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n != null) sorted.add(n);
        }
        Collections.sort(sorted, Comparator.comparingInt((JSONObject a) -> a.optInt("y", 0))
                .thenComparingInt(a -> a.optInt("x", 0)));

        String activeDate = carriedDateGroup;
        boolean bottomCueHere = false;
        List<Record> screenRows = new ArrayList<>();
        int nextScreenIdx = screenCount + 1;

        for (JSONObject n : sorted) {
            String raw = n.optString("t", "").trim().replaceAll("\\s+", " ");
            if (raw.length() < 2 || "图标".equals(raw)) continue;

            if (BOTTOM_CUE_RE.matcher(raw).matches()) {
                bottomCueHere = true;
                sawBottomCue = true;
                continue;
            }
            Matcher tm = EXPECTED_TOTAL_RE.matcher(raw);
            if (tm.find()) {
                try {
                    int val = Integer.parseInt(tm.group(1));
                    if (val > 0 && val <= 5000 && val > detectedExpectedTotal) detectedExpectedTotal = val;
                } catch (NumberFormatException ignored) {}
            }
            // Pure date group header (e.g. "12月11日 周五", "2026-12-08"): updates active group for subsequent rows!
            if (DATE_HEADER_RE.matcher(raw).matches()) {
                activeDate = raw;
                continue;
            }
            if (NAV_NOISE_RE.matcher(raw).matches()) continue;

            // Extract embedded date prefix if row already contains one (e.g. "12月11日 08:25 早餐 -¥3.00",
            // carefully avoiding month ranges like "10-12月物业费"!)
            String rowDate = activeDate;
            Matcher inlineDate = Pattern.compile("(?:20\\d{2}[-/年](?:0?[1-9]|1[0-2])[-/月](?:0?[1-9]|[12]\\d|3[01])日?|(?:0?[1-9]|1[0-2])月(?:0?[1-9]|[12]\\d|3[01])日)").matcher(raw);
            if (inlineDate.find()) {
                rowDate = inlineDate.group();
            }

            boolean valuable = raw.length() >= 8
                    || raw.matches(".*(?:[¥￥$%]|\\d+\\.\\d+|\\d+月\\d+日|\\d{2}:\\d{2}|\\d+\\s*[笔元块条项个次]|-\\d+).*");
            if (!valuable) continue;

            BigDecimal amt = SUMMARY_HEADER_RE.matcher(raw).matches() ? null : parseSignedAmount(raw);
            // Key includes dateGroup + normalized text (never bare title alone!)
            String normKey = (rowDate + "|" + raw).toLowerCase(Locale.ROOT).replaceAll("\\s+", " ").trim();
            screenRows.add(new Record(rowDate, raw, normKey, amt, nextScreenIdx, stepIndex));
        }

        if (!activeDate.isEmpty()) carriedDateGroup = activeDate;
        if (screenRows.isEmpty()) {
            return new ScreenSnapshot(screenCount, 0, 0, 0, records.size(), bottomCueHere, carriedDateGroup, detectedExpectedTotal);
        }

        screenCount = nextScreenIdx;
        if (phase == Phase.LAUNCH_APP || phase == Phase.NAVIGATE) phase = Phase.COLLECT_DATA;

        // Overlap-aware merge with lastScreenRows:
        // Find longest suffix of lastScreenRows that matches a prefix of screenRows!
        // This guarantees: (1) overlapping anchor items between screen k and k+1 are deduplicated accurately;
        // (2) genuine repeated rows like two identical "广州燃气" bills or "早餐 -¥3.00" on the same screen are BOTH preserved!
        int overlap = computeLongestOverlap(lastScreenRows, screenRows);
        int added = 0;

        if (overlap > 0) {
            for (int i = overlap; i < screenRows.size() && records.size() < 400; i++) {
                records.add(screenRows.get(i));
                added++;
            }
        } else if (lastScreenRows.isEmpty()) {
            for (int i = 0; i < screenRows.size() && records.size() < 400; i++) {
                records.add(screenRows.get(i));
                added++;
            }
        } else {
            // No strict prefix-suffix overlap (e.g., scrolled slightly too far, or jumped back/to another tab):
            // Compare occurrence counts against existing records in the recent window so genuine multi-occurrences
            // aren't collapsed while already-seen identical rows aren't duplicated!
            Map<String, Integer> seenCounts = new LinkedHashMap<>();
            for (Record r : records) {
                seenCounts.put(r.normKey, seenCounts.getOrDefault(r.normKey, 0) + 1);
            }
            Map<String, Integer> curCounts = new LinkedHashMap<>();
            for (Record r : screenRows) {
                int c = curCounts.getOrDefault(r.normKey, 0) + 1;
                curCounts.put(r.normKey, c);
                if (c > seenCounts.getOrDefault(r.normKey, 0) && records.size() < 400) {
                    records.add(r);
                    added++;
                } else {
                    overlap++;
                }
            }
        }

        lastScreenRows = screenRows;
        if (added > 0) consecutiveNoProgressScrolls = 0;
        return new ScreenSnapshot(screenCount, screenRows.size(), overlap, added,
                records.size(), bottomCueHere, carriedDateGroup, detectedExpectedTotal);
    }

    private static int computeLongestOverlap(List<Record> prev, List<Record> curr) {
        if (prev == null || prev.isEmpty() || curr == null || curr.isEmpty()) return 0;
        int maxLen = Math.min(prev.size(), curr.size());
        for (int len = maxLen; len >= 1; len--) {
            boolean match = true;
            int prevStart = prev.size() - len;
            for (int i = 0; i < len; i++) {
                if (!prev.get(prevStart + i).normKey.equals(curr.get(i).normKey)) {
                    match = false;
                    break;
                }
            }
            if (match) return len;
        }
        return 0;
    }

    void onScrollExecuted(int newlyAddedOnPrevTurn) {
        totalScrolls++;
        if (newlyAddedOnPrevTurn <= 0 && totalScrolls >= 2) {
            consecutiveNoProgressScrolls++;
        } else if (newlyAddedOnPrevTurn > 0) {
            consecutiveNoProgressScrolls = 0;
        }
    }

    /**
     * Programmatic finish completeness gate (TaskCompletionValidator):
     * Prevents the LLM from prematurely claiming "complete success" when full data wasn't read yet.
     */
    ValidationResult validateFinish(String modelSummary, boolean forcedCap) {
        if (!isDataTask()) {
            return new ValidationResult(true, false, "COMPLETE", "非多屏采集任务，直接放行");
        }
        String sum = modelSummary == null ? "" : modelSummary;
        boolean modelAdmitsIncomplete = sum.matches("(?is).*(?:未能读取|未读取到|未展开|暂未看到|仅显示汇总|未逐条|未捕捉到|未抓到|漏读|仅读到部分).*");

        if (isFullCollection() && !forcedCap && finishRejects < 2) {
            if (detectedExpectedTotal >= 10 && records.size() < Math.max(6, detectedExpectedTotal / 3) && !hasReachedBottom()) {
                finishRejects++;
                return new ValidationResult(false, true, "REJECT",
                        "页面提示共 " + detectedExpectedTotal + " 条，当前仅跨屏采集 " + records.size()
                                + " 条且尚未到达列表底部，请继续单向向下滑动(scroll_down)采集剩余记录！");
            }
            if (modelAdmitsIncomplete && !hasReachedBottom() && totalScrolls < 6) {
                finishRejects++;
                return new ValidationResult(false, true, "REJECT",
                        "回复显示仍有未展开/未读取的明细且仅翻页 " + totalScrolls
                                + " 次，请继续单向向下滑动读取完整明细后再输出 finish！");
            }
            if (!hasReachedBottom() && totalScrolls == 0 && records.size() >= 4) {
                finishRejects++;
                return new ValidationResult(false, true, "REJECT",
                        "当前仅读取了第 1 屏（共 " + records.size()
                                + " 条）且尚未向下翻页检查后续记录！请先执行 scroll_down 确认下方是否还有更多数据，到达底部后再输出 finish！");
            }
        }

        // Decide COMPLETE vs PARTIAL honestly!
        if (forcedCap || modelAdmitsIncomplete
                || (isFullCollection() && detectedExpectedTotal >= 10 && records.size() < detectedExpectedTotal * 0.7 && !sawBottomCue)) {
            phase = Phase.PARTIAL;
            String why = forcedCap ? "已达安全翻页上限"
                    : (modelAdmitsIncomplete ? "部分明细未能完全读取" : ("页面提示共" + detectedExpectedTotal + "条，当前确认" + records.size() + "条"));
            return new ValidationResult(true, false, "PARTIAL", why);
        }
        phase = Phase.COMPLETED;
        return new ValidationResult(true, false, "COMPLETE",
                "已跨屏采集 " + records.size() + " 条（" + screenCount + " 屏，翻页 " + totalScrolls + " 次）");
    }

    /** Exact BigDecimal monetary summary computed by code (never trusting LLM mental arithmetic!). */
    String buildComputedStatsLine() {
        int expCount = 0, incCount = 0;
        BigDecimal expSum = BigDecimal.ZERO;
        BigDecimal incSum = BigDecimal.ZERO;
        for (Record r : records) {
            if (r.signedAmount == null) continue;
            if (r.signedAmount.signum() < 0) {
                expCount++;
                expSum = expSum.add(r.signedAmount.abs());
            } else if (r.signedAmount.signum() > 0) {
                incCount++;
                incSum = incSum.add(r.signedAmount);
            }
        }
        StringBuilder sb = new StringBuilder();
        sb.append("程序核验统计：跨屏累计 ").append(records.size()).append(" 条（共 ").append(screenCount).append(" 屏");
        if (detectedExpectedTotal > 0) sb.append("，页面标注总量 ").append(detectedExpectedTotal).append(" 条");
        sb.append("）");
        if (expCount > 0 || incCount > 0) {
            sb.append(" ｜ 已识别明细金额：支出 ").append(expCount).append(" 笔 ¥").append(expSum.toPlainString());
            if (incCount > 0) sb.append("，收入 ").append(incCount).append(" 笔 ¥").append(incSum.toPlainString());
        }
        return sb.toString();
    }

    String formatForPrompt(int maxChars) {
        if (records.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        sb.append(buildComputedStatsLine()).append('\n');
        int idx = 1;
        for (Record r : records) {
            String line = idx + ". " + r.displayLine();
            if (sb.length() + line.length() + 1 > maxChars) {
                sb.append("\n…（共采集 ").append(records.size()).append(" 条，已展示前 ").append(idx - 1).append(" 条）");
                break;
            }
            sb.append(line).append('\n');
            idx++;
        }
        return sb.toString().trim();
    }

    String buildFallbackPartialReport(String reason) {
        StringBuilder sb = new StringBuilder();
        sb.append("⚠ 本次数据采集为部分结果（").append(reason == null ? "达到扫描上限" : reason).append("）：\n");
        sb.append(buildComputedStatsLine()).append("\n\n");
        sb.append(formatForPrompt(4600));
        return sb.toString();
    }

    /** Serialize collected records so an interrupted multi-screen read can resume seamlessly. */
    String exportRecordsJson() {
        JSONArray arr = new JSONArray();
        for (Record r : records) {
            try {
                JSONObject o = new JSONObject();
                o.put("d", r.dateGroup);
                o.put("t", r.text);
                o.put("k", r.normKey);
                if (r.signedAmount != null) o.put("a", r.signedAmount.toPlainString());
                arr.put(o);
            } catch (Throwable ignored) {}
        }
        return arr.toString();
    }

    /** Restore previously saved checkpoint records into this collector before continuing scroll collection. */
    int importCheckpointRecords(String json, int expectedTotal) {
        if (json == null || json.trim().isEmpty()) return 0;
        int restored = 0;
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length() && records.size() < 400; i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String d = o.optString("d", "");
                String t = o.optString("t", "").trim();
                String k = o.optString("k", "");
                if (t.isEmpty()) continue;
                if (k.isEmpty()) k = (d + "|" + t).toLowerCase(Locale.ROOT).replaceAll("\\s+", " ").trim();
                BigDecimal amt = null;
                String aStr = o.optString("a", "");
                if (!aStr.isEmpty()) {
                    try { amt = new BigDecimal(aStr); } catch (NumberFormatException ignored) {}
                }
                records.add(new Record(d, t, k, amt, 0, 0));
                if (!d.isEmpty()) carriedDateGroup = d;
                restored++;
            }
            if (expectedTotal > detectedExpectedTotal) detectedExpectedTotal = expectedTotal;
            if (restored > 0 && phase == Phase.LAUNCH_APP) phase = Phase.COLLECT_DATA;
        } catch (Throwable ignored) {}
        return restored;
    }

    static BigDecimal parseSignedAmount(String raw) {
        if (raw == null || raw.isEmpty()) return null;
        Matcher m = SIGNED_AMOUNT_RE.matcher(raw);
        if (m.find()) {
            String sign = m.group(1);
            String num = m.group(2).replace(",", "");
            try {
                BigDecimal val = new BigDecimal(num);
                if ("-".equals(sign)) return val.negate();
                if ("+".equals(sign)) return val;
                // Unsigned ¥amount: if line says 支出/消费/买/付款/扣款 treat as negative
                if (raw.matches(".*(?:支出|消费|付款|扣款|还款|缴费).*") && !raw.contains("收入")) return val.negate();
                return null;
            } catch (NumberFormatException ignored) {}
        }
        Matcher m2 = PLAIN_SIGNED_NUM_RE.matcher(raw);
        if (m2.find()) {
            try {
                return new BigDecimal(m2.group(1).replace(",", ""));
            } catch (NumberFormatException ignored) {}
        }
        return null;
    }
}
