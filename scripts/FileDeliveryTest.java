package com.framegif.studio;

import static com.framegif.studio.FileDelivery.Action.*;

public final class FileDeliveryTest {
    static int checks;
    static void check(boolean passed,String reason) {
        if (!passed) throw new AssertionError(reason);
        checks++;
    }
    static FileDelivery.Screen picker(FileDelivery to) {
        FileDelivery.Screen s=new FileDelivery.Screen();
        s.pkg=to.pkg;
        s.picker=true;
        s.editable=true;
        return s;
    }
    static FileDelivery.Session selected(FileDelivery to) {
        FileDelivery.Session session=new FileDelivery.Session(to);
        FileDelivery.Screen s=picker(to);
        check(session.decide(s)==ENTER_NAME,"must search");
        s.query=to.recipient;
        s.names=1;
        check(session.decide(s)==SELECT,"select once");
        return session;
    }
    public static void main(String[] args) {
        FileDelivery to=FileDelivery.parse("帮我写一份本周的工作总结，做成Word文档，然后用微信发送给好友「张三」。");
        check(to.pkg.equals("com.tencent.mm") && to.recipient.equals("张三") && to.type.equals("docx"),"WeChat Word");
        FileDelivery qq=FileDelivery.parse("生成一份Excel表格发给QQ好友小林");
        check(qq.pkg.equals("com.tencent.mobileqq") && qq.recipient.equals("小林") && qq.type.equals("xlsx"),"QQ Excel");
        check(FileDelivery.parse("用微信给张三发一份写好的PDF文件").recipient.equals("张三"),"reverse order");
        check(FileDelivery.parse("写一份 PDF 简报，发给微信好友小林").type.equals("pdf"),"PDF");
        check(FileDelivery.parse("请做一份季度项目跟进工作详细情况的表格并通过微信发给李四").type.equals("xlsx"),"long request");
        check(FileDelivery.parse("写一份 Word 保存到下载") == null,"save only");
        check(FileDelivery.parse("微信发给张三一条消息")==null,"text only");
        check(FileDelivery.scheduled("10分钟后写一份文档发给微信好友小林"),"delayed task");
        for(String request:new String[]{
            "写一份Word文档发给好友张三","写一份文档发给微信好友","写一份文档发给微信好友张三和李四",
            "写一份文档发给微信好友张三，再发给小林","写一份Excel但不要发给微信好友小林",
            "怎么做一份表格发给微信好友张三？","写一份文档发给微信和QQ好友小林",
            "写一份文档发给企业微信好友张三","写一份文档发给微信好友某某","不要生成文件发给微信好友小林"
        }) {
            FileDelivery d=FileDelivery.parse(request);
            check(d==null || d.pkg.isEmpty(),request);
        }
        check(FileDelivery.parse("不要写文档发给微信好友小林").mode==FileDelivery.Mode.BLOCKED,"do not create");
        check(FileDelivery.parse("生成文档但不要发送给微信好友小林").mode==FileDelivery.Mode.SAVE_ONLY,"save without sending");
        check(!FileDelivery.supported(FileDelivery.format("生成zip文件")),"never fake zip");
        check(!FileDelivery.supported(FileDelivery.format("生成PPT文件")),"never fake PowerPoint");
        check(FileDelivery.parse("写一份工作总结，完成以后发送给微信好友小明").recipient.equals("小明"),"implicit document");
        check(FileDelivery.parse("写一份周报，发给微信上的好友叫小林").recipient.equals("小林"),"spoken name");
        check(FileDelivery.parse("生成 PDF 文件，发给我在微信里的朋友张三").recipient.equals("张三"),"spoken destination");
        check(FileDelivery.parse("生成表格，通过QQ给小王发一下").recipient.equals("小王"),"QQ reverse");
        check(FileDelivery.parse("生成表格，发给微信好友某位好友").mode==FileDelivery.Mode.CLARIFY,"placeholder");
        check(FileDelivery.parse("写份周报发给微信好友研发群").mode==FileDelivery.Mode.CLARIFY,"group");
        check(FileDelivery.parse("生成pdf以后等我确认后发给微信好友小林").mode==FileDelivery.Mode.BLOCKED,"deferred");
        check(FileDelivery.parse("写一份周报不要发给微信好友小林").mode==FileDelivery.Mode.SAVE_ONLY,"negated implied");
        check(FileDelivery.scheduled("十分钟后写文档发给微信好友小林"),"spoken delay");
        check(FileDelivery.scheduled("明晚八点写文档发给微信好友小林"),"spoken time");
        for (String cmd : new String[]{"查看定时任务","取消明天八点的定时任务","定时任务列表","取消定时提醒"}) {
            check(FileDelivery.managesSchedule(cmd) && !FileDelivery.scheduled(cmd), cmd);
        }
        for (String cmd : new String[]{"明天8点的天气怎么样","查看明天上午八点天气","查一下今天下午三点的电影场次","两小时后的天气","提醒我是什么意思？"}) {
            check(!FileDelivery.scheduled(cmd), cmd);
        }
        String future = "明天早上八点生成一份Word文档并发给微信好友小林";
        String job = "生成一份Word文档并发给微信好友小林";
        check(FileDelivery.scheduled(future) && FileDelivery.parse(future).mode==FileDelivery.Mode.BLOCKED,"never share early");
        check(FileDelivery.validSchedule(future,job,false),"future document");
        check(!FileDelivery.validSchedule(future,job.replace("小林","小李"),false),"no swapped recipients");
        check(!FileDelivery.validSchedule(future,job.replace("Word","PDF"),false),"no swapped types");
        check(!FileDelivery.validSchedule(future,job.replace("微信","QQ"),false),"no swapped apps");
        check(!FileDelivery.validSchedule("明天9点给小林发条消息","给小王发条消息",false),"scheduled text recipient");
        check(!FileDelivery.validSchedule("明天9点不要发给张三","发给张三",false),"negated message");
        check(!FileDelivery.validSchedule(future,future,false),"no recursive schedule");
        check(!FileDelivery.validSchedule("明早七点提醒我打开微信","打开微信",false),"no agent for reminder");
        check(FileDelivery.validSchedule("明早七点提醒我打开微信","打开微信",true),"notification");
        check(FileDelivery.scheduled("每天9点打开天气"),"daily action");
        check(FileDelivery.scheduled("8:30打开计算器"),"time without day");
        check(FileDelivery.parse("给我写一份Word文档通过微信给张三发一下").recipient.equals("张三"),"skip polite prefix");
        check(FileDelivery.parse("给微信好友小明发送一份PDF").recipient.equals("小明"),"implicit creation requested");
        check(FileDelivery.parse("生成一份PDF通过微信发送").mode==FileDelivery.Mode.CLARIFY,"missing recipient");
        check(FileDelivery.parse("帮我生成一份PDF然后分享").mode==FileDelivery.Mode.CHOOSER,"manual share sheet");
        check(FileDelivery.parse("分享刚才的文件").mode==FileDelivery.Mode.CHOOSER,"share the previous file via a manual picker");
        check(FileDelivery.parse("把刚才的文件分享一下").mode==FileDelivery.Mode.CHOOSER,"previous file chooser");
        check(FileDelivery.parse("生成一个Word文档但不要分享").mode==FileDelivery.Mode.SAVE_ONLY,"no share sheet");
        check("深圳今天的天气".equals(FileDelivery.publicTopic("帮我查询深圳今天的天气，生成Excel发给微信好友小林")),"strip recipient from public search");
        check("今日新闻".equals(FileDelivery.publicTopic("查一下今日新闻整理成文档发给QQ好友张三")),"news query without punctuation");
        check(FileDelivery.publicTopic("根据短信查询天气写文档发给微信好友小王").isEmpty(),"private source");
        check(FileDelivery.publicTopic("查一下13812345678的天气生成文档").isEmpty(),"phone number");
        check(FileDelivery.publicTopic("不要联网搜索最新天气写一份模板").isEmpty(),"no network");
        check(FileDelivery.creationOnly("帮我写一份Word文档并打开"),"simple creation");
        check(!FileDelivery.creationOnly("查看短信汇总并写入Word文档"),"must collect information");
        check(!FileDelivery.creationOnly("帮我生成最新天气情况的表格"),"must search");
        check(!FileDelivery.wantsOpen("生成文档但不要打开"),"negated open");
        check(FileDelivery.previous("把刚才生成的文件发给微信好友张三"),"reuse instead of generating");
        check(!FileDelivery.previous("帮我生成文档发给微信好友张三"),"new document");
        FileDelivery.Session changed=new FileDelivery.Session(to);
        FileDelivery.Screen other=picker(to);
        changed.decide(other);
        other.query="李四"; other.names=1;
        check(changed.decide(other)==CHANGED,"changed search text");
        FileDelivery.Session session=new FileDelivery.Session(to);
        FileDelivery.Screen s=picker(to);
        s.editable=false; s.search=true;
        check(session.decide(s)==SEARCH && session.decide(s)==WAIT,"no repeat search");
        s.editable=true;
        check(session.decide(s)==ENTER_NAME,"enter only into picker");
        s.names=1;
        check(session.decide(s)==WAIT,"don't use recent contacts before search");
        s.query="张三";
        s.names=2;
        check(session.decide(s)==AMBIGUOUS,"namesake");
        s=picker(to);
        session=selected(to);
        s.confirm=s.send=true;
        s.names=1;
        check(session.decide(s)==WAIT,"missing filename");
        s.attachment=true;
        s.names=0;
        check(session.decide(s)==WAIT,"missing recipient");
        s.names=1; s.otherFile=true;
        check(session.decide(s)==AMBIGUOUS,"different file");
        s.otherFile=false;
        s.pkg="wrong.package";
        check(session.decide(s)==CHANGED,"switched apps");
        s.pkg=to.pkg;
        check(session.decide(s)==SEND && session.submitted(),"confirmed package file recipient");
        check(session.decide(s)==WAIT,"no duplicate after click");
        s.confirm=s.send=false;
        check(session.decide(s)==WAIT,"dismissal is not success");
        s.success=true;
        check(session.decide(s)==SUCCESS,"receipt");
        s.failure=true;
        check(session.decide(s)==FAILED,"failure beats success");
        s.pkg="other";
        check(session.decide(s)==UNKNOWN,"never infer success from app exit");
        System.out.println("File delivery checks passed: "+checks);
    }
}
