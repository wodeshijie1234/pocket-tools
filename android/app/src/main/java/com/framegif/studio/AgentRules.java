package com.framegif.studio;

import java.util.Locale;
import java.util.regex.Pattern;

/** Decisions shared by the input service and task runner. No gestures or I/O here. */
final class AgentRules {
    private AgentRules() {}

    // RMS in signed 16-bit PCM. Keep the hardware floor low and discriminate by
    // signal-to-noise ratio so quiet microphones do not have to reach a fixed loudness.
    enum VoiceGate {
        SENSITIVE(18, 650,1.38,2,1.15, 32,15,1.55,1.20, 96),
        BALANCED (28, 900,1.58,2,1.25, 50,22,1.85,1.35, 96),
        STRONG   (55,1300,2.05,3,1.48, 95,40,2.40,1.65,160);

        final int minOnset,maxOnset,frames,minPeak,minAverage,minMs;
        final double onsetRatio,holdRatio,peakRatio,averageRatio;

        VoiceGate(int min, int max, double ratio, int frames, double hold, int peak,
                  int avg, double peakRatio, double avgRatio, int ms) {
            minOnset=min; maxOnset=max; onsetRatio=ratio; this.frames=frames; holdRatio=hold;
            minPeak=peak; minAverage=avg; this.peakRatio=peakRatio; averageRatio=avgRatio; minMs=ms;
        }

        static VoiceGate forLevel(int level) {
            return level == 0 ? SENSITIVE : level == 2 ? STRONG : BALANCED;
        }

        boolean accepts(long ms, double noise, double peak, double average) {
            return ms >= minMs && peak >= Math.max(minPeak, noise * peakRatio)
                    && average >= Math.max(minAverage, noise * averageRatio);
        }
    }

    static String normalized(String value) {
        return value == null ? "" : value.replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
    }

    static boolean browser(String name) {
        return normalized(name).matches(".*(浏览器|browser|chrome|firefox|火狐|microsoftedge|com[.]microsoft[.]emmx|夸克|quark|org[.]mozilla[.]fenix|opera).*|edge");
    }

    static boolean requestedBrowser(String request) {
        String s = normalized(request);
        return !s.matches(".*(不要|不用|别|禁止|不许|不要再|不想|无需).{0,10}(浏览器|chrome|夸克|firefox|edge).*")
                && s.matches(".*(打开|使用|用|启动|进入|通过|去|在|调用|切到).{0,10}(浏览器|chrome|夸克|firefox|火狐|edge).*");
    }

    /** Only route direct, public information lookups. Never search drafts, files or scheduled commands. */
    private static boolean mayLookup(String request) {
        String s = normalized(request);
        if (s.isEmpty() || s.length() > 100 || requestedBrowser(s) || wantsFile(s)) return false;
        return !s.matches(".*(https?://|引用片段|提醒|定时|闹钟|每天|发给|发送|发消息|微信|短信|输入|打字|通知|翻译|改写|写一|编写|开发|代码|接口|设置|教程|怎么用|为什么|原理|设计|图标|壁纸|推荐.*软件|播放|口袋影院|下单|付款|退票|订单|不要查|不用查|别查|不要搜|不联网|不要联网|不用联网|禁止联网|隐私|密码|密钥|验证码|@|[0-9]{7,}).*")
                && !s.matches("(请|帮我|请帮我)?(打开|启动|进入)(天气|天气预报|美团|猫眼|淘票票|墨迹天气)(app)?[。！!]?");
    }

    static boolean publicSearch(String request) {
        return mayLookup(request) && normalized(request).matches(".*(天气|气温|下雨|下雪|电影票|排片|上映|票价|热映|新闻|热搜|油价|金价|汇率|比分|股价|航班|列车时刻|营业时间|开放时间).*");
    }

    static String[] lookupApps(String request) {
        if (!mayLookup(request)) return new String[0];
        String s = normalized(request);
        if (s.matches(".*(天气|气温|降雨|会下雨|下不下雨|会不会下雨|会下雪|空气质量|紫外线指数).*")
                && (s.matches(".*(今天|明天|后天|现在|最近|本周|周末|未来|查|搜|看|预报|几度|多少|如何|怎样|怎么样|下雨|下雪|冷不冷|热不热).*")
                    || s.matches(".{0,10}(天气|气温|空气质量)[?？。]?"))) {
            if (s.contains("墨迹天气")) return new String[]{"墨迹天气"};
            if (s.contains("彩云天气")) return new String[]{"彩云天气"};
            return new String[]{"天气","天气预报","墨迹天气","彩云天气","weather"};
        }
        if (s.matches(".*(电影票|票价.*电影|影院|影城|电影院|排片|热映|正在上映|上映.*电影|电影.*上映|看电影|电影场次|电影.*场次|今日电影|今天.*电影|电影.*票价).*")) {
            String[] apps = {"淘票票","美团","猫眼","大众点评"};
            for (String app : apps) if (s.contains(app)) return new String[]{app};
            return apps;
        }
        return new String[0];
    }

    static String lookupTool(String[] apps, boolean available) {
        return apps.length == 0 ? "" : available ? "control_phone" : "web_search";
    }

    static boolean wantsFile(String goal) {
        String s = normalized(goal);
        if (Pattern.compile("(不要|不用|无需|别|不必|不需要|禁止).{0,8}(文件|表格|文档|保存|生成|导出|excel|word|pdf|xlsx|docx)").matcher(s).find()) return false;
        return Pattern.compile("导出|保存(到|为|成|至|一下|下来|文件|文档|表格|$)|下载到|"
                + "(制作|写|做|生成|产出|给我|发我|整理|汇总|转|建|需要|要|输出|存).{0,80}(文档|文件|表格|excel|word|xlsx|docx|markdown|csv|pdf|txt|md|html|svg|json|pptx?)|"
                + "(文档|文件|表格|excel|word|xlsx|docx|markdown|csv|pdf|txt|md).{0,5}(发我|给我|交付|保存)").matcher(s).find();
    }

    static boolean imageRequest(String raw) {
        String s = normalized(raw);
        if (s.matches(".*(不要|不需要|无需|不用|禁止|别|如何|怎么|教程|提示词|指令|示例|发给|发送|分享|转发|传给|保存到|存到|导出|打开|微信|qq|表格|文档|电子表|[?？]).*")) return false;
        return s.matches("^(?:请|帮我|请帮我|麻烦你|给我|帮忙)?(?:画一张|画个|画一幅|画一个|绘制一幅|绘制一张|生图|生成一张|生成一幅|生成一个.{0,30}(?:图片|表情包|头像|插画)|生成图片|制作一张).+");
    }

    /** Only the drawing description goes to the image service. Sharing always uses a manual picker. */
    static String imageSharePrompt(String raw) {
        if (raw == null || raw.matches("(?is).*(?:不要|先不|不许|不用|别分享|别发送|别发给|禁止|等我|稍后|先问|确认后|如何|怎么|示例|如果|明天|后天|定时|[?？]).*")) return "";
        java.util.regex.Matcher parts = Pattern.compile("(?is)^(.+?)[，,。\\s]*(?:完成后|画完后|画完|画好后|生成后|然后|之后|接着|并且|并|再)*"
                + "(?:用|通过)?(?:微信|qq)?(?:分享|转发|发送给|发给|打开分享面板)(?:一下|给|到)?[^，,。！？?!]{0,40}[。！!]*$").matcher(raw.trim());
        if (!parts.matches()) return "";
        String prompt = parts.group(1).trim();
        return imageRequest(prompt) && !wantsFile(prompt) ? prompt : "";
    }

    static boolean requiresAction(String raw) {
        return normalized(raw).matches("^(?:请|帮我|请帮我|麻烦|麻烦你)?(?:打开|启动|点击|点一下|输入|打字|返回|退出|关闭|调高|调低|截屏|截图|点赞|收藏|滑动|发送|删除|清空|卸载|转账|付款|锁屏).*");
    }

    static boolean messageRequested(String raw) {
        String s = normalized(raw);
        return !s.matches(".*(?:不要|不用|不许|别|无需|禁止|不必|先不|不能|不需要|不想|请勿|取消).{0,12}(发|传|分享|回复|提交).*")
                && !s.matches(".*(如何|怎么|为什么|教程|示例|假如|如果|等我|待确认|询问我|确认后|是否|模拟发送|[?？]$).*")
                && s.matches(".*(发送|发给|发消息|发信息|发短信|发微信|发qq|发邮件|发私信|发评论|发个|发一|发条|给.{1,24}发|向.{1,24}发|转发|发到|回复|回他|回她|告诉.{1,12}|跟.{1,12}说|给.{1,12}说|提交|发出去|发出).*");
    }

    private static final String PEER = "(?:(?:微信|QQ)(?:里|上|中的|里的|上的|的)?)?(?:我的)?(?:好友|联系人|朋友)?[「“\"]?([^给「」“”，。！,!?？:：；;、]{1,32}?)[」”\"]?";
    private static final Pattern BEFORE_MESSAGE = Pattern.compile(
            "(?:给|跟|向|告诉|回复)" + PEER + "(?:的?(?:联系人|好友|朋友|聊天|对话框))?(?:并|然后|再|后)?(?:发(?:送|一|个|条|下|消息|信息|微信|短信)|说|回复|[，,:：；;])", Pattern.CASE_INSENSITIVE);
    private static final Pattern FIND_MESSAGE = Pattern.compile(
            "(?:找到|找一下|找出|找|搜索|搜一下|搜|点开|进入)" + PEER + "(?:的?(?:联系人|好友|朋友|聊天|对话框))?(?:并|然后|再|后|[，,:：；;])?(?:发(?:送|一|个|条|下|消息|信息|微信|短信)|说|告诉|回复)", Pattern.CASE_INSENSITIVE);
    private static final Pattern AFTER_MESSAGE = Pattern.compile(
            "(?:发送给|发给|转发给|回复)" + PEER + "(?:的?(?:联系人|好友|朋友|聊天|对话框))?(?:一条消息|一条信息|发消息|并|然后|同时|顺便|说|[，,:：。！!；;]|$)", Pattern.CASE_INSENSITIVE);

    private static String extractPeerFrom(Pattern pattern, String s) {
        java.util.regex.Matcher m = pattern.matcher(s);
        while (m.find()) {
            String name = m.group(1).trim()
                    .replaceAll("^[「」“”\"'\\s]+|[「」“”\"'\\s]+$", "")
                    .replaceAll("^(?:我的|微信|QQ|qq|好友|联系人|朋友|的)+", "")
                    .replaceAll("(?:的?(?:联系人|好友|朋友|聊天|对话框|微信号|微信|qq号|qq|QQ号|QQ|用户))+$", "")
                    .replaceAll("^[「」“”\"'\\s]+|[「」“”\"'\\s]+$", "")
                    .trim();
            if (!name.isEmpty() && !name.matches("他|她|我|我自己|我说|他们|这条消息|当前联系人|对方|当前聊天|消息|信息|该好友|该联系人|对方好友|好友|联系人|该|此|其|这位|那位|这个|那个")) {
                return name;
            }
        }
        return "";
    }

    static String messagePeer(String request) {
        String s = request == null ? "" : request.trim().replaceAll("\\s*(微信|[Qq]{2})\\s*", "$1");
        String hit = extractPeerFrom(AFTER_MESSAGE, s);
        if (!hit.isEmpty()) return hit;
        hit = extractPeerFrom(BEFORE_MESSAGE, s);
        if (!hit.isEmpty()) return hit;
        return extractPeerFrom(FIND_MESSAGE, s);
    }

    static boolean matchingMessenger(String request, String pkg) {
        String s = normalized(request).split("[，,：:。]",2)[0];
        if (s.contains("企业微信")) return "com.tencent.wework".equals(pkg);
        if (s.contains("微信") && s.contains("qq")) return false;
        if (s.contains("微信")) return "com.tencent.mm".equals(pkg);
        return !s.contains("qq") || "com.tencent.mobileqq".equals(pkg);
    }

    static boolean searchField(String hint) {
        return normalized(hint).matches(".*(搜索|搜一搜|搜一下|查找|search|关键词|搜索框).*");
    }

    static boolean searchLabel(String label) {
        return normalized(label).matches("搜索|查找|搜一搜|search|前往|go");
    }

    static boolean sendLabel(String label) {
        String s = normalized(label);
        if (s.matches(".*(发送文件|发送位置|发送图片|发送视频|发送名片|发送语音).*")) return false;
        return s.matches("^(发送|发送短信|发送消息|send|sendmessage)(\\([^)]*\\)|（[^）]*）)?$");
    }

    static boolean submissionVisible(boolean refreshed, String draft, int previousMatches, int currentMatches) {
        return refreshed && draft.isEmpty() && currentMatches > previousMatches;
    }

    static int submitDistance(boolean search, String label, boolean enabled, boolean clickable,
                              int x, int y, int inputY, int radius) {
        if (!enabled || !clickable || x <= 0 || y <= 0 || inputY <= 0
                || !(search ? searchLabel(label) : sendLabel(label))) return -1;
        int dy = Math.abs(y - inputY);
        return dy <= radius ? dy : -1;
    }
}
