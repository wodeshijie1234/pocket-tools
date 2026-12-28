package com.framegif.studio;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;

import java.util.ArrayList;
import java.util.List;
import java.util.function.BooleanSupplier;

/** Local-only Android share flow. No screenshots, planner, coordinate taps or text-message fallback. */
final class FileShareDriver {
    private FileShareDriver() {}

    static String send(PhoneAgentAccessibilityService svc, FileDelivery target, Uri uri, String mime,
                       String filename, BooleanSupplier active) {
        if (!target.problem.isEmpty()) return target.problem;
        if (!"content".equals(uri.getScheme())) return "没有可读取的文件，未发送。";
        Intent intent=new Intent(Intent.ACTION_SEND).setPackage(target.pkg).setType(mime)
                .putExtra(Intent.EXTRA_STREAM,uri).putExtra(Intent.EXTRA_TITLE,filename)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.setClipData(ClipData.newRawUri(filename,uri));
        if (!active.getAsBoolean()) return "已取消";
        try { svc.startActivity(intent); }
        catch (RuntimeException ex) { return "无法打开指定应用的文件分享页，请检查安装和登录状态。"; }

        FileDelivery.Session session=new FileDelivery.Session(target);
        long deadline=SystemClock.elapsedRealtime()+15000;
        // Wait for the share activity, not an existing conversation in the same package.
        SystemClock.sleep(450);
        try {
            while (active.getAsBoolean() && SystemClock.elapsedRealtime()<deadline) {
                SystemClock.sleep(180);
                try (View v=new View(svc,target,filename)) {
                    if (v.screen.pkg.isEmpty()) continue;
                    if (session.submitted()) v.screen.success |= svc.shareConfirmed(target.pkg);
                    FileDelivery.Action action=session.decide(v.screen);
                    switch(action) {
                        case WAIT: continue;
                        case SUCCESS: return "";
                        case FAILED: return "分享失败，请检查应用和网络。未自动重发。";
                        case CHANGED: return "分享页或搜索内容已变化，已停止操作。";
                        case AMBIGUOUS: return "联系人或附件不唯一，请在分享页手动核对。";
                        case UNKNOWN: return "未能核实发送结果，请检查原会话，未自动重发。";
                        case SEND:
                            if (!active.getAsBoolean()) return "已取消";
                            // Re-read the confirmation popup before committing, including its file and recipient.
                            try (View fresh=new View(svc,target,filename)) {
                                if (!target.pkg.equals(fresh.screen.pkg) || !fresh.screen.readyToSend()
                                        || fresh.send.getWindowId()!=v.send.getWindowId())
                                    return "分享页已变化，未点击发送。";
                                svc.watchShare(target.pkg);
                                if (!fresh.perform(svc,fresh.send,false,target,active)) return "未能确认发送操作，请检查原会话。";
                            }
                            deadline=SystemClock.elapsedRealtime()+5500;
                            break;
                        case ENTER_NAME:
                            if (!v.perform(svc,v.field,true,target,active)) return "无法在分享页查找联系人。";
                            SystemClock.sleep(700);
                            break;
                        case SELECT:
                            // Search results may be rebound or grow after the first matching row appears.
                            SystemClock.sleep(250);
                            try (View fresh=new View(svc,target,filename)) {
                                FileDelivery.Screen result=fresh.screen;
                                if (!target.pkg.equals(result.pkg) || result.multiple || result.names!=1
                                        || !result.editable || !target.recipient.equals(result.query)
                                        || result.send || result.confirm || result.otherFile || result.failure
                                        || result.success || fresh.person.getWindowId()!=v.person.getWindowId()
                                        || !fresh.perform(svc,fresh.person,false,target,active))
                                    return "无法核对唯一联系人，未选择好友。";
                            }
                            SystemClock.sleep(350);
                            break;
                        case SEARCH:
                            if (!v.perform(svc,v.search,false,target,active))
                                return "无法定位唯一的联系人或搜索入口，请手动选择。";
                            SystemClock.sleep(350);
                            break;
                    }
                }
            }
        } catch (RuntimeException ignored) {
            // Never retry a click after a stale window or failed accessibility operation.
        } finally {
            svc.watchShare("");
        }
        return session.submitted() ? "未能核实发送结果，请检查原会话，未自动重发。"
                : "未能核对联系人和完整文件名，请在分享页手动确认。";
    }

    private static final class View implements AutoCloseable {
        final FileDelivery.Screen screen=new FileDelivery.Screen();
        final List<AccessibilityNodeInfo> nodes=new ArrayList<>();
        AccessibilityNodeInfo search, field, person, send;
        private boolean heading, group;

        View(PhoneAgentAccessibilityService svc, FileDelivery target, String filename) {
            AccessibilityNodeInfo root=svc.getRootInActiveWindow();
            if (root==null) return;
            nodes.add(root);
            screen.pkg=String.valueOf(root.getPackageName());
            if (!target.pkg.equals(screen.pkg)) return;
            for (int i=0;i<nodes.size();i++) {
                AccessibilityNodeInfo n=nodes.get(i);
                for (int j=0;j<n.getChildCount();j++) {
                    if (nodes.size()>=500) { screen.multiple=true; return; }
                    AccessibilityNodeInfo child=n.getChild(j);
                    if (child!=null) nodes.add(child);
                }
                if (!n.isVisibleToUser() || !screen.pkg.contentEquals(String.valueOf(n.getPackageName()))) continue;
                String text=n.getText()==null ? "" : n.getText().toString().trim();
                String desc=n.getContentDescription()==null ? "" : n.getContentDescription().toString().trim();
                String label=text.isEmpty()?desc:text;
                if (n.isEditable()) {
                    if (n.isPassword() || !n.isEnabled()) continue;
                    if (field!=null) screen.multiple=true;
                    field=n;
                    screen.editable=true;
                    screen.query=n.isShowingHintText() || text.matches("搜索|搜索联系人|搜索好友") ? "" : text;
                    if (label.contains("搜索") || String.valueOf(n.getHintText()).contains("搜")) screen.search=true;
                    continue;
                }
                if (label.matches("选择|选择联系人|选择好友|选择聊天|选择一个聊天|最近聊天|发送到|发送给|分享给|转发给|选择要发送的聊天|选择分享对象|选择发送对象|请选择联系人|选择聊天对象|发送给[:：]|转发给[:：]")) screen.picker=true;
                if (label.matches("发送给[:：]?|分享给[:：]?|转发给[:：]?|发送到[:：]?|确认发送|确认转发")) heading=true;
                if (label.matches("群聊|群组|群组联系人|更多联系人|查看更多联系人|更多搜索结果|已选择(?:[2-9]|[1-9][0-9]+).*|.*[（(]群聊[)）].*")) group=true;
                if (label.matches("搜索|查找|搜索联系人|搜索好友") && n.isEnabled()) { screen.search=true; search=n; }
                if (target.recipient.equals(label) || label.matches("(?:发送给|转发给|分享给)[:：]\\s*"+java.util.regex.Pattern.quote(target.recipient))) {
                    screen.names++;
                    person=n;
                    if (!label.equals(target.recipient)) heading=true;
                }
                if (label.replaceFirst("^(?:\\[文件\\]|文件[:：])\\s*", "").equals(filename)) {
                    if (screen.attachment) screen.multiple=true;
                    screen.attachment=true;
                }
                else if (label.matches("(?i).+[.](?:xlsx|docx|csv|pdf|md|json|html|svg|txt)$")) screen.otherFile=true;
                if (label.matches("发送|确认发送|转发|确认转发|分享|确定发送|发送[(（]1[)）]") && n.isEnabled()) {
                    if(send!=null) screen.multiple=true;
                    send=n;
                    screen.send=true;
                }
                if (label.matches("已发送|发送成功|已成功发送|转发成功|已转发|分享成功")) screen.success=true;
                if (label.matches(".*(?:发送失败|分享失败|转发失败|文件不存在|文件已损坏|无法发送|无法分享).*")) screen.failure=true;
            }
            screen.confirm=heading && screen.send;
            if (screen.names>0 && group && (screen.confirm || !screen.query.isEmpty())) screen.multiple=true;
        }

        boolean perform(PhoneAgentAccessibilityService svc, AccessibilityNodeInfo node, boolean edit,
                        FileDelivery target, BooleanSupplier active) {
            if (node==null) return false;
            String label=String.valueOf(node.getText()),desc=String.valueOf(node.getContentDescription());
            if (!active.getAsBoolean() || !node.refresh() || !node.isVisibleToUser() || !node.isEnabled()
                    || !label.equals(String.valueOf(node.getText())) || !desc.equals(String.valueOf(node.getContentDescription()))) return false;
            AccessibilityNodeInfo root=svc.getRootInActiveWindow();
            if (root==null) return false;
            try {
                if (root.getWindowId()!=node.getWindowId() || !target.pkg.equals(String.valueOf(root.getPackageName()))) return false;
            } finally { root.recycle(); }
            if (edit) {
                if (node.isPassword() || !node.isEditable()) return false;
                Bundle args=new Bundle();
                args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,target.recipient);
                return active.getAsBoolean() && node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,args);
            }
            for (int depth=0;node!=null && depth<4;depth++) {
                if (!node.isVisibleToUser() || !node.isEnabled() || !target.pkg.equals(String.valueOf(node.getPackageName()))) return false;
                if (node.isClickable()) return active.getAsBoolean() && node.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                node=node.getParent();
                if (node!=null) nodes.add(node);
            }
            return false;
        }

        @Override public void close() {
            for (AccessibilityNodeInfo node:nodes) node.recycle();
        }
    }
}
