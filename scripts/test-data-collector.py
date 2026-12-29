import os, pathlib, subprocess, tempfile

root = pathlib.Path(__file__).resolve().parent.parent
src = root / 'android/app/src/main/java/com/framegif/studio/TaskDataCollector.java'
jdk = pathlib.Path(os.environ['JAVA_HOME']) / 'bin'

JSON_OBJ_JAVA = r"""
package org.json;
import java.util.*;
public class JSONObject {
    private final Map<String, Object> m = new HashMap<>();
    public JSONObject put(String k, Object v) { m.put(k, v); return this; }
    public JSONObject put(String k, int v) { m.put(k, v); return this; }
    public String optString(String k, String def) { Object v = m.get(k); return v == null ? def : String.valueOf(v); }
    public int optInt(String k, int def) { Object v = m.get(k); return v instanceof Number ? ((Number) v).intValue() : def; }
}
"""

JSON_ARR_JAVA = r"""
package org.json;
import java.util.*;
public class JSONArray {
    private final List<Object> list = new ArrayList<>();
    public JSONArray put(Object v) { list.add(v); return this; }
    public int length() { return list.size(); }
    public JSONObject optJSONObject(int i) { Object v = (i >= 0 && i < list.size()) ? list.get(i) : null; return v instanceof JSONObject ? (JSONObject) v : null; }
}
"""

TEST_JAVA = r"""
package com.framegif.studio;

import org.json.JSONArray;
import org.json.JSONObject;

public class TestTaskDataCollector {
    private static JSONObject node(String text, int y) throws Exception {
        return new JSONObject().put("t", text).put("x", 500).put("y", y);
    }

    private static void check(boolean cond, String msg) {
        if (!cond) throw new AssertionError("FAILED: " + msg);
    }

    public static void main(String[] args) throws Exception {
        // 1) Multi-screen overlap dedup + date-group binding + duplicate same-name transactions preserved!
        TaskDataCollector c = new TaskDataCollector("打开用钱计划，汇总本月全部账单", "汇总本月全部账单");
        check(c.isFullCollection(), "expected FULL_COLLECTION");

        JSONArray s1 = new JSONArray();
        s1.put(node("账单明细共 12 笔", 120));
        s1.put(node("12月11日", 220));
        s1.put(node("查看账单详情：早餐 | 早餐 餐饮美食 08:25 -¥3.00", 300));
        s1.put(node("12月10日", 400));
        s1.put(node("查看账单详情：早餐 | 早餐 餐饮美食 08:20 -¥3.00", 480));
        s1.put(node("12月8日", 580));
        s1.put(node("广州燃气集团有限公司东区 燃气费 -¥45.50", 660));
        s1.put(node("广州燃气集团有限公司东区 燃气费 -¥45.50", 740)); // genuine 2nd identical bill on same day!
        TaskDataCollector.ScreenSnapshot snap1 = c.ingestScreen(s1, 1);
        check(snap1.addedCount == 5, "snap1 added=" + snap1.addedCount);
        check(c.getExpectedTotal() == 12, "expectedTotal=" + c.getExpectedTotal());

        // Screen 2 overlaps last 2 gas bills + adds 2 new bills under carried date group 12月8日 and 12月7日!
        JSONArray s2 = new JSONArray();
        s2.put(node("广州燃气集团有限公司东区 燃气费 -¥45.50", 200));
        s2.put(node("广州燃气集团有限公司东区 燃气费 -¥45.50", 300));
        s2.put(node("电费预充值 生活缴费 -¥100.00", 420)); // inherits carried 12月8日!
        s2.put(node("12月7日", 520));
        s2.put(node("10-12月物业费 -¥855.56", 620));
        s2.put(node("没有更多了", 740));
        TaskDataCollector.ScreenSnapshot snap2 = c.ingestScreen(s2, 2);
        check(snap2.overlapCount == 2, "snap2 overlap=" + snap2.overlapCount);
        check(snap2.addedCount == 2, "snap2 added=" + snap2.addedCount);
        check(snap2.reachedBottomCue, "expected reachedBottomCue");

        String prompt = c.formatForPrompt(4000);
        check(prompt.contains("[12月8日] 电费预充值"), "missing carried date group: " + prompt);
        check(prompt.contains("[12月7日] 10-12月物业费"), "missing 12/7 date group: " + prompt);
        // Exact BigDecimal sum: 3 + 3 + 45.50 + 45.50 + 100 + 855.56 = 1052.56
        String stats = c.buildComputedStatsLine();
        check(stats.contains("¥1052.56"), "BigDecimal mismatch: " + stats);
        System.out.println("PASS 1: overlap dedup + date binding + duplicate preservation + BigDecimal=" + stats);

        // 2) Premature finish validator must REJECT when expectedTotal=59, collected=2, not at bottom!
        TaskDataCollector c2 = new TaskDataCollector("查看本月全部账单汇总", "查看本月全部账单汇总");
        JSONArray sShort = new JSONArray();
        sShort.put(node("账单明细共 59 笔", 100));
        sShort.put(node("12月29日", 200));
        sShort.put(node("餐饮美食 -¥11.74", 300));
        c2.ingestScreen(sShort, 1);
        TaskDataCollector.ValidationResult vr1 = c2.validateFinish("本月共59笔，目前可见1笔", false);
        check(!vr1.complete && vr1.canRecover && "REJECT".equals(vr1.statusTag), "expected REJECT: " + vr1.statusTag);
        TaskDataCollector.ValidationResult vrForced = c2.validateFinish("目前可见1笔", true);
        check(vrForced.complete && "PARTIAL".equals(vrForced.statusTag), "expected PARTIAL: " + vrForced.statusTag);
        System.out.println("PASS 2: finish validator REJECT & PARTIAL verified");
    }
}
"""

with tempfile.TemporaryDirectory() as d:
    td = pathlib.Path(d)
    json_dir = td / 'org' / 'json'
    json_dir.mkdir(parents=True, exist_ok=True)
    jo = json_dir / 'JSONObject.java'
    ja = json_dir / 'JSONArray.java'
    jo.write_text(JSON_OBJ_JAVA, encoding='utf-8')
    ja.write_text(JSON_ARR_JAVA, encoding='utf-8')
    test_file = td / 'TestTaskDataCollector.java'
    test_file.write_text(TEST_JAVA, encoding='utf-8')
    subprocess.run([str(jdk / 'javac.exe'), '-encoding', 'UTF-8',
                    '-d', str(td), str(jo), str(ja), str(src), str(test_file)], check=True)
    subprocess.run([str(jdk / 'java.exe'), '-cp', str(td),
                    'com.framegif.studio.TestTaskDataCollector'], check=True)
print('ALL_DATA_COLLECTOR_TESTS_PASSED')
