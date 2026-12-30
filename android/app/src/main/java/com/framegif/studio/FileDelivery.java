package com.framegif.studio;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Only the original instruction can choose the destination. A model supplies document content only. */
final class FileDelivery {
    private static final Pattern FORMAT = Pattern.compile(
            "xlsx|excel|docx|word|pdf|markdown|csv|txt|html?|svg|json|(?<![a-z])md(?![a-z])|pptx?|(?:doc|xls|zip|rar|mp3|mp4|jpg|jpeg|png|pages|epub|odt|ods|rtf)(?![a-z])",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern WHEN = Pattern.compile(
            "(?:[0-9零〇一二两三四五六七八九十半]+\\s*个?(?:分钟|小时半?|秒|天)(?:以)?后|"
            + "(?:大后天|今天|明天|后天|每日|每天)?\\s*(?:今晚|明早|明晚|凌晨|早上|上午|中午|晚上|下午|傍晚)?\\s*"
            + "[0-9零〇一二两三四五六七八九十]+\\s*(?:[点时]钟?(?:半|一刻|三刻|[0-9零〇一二两三四五六七八九十]+分?)?|[:：]\\d{2}(?::\\d{2})?))");
    private static final Pattern FUTURE_ACTION = Pattern.compile(
            "^[\\s，,。]*(?:再|准时|请|记得|自动|帮忙|帮我|给我|到时候|去|就|开始|定时|的时候|时|钟|在|用微信|用QQ)*"
            + "(?:写|做|创|生成|制|拟|整|汇总|打|查|搜|看|发|给|转发|分享|传|把|向|为|用|叫|提醒|通知|播|启动|关|执|运行|设置|导出|保存|签到|截|登录|下单|订|买|抢|记录|读|获取|推送|汇报|报时|唤醒|去|切换|进入|拨|清理|备份)");
    private static final Pattern FORWARD = Pattern.compile(
            "(?:转发|分享|发送|传送|发|传)(?:一下)?(?:到|给)\\s*(?:我在)?\\s*(?:(?:微信|QQ)(?:上的|上|里的|里|中的|的)?)?\\s*(?:(?:我的|我)?(?:好友|联系人|朋友))?\\s*[:：]?\\s*(.+?)(?=$|[，,。；;！!？?\\n]|\\s*(?:并(?:附上|附带|发送|发|说|告知|留言|写|带)|然后|再(?:发|说)|顺便|同时|附带|附上|文件[:：]))",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern SELF_SEND = Pattern.compile(
            "(?:转发|分享|发送|传送|发|传)(?:一下)?(?:到|给)\\s*(?:我|我自己)(?=$|[，,。；;！!？?\\s])");
    private static final Pattern REVERSE = Pattern.compile(
            "给\\s*(?:(?:微信|QQ)(?:上的|上|里的|里|中的|的)?)?\\s*(?:好友|联系人|朋友)?\\s*([^给，。！,!?？、]{1,32}?)\\s*(?:转发|发送|分享|发)(?:一份|一个|下|一下|这份|这个|该|个|份)?",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern SEND = Pattern.compile("(?:转发|分享|发送|传送|发|传)(?:一下)?(?:给|到)|(?:通过|使用|用)?(?:微信|[Qq]{2})(?:转发|分享|发送)$|给[^给，。！,!?？]{1,32}(?:发送|发(?:一份|一个|这份|这个|一下|下|个|份)|转发|分享|发$)");
    private static final Pattern NEGATED = Pattern.compile("(?:不要|别|不要再|不用|无需|不许|不能|不需要|不必|禁止|取消|不想|暂不|先不|不).{0,16}(?:发|传|分享)|仅保存|只保存|不外发");
    enum Mode { DELIVER, SAVE_ONLY, CHOOSER, CLARIFY, BLOCKED }
    final Mode mode;
    final String pkg, recipient, type, problem;

    private FileDelivery(Mode mode,String pkg, String recipient, String type, String problem) {
        this.mode=mode;
        this.pkg=pkg;
        this.recipient=recipient;
        this.type=type;
        this.problem=problem;
    }

    static String format(String raw) {
        String text=raw.toLowerCase(Locale.ROOT).trim();
        Matcher m=FORMAT.matcher(text.replaceAll("(?i)\\bp\\s*d\\s*f\\b|p\\s+d\\s+f","pdf"));
        if (!m.find()) return text.contains("表格") ? "xlsx" : "";
        String type=m.group().replace(".","").trim();
        switch(type) {
            case "word": return "docx";
            case "excel": return "xlsx";
            case "markdown": return "md";
            case "htm": return "html";
            default: return type;
        }
    }

    static boolean supported(String type) {
        return type.matches("xlsx|docx|pdf|md|txt|csv|json|svg|html");
    }

    static boolean managesSchedule(String raw) {
        String s = AgentRules.normalized(raw);
        return s.matches(".*(?:查看|查询|取消|删除|移除|暂停|关闭|更改|修改|编辑|停止|清空|列出|有哪些|看看|检查|打开).{0,20}(?:定时任务|定时提醒|定时计划|定时发送|提醒事项|定时器).*")
                || s.matches(".*(?:定时任务|定时提醒|定时计划|提醒事项)(?:列表|有几|有哪|还有|是什么|怎么|取消|删除|关掉).*")
                || s.matches(".*(?:取消|删除|关闭|不要|不用|别|无需|禁止).{0,14}(?:定时|提醒我|设.{0,3}提醒).*");
    }

    static boolean scheduled(String raw) {
        if (raw == null || managesSchedule(raw)) return false;
        String s = raw.trim().replaceAll("\\s+", "");
        if (s.matches(".*(?:如何|为什么|教程|示例指令|假如|如果|怎么设置|怎么创建|是什么意思|是什么功能).*")) return false;
        if (s.matches(".*(?:取消|别|不要|先不|不必|不用|无需|禁止).{0,15}(?:执行|定时|创建|打开|生成|发送|发给|分享|提醒|转发).*")) return false;
        if (s.matches(".*(?:提醒我|叫我起床|设置.{0,8}闹钟|定时(?:任务|提醒|发送|打开|执行)|(?:添加|创建|设|新建).{0,8}提醒).*")) return true;
        Matcher when = WHEN.matcher(s);
        while (when.find()) {
            String tail = s.substring(when.end());
            if (tail.startsWith("的") || tail.startsWith("间") || tail.startsWith("候")) continue;
            if (FUTURE_ACTION.matcher(tail).find() || s.matches(".*(?:定时|每天|每日|每周|闹钟|提醒|通知我).*")) return true;
        }
        return false;
    }

    /** 复合指令判定：前面要先立刻执行手机操作（如打开淘票票/记备忘录），后面才顺带「再设置闹钟/定时提醒」。 */
    static boolean hasImmediatePrefix(String raw) {
        if (raw == null || !scheduled(raw)) return false;
        String s = raw.trim().replaceAll("\\s+", "");
        // 如果整句话一开头就是时间（如「5分钟后打开计算器」「每天9点提醒我」），那是纯定时任务，不能现在执行。
        Matcher headWhen = WHEN.matcher(s);
        if (headWhen.find() && headWhen.start() <= 6) return false;
        if (s.matches("^(?:请|帮我|请帮我|麻烦|给我)?(?:设置|设|加|添加|创建|新建|定)(?:一个|个|下)?(?:定时|闹钟|提醒).*")) return false;
        return s.matches(".*(?:再|然后|接着|顺便|并|之后|完了|完成后)(?:设置|设|定|加|添加|创建|新建|帮我设).{0,16}(?:闹钟|提醒|定时).*");
    }

    /** Strip an accidentally echoed leading time phrase (e.g. "2分钟后...") from a scheduled task goal. */
    static String stripLeadingWhen(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        Matcher m = WHEN.matcher(s);
        if (m.find() && m.start() <= 4) {
            String rest = s.substring(m.end()).replaceAll("^[\\s，,。：:、]+", "").trim();
            if (!rest.isEmpty()) return rest;
        }
        return s;
    }

    /** 是否包含需要实际操控手机的动作（打开App/写备忘录/发消息/设系统闹钟等），防止被误降级为纯通知 notify。 */
    static boolean hasRealPhoneAction(String raw) {
        if (raw == null || raw.trim().isEmpty()) return false;
        return raw.matches("(?is).*(?:打开|启动|备忘录|笔记|便签|写|记录|发送|发给|发消息|发信息|发短信|设置.{0,12}闹钟|定.{0,6}闹钟|转发|分享|导出|保存|汇总|整理|截屏|调音量|签到).*");
    }

    /** 是否属于「包含设置手机系统闹钟的复合实操目标」（允许作为定时任务执行内容，不应被当作递归创建口袋妖怪定时任务拦掉）。 */
    static boolean isCompoundAlarmAction(String raw) {
        if (raw == null || raw.trim().isEmpty()) return false;
        String s = raw.trim().replaceAll("\\s+", "");
        return s.matches(".*(?:设置|设|定|新建|添加).{0,16}闹钟.*")
                && !s.matches(".*(?:创建|新建|添加|设置).{0,8}定时任务.*");
    }

    /** Compare the future operation with the original request. Never use a proposed recipient alone. */
    static boolean validSchedule(String request, String goal, boolean notify) {
        if (!scheduled(request) || goal == null || goal.trim().isEmpty()) return false;
        if (notify) return !hasRealPhoneAction(request) && !hasRealPhoneAction(goal)
                && !request.matches("(?s).*(?:定时发送|定时发给|自动发送|自动发给).*")
                && (parse(request) == null || request.matches("(?s).*(?:提醒|通知|叫我).*"));
        // 用户明确说「2分钟后把这个文件发给微信的cc」时，允许目标里出现「刚才生成的文档」这类指代
        boolean requestRefsFile = request != null && (previous(request)
                || request.matches("(?is).*(?:文件|文档|表格|附件|刚才|这个|这份|那个|那份).*"));
        if ((scheduled(goal) && !isCompoundAlarmAction(goal)) || managesSchedule(goal) || previous(request)
                || (previous(goal) && !requestRefsFile)) return false;
        if (AgentRules.messageRequested(goal)) {
            String originalPeer = AgentRules.messagePeer(request);
            if (!originalPeer.isEmpty()) {
                String goalPeer = AgentRules.messagePeer(goal);
                if (!originalPeer.equals(goalPeer) && !goal.contains(originalPeer)) return false;
            }
            if (request.contains("微信") && !goal.contains("微信")) return false;
            if (request.toLowerCase(Locale.ROOT).contains("qq") && !goal.toLowerCase(Locale.ROOT).contains("qq")) return false;
        }
        if (request.matches("(?s).*(?:提醒我|通知我|叫我起床).*") && !hasRealPhoneAction(request)) return false;
        String scheduledClause = extractScheduledClause(request);
        String operation = WHEN.matcher(scheduledClause).replaceAll("").trim();
        FileDelivery requested = parse(operation), proposed = parse(goal);
        if (requested == null) return proposed == null && (!AgentRules.messageRequested(goal) || AgentRules.messageRequested(request));
        if (requested.mode == Mode.SAVE_ONLY) {
            return proposed == null || proposed.mode == Mode.SAVE_ONLY;
        }
        if (requested.mode != Mode.DELIVER) return false;
        String reqFmt = format(request);
        String goalFmt = format(goal);
        boolean fmtCompatible = reqFmt.isEmpty() || goalFmt.isEmpty() || reqFmt.equals(goalFmt);
        if (proposed != null && proposed.mode == Mode.DELIVER) {
            return requested.recipient.equalsIgnoreCase(proposed.recipient)
                    && requested.pkg.equals(proposed.pkg)
                    && fmtCompatible;
        }
        // 允许模型把定时执行目标写成清晰的自然语言步骤（如「打开微信，找到并确认唯一匹配「cc」的微信好友…将xxx.md作为文件原件发给该好友…」），
        // 只要目标 App、收件人与文件类型都与原指令严格一致，即可安全放行！
        boolean appMatches = ("com.tencent.mm".equals(requested.pkg) && goal.contains("微信") && !goal.toLowerCase(Locale.ROOT).contains("qq"))
                || ("com.tencent.mobileqq".equals(requested.pkg) && goal.toLowerCase(Locale.ROOT).contains("qq") && !goal.contains("微信"));
        String goalPeer = AgentRules.messagePeer(goal);
        boolean peerMatches = !requested.recipient.isEmpty()
                && goal.toLowerCase(Locale.ROOT).contains(requested.recipient.toLowerCase(Locale.ROOT))
                && (goalPeer.isEmpty() || goalPeer.equalsIgnoreCase(requested.recipient));
        return appMatches && peerMatches && fmtCompatible;
    }

    /** Extract the future-scheduled clause from a multi-clause compound request (e.g. "做A发给我；2分钟后把文件发给微信的cc"). */
    private static String extractScheduledClause(String request) {
        if (request == null) return "";
        Matcher w = WHEN.matcher(request);
        if (w.find()) {
            String before = request.substring(0, w.start());
            int sep = Math.max(Math.max(before.lastIndexOf('；'), before.lastIndexOf(';')),
                    Math.max(before.lastIndexOf('。'), before.lastIndexOf('\n')));
            if (sep >= 0 && sep + 1 < request.length()) {
                String tail = request.substring(sep + 1).trim();
                if (!tail.isEmpty()) return tail;
            }
        }
        return request;
    }

    static boolean needsPublicData(String raw) {
        String s = AgentRules.normalized(raw);
        return !s.matches(".*(?:不要查|不用查|不联网|不要联网|无需联网|不用联网|不需要联网|禁止联网|不要搜|模板|示例数据|样例数据).*")
                && (s.matches(".*(?:搜索|查一下|查询|联网|最新|实时|搜一下|查一查).*")
                    || s.matches(".*(?:今天|今日|本周|最近|明天|近期).{0,12}(?:天气|新闻|气温|汇率|油价|热榜|金价|热搜|票价|排片|比分).*"));
    }

    // Only send a short, standalone public topic to search. Never send the sharing instructions.
    static String publicTopic(String raw) {
        if (!needsPublicData(raw)) return "";
        String topic = raw.trim().replaceFirst("^(?:麻烦你|请|帮我|请帮我|先|给我|联网|搜索|查一下|查询|搜一下|查一查|查|搜|下|一下|把|将|\\s)+","")
                .split("[，,。；;！!\\n]|然后|接着|并且|并[把将用写制生整发]|整理|生成|汇总|做成|写成|制作|导出|保存|发给|发送|转发|分享|用微信|通过|用QQ|制成",2)[0].trim();
        if (topic.length() > 50 || !topic.matches("[\\p{IsHan}a-zA-Z0-9 .%-]+")
                || topic.matches("(?is).*(?:我|你|他|她|家里|位置|附近|本地|所在|这里|这儿|地址|给|朋友|好友|同事|姓名|手机|号码|账号|QQ|联系人|收件人|银行卡|订单|文件|密码|账户|聊天|记录|隐私|消息|附件|群聊|短信|通知|[0-9]{6,}).*")
                || !AgentRules.publicSearch(topic)) return "";
        return topic;
    }

    static boolean creationOnly(String raw) {
        String s = AgentRules.normalized(raw);
        return AgentRules.wantsFile(s) && !scheduled(s) && !previous(s)
                && s.matches(".*(?:制作|写|生成|创建|起草|做一|拟一|绘制|编写).*")
                && !s.matches(".*(搜索|查询|查一|获取|最新|实时|今天的|明天的|最近|提取|屏幕|短信|通知|消息|历史|当前|微信|qq|发给|传给|分享|转发|发送|给.{1,16}发|联网|文件夹|打开.{1,8}(软件|应用|浏览器)|汇总|整理|转换|附件|原文|这个|那份|上面|以上|刚才|教程|如何|怎么|为什么|不要|不用|无需|不要再|示例指令|模拟|[?？]).*");
    }

    static FileDelivery localFile(String raw) {
        String type = format(raw);
        return new FileDelivery(Mode.SAVE_ONLY,"","",type.isEmpty() ? "docx" : type,"");
    }

    /** 短跟进指令（「发」「现在发给cc」「发吧」「把它发给cc」）本身省略了文件与 App，可结合控机目标补全。 */
    static boolean anaphoricSend(String raw) {
        if (raw == null) return false;
        String s = raw.trim().replaceAll("\\s+", "");
        if (s.isEmpty() || s.length() > 24) return false;
        if (s.matches(".*(?:不要|别|不用|无需|取消|先不|暂不|禁止).*")) return false;
        return s.matches("^(?:(?:嗯|好|好的|可以|行|对|请|帮我|麻烦|那|那就|现在|就|直接)[，,]?)*"
                + "(?:把(?:它|这个|这份|那个|那份|刚才的)?)?"
                + "(?:发|发送|转发|分享|传)(?:一下|出去|吧|掉)?"
                + "(?:(?:给|到|向)[\\p{L}\\p{N}_·.\\-]{0,20})?(?:吧|啊|呀|哈|一下)?$");
    }

    static boolean previous(String raw) {
        return raw != null && raw.matches("(?is).*(刚刚|刚才|刚|上一个|上一份|刚才那份|刚才那张)(?:你|帮我|给我|生成|写|做|保存|导出|好|过|的|那份|那张|这份|这个|那|一份|个|份|张|\\s){0,10}(文件|表格|文档|pdf|excel|xlsx|word|docx|csv|txt|markdown).*");
    }

    static boolean requestsDocument(String raw) {
        return AgentRules.wantsFile(raw) || previous(raw) || impliedDocument(raw)
                || raw.matches("(?is).*(?:把|将)(?:这个|这份|上面|该)?.{0,24}(?:文档|表格|文件|excel|word|xlsx|docx|markdown|csv|pdf|txt|md|html|svg|json).*")
                || raw.matches("(?is).*给(?:微信|qq)(?:上的|上|里的|里|的)?(?:好友|联系人|朋友)?[^给，。！,!?？]{1,32}(?:发送|发|转发|分享)(?:一份|一个|份|个)(?:新的|新)?(?:文档|表格|文件|excel|word|xlsx|docx|markdown|csv|pdf|txt|md|html|svg|json).*");
    }

    static boolean impliedDocument(String raw) {
        return raw.matches("(?is).*(写|生成|起草|制作|做|整理|拟)(?:好|出|个|一份|篇|一篇|一张|张|份|一个)?[^，,。！？]{0,48}(报告|总结|简报|计划书|合同|方案|清单|申请书|工作计划|周报|月报|简历|论文|策划书|财务报表).*")
                && !raw.matches("(?s).*(消息|发文字|纯文字|以文字|发一段话|直接发内容|不要文件).*");
    }

    static boolean wantsOpen(String raw) {
        return raw != null && raw.matches("(?is).*(?:打开|预览|查看文件|查看文档).*")
                && !raw.matches("(?s).*(?:不|别|禁止|无需|不用|不要|不需要).{0,6}(?:打开|预览|查看).*");
    }

    static FileDelivery parse(String raw) {
        if (raw==null) return null;
        String s=raw.trim().replaceAll("[。！!，,\\s]+$","");
        boolean chooser = s.matches("(?is).*(?:打开分享(?:面板|菜单|页)|弹出分享(?:面板|菜单|页)|分享(?:这个文件|一下|出去|到其他应用|到其它应用)?|转发一下)$");
        chooser |= previous(s) && s.matches("(?is)^(?:请|帮我|请帮我)?分享(?:一下)?(?:刚才|刚刚|上一个|上一份).*(?:文件|文档|表格|pdf|word|excel)$");
        if (!SEND.matcher(s).find() && !chooser) return null;
        if (!requestsDocument(s)) {
            if (s.matches("(?is).*(不要|别|禁止|不必|无需|不用|不需要).{0,8}(?:生成|写|做|导出|保存).{0,80}(?:文件|文档|表格|excel|word|docx|pdf|xlsx).*"))
                return new FileDelivery(Mode.BLOCKED,"","","","未要求生成文件，未发送。");
            return null;
        }
        // Do not promote questions, quoted examples, postponed actions or negations to a send.
        Matcher destination=FORWARD.matcher(s);
        String type=format(destination.find()?s.substring(0,destination.start()):s);
        if (type.isEmpty()) type="docx";
        if (s.matches("(?is).*(不要|禁止|别|不需要|取消|不必|无需|不用).{0,8}(生成|写|做|导出|创建|制作|保存).*"))
            return new FileDelivery(Mode.BLOCKED,"","",type,"已取消生成和发送。");
        if (managesSchedule(s) || scheduled(s) || WHEN.matcher(s).find())
            return new FileDelivery(Mode.BLOCKED,"","",type,"请确认执行时间，未立即发送。");
        if (NEGATED.matcher(s).find()) return new FileDelivery(Mode.SAVE_ONLY,"","",type,"仅保存，未发送。");
        if (s.matches("(?s).*(?:\\n>|引用片段|当我|请勿|等会|以后再|等一下|过一会|待会|明天|后天|一会儿|晚些|下周|到时候|稍后|晚点|明天再|待我|待确认|询问我|征得|如何|怎么|为什么|能否|可不可以|是否|如果|假如|等我|先确认|确认后|再决定|[?？]|吗$|教程|示例指令|模拟发送|测试发送|演示|假设|比如说|例如|举例|先别|能不能|可以吗).*"))
            return new FileDelivery(Mode.BLOCKED,"","",type,"未确认发送指令。");
        if (chooser && !SEND.matcher(s).find() && !s.replaceFirst("^给我", "").matches("(?is).*(?:给|发到|传到|发送|定时|禁止分享|请勿分享|不要分享|别分享|取消分享).*"))
            return new FileDelivery(Mode.CHOOSER,"","",type,"");
        boolean wx=s.contains("微信"), qq=s.toLowerCase(Locale.ROOT).contains("qq");
        String externalCheck = SELF_SEND.matcher(s).replaceAll("");
        // 仅要求「发给我 / 传给我」（未指定微信/QQ/邮箱等外部应用，也没有其他收件人）→ 表示在当前对话/本机直接交付文件给用户本人，绝不索要好友名！
        if (!wx && !qq && !s.matches(".*(?:企业微信|微信群|QQ群|群聊|钉钉|飞书|邮件|邮箱|短信|群发).*")
                && !SEND.matcher(externalCheck).find()) {
            return new FileDelivery(Mode.SAVE_ONLY,"","",type,"");
        }
        if (wx==qq || s.matches(".*(?:企业微信|微信群|QQ群|群聊|钉钉|飞书|邮件|邮箱|短信|群发).*"))
            return new FileDelivery(Mode.CLARIFY,"","",type,"请指定一个应用和一位好友，例如「用微信发给好友张三」。");
        Matcher forward=FORWARD.matcher(externalCheck), reverse=REVERSE.matcher(externalCheck);
        String name="";
        if (forward.find()) name=forward.group(1).trim().replaceFirst("^(?:叫做|叫|备注为|名为)\\s*","");
        else if (reverse.find()) name=reverse.group(1).trim();
        name = name.replaceFirst("\\s*(?:好友|联系人|朋友)$", "").trim();
        if (name.matches("「[^」]+」|“[^”]+”|\"[^\"]+\"")) name=name.substring(1,name.length()-1).trim();
        Matcher sends=SEND.matcher(externalCheck);
        boolean multiple=sends.find() && sends.find();
        if (multiple || !name.matches("[\\p{L}\\p{N}_ .·-]{1,32}") ||
                name.matches(".*(?:好友|朋友|联系人|以及|还有|和|或者|然后|再发|不要|微信群|群聊|发送|微信|给我|某个|某位|同时|并且|之后|全体|群组|刚才|文件夹).*|他|她|我|某|某某|对方|自己|大家|别人|[. ]+|.*群"))
            return new FileDelivery(Mode.CLARIFY,"","",type,"请指定一位好友的完整名称，避免选错联系人。");
        return new FileDelivery(Mode.DELIVER,wx ? "com.tencent.mm" : "com.tencent.mobileqq",name,type,"");
    }

    enum Action { WAIT, SEARCH, ENTER_NAME, SELECT, SEND, SUCCESS, FAILED, AMBIGUOUS, CHANGED, UNKNOWN }
    static final class Screen {
        String pkg="", query="";
        boolean picker, search, editable, confirm, attachment, send, success, failure, otherFile, multiple;
        int names;
        boolean readyToSend() {
            return names==1 && attachment && send && confirm
                    && !multiple && !otherFile && !success && !failure;
        }
    }

    /** A single search and a single submit. Never repeat a click while waiting for a receipt. */
    static final class Session {
        private final FileDelivery target;
        private boolean entered, searchOpened, queried, selected, submitted;
        Session(FileDelivery target) { this.target=target; }

        Action decide(Screen s) {
            if (target.mode!=Mode.DELIVER) return Action.FAILED;
            if (!target.pkg.equals(s.pkg)) {
                if(submitted) return Action.UNKNOWN;
                return entered ? Action.CHANGED : Action.WAIT;
            }
            entered=true;
            if (s.failure) return Action.FAILED;
            if (submitted) return s.success && !s.confirm ? Action.SUCCESS : Action.WAIT;
            if (s.success || s.otherFile || s.multiple || (s.names>1 && (queried || selected))) return Action.AMBIGUOUS;
            if (selected) {
                if (!s.confirm) return Action.WAIT;
                if (!s.readyToSend()) return Action.WAIT;
                submitted=true;
                return Action.SEND;
            }
            if (s.confirm || s.send) return Action.WAIT;
            if (!queried) {
                if ((s.picker || (searchOpened && s.search)) && s.editable && s.query.isEmpty()) {
                    queried=true;
                    return Action.ENTER_NAME;
                }
                if (s.picker && s.search && !searchOpened) {
                    searchOpened=true;
                    return Action.SEARCH;
                }
                return Action.WAIT;
            }
            if (!s.query.isEmpty() && !target.recipient.equals(s.query)) return Action.CHANGED;
            if (!target.recipient.equals(s.query) || s.names!=1 || !s.editable) return Action.WAIT;
            selected=true;
            return Action.SELECT;
        }
        boolean submitted() { return submitted; }
    }
}
