package com.framegif.studio;

import java.time.*;

// Run with javac alongside TaskTime.java and AgentRules.java. No Android I/O.
public class AgentRulesTest {
    private static final ZonedDateTime NOW = ZonedDateTime.parse("2026-12-28T14:00:00+08:00");
    private static int checks;
    private static void check(boolean b, String label) {
        if (!b) throw new AssertionError(label);
        checks++;
    }
    private static void time(String phrase, String modelTime, String expected) {
        long t = TaskTime.resolve(modelTime, 0, 0, -1, phrase, false, NOW);
        String actual = Instant.ofEpochMilli(t).atZone(NOW.getZone()).toLocalDateTime().toString();
        check(expected.equals(actual), phrase+" "+modelTime+" -> "+actual);
    }
    private static void invalid(String time) {
        try { TaskTime.resolve(time,0,0,-1,"",false,NOW); }
        catch (IllegalArgumentException ok) {checks++;return;}
        throw new AssertionError("Should reject "+time);
    }
    public static void main(String[] args) {
        time("明天早上八点提醒我", "08:00","2026-12-29T08:00");
        time("明天下午3点", "15:00","2026-12-29T15:00");
        time("1小时30分钟后提醒我看书", "", "2026-12-28T15:30");
        time("半小时后提醒", "", "2026-12-28T14:30");
        time("明晚9点半提醒我跑步30分钟", "", "2026-12-29T21:30");
        time("2026年12月30日下午3点", "", "2026-12-30T15:00");
        time("明天上午八点二十分", "", "2026-12-29T08:20");
        time("", "2026-12-29 15:30", "2026-12-29T15:30");
        time("", "09:00", "2026-12-29T09:00");
        time("", "2026-12-29T08:00:00Z", "2026-12-29T16:00");
        time("每天上午九点提醒我喝水", "", "2026-12-29T09:00");
        time("明早八点", "08:00", "2026-12-29T08:00");
        invalid(""); invalid("25:70"); invalid("2027-02-30 10:00"); invalid("今天13:00");
        invalid("2026-12-28 13:00"); invalid("在某个时间");
        check(AgentRules.submitDistance(false,"发送消息",true,true,930,1900,1900,100)==0,"nearby");
        check(AgentRules.submitDistance(false,"发送",true,true,930,110,1900,100)<0,"far");
        check(AgentRules.submitDistance(false,"发送",false,true,930,1900,1900,100)<0,"disabled");
        check(AgentRules.submitDistance(false,"发送",true,false,930,1900,1900,100)<0,"not clickable");
        check(AgentRules.submitDistance(true,"发送",true,true,930,1900,1900,100)<0,"search never sends");
        check(AgentRules.submitDistance(false,"确定",true,true,930,1900,1900,100)<0,"no confirm");
        check(AgentRules.submitDistance(true,"搜索",true,true,930,1900,1900,100)==0,"search");
        check(!AgentRules.wantsFile("查一下电影票价并汇总给我"),"summary only");
        check(!AgentRules.wantsFile("不要生成文档，在这里汇总"),"no document");
        check(AgentRules.wantsFile("整理成一份Excel表格"),"spreadsheet");
        check(AgentRules.wantsFile("生成文件保存到手机"),"file");
        check(!AgentRules.submissionVisible(true, "draft", 0, 1), "draft remains");
        check(!AgentRules.submissionVisible(true, "", 1, 1), "no new outgoing message");
        check(!AgentRules.submissionVisible(false, "", 0, 1), "lost field");
        check(AgentRules.submissionVisible(true, "", 1, 2), "new outgoing message");
        check(AgentRules.lookupApps("今天的天气怎么样？")[0].equals("天气"), "weather");
        check(AgentRules.lookupApps("明天黄埔区会不会下雨")[0].equals("天气"), "rain");
        String[] movies = AgentRules.lookupApps("今天有什么电影上映");
        check(movies[0].equals("淘票票") && movies[1].equals("美团"), "movie order");
        check(AgentRules.lookupApps("用猫眼查一下今晚电影票价")[0].equals("猫眼"), "explicit app");
        for (String goal : new String[]{"打开天气","今天晚上提醒我看电影","发给小张今天天气","画一个天气图标","播放电影",
                "明天的天气整理成Excel表格","不用联网搜天气","使用浏览器查天气","今天天气预报接口怎么用","怎么开发天气软件"}) {
            check(AgentRules.lookupApps(goal).length == 0, "not an automatic lookup: "+goal);
        }
        check(AgentRules.browser("com.android.chrome") && AgentRules.browser("系统浏览器"), "browser action");
        check(!AgentRules.browser("天气"), "local action");
        check(AgentRules.requestedBrowser("打开浏览器"), "explicit browser");
        check(!AgentRules.requestedBrowser("天气查询不要打开本机浏览器"), "do not open browser");
        check(!AgentRules.requestedBrowser("今天天气怎么样"), "never assume browser");
        check("web_search".equals(AgentRules.lookupTool(movies, false)), "no movie app");
        check("control_phone".equals(AgentRules.lookupTool(movies, true)), "movie app available");
        check("web_search".equals(AgentRules.lookupTool(AgentRules.lookupApps("今天的天气怎么样"), false)), "no weather app");
        check("".equals(AgentRules.lookupTool(AgentRules.lookupApps("打开浏览器"), false)), "explicit browser stays local");
        check(AgentRules.publicSearch("查一下今天的新闻"), "public search allowed");
        check(!AgentRules.publicSearch("把今天的新闻发给小王"), "never search a message draft");
        check(!AgentRules.publicSearch("不要联网查今天的天气"), "no network request");
        check(AgentRules.lookupApps("用彩云天气看看气温")[0].equals("彩云天气"), "named weather app");
        AgentRules.VoiceGate low=AgentRules.VoiceGate.forLevel(0), normal=AgentRules.VoiceGate.forLevel(1), high=AgentRules.VoiceGate.forLevel(2);
        check(low.accepts(210,100,500,300) && normal.accepts(210,100,500,300),"quiet voice can pass balanced");
        check(normal.accepts(300,150,800,410) && high.accepts(300,150,800,410),"moderate voice can pass strong");
        check(low.accepts(192,12,72,40) && !normal.accepts(192,12,72,40),"low-gain device, sensitive");
        check(normal.accepts(256,30,125,75) && !high.accepts(256,30,125,75),"low-gain device, balanced");
        check(low.accepts(320,140,310,215) && !normal.accepts(320,140,310,215),"distinguish noisy room");
        check(normal.accepts(320,140,410,260) && !high.accepts(320,140,410,260),"strong rejects poor SNR");
        check(high.accepts(410,200,1300,780) && !high.accepts(410,480,1300,780),"strong noise protection");
        check(low.frames<normal.frames && normal.frames<high.frames && !low.accepts(90,10,3000,1000),"short impulses");
        check(AgentRules.VoiceGate.forLevel(99)==normal,"unknown voice level");
        check(AgentRules.requiresAction("帮我打开抖音"),"needs an action");
        check(!AgentRules.requiresAction("今天天气怎么样"),"read only answer");
        check(AgentRules.messageRequested("请给小王发条消息"),"explicit text send");
        check(!AgentRules.messageRequested("输入明天开会，不要发送"),"draft only");
        check(!AgentRules.messageRequested("怎么给好友发消息？"),"question only");
        check(!AgentRules.messageRequested("在微信搜一下小明"),"search only");
        check(AgentRules.searchField("SearchBox") && !AgentRules.searchField("发送消息"),"real search field");
        check(AgentRules.imageRequest("帮我画一张山水画"),"direct image");
        check("画一张山水画".equals(AgentRules.imageSharePrompt("画一张山水画，然后发给微信好友小林")),"strip recipient from drawing prompt");
        check("画一张山水画".equals(AgentRules.imageSharePrompt("画一张山水画并分享")),"drawing and chooser");
        check(AgentRules.imageSharePrompt("画一张山水画，先别分享").isEmpty(),"no picker when negated");
        check(!AgentRules.imageRequest("画一个表格"),"no drawing for spreadsheet");
        check(!AgentRules.imageRequest("怎么画一张山水画"),"image tutorial");
        check(!AgentRules.imageRequest("不要生成一张图片"),"negative image");
        check(!AgentRules.imageRequest("画一个头像再发给微信好友"),"not a simple image");
        check("张三".equals(AgentRules.messagePeer("发给微信好友张三一条消息：今天见")),"peer before message body");
        check("张三".equals(AgentRules.messagePeer("用微信给好友张三发条消息，今天见")),"before message");
        check("李四".equals(AgentRules.messagePeer("把这句话发给QQ好友李四。")),"after message");
        check("小林".equals(AgentRules.messagePeer("给我用微信给小林发个消息")),"skip prefix");
        check(AgentRules.messagePeer("回复他：一会见").isEmpty(),"current peer");
        check(AgentRules.messagePeer("点击发送").isEmpty(),"current draft");
        check(!AgentRules.matchingMessenger("用微信告诉小王，周末见","com.tencent.mobileqq"),"app mismatch");
        check(AgentRules.matchingMessenger("用微信告诉小王，周末见","com.tencent.mm"),"app matches");
        System.out.println("Agent and schedule rules passed: "+checks);
    }
}
