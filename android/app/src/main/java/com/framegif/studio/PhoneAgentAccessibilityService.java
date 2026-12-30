package com.framegif.studio;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.accessibilityservice.InputMethod;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Display;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.provider.Settings;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import androidx.annotation.NonNull;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

public class PhoneAgentAccessibilityService extends AccessibilityService {
    public interface ConfirmCallback {
        void onConfirm(boolean allowed);
    }

    private static volatile PhoneAgentAccessibilityService INSTANCE = null;
    private static volatile Runnable onStopCallback = null;
    private static volatile Runnable onInterruptCallback = null;
    private static volatile Runnable onFinishSpeakCallback = null;
    private static volatile ConfirmCallback onConfirmCallback = null;
    private static volatile boolean agentBusy = false;
    private static volatile boolean sessionActive = false;

    private static final String PILL_PREFS = "pocket_voice_pill_prefs";
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private WindowManager wm;
    private LinearLayout overlayView;
    private GradientDrawable overlayBg;
    private WindowManager.LayoutParams overlayLp;
    private LinearLayout customizerView;
    private TextView overlayLabel;
    private TextView overlaySubLabel;
    private View overlayDot;
    private TextView overlaySendBtn;
    private TextView overlayInterruptBtn;
    private TextView overlayStopBtn;
    private TextView overlayYesBtn;
    private TextView overlayNoBtn;
    private TextView overlayResumeBtn;
    private TextView overlayVoiceBtn;
    private TextView overlayBackAppBtn;
    private TextView overlayHideBtn;
    private boolean pillPrefsLoaded = false;
    private int savedOverlayX = 0;
    private int savedOverlayY = -1;
    private float pillAlpha = 0.94f;
    private float pillTextAlpha = 1.00f;
    private float pillScale = 1.00f;
    private volatile Rect overlayScreenRect = new Rect();
    private volatile String currentOverlayMode = "running";

    /** 当前胶囊显示的标题文本（「收起」成彩球后再点开时用于原样恢复）。 */
    public String currentOverlayText() {
        try {
            return overlayLabel == null ? null : String.valueOf(overlayLabel.getText());
        } catch (Throwable ignored) { return null; }
    }

    /** 当前胶囊的模式（running/done/ask/listening/…），用于收起后恢复。 */
    public String currentOverlayModeName() {
        return currentOverlayMode;
    }
    private volatile long lastDotPulseMs = 0L;
    private volatile long lastUiEventMs = 0L;
    private volatile long lastWindowStateMs = 0L;
    // 最近一次由本服务经 IME 成功落入输入框的草稿（含包名）：用于把「自己写的残留草稿」与用户手打的
    // 无关草稿区分开——前者应被新指令自动替换，后者才触发 draftConflict 保护性中止。
    private volatile String lastOwnImeDraft = "";
    private volatile String lastOwnImeDraftPkg = "";
    // 语音会话刚被用户点「停止」后的短暂窗口：这期间用户按系统返回 = 「回到语音对话页待命」。
    // 两条路兜底：① 系统把返回键派给 onKeyEvent（能拦到的机型）直接拉起本 App 的对话页；
    // ② 拦不到返回键的机型（部分厂商屏蔽无障碍按键过滤）——返回键退出前台 App 后，本 App 自然回到前台，
    //    MainActivity.onResume 调 consumeBackToChatArm() 发现还在窗口内 → 自动切到语音对话页。
    private volatile long backToChatArmedUntil = 0L;

    /** 停止语音后武装「返回即回对话页」窗口：windowMs 内按返回会回到本 App 的语音对话页（超时自动失效，不影响正常返回）。 */
    public static void armBackToChat(long windowMs) {
        PhoneAgentAccessibilityService s = getInstance();
        if (s == null) return;
        s.backToChatArmedUntil = android.os.SystemClock.uptimeMillis() + Math.max(2000L, windowMs);
    }

    /** 取消返回键拦截（用户已回本 App / 又开始新任务时调用）。 */
    public static void disarmBackToChat() {
        PhoneAgentAccessibilityService s = getInstance();
        if (s != null) s.backToChatArmedUntil = 0L;
    }

    /** 本 App 回到前台时调用：窗口仍有效则消费掉这次武装并返回 true（自动切到语音对话页）。 */
    public static boolean consumeBackToChatArm() {
        PhoneAgentAccessibilityService s = getInstance();
        if (s == null) return false;
        long armed = s.backToChatArmedUntil;
        s.backToChatArmedUntil = 0L;
        return armed > 0L && android.os.SystemClock.uptimeMillis() <= armed;
    }

    @Override
    public boolean onKeyEvent(KeyEvent event) {
        if (event == null || event.getKeyCode() != KeyEvent.KEYCODE_BACK) return false;
        long armed = backToChatArmedUntil;
        if (armed <= 0L) return false;
        if (android.os.SystemClock.uptimeMillis() > armed) { backToChatArmedUntil = 0L; return false; }
        // 已经在本 App 里就不拦，让返回键按正常页面导航走
        if (getPackageName().equals(getActivePackageName())) { backToChatArmedUntil = 0L; return false; }
        if (event.getAction() == KeyEvent.ACTION_UP) {
            backToChatArmedUntil = 0L;
            try {
                Intent i = new Intent(this, MainActivity.class);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                i.putExtra("pocket_navigate", "chat");
                startActivity(i);
            } catch (Throwable ignored) {}
        }
        return true; // 按下与抬起都吞掉：这一次返回只用来回语音对话页，不把当前 App 退掉
    }
    private volatile String lastWindowPkg = "";
    private volatile String lastTypeDebug = "";
    private volatile String lastPeerDiag = "";
    private volatile long lastScreenshotMs = 0L;

    public String getLastTypeDebug() {
        return lastTypeDebug == null ? "" : lastTypeDebug;
    }

    public String getLastPeerDiag() {
        return lastPeerDiag == null ? "" : lastPeerDiag;
    }

    public String getCurrentPackageName() {
        return lastWindowPkg == null ? "" : lastWindowPkg;
    }

    /** 当前「真正在前台、有焦点」的窗口包名（不用 lastWindowPkg——后台页面刷新标题也会把 lastWindowPkg 改掉）。 */
    public String getActivePackageName() {
        try {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root != null && root.getPackageName() != null) {
                String p = String.valueOf(root.getPackageName());
                if (!p.isEmpty()) return p;
            }
        } catch (Throwable ignored) {}
        try {
            java.util.List<AccessibilityWindowInfo> wins = getWindows();
            if (wins != null) {
                for (AccessibilityWindowInfo w : wins) {
                    if (w == null || !w.isActive()) continue;
                    AccessibilityNodeInfo r = w.getRoot();
                    if (r != null && r.getPackageName() != null) {
                        String p = String.valueOf(r.getPackageName());
                        if (!p.isEmpty()) return p;
                    }
                }
            }
        } catch (Throwable ignored) {}
        return getCurrentPackageName();
    }

    private void loadPillPrefs() {
        if (pillPrefsLoaded) return;
        pillPrefsLoaded = true;
        try {
            SharedPreferences sp = getSharedPreferences(PILL_PREFS, MODE_PRIVATE);
            pillAlpha = Math.max(0.10f, Math.min(1.00f, sp.getFloat("alpha", 0.94f)));
            pillTextAlpha = Math.max(0.20f, Math.min(1.00f, sp.getFloat("textAlpha", 1.00f)));
            pillScale = Math.max(0.72f, Math.min(1.28f, sp.getFloat("scale", 1.00f)));
            savedOverlayX = sp.getInt("x", 0);
            savedOverlayY = sp.getInt("y", -1);
        } catch (Throwable ignored) {}
    }

    private void savePillPrefs() {
        try {
            getSharedPreferences(PILL_PREFS, MODE_PRIVATE).edit()
                    .putFloat("alpha", pillAlpha)
                    .putFloat("textAlpha", pillTextAlpha)
                    .putFloat("scale", pillScale)
                    .putInt("x", savedOverlayX)
                    .putInt("y", savedOverlayY)
                    .apply();
        } catch (Throwable ignored) {}
    }

    private void applyPillStyle() {
        if (overlayView == null || overlayLp == null) return;
        float s = Math.max(0.72f, Math.min(1.28f, pillScale));
        float bgA = Math.max(0.10f, Math.min(1.00f, pillAlpha));
        float txtA = Math.max(0.20f, Math.min(1.00f, pillTextAlpha));
        // Keep root alpha at 1.0 so background opacity and text/button opacity stay 100% independent!
        overlayView.setAlpha(1.0f);
        if (overlayBg != null) {
            int fillByte = Math.max(0, Math.min(255, Math.round(bgA * 240f)));
            int strokeByte = Math.max(0, Math.min(255, Math.round(bgA * 102f)));
            overlayBg.setColor((fillByte << 24) | 0x00101624);
            overlayBg.setStroke(dp(1), (strokeByte << 24) | 0x0038BDF8);
        }
        for (int i = 0; i < overlayView.getChildCount(); i++) {
            overlayView.getChildAt(i).setAlpha(txtA);
        }
        int padH = dp(Math.max(6, Math.round(10 * s)));
        int padV = dp(Math.max(4, Math.round(7 * s)));
        overlayView.setPadding(padH, padV, padH, padV);
        if (overlayDot != null && overlayDot.getLayoutParams() instanceof LinearLayout.LayoutParams) {
            LinearLayout.LayoutParams dlp = (LinearLayout.LayoutParams) overlayDot.getLayoutParams();
            int dotPx = dp(Math.max(7, Math.round(10 * s)));
            dlp.width = dotPx;
            dlp.height = dotPx;
            dlp.setMarginStart(dp(Math.max(3, Math.round(4 * s))));
            dlp.setMarginEnd(dp(Math.max(5, Math.round(8 * s))));
            overlayDot.setLayoutParams(dlp);
        }
        if (overlayLabel != null) overlayLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f * s);
        if (overlaySubLabel != null) overlaySubLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.8f * s);
        TextView[] btns = new TextView[] { overlayYesBtn, overlayNoBtn, overlaySendBtn, overlayInterruptBtn, overlayStopBtn };
        int bpH = dp(Math.max(7, Math.round(10 * s)));
        int bpV = dp(Math.max(3, Math.round(5 * s)));
        for (TextView b : btns) {
            if (b != null) {
                b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f * s);
                b.setPadding(bpH, bpV, bpH, bpV);
            }
        }
        int[] sz = getRealScreenSize();
        int baseW = Math.min(dp(348), Math.max(dp(260), sz[0] - dp(24)));
        overlayLp.width = Math.min(sz[0] - dp(12), Math.max(dp(200), Math.round(baseW * s)));
        if (wm != null && overlayView.isAttachedToWindow()) {
            try { wm.updateViewLayout(overlayView, overlayLp); } catch (Throwable ignored) {}
        }
        overlayView.post(this::refreshOverlayBounds);
    }

    private void hidePillCustomizer() {
        if (customizerView != null && wm != null) {
            try { wm.removeViewImmediate(customizerView); } catch (Throwable ignored) {}
        }
        customizerView = null;
    }

    private void showPillCustomizer() {
        mainHandler.post(() -> {
            if (!sessionActive || wm == null || overlayView == null) return;
            hidePillCustomizer();
            try {
                LinearLayout card = new LinearLayout(this);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setPadding(dp(16), dp(14), dp(16), dp(14));
                GradientDrawable bg = new GradientDrawable();
                bg.setColor(0xF2121826);
                bg.setCornerRadius(dp(18));
                bg.setStroke(dp(1), 0x6638BDF8);
                card.setBackground(bg);
                card.setElevation(dp(12));

                // Title row
                LinearLayout head = new LinearLayout(this);
                head.setOrientation(LinearLayout.HORIZONTAL);
                head.setGravity(Gravity.CENTER_VERTICAL);
                TextView title = new TextView(this);
                title.setText("胶囊外观设置");
                title.setTextColor(Color.WHITE);
                title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f);
                title.setTypeface(Typeface.DEFAULT_BOLD);
                head.addView(title, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

                TextView closeX = new TextView(this);
                closeX.setText("×");
                closeX.setTextColor(0xFF94A3B8);
                closeX.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19f);
                closeX.setPadding(dp(8), dp(2), dp(4), dp(2));
                closeX.setOnClickListener(v -> hidePillCustomizer());
                head.addView(closeX);
                card.addView(head);

                // Background Alpha row (10% ~ 100%)
                final TextView alphaLbl = new TextView(this);
                alphaLbl.setText("胶囊背景透明度：" + Math.round(pillAlpha * 100) + "%");
                alphaLbl.setTextColor(0xFFE2E8F0);
                alphaLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.2f);
                LinearLayout.LayoutParams lblLp1 = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                lblLp1.topMargin = dp(10);
                card.addView(alphaLbl, lblLp1);

                final SeekBar alphaBar = new SeekBar(this);
                alphaBar.setMax(90); // 10..100
                alphaBar.setProgress(Math.max(0, Math.min(90, Math.round(pillAlpha * 100) - 10)));
                alphaBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
                    @Override public void onProgressChanged(SeekBar sb, int p, boolean fromUser) {
                        pillAlpha = (10 + p) / 100f;
                        alphaLbl.setText("胶囊背景透明度：" + (10 + p) + "%");
                        applyPillStyle();
                    }
                    @Override public void onStartTrackingTouch(SeekBar sb) {}
                    @Override public void onStopTrackingTouch(SeekBar sb) { savePillPrefs(); }
                });
                card.addView(alphaBar, new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

                // Text Alpha row (20% ~ 100%)
                final TextView textAlphaLbl = new TextView(this);
                textAlphaLbl.setText("文字透明度：" + Math.round(pillTextAlpha * 100) + "%");
                textAlphaLbl.setTextColor(0xFFE2E8F0);
                textAlphaLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.2f);
                LinearLayout.LayoutParams lblLpTxt = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                lblLpTxt.topMargin = dp(8);
                card.addView(textAlphaLbl, lblLpTxt);

                final SeekBar textAlphaBar = new SeekBar(this);
                textAlphaBar.setMax(80); // 20..100
                textAlphaBar.setProgress(Math.max(0, Math.min(80, Math.round(pillTextAlpha * 100) - 20)));
                textAlphaBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
                    @Override public void onProgressChanged(SeekBar sb, int p, boolean fromUser) {
                        pillTextAlpha = (20 + p) / 100f;
                        textAlphaLbl.setText("文字透明度：" + (20 + p) + "%");
                        applyPillStyle();
                    }
                    @Override public void onStartTrackingTouch(SeekBar sb) {}
                    @Override public void onStopTrackingTouch(SeekBar sb) { savePillPrefs(); }
                });
                card.addView(textAlphaBar, new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

                // Scale row (72% ~ 128%)
                final TextView scaleLbl = new TextView(this);
                scaleLbl.setText("胶囊大小：" + Math.round(pillScale * 100) + "%");
                scaleLbl.setTextColor(0xFFE2E8F0);
                scaleLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.2f);
                LinearLayout.LayoutParams lblLp2 = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                lblLp2.topMargin = dp(8);
                card.addView(scaleLbl, lblLp2);

                final SeekBar scaleBar = new SeekBar(this);
                scaleBar.setMax(56); // 72..128
                scaleBar.setProgress(Math.max(0, Math.min(56, Math.round(pillScale * 100) - 72)));
                scaleBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
                    @Override public void onProgressChanged(SeekBar sb, int p, boolean fromUser) {
                        pillScale = (72 + p) / 100f;
                        scaleLbl.setText("胶囊大小：" + (72 + p) + "%");
                        applyPillStyle();
                    }
                    @Override public void onStartTrackingTouch(SeekBar sb) {}
                    @Override public void onStopTrackingTouch(SeekBar sb) { savePillPrefs(); }
                });
                card.addView(scaleBar, new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

                // Action buttons row
                LinearLayout actions = new LinearLayout(this);
                actions.setOrientation(LinearLayout.HORIZONTAL);
                actions.setGravity(Gravity.END);
                LinearLayout.LayoutParams actLp = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                actLp.topMargin = dp(12);

                TextView resetBtn = new TextView(this);
                resetBtn.setText("恢复默认");
                resetBtn.setTextColor(0xFFCBD5E1);
                resetBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
                resetBtn.setPadding(dp(12), dp(6), dp(12), dp(6));
                GradientDrawable resetBg = new GradientDrawable();
                resetBg.setColor(0xFF334155);
                resetBg.setCornerRadius(dp(999));
                resetBtn.setBackground(resetBg);
                resetBtn.setOnClickListener(v -> {
                    pillAlpha = 0.94f;
                    pillTextAlpha = 1.00f;
                    pillScale = 1.00f;
                    savedOverlayX = 0;
                    savedOverlayY = getStatusBarHeight() + dp(10);
                    if (overlayLp != null) {
                        overlayLp.x = savedOverlayX;
                        overlayLp.y = savedOverlayY;
                    }
                    alphaBar.setProgress(84);
                    textAlphaBar.setProgress(80);
                    scaleBar.setProgress(28);
                    applyPillStyle();
                    savePillPrefs();
                });
                actions.addView(resetBtn);

                TextView doneBtn = new TextView(this);
                doneBtn.setText("完成");
                doneBtn.setTextColor(Color.WHITE);
                doneBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
                doneBtn.setPadding(dp(16), dp(6), dp(16), dp(6));
                GradientDrawable doneBg = new GradientDrawable();
                doneBg.setColor(0xFF2563EB);
                doneBg.setCornerRadius(dp(999));
                doneBtn.setBackground(doneBg);
                LinearLayout.LayoutParams doneLp = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                doneLp.setMarginStart(dp(8));
                doneBtn.setOnClickListener(v -> {
                    savePillPrefs();
                    hidePillCustomizer();
                });
                actions.addView(doneBtn, doneLp);
                card.addView(actions, actLp);

                int[] sz = getRealScreenSize();
                int cardW = Math.min(dp(300), Math.max(dp(240), sz[0] - dp(48)));
                WindowManager.LayoutParams clp = new WindowManager.LayoutParams(
                        cardW,
                        WindowManager.LayoutParams.WRAP_CONTENT,
                        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
                                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                        PixelFormat.TRANSLUCENT);
                clp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
                int pillBottom = overlayScreenRect.bottom > 0 ? overlayScreenRect.bottom : (getStatusBarHeight() + dp(72));
                int targetY = pillBottom + dp(10);
                if (targetY > sz[1] - dp(230)) {
                    targetY = Math.max(getStatusBarHeight() + dp(16), (overlayScreenRect.top > 0 ? overlayScreenRect.top : sz[1] / 2) - dp(210));
                }
                clp.y = targetY;

                card.setOnTouchListener((v, ev) -> {
                    if (ev.getActionMasked() == MotionEvent.ACTION_OUTSIDE) {
                        savePillPrefs();
                        hidePillCustomizer();
                        return true;
                    }
                    return false;
                });

                wm.addView(card, clp);
                customizerView = card;
            } catch (Throwable ignored) {}
        });
    }

    /** Returns the physical screen Rect of the active soft keyboard (including split/floating foldable IME), or null if hidden. */
    public Rect getActiveImeBounds() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return null;
        try {
            List<AccessibilityWindowInfo> wins = getWindows();
            if (wins != null) {
                Rect union = null;
                for (AccessibilityWindowInfo w : wins) {
                    if (w == null || w.getType() != AccessibilityWindowInfo.TYPE_INPUT_METHOD) continue;
                    Rect r = new Rect();
                    w.getBoundsInScreen(r);
                    if (r.width() > dp(80) && r.height() > dp(80)) {
                        if (union == null) union = new Rect(r);
                        else union.union(r);
                    }
                }
                if (union != null) return union;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    /** Returns LIVE full physical display width & height (foldable cover/inner screen & rotation safe) matching getBoundsInScreen & takeScreenshot! */
    public int[] getRealScreenSize() {
        try {
            android.hardware.display.DisplayManager dmSvc =
                    (android.hardware.display.DisplayManager) getSystemService(DISPLAY_SERVICE);
            Display defaultDisplay = dmSvc != null ? dmSvc.getDisplay(Display.DEFAULT_DISPLAY) : null;
            if (defaultDisplay != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    try {
                        Context dCtx = createDisplayContext(defaultDisplay);
                        WindowManager dWm = (WindowManager) dCtx.getSystemService(WINDOW_SERVICE);
                        if (dWm != null) {
                            Rect b = dWm.getMaximumWindowMetrics().getBounds();
                            if (b.width() > 0 && b.height() > 0) {
                                return new int[] { b.width(), b.height() };
                            }
                        }
                    } catch (Throwable ignored) {}
                }
                android.graphics.Point pt = new android.graphics.Point();
                defaultDisplay.getRealSize(pt);
                if (pt.x > 0 && pt.y > 0) {
                    return new int[] { pt.x, pt.y };
                }
            }
            WindowManager w = wm != null ? wm : (WindowManager) getSystemService(WINDOW_SERVICE);
            if (w != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    Rect b = w.getMaximumWindowMetrics().getBounds();
                    if (b.width() > 0 && b.height() > 0) {
                        return new int[] { b.width(), b.height() };
                    }
                } else {
                    Display d = w.getDefaultDisplay();
                    if (d != null) {
                        DisplayMetrics rm = new DisplayMetrics();
                        d.getRealMetrics(rm);
                        if (rm.widthPixels > 0 && rm.heightPixels > 0) {
                            return new int[] { rm.widthPixels, rm.heightPixels };
                        }
                    }
                }
            }
        } catch (Throwable ignored) {}
        DisplayMetrics dm = getResources().getDisplayMetrics();
        return new int[] { Math.max(1, dm.widthPixels), Math.max(1, dm.heightPixels) };
    }

    public static PhoneAgentAccessibilityService getInstance() {
        return INSTANCE;
    }

    public static boolean isRunning() {
        return INSTANCE != null;
    }

    /** True if the user has already enabled our AccessibilityService in Android System Settings (even if OEM killed/suspended the process). */
    public static boolean isEnabledInSettings(Context ctx) {
        if (ctx == null) return false;
        String pkg = ctx.getPackageName();
        String cls = PhoneAgentAccessibilityService.class.getName();
        String shortCls = PhoneAgentAccessibilityService.class.getSimpleName();
        try {
            AccessibilityManager am = (AccessibilityManager) ctx.getSystemService(Context.ACCESSIBILITY_SERVICE);
            if (am != null) {
                List<AccessibilityServiceInfo> list = am.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK);
                if (list != null) {
                    for (AccessibilityServiceInfo info : list) {
                        String id = info == null ? null : info.getId();
                        if (id != null && id.contains(pkg) && (id.contains(cls) || id.contains(shortCls))) {
                            return true;
                        }
                    }
                }
            }
        } catch (Throwable ignored) {}
        try {
            String enabled = Settings.Secure.getString(ctx.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (enabled != null && enabled.contains(pkg) && (enabled.contains(cls) || enabled.contains(shortCls))) {
                return true;
            }
        } catch (Throwable ignored) {}
        return false;
    }

    public static boolean isAgentBusy() {
        return agentBusy || sessionActive;
    }

    public static void setSessionActive(boolean active) {
        sessionActive = active;
    }

    public static void setOnStopCallback(Runnable cb) {
        onStopCallback = cb;
    }

    public static void setOnInterruptCallback(Runnable cb) {
        onInterruptCallback = cb;
    }

    public static void setOnFinishSpeakCallback(Runnable cb) {
        onFinishSpeakCallback = cb;
    }

    public static void setOnConfirmCallback(ConfirmCallback cb) {
        onConfirmCallback = cb;
    }

    /** Callback for done/ask pill buttons: resumeVoice=true（「语音」开麦收听回答）, false（「继续」回到待命）. */
    public interface ResumeListenCallback {
        void onResumeListen(boolean resumeVoice);
    }
    private static volatile ResumeListenCallback onResumeListenCallback = null;

    public static void setOnResumeListenCallback(ResumeListenCallback cb) {
        onResumeListenCallback = cb;
    }

    /** Callback interface for the pill's hide button (switch to background chip mode). */
    public interface QuietCallback {
        void onQuiet(boolean quiet);
    }
    private static volatile QuietCallback onQuietCallback = null;

    public static void setOnQuietCallback(QuietCallback cb) {
        onQuietCallback = cb;
    }

    // Background (quiet) mode master switch, enforced at this service layer so that
    // EVERY overlay call site (runner, plugin audio loops, JS bridge) is funneled
    // through one gate — nobody can silently resurrect the pill while hidden.
    public static volatile boolean quietOverlay = false;

    private View miniDotView = null;
    private volatile String miniDotVisualState = "";
    private android.os.Handler schedPollHandler = null;
    private Runnable schedPollRunnable = null;

    /** Tiny floating dot shown while the pill is hidden (background mode).
     *  Immune to DND/notification rules because it rides the accessibility overlay.
     *  Tap -> restore the full pill. Color reflects current agent state. */
    /** 后台指示球：底部导航同款 Siri 球（conic 彩色外环旋转 + radial 内球呼吸）。
     *  running → 旋转；confirm/wait_user → 暂停旋转提示用户；done/终止 → 缩放淡出消失。 */
    public void showMiniDot(final String state) {
        mainHandler.post(() -> {
            try {
                if (!sessionActive) return;
                miniDotVisualState = state == null ? "" : state;
                if (wm == null) wm = (WindowManager) getSystemService(WINDOW_SERVICE);
                if (wm == null) return;
                if (miniDotView != null && !miniDotView.isAttachedToWindow()) {
                    try { wm.removeViewImmediate(miniDotView); } catch (Throwable ignored) {}
                    miniDotView = null;
                    cancelMiniDotSpin();
                }
                if (miniDotView == null) {
                    View dot = new View(this) {
                        @Override
                        protected void onDraw(android.graphics.Canvas canvas) {
                            float cx = getWidth() / 2f;
                            float cy = getHeight() / 2f;
                            float outerR = Math.min(cx, cy) - dp(1);
                            if ("done".equals(miniDotVisualState)) {
                                // 完成态：绿色环 + 对勾，不旋转，和「执行中」的彩色旋转球明确区分
                                android.graphics.Paint ring = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                                ring.setStyle(android.graphics.Paint.Style.STROKE);
                                ring.setStrokeWidth(dp(3));
                                ring.setColor(0xFF10B981);
                                canvas.drawCircle(cx, cy, outerR, ring);
                                android.graphics.Paint core = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                                core.setColor(0xFFECFDF5);
                                canvas.drawCircle(cx, cy, outerR - dp(2), core);
                                android.graphics.Paint tick = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                                tick.setStyle(android.graphics.Paint.Style.STROKE);
                                tick.setStrokeWidth(dp(2));
                                tick.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                                tick.setStrokeJoin(android.graphics.Paint.Join.ROUND);
                                tick.setColor(0xFF059669);
                                Path tickPath = new Path();
                                tickPath.moveTo(cx - outerR * 0.36f, cy + outerR * 0.02f);
                                tickPath.lineTo(cx - outerR * 0.10f, cy + outerR * 0.28f);
                                tickPath.lineTo(cx + outerR * 0.38f, cy - outerR * 0.26f);
                                canvas.drawPath(tickPath, tick);
                                return;
                            }
                            // 外环：conic 彩色（与底部 siri-orb-btn 同色标）
                            android.graphics.Paint ring = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                            ring.setStyle(android.graphics.Paint.Style.STROKE);
                            ring.setStrokeWidth(dp(3));
                            ring.setShader(new android.graphics.SweepGradient(cx, cy, new int[]{
                                    0xFF38BDF8, 0xFF818CF8, 0xFFEC4899, 0xFFF59E0B, 0xFF34D399, 0xFF38BDF8}, null));
                            canvas.drawCircle(cx, cy, outerR, ring);
                            // 内球：radial 高光（与 siri-orb-btn i 同色标）
                            android.graphics.Paint core = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                            core.setShader(new android.graphics.RadialGradient(
                                    cx - outerR * 0.28f, cy - outerR * 0.34f, outerR,
                                    new int[]{0xF2FFFFFF, 0x8CA5B4FC, 0xD90F172A}, null,
                                    android.graphics.Shader.TileMode.CLAMP));
                            float breathe = 1f + 0.06f * breatheFactor;
                            canvas.drawCircle(cx, cy, (outerR - dp(2)) * breathe, core);
                        }
                    };
                    dot.setAlpha(0.94f);
                    dot.setClickable(true);
                    dot.setLongClickable(true);
                    dot.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        hideMiniDot();
                        boolean activeNow = ScheduledTaskExecutor.isRunning()
                                || PhoneAgentPlugin.isInteractiveTaskRunning()
                                || sessionActive;
                        if (!activeNow) {
                            hideOverlay();
                            return;
                        }
                        QuietCallback cb = onQuietCallback;
                        if (cb != null) {
                            try { cb.onQuiet(false); } catch (Throwable ignored) {}
                        }
                        if (overlayView == null || overlayView.getVisibility() != View.VISIBLE) {
                            showOverlay("正在执行任务…", "点「停止」随时结束", "running");
                        }
                    });
                    dot.setOnLongClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                        hideMiniDot();
                        hideOverlay();
                        if (ScheduledTaskExecutor.isRunning()) {
                            ScheduledTaskExecutor.stopRunning();
                        }
                        Runnable scb = onStopCallback;
                        if (scb != null) {
                            try { scb.run(); } catch (Throwable ignored) {}
                        }
                        return true;
                    });
                    WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                            dp(40), dp(40),
                            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                    | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                                    | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                            PixelFormat.TRANSLUCENT);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                    }
                    lp.gravity = Gravity.TOP | Gravity.END;
                    lp.x = dp(6);
                    lp.y = getStatusBarHeight() + dp(2);
                    wm.addView(dot, lp);
                    miniDotView = dot;
                    startMiniDotSpin(dot);
                }
                // 状态驱动：running 旋转；完成态必须停转并把旋转角归零（否则对勾会停在
                // 上一次的任意旋转角度上，看起来像方向反了/歪了）；confirm/等待用户 暂停旋转。
                if ("running".equals(state) || "listening".equals(state) || "speaking".equals(state)
                        || "ask".equals(state)) {
                    resumeMiniDotSpin();
                } else if ("done".equals(state)) {
                    cancelMiniDotSpin();
                    if (miniDotView != null) miniDotView.setRotation(0f);
                } else {
                    pauseMiniDotSpin();
                }
                if (miniDotView != null) miniDotView.invalidate();
            } catch (Throwable ignored) {}
        });
    }

    private ObjectAnimator miniDotSpin = null;
    private ValueAnimator miniDotBreathe = null;
    private float breatheFactor = 0f;

    private void startMiniDotSpin(View dot) {
        cancelMiniDotSpin();
        miniDotSpin = ObjectAnimator.ofFloat(dot, View.ROTATION, 0f, 360f);
        miniDotSpin.setDuration(6000L);
        miniDotSpin.setRepeatCount(ValueAnimator.INFINITE);
        miniDotSpin.setInterpolator(new android.view.animation.LinearInterpolator());
        miniDotSpin.start();
        miniDotBreathe = ValueAnimator.ofFloat(0f, 1f);
        miniDotBreathe.setDuration(1300L);
        miniDotBreathe.setRepeatCount(ValueAnimator.INFINITE);
        miniDotBreathe.setRepeatMode(ValueAnimator.REVERSE);
        miniDotBreathe.addUpdateListener(a -> {
            breatheFactor = (float) a.getAnimatedValue();
            if (miniDotView != null) miniDotView.invalidate();
        });
        miniDotBreathe.start();
    }

    private void resumeMiniDotSpin() {
        // 完成态时 cancelMiniDotSpin() 已把动画器清空，新一轮任务开始要重建，否则不再旋转
        if (miniDotSpin == null && miniDotView != null) {
            startMiniDotSpin(miniDotView);
            return;
        }
        if (miniDotSpin != null && miniDotSpin.isPaused()) miniDotSpin.resume();
        if (miniDotBreathe != null && miniDotBreathe.isPaused()) miniDotBreathe.resume();
    }

    private void pauseMiniDotSpin() {
        if (miniDotSpin != null && miniDotSpin.isRunning()) miniDotSpin.pause();
        if (miniDotBreathe != null && miniDotBreathe.isRunning()) miniDotBreathe.pause();
    }

    private void cancelMiniDotSpin() {
        if (miniDotSpin != null) { miniDotSpin.cancel(); miniDotSpin = null; }
        if (miniDotBreathe != null) { miniDotBreathe.cancel(); miniDotBreathe = null; }
    }

    /** 完成/终止：彩色球缩放淡出动态消失（不再是常驻圆点）。 */
    public void hideMiniDotAnimated() {
        mainHandler.post(() -> {
            View dot = miniDotView;
            miniDotView = null;
            cancelMiniDotSpin();
            if (dot == null || wm == null) return;
            try {
                dot.animate().scaleX(1.7f).scaleY(1.7f).alpha(0f).setDuration(420L)
                        .withEndAction(() -> {
                            try { wm.removeViewImmediate(dot); } catch (Throwable ignored) {}
                        }).start();
            } catch (Throwable ignored) {
                try { wm.removeViewImmediate(dot); } catch (Throwable ignored2) {}
            }
        });
    }

    public void hideMiniDot() {
        mainHandler.post(() -> {
            View dot = miniDotView;
            miniDotView = null;
            cancelMiniDotSpin();
            if (dot != null && wm != null) {
                try { wm.removeViewImmediate(dot); } catch (Throwable ignored) {}
            }
        });
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        INSTANCE = this;
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        // 无障碍服务常驻绑定：轮询兜底挂这里（覆盖所有触发来源；App 被清后台后系统会自动重启本服务）。
        try {
            if (schedPollHandler == null) schedPollHandler = new android.os.Handler(android.os.Looper.getMainLooper());
            if (schedPollRunnable == null) {
                schedPollRunnable = new Runnable() {
                    @Override public void run() {
                        try { ScheduledTaskExecutor.pollDue(getApplicationContext()); } catch (Throwable ignored) {}
                        if (schedPollRunnable != null) schedPollHandler.postDelayed(this, 8000L);
                    }
                };
                schedPollHandler.postDelayed(schedPollRunnable, 5000L);
            }
        } catch (Throwable ignored) {}
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                AccessibilityServiceInfo info = getServiceInfo();
                if (info != null) {
                    info.flags |= AccessibilityServiceInfo.FLAG_INPUT_METHOD_EDITOR;
                    setServiceInfo(info);
                }
            } catch (Throwable ignored) {}
        }
        // Pre-warm installed app/game index in background so the very first "打开XX" takes 0ms!
        new Thread(() -> getInstalledApps(true), "PocketAppPrewarm").start();
    }

    // Observe only a fresh confirmation from the target app while a file submit is in flight.
    private volatile String sharingPackage="";
    private volatile long shareStart;
    private volatile boolean shareSuccess;

    void watchShare(String pkg) {
        sharingPackage="";
        shareSuccess=false;
        shareStart=android.os.SystemClock.uptimeMillis();
        sharingPackage=pkg;
    }

    boolean shareConfirmed(String pkg) {
        return pkg.equals(sharingPackage) && shareSuccess;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        long now = System.currentTimeMillis();
        lastUiEventMs = now;
        if (event.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            lastWindowStateMs = now;
            CharSequence p = event.getPackageName();
            String watching=sharingPackage;
            if (!watching.isEmpty() && watching.equals(String.valueOf(p)) && event.getEventTime()>=shareStart) {
                for(CharSequence label:event.getText()) {
                    if (String.valueOf(label).matches("已发送|发送成功|已成功发送|转发成功|已转发|分享成功"))
                        shareSuccess=true;
                }
            }
            if (p != null && p.length() > 0) {
                lastWindowPkg = p.toString();
            }
        }
    }

    public void waitForUiSettle(String waitLeavePkg, int minMs, int maxMs) {
        long start = System.currentTimeMillis();
        int safeMin = Math.max(60, Math.min(1800, minMs));
        int safeMax = Math.max(safeMin, Math.min(3000, maxMs));
        try {
            if (waitLeavePkg != null && !waitLeavePkg.isEmpty()) {
                // Wait until foreground switches away from previous app, then let first frame render cleanly
                while (System.currentTimeMillis() - start < safeMax) {
                    String cur = lastWindowPkg;
                    if (!cur.isEmpty() && !cur.equals(waitLeavePkg)) {
                        Thread.sleep(280L);
                        return;
                    }
                    Thread.sleep(40L);
                }
                return;
            }
            Thread.sleep(safeMin);
            while (System.currentTimeMillis() - start < safeMax) {
                if (System.currentTimeMillis() - lastUiEventMs >= 90L) {
                    return;
                }
                Thread.sleep(40L);
            }
        } catch (InterruptedException ignored) {}
    }

    private int getStatusBarHeight() {
        int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
        if (resId > 0) return getResources().getDimensionPixelSize(resId);
        return dp(32);
    }

    @Override
    public void onInterrupt() {
        hideOverlay();
    }

    @Override
    public void onDestroy() {
        boolean wasActive = sessionActive;
        sessionActive = false;
        if (schedPollHandler != null) schedPollHandler.removeCallbacksAndMessages(null);
        schedPollRunnable = null;
        if (wm != null) {
            if (overlayView != null) {
                try { wm.removeViewImmediate(overlayView); } catch (Throwable ignored) {}
                overlayView = null;
            }
            if (miniDotView != null) {
                try { wm.removeViewImmediate(miniDotView); } catch (Throwable ignored) {}
                miniDotView = null;
            }
        }
        hideOverlay();
        if (INSTANCE == this) INSTANCE = null;
        if (wasActive) {
            Runnable cb = onStopCallback;
            if (cb != null) {
                try { cb.run(); } catch (Throwable ignored) {}
            }
        }
        super.onDestroy();
    }

    public void showOverlay(final String text) {
        showOverlay(text, "", "running");
    }

    public void showOverlay(final String text, final String thought) {
        showOverlay(text, thought, "running");
    }

    public void showOverlay(final String text, final String thought, final String mode) {
        if (!sessionActive) return;
        if (quietOverlay) return; // background mode: progress lives on the status-bar chip
        agentBusy = true;
        final String safeMode = mode == null ? "running" : mode.toLowerCase(Locale.ROOT);
        mainHandler.post(() -> {
            if (!sessionActive || quietOverlay) return;
            if (wm == null) wm = (WindowManager) getSystemService(WINDOW_SERVICE);
            if (wm == null) return;
            try {
                if (overlayView != null && !overlayView.isAttachedToWindow()) {
                    try { wm.removeViewImmediate(overlayView); } catch (Throwable ignored) {}
                    overlayView = null;
                    overlayLabel = null;
                    overlaySubLabel = null;
                    overlayDot = null;
                    overlaySendBtn = null;
                    overlayInterruptBtn = null;
                    overlayStopBtn = null;
                    overlayYesBtn = null;
                    overlayNoBtn = null;
                    overlayResumeBtn = null;
                    overlayVoiceBtn = null;
                    overlayBackAppBtn = null;
                    overlayScreenRect = new Rect();
                }
                if (overlayView == null) {
                    loadPillPrefs();
                    LinearLayout pill = new LinearLayout(this);
                    pill.setOrientation(LinearLayout.HORIZONTAL);
                    pill.setGravity(Gravity.CENTER_VERTICAL);
                    pill.setClipChildren(false);
                    pill.setClipToPadding(false);
                    pill.setPadding(dp(12), dp(8), dp(10), dp(8));
                    GradientDrawable bg = new GradientDrawable();
                    bg.setColor(0xF0101624);
                    overlayBg = bg;
                    bg.setCornerRadius(dp(22));
                    bg.setStroke(dp(1), 0x8838BDF8);
                    pill.setBackground(bg);
                    pill.setElevation(dp(12));

                    View dot = new View(this);
                    GradientDrawable dotBg = new GradientDrawable();
                    dotBg.setShape(GradientDrawable.OVAL);
                    dotBg.setColor(0xFF38BDF8);
                    dot.setBackground(dotBg);
                    LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(9), dp(9));
                    dotLp.setMarginStart(dp(4));
                    dotLp.setMarginEnd(dp(8));
                    pill.addView(dot, dotLp);

                    LinearLayout textCol = new LinearLayout(this);
                    textCol.setOrientation(LinearLayout.VERTICAL);
                    LinearLayout.LayoutParams textColLp = new LinearLayout.LayoutParams(
                            0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);

                    TextView label = new TextView(this);
                    label.setTextColor(Color.WHITE);
                    label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.2f);
                    label.setTypeface(null, android.graphics.Typeface.BOLD);
                    label.setMaxLines(1);
                    label.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    textCol.addView(label);

                    TextView sub = new TextView(this);
                    sub.setTextColor(0xFF93C5FD);
                    sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.8f);
                    sub.setMaxLines(3);
                    sub.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    sub.setVisibility(View.GONE);
                    textCol.addView(sub);

                    pill.addView(textCol, textColLp);

                    TextView yesBtn = new TextView(this);
                    yesBtn.setText("继续");
                    yesBtn.setSingleLine(true);
                    yesBtn.setTextColor(Color.WHITE);
                    yesBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f);
                    yesBtn.setPadding(dp(10), dp(5), dp(10), dp(5));
                    GradientDrawable yesBg = new GradientDrawable();
                    yesBg.setColor(0xFF10B981);
                    yesBg.setCornerRadius(dp(999));
                    yesBtn.setBackground(yesBg);
                    LinearLayout.LayoutParams yesLp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    yesLp.setMarginStart(dp(6));
                    yesBtn.setVisibility(View.GONE);
                    yesBtn.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        ConfirmCallback cb = onConfirmCallback;
                        if (cb != null) cb.onConfirm(true);
                    });
                    pill.addView(yesBtn, yesLp);

                    TextView noBtn = new TextView(this);
                    noBtn.setText("取消");
                    noBtn.setSingleLine(true);
                    noBtn.setTextColor(Color.WHITE);
                    noBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f);
                    noBtn.setPadding(dp(10), dp(5), dp(10), dp(5));
                    GradientDrawable noBg = new GradientDrawable();
                    noBg.setColor(0xFF64748B);
                    noBg.setCornerRadius(dp(999));
                    noBtn.setBackground(noBg);
                    LinearLayout.LayoutParams noLp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    noLp.setMarginStart(dp(5));
                    noBtn.setVisibility(View.GONE);
                    noBtn.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        ConfirmCallback cb = onConfirmCallback;
                        if (cb != null) cb.onConfirm(false);
                    });
                    pill.addView(noBtn, noLp);

                    TextView sendBtn = new TextView(this);
                    sendBtn.setText("完成");
                    sendBtn.setSingleLine(true);
                    sendBtn.setTextColor(Color.WHITE);
                    sendBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f);
                    sendBtn.setPadding(dp(10), dp(5), dp(10), dp(5));
                    GradientDrawable sendBg = new GradientDrawable();
                    sendBg.setColor(0xFF10B981);
                    sendBg.setCornerRadius(dp(999));
                    sendBtn.setBackground(sendBg);
                    LinearLayout.LayoutParams sendLp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    sendLp.setMarginStart(dp(6));
                    sendBtn.setVisibility(View.GONE);
                    sendBtn.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        Runnable cb = onFinishSpeakCallback;
                        if (cb != null) cb.run();
                    });
                    pill.addView(sendBtn, sendLp);

                    TextView interruptBtn = new TextView(this);
                    interruptBtn.setText("打断");
                    interruptBtn.setSingleLine(true);
                    interruptBtn.setTextColor(Color.WHITE);
                    interruptBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f);
                    interruptBtn.setPadding(dp(10), dp(5), dp(10), dp(5));
                    GradientDrawable intBg = new GradientDrawable();
                    intBg.setColor(0xFF0284C7);
                    intBg.setCornerRadius(dp(999));
                    interruptBtn.setBackground(intBg);
                    LinearLayout.LayoutParams intLp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    intLp.setMarginStart(dp(6));
                    interruptBtn.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        Runnable cb = onInterruptCallback;
                        if (cb != null) cb.run();
                    });
                    pill.addView(interruptBtn, intLp);

                    TextView stopBtn = new TextView(this);
                    stopBtn.setText("停止");
                    stopBtn.setSingleLine(true);
                    stopBtn.setTextColor(Color.WHITE);
                    stopBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f);
                    stopBtn.setPadding(dp(10), dp(5), dp(10), dp(5));
                    GradientDrawable stopBg = new GradientDrawable();
                    stopBg.setColor(0xFFEF4444);
                    stopBg.setCornerRadius(dp(999));
                    stopBtn.setBackground(stopBg);
                    LinearLayout.LayoutParams stopLp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    stopLp.setMarginStart(dp(5));
                    stopBtn.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        hideOverlay();
                        hideMiniDot();
                        if (ScheduledTaskExecutor.isRunning()) {
                            ScheduledTaskExecutor.stopRunning();
                        }
                        Runnable cb = onStopCallback;
                        if (cb != null) cb.run();
                    });
                    pill.addView(stopBtn, stopLp);

                    // 隐藏操作 pill -> status-bar chip: keeps the agent running in the background,
                    // tap the chip's 显示操作 action to bring the pill back at any time.
                    TextView hideBtn = new TextView(this);
                    hideBtn.setText("收起");
                    hideBtn.setSingleLine(true);
                    hideBtn.setTextColor(0xFFCBD5E1);
                    hideBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f);
                    hideBtn.setPadding(dp(8), dp(5), dp(8), dp(5));
                    GradientDrawable hideBg = new GradientDrawable();
                    hideBg.setColor(0xFF334155);
                    hideBg.setCornerRadius(dp(999));
                    hideBtn.setBackground(hideBg);
                    LinearLayout.LayoutParams hideLp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    hideLp.setMarginStart(dp(5));
                    hideBtn.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        QuietCallback cb = onQuietCallback;
                        if (cb != null) cb.onQuiet(true);
                        else {
                            hideOverlay();
                            showMiniDot("running");
                        }
                    });
                    pill.addView(hideBtn, hideLp);

                    // Done-card buttons: task ended (ok or failed) — pill stays until user acts.
                    TextView resumeBtn = new TextView(this);
                    resumeBtn.setText("继续");
                    resumeBtn.setSingleLine(true);
                    resumeBtn.setTextColor(Color.WHITE);
                    resumeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f);
                    resumeBtn.setPadding(dp(10), dp(5), dp(10), dp(5));
                    GradientDrawable resumeBg = new GradientDrawable();
                    resumeBg.setColor(0xFF10B981);
                    resumeBg.setCornerRadius(dp(999));
                    resumeBtn.setBackground(resumeBg);
                    LinearLayout.LayoutParams resumeLp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    resumeLp.setMarginStart(dp(6));
                    resumeBtn.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        ResumeListenCallback cb = onResumeListenCallback;
                        if (cb != null) cb.onResumeListen(false);
                    });
                    pill.addView(resumeBtn, resumeLp);

                    // 「语音」按钮：模型反问需要用户补充时出现（ask 模式），按住即开麦回答。
                    TextView voiceBtn = new TextView(this);
                    voiceBtn.setText("语音");
                    voiceBtn.setSingleLine(true);
                    voiceBtn.setTextColor(Color.WHITE);
                    voiceBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f);
                    voiceBtn.setPadding(dp(10), dp(5), dp(10), dp(5));
                    GradientDrawable voiceBg = new GradientDrawable();
                    voiceBg.setColor(0xFF0EA5E9);
                    voiceBg.setCornerRadius(dp(999));
                    voiceBtn.setBackground(voiceBg);
                    LinearLayout.LayoutParams voiceLp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    voiceLp.setMarginStart(dp(6));
                    voiceBtn.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        ResumeListenCallback cb = onResumeListenCallback;
                        if (cb != null) cb.onResumeListen(true);
                    });
                    pill.addView(voiceBtn, voiceLp);

                    TextView backAppBtn = new TextView(this);
                    backAppBtn.setText("返回");
                    backAppBtn.setSingleLine(true);
                    backAppBtn.setTextColor(Color.WHITE);
                    backAppBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.2f);
                    backAppBtn.setPadding(dp(10), dp(5), dp(10), dp(5));
                    GradientDrawable appBg = new GradientDrawable();
                    appBg.setColor(0xFF6366F1);
                    appBg.setCornerRadius(dp(999));
                    backAppBtn.setBackground(appBg);
                    LinearLayout.LayoutParams appLp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    appLp.setMarginStart(dp(5));
                    backAppBtn.setOnClickListener(v -> {
                        v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                        hideOverlay();
                        hideMiniDot();
                        Runnable stopCb = onStopCallback;
                        if (stopCb != null) stopCb.run();
                        try {
                            Intent i = new Intent(this, MainActivity.class);
                            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                            i.putExtra("pocket_navigate", "chat");
                            startActivity(i);
                        } catch (Throwable ignored) {}
                    });
                    pill.addView(backAppBtn, appLp);

                    int[] initSz = getRealScreenSize();
                    int pillWidth = Math.min(dp(392), Math.max(dp(280), initSz[0] - dp(24)));
                    WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                            pillWidth,
                            WindowManager.LayoutParams.WRAP_CONTENT,
                            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                    | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                                    | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                            PixelFormat.TRANSLUCENT);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                    }
                    lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
                    lp.x = savedOverlayX;
                    lp.y = savedOverlayY >= 0 ? savedOverlayY : (getStatusBarHeight() + dp(10));

                    // Allow user to smoothly drag the floating pill AND long-press (~450ms) to customize alpha & size!
                    pill.setClickable(true);
                    pill.setOnTouchListener(new View.OnTouchListener() {
                        private float downRawX, downRawY;
                        private int startX, startY;
                        private boolean dragging = false;
                        private boolean longPressed = false;
                        private final Runnable longPressTask = () -> {
                            if (!dragging && overlayView != null) {
                                longPressed = true;
                                hapticTick(false);
                                showPillCustomizer();
                            }
                        };
                        @Override
                        public boolean onTouch(View v, MotionEvent event) {
                            if (overlayLp == null || wm == null || overlayView == null) return false;
                            switch (event.getActionMasked()) {
                                case MotionEvent.ACTION_DOWN:
                                    downRawX = event.getRawX();
                                    downRawY = event.getRawY();
                                    startX = overlayLp.x;
                                    startY = overlayLp.y;
                                    dragging = false;
                                    longPressed = false;
                                    mainHandler.removeCallbacks(longPressTask);
                                    mainHandler.postDelayed(longPressTask, 450L);
                                    return true;
                                case MotionEvent.ACTION_MOVE: {
                                    if (longPressed) return true;
                                    float dx = event.getRawX() - downRawX;
                                    float dy = event.getRawY() - downRawY;
                                    if (!dragging && (Math.abs(dx) > dp(6) || Math.abs(dy) > dp(6))) {
                                        dragging = true;
                                        mainHandler.removeCallbacks(longPressTask);
                                        hidePillCustomizer();
                                    }
                                    if (dragging) {
                                        int[] sz = getRealScreenSize();
                                        int maxX = Math.max(dp(40), sz[0] / 2 - dp(60));
                                        int maxY = Math.max(dp(120), sz[1] - dp(120));
                                        overlayLp.x = Math.max(-maxX, Math.min(maxX, startX + Math.round(dx)));
                                        overlayLp.y = Math.max(getStatusBarHeight(), Math.min(maxY, startY + Math.round(dy)));
                                        savedOverlayX = overlayLp.x;
                                        savedOverlayY = overlayLp.y;
                                        try { wm.updateViewLayout(overlayView, overlayLp); } catch (Throwable ignored) {}
                                        refreshOverlayBounds();
                                        return true;
                                    }
                                    return true;
                                }
                                case MotionEvent.ACTION_UP:
                                case MotionEvent.ACTION_CANCEL:
                                    mainHandler.removeCallbacks(longPressTask);
                                    if (dragging) {
                                        refreshOverlayBounds();
                                        savePillPrefs();
                                    }
                                    return true;
                            }
                            return false;
                        }
                    });

                    wm.addView(pill, lp);
                    overlayView = pill;
                    overlayLp = lp;
                    overlayLabel = label;
                    overlaySubLabel = sub;
                    overlayDot = dot;
                    overlaySendBtn = sendBtn;
                    overlayInterruptBtn = interruptBtn;
                    overlayStopBtn = stopBtn;
                    overlayYesBtn = yesBtn;
                    overlayNoBtn = noBtn;
                    overlayResumeBtn = resumeBtn;
                    overlayVoiceBtn = voiceBtn;
                    overlayBackAppBtn = backAppBtn;
                    overlayHideBtn = hideBtn;
                    applyPillStyle();
                    pill.post(this::refreshOverlayBounds);
                }
                currentOverlayMode = safeMode;
                if (overlayLabel != null) {
                    overlayLabel.setText(text == null || text.isEmpty() ? "语音控机运行中…" : text);
                }
                if (overlaySubLabel != null) {
                    String subTxt = thought == null ? "" : thought.trim();
                    if (subTxt.isEmpty()) {
                        overlaySubLabel.setVisibility(View.GONE);
                    } else {
                        String prefix = "running".equals(safeMode) ? "思考：" : "";
                        overlaySubLabel.setText(prefix + subTxt);
                        overlaySubLabel.setVisibility(View.VISIBLE);
                    }
                }
                boolean isConfirm = "confirm".equals(safeMode);
                boolean isRunningMode = "running".equals(safeMode);
                boolean isSpeakingMode = "speaking".equals(safeMode);
                boolean isDoneMode = "done".equals(safeMode);
                boolean isAskMode = "ask".equals(safeMode);
                if (overlayYesBtn != null) overlayYesBtn.setVisibility(isConfirm ? View.VISIBLE : View.GONE);
                if (overlayNoBtn != null) overlayNoBtn.setVisibility(isConfirm ? View.VISIBLE : View.GONE);
                if (overlaySendBtn != null) overlaySendBtn.setVisibility(isSpeakingMode ? View.VISIBLE : View.GONE);
                if (overlayInterruptBtn != null) overlayInterruptBtn.setVisibility(isRunningMode ? View.VISIBLE : View.GONE);
                if (overlayStopBtn != null) overlayStopBtn.setVisibility(isConfirm ? View.GONE : View.VISIBLE);
                if (overlayResumeBtn != null) overlayResumeBtn.setVisibility(isDoneMode ? View.VISIBLE : View.GONE);
                if (overlayVoiceBtn != null) overlayVoiceBtn.setVisibility((isAskMode || "media".equals(safeMode)) ? View.VISIBLE : View.GONE);
                if (overlayBackAppBtn != null) overlayBackAppBtn.setVisibility((isDoneMode || isAskMode) ? View.VISIBLE : View.GONE);
                // 「收起」在所有模式（含完成/反问）都显示：收起成小彩球，点彩球原样恢复胶囊
                if (overlayHideBtn != null) overlayHideBtn.setVisibility(View.VISIBLE);
                if (overlayDot != null) {
                    int dotColor = 0xFF38BDF8;
                    if (isSpeakingMode) dotColor = 0xFF10B981;
                    else if (isConfirm) dotColor = 0xFFF59E0B;
                    else if ("listening".equals(safeMode)) dotColor = 0xFF22D3EE;
                    GradientDrawable d = new GradientDrawable();
                    d.setShape(GradientDrawable.OVAL);
                    d.setColor(dotColor);
                    overlayDot.setBackground(d);
                    overlayDot.setScaleX(1f);
                    overlayDot.setScaleY(1f);
                    overlayDot.animate().alpha(0.35f).setDuration(200).withEndAction(() -> {
                        if (overlayDot != null) overlayDot.animate().alpha(1f).setDuration(200).start();
                    }).start();
                }
                if (overlayView != null) overlayView.post(this::refreshOverlayBounds);
            } catch (Throwable ignored) {}
        });
    }

    /** Dynamic Island live microphone level pulse on the cross-app floating pill! */
    public void updateOverlayAudioLevel(final float norm) {
        String mode = currentOverlayMode;
        if (!"listening".equals(mode) && !"speaking".equals(mode)) return;
        long now = System.currentTimeMillis();
        if (now - lastDotPulseMs < 80L) return;
        lastDotPulseMs = now;
        final float scale = 1.0f + Math.max(0f, Math.min(1f, norm)) * 0.45f;
        mainHandler.post(() -> {
            if (overlayDot != null && overlayView != null && overlayView.isAttachedToWindow()) {
                overlayDot.setScaleX(scale);
                overlayDot.setScaleY(scale);
            }
        });
    }

    /** Crisp micro-haptic confirmation (zero speaker audio leak into mic!). */
    public void hapticTick(boolean doubleTick) {
        try {
            Vibrator vib = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (vib == null || !vib.hasVibrator()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (doubleTick) {
                    vib.vibrate(VibrationEffect.createWaveform(new long[] { 0, 16, 48, 22 }, new int[] { 0, 95, 0, 120 }, -1));
                } else {
                    vib.vibrate(VibrationEffect.createOneShot(18, 95));
                }
            } else {
                vib.vibrate(doubleTick ? 35 : 16);
            }
        } catch (Throwable ignored) {}
    }

    private void refreshOverlayBounds() {
        View v = overlayView;
        if (v == null || !v.isAttachedToWindow()) {
            overlayScreenRect = new Rect();
            return;
        }
        int[] loc = new int[2];
        v.getLocationOnScreen(loc);
        int pad = dp(16);
        overlayScreenRect = new Rect(
                loc[0] - pad,
                loc[1] - pad,
                loc[0] + v.getWidth() + pad,
                loc[1] + v.getHeight() + pad);
    }

    private boolean isPointNearOverlay(float x, float y) {
        if (overlayView == null || !overlayView.isAttachedToWindow()) return false;
        Rect r = overlayScreenRect;
        if (r != null && !r.isEmpty()) return r.contains(Math.round(x), Math.round(y));
        // 仅当 overlayScreenRect 尚未完成首次布局测量时，兜底保护顶栏区域
        return y <= getStatusBarHeight() + dp(135);
    }

    private boolean setOverlayTemporarilyHidden(final boolean hide) {
        if (overlayView == null) return false;
        final CountDownLatch latch = new CountDownLatch(1);
        mainHandler.post(() -> {
            try {
                if (overlayView != null && overlayView.isAttachedToWindow() && wm != null && overlayLp != null) {
                    overlayView.setVisibility(hide ? View.GONE : View.VISIBLE);
                    if (hide) {
                        overlayLp.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
                    } else {
                        overlayLp.flags &= ~WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
                    }
                    wm.updateViewLayout(overlayView, overlayLp);
                }
            } catch (Throwable ignored) {
            } finally {
                latch.countDown();
            }
        });
        try { latch.await(180, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        if (hide) {
            // 等待 SurfaceFlinger & InputDispatcher 彻底移除悬浮窗触摸区域（折叠屏/高刷屏需 ~80ms）
            try { Thread.sleep(85); } catch (InterruptedException ignored) {}
        }
        return true;
    }

    /** 尝试通过无障碍节点直接 ACTION_CLICK 命中 (x, y) 处的紧凑按钮（绕过顶部胶囊/状态栏遮挡）。 */
    private boolean tryDirectNodeClickAt(float x, float y) {
        try {
            AccessibilityNodeInfo root = findPrimaryAppRoot();
            if (root == null) root = getRootInActiveWindow();
            if (root == null) return false;
            int ix = Math.round(x), iy = Math.round(y);
            int sw = getRealScreenSize()[0];
            int maxW = Math.max(dp(180), sw / 3);
            int maxH = dp(96);
            AccessibilityNodeInfo best = findSmallestClickableAt(root, ix, iy, maxW, maxH);
            if (best == null) return false;
            return best.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private AccessibilityNodeInfo findSmallestClickableAt(AccessibilityNodeInfo node, int x, int y, int maxW, int maxH) {
        if (node == null || !node.isVisibleToUser()) return null;
        Rect b = new Rect();
        node.getBoundsInScreen(b);
        if (!b.contains(x, y)) return null;
        AccessibilityNodeInfo best = null;
        long bestArea = Long.MAX_VALUE;
        if (node.isClickable() && node.isEnabled() && b.width() > 0 && b.height() > 0
                && b.width() <= maxW && b.height() <= maxH) {
            best = node;
            bestArea = (long) b.width() * b.height();
        }
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) continue;
            AccessibilityNodeInfo sub = findSmallestClickableAt(child, x, y, maxW, maxH);
            if (sub != null) {
                Rect sb = new Rect();
                sub.getBoundsInScreen(sb);
                long area = (long) sb.width() * sb.height();
                if (area < bestArea) {
                    best = sub;
                    bestArea = area;
                }
            }
        }
        return best;
    }

    public void hideOverlay() {
        agentBusy = false;
        overlayScreenRect = new Rect();
        mainHandler.post(() -> {
            hidePillCustomizer();
            if (overlayView != null && wm != null) {
                try { wm.removeView(overlayView); } catch (Throwable ignored) {}
            }
            overlayView = null;
            overlayLabel = null;
            overlaySubLabel = null;
            overlayDot = null;
            overlaySendBtn = null;
            overlayInterruptBtn = null;
            overlayStopBtn = null;
            overlayYesBtn = null;
            overlayNoBtn = null;
        });
    }

    public JSONObject captureScreenState(boolean withScreenshot) {
        JSONObject out = new JSONObject();
        int[] realSize = getRealScreenSize();
        int screenW = realSize[0];
        int screenH = realSize[1];
        try {
            out.put("screenWidth", screenW);
            out.put("screenHeight", screenH);
            AccessibilityNodeInfo root = findPrimaryAppRoot();
            String pkg = "";
            JSONArray nodes = new JSONArray();
            if (root != null) {
                CharSequence p = root.getPackageName();
                pkg = p == null ? "" : p.toString();
                out.put("windowId", root.getWindowId());
                collectNodes(root, nodes, screenW, screenH, 0);
                try { root.recycle(); } catch (Throwable ignored) {}
            }
            // 折叠屏平行视界/多窗口兜底：若主窗口只扫到极少节点（如空壳/弹层窗口），补扫同包名其它应用窗口！
            if (nodes.length() < 4 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                try {
                    List<AccessibilityWindowInfo> wins = getWindows();
                    if (wins != null) {
                        for (AccessibilityWindowInfo w : wins) {
                            if (w == null || w.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
                            AccessibilityNodeInfo wr = w.getRoot();
                            if (wr == null) continue;
                            try {
                                CharSequence wp = wr.getPackageName();
                                String wps = wp == null ? "" : wp.toString();
                                if (isImePackage(wps)) continue;
                                if (!pkg.isEmpty() && !pkg.equals(wps)) continue;
                                if (pkg.isEmpty() && !wps.isEmpty()) pkg = wps;
                                collectNodes(wr, nodes, screenW, screenH, 0);
                            } finally {
                                try { wr.recycle(); } catch (Throwable ignored) {}
                            }
                        }
                    }
                } catch (Throwable ignored) {}
            }
            // Always guarantee any currently focused EditText (e.g. WeChat MMEditText / FTSMainUI) is included!
            ensureFocusedEditableInNodes(nodes, screenW, screenH, pkg);
            out.put("packageName", pkg);
            out.put("nodes", nodes);
            if (withScreenshot && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                String b64 = takeScaledScreenshotBase64(nodes, screenW, screenH);
                if (b64 != null && !b64.isEmpty()) {
                    out.put("screenshotBase64", b64);
                }
            }
        } catch (Throwable t) {
            try { out.put("error", t.getMessage()); } catch (Throwable ignored) {}
        }
        return out;
    }

    /** Picks the active application window root, avoiding null/IME/system overlay windows via getWindows(). */
    private AccessibilityNodeInfo findPrimaryAppRoot() {
        AccessibilityNodeInfo active = null;
        try { active = getRootInActiveWindow(); } catch (Throwable ignored) {}
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            boolean activeIsGood = false;
            if (active != null && active.getChildCount() > 0 && !isImePackage(active.getPackageName())) {
                activeIsGood = true;
            }
            if (!activeIsGood) {
                try {
                    List<AccessibilityWindowInfo> wins = getWindows();
                    if (wins != null) {
                        AccessibilityNodeInfo best = null;
                        int bestLayer = Integer.MIN_VALUE;
                        for (AccessibilityWindowInfo w : wins) {
                            if (w == null || w.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
                            AccessibilityNodeInfo r = w.getRoot();
                            if (r == null) continue;
                            if (w.getLayer() >= bestLayer) {
                                if (best != null) try { best.recycle(); } catch (Throwable ignored) {}
                                best = r;
                                bestLayer = w.getLayer();
                            } else {
                                try { r.recycle(); } catch (Throwable ignored) {}
                            }
                        }
                        if (best != null) {
                            if (active != null) try { active.recycle(); } catch (Throwable ignored) {}
                            return best;
                        }
                    }
                } catch (Throwable ignored) {}
            }
        }
        return active;
    }

    private boolean hasInteractiveDescendant(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 4) return false;
        int n = node.getChildCount();
        for (int i = 0; i < n; i++) {
            AccessibilityNodeInfo c = null;
            try {
                c = node.getChild(i);
                if (c == null || !c.isVisibleToUser()) continue;
                if (c.isClickable() || c.isEditable() || c.isCheckable()) return true;
                if (hasInteractiveDescendant(c, depth + 1)) return true;
            } finally {
                if (c != null) try { c.recycle(); } catch (Throwable ignored) {}
            }
        }
        return false;
    }

    private static boolean isNodeEditable(AccessibilityNodeInfo node) {
        if (node == null) return false;
        if (node.isEditable()) return true;
        CharSequence cls = node.getClassName();
        if (cls != null) {
            String c = cls.toString().toLowerCase(Locale.ROOT);
            if (c.contains("edittext") || c.contains("autocomplete") || c.contains("searchview") || c.contains("richedit")) {
                return true;
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try {
                List<AccessibilityNodeInfo.AccessibilityAction> acts = node.getActionList();
                if (acts != null) {
                    for (AccessibilityNodeInfo.AccessibilityAction a : acts) {
                        int id = a.getId();
                        if (id == AccessibilityNodeInfo.ACTION_SET_TEXT || id == AccessibilityNodeInfo.ACTION_PASTE) {
                            return true;
                        }
                    }
                }
            } catch (Throwable ignored) {}
        }
        return false;
    }

    private static boolean isImePackage(CharSequence pkg) {
        if (pkg == null) return false;
        String ps = pkg.toString().toLowerCase(Locale.ROOT);
        return ps.contains("inputmethod") || ps.contains("ime") || ps.contains("keyboard")
                || ps.contains("honeyboard") || ps.contains("smartinput")
                || ps.contains("sogou") || ps.contains("wetype") || ps.contains("baidu.input")
                || ps.contains("iflytek") || ps.contains("qqpinyin") || "com.android.systemui".equals(ps);
    }

    private void ensureFocusedEditableInNodes(JSONArray nodes, int sw, int sh, String pkg) {
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n != null && n.optInt("e", 0) == 1) return;
        }
        AccessibilityNodeInfo f = null;
        try {
            f = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (f != null && isNodeEditable(f) && f.isVisibleToUser()) {
                Rect r = new Rect();
                f.getBoundsInScreen(r);
                if (r.width() > 6 && r.height() > 6) {
                    JSONObject item = new JSONObject();
                    item.put("id", nodes.length() + 1);
                    item.put("x", Math.max(0, Math.min(sw, (r.left + r.right) / 2)));
                    item.put("y", Math.max(0, Math.min(sh, (r.top + r.bottom) / 2)));
                    CharSequence t = f.getText();
                    String txt = (t != null && t.length() > 0) ? t.toString().trim() : "当前输入框";
                    item.put("t", txt.length() > 48 ? txt.substring(0, 48) : txt);
                    item.put("e", 1);
                    nodes.put(item);
                    return;
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (f != null) try { f.recycle(); } catch (Throwable ignored) {}
        }
        // 微信 FTSMainUI 搜索框 / MMEditText 聊天框常隐藏无障碍 EditText 节点，
        // 但 Android 13+ Accessibility InputMethod 已实时连上焦点输入框：向模型暴露虚拟焦点节点，避免反复盲点顶部搜索栏！
        if (Build.VERSION.SDK_INT >= 33 && pkg != null && !pkg.isEmpty() && !getPackageName().equals(pkg)) {
            ImeSnapshot ime = inspectLiveIme(pkg);
            if (ime != null && ime.connected && !ime.password) {
                try {
                    JSONObject item = new JSONObject();
                    item.put("id", nodes.length() + 1);
                    item.put("x", sw / 2);
                    item.put("y", ime.isSearch ? Math.round(sh * 0.08f) : Math.round(sh * 0.58f));
                    String label = !ime.draft.isEmpty()
                            ? ime.draft
                            : (ime.isSearch ? "当前搜索输入框(已聚焦)" : "当前输入框(已聚焦)");
                    item.put("t", label.length() > 96 ? label.substring(0, 96) : label);
                    if (ime.isSearch) item.put("searchField", true);
                    item.put("e", 1);
                    item.put("imeActive", 1);
                    nodes.put(item);
                } catch (Throwable ignored) {}
            }
        }
    }

    private void collectNodes(AccessibilityNodeInfo node, JSONArray out, int sw, int sh, int depth) {
        if (node == null || depth > 45 || out.length() >= 380) return;
        if (!node.isVisibleToUser()) return;

        Rect r = new Rect();
        node.getBoundsInScreen(r);
        boolean validBounds = r.width() > 6 && r.height() > 6 && r.right > 0 && r.bottom > 0 && r.left < sw && r.top < sh;
        String ownText = node.getText() == null ? "" : node.getText().toString().trim();
        String ownDesc = node.getContentDescription() == null ? "" : node.getContentDescription().toString().trim();
        boolean editable = isNodeEditable(node);
        boolean interactive = node.isClickable() || editable || node.isCheckable();
        boolean scrollable = node.isScrollable();

        if (validBounds && interactive) {
            // Merge descendant text into clickable/editable container AND preserve both ownDesc and child text
            // (fixes Flutter/Compose/Hybrid list rows where contentDescription="查看账单详情：xxx" previously hid child amounts/dates!)
            String merged = collectSubtreeLabel(node, 0);
            String label;
            if (!ownText.isEmpty()) {
                label = (!merged.isEmpty() && !merged.contains(ownText) && !ownText.contains(merged))
                        ? (ownText + " " + merged) : ownText;
            } else if (!ownDesc.isEmpty()) {
                if (merged.isEmpty() || ownDesc.contains(merged)) label = ownDesc;
                else if (merged.contains(ownDesc)) label = merged;
                else label = ownDesc + " | " + merged;
            } else {
                label = merged;
            }
            // Also keep unlabeled clickable icons (magnifying glass, +, close X, heart, back arrow) for Set-of-Mark vision!
            boolean isIconBtn = label.isEmpty() && !editable && !scrollable
                    && r.width() >= dp(14) && r.height() >= dp(14)
                    && r.width() <= sw * 0.42f && r.height() <= sh * 0.25f;
            if (!label.isEmpty() || editable || isIconBtn) {
                try {
                    JSONObject item = new JSONObject();
                    item.put("id", out.length() + 1);
                    item.put("x", Math.max(0, Math.min(sw, (r.left + r.right) / 2)));
                    item.put("y", Math.max(0, Math.min(sh, (r.top + r.bottom) / 2)));
                    if (!label.isEmpty()) item.put("t", label.length() > 140 ? label.substring(0, 140) : label);
                    else if (isIconBtn) {
                        item.put("t", "图标");
                        item.put("ico", 1);
                    }
                    // 文本与无障碍描述不一致时额外带上描述（如计算器按键 text="×" desc="乘法"）
                    if (!ownDesc.isEmpty() && !ownDesc.equals(label)) item.put("d", ownDesc.length() > 32 ? ownDesc.substring(0, 32) : ownDesc);
                    item.put("w",r.width());
                    item.put("h",r.height());
                    if (node.isChecked() || node.isSelected()) item.put("selected",true);
                    if (editable && AgentRules.searchField(label + " " + node.getHintText() + " " + node.getViewIdResourceName()))
                        item.put("searchField",true);
                    if (!node.isEnabled() || node.isPassword()) item.put("disabled", 1);
                    if (editable) item.put("e", 1);
                    else item.put("c", 1);
                    if (scrollable) item.put("s", 1);
                    out.put(item);
                } catch (Throwable ignored) {}
                // Only stop recursing into a clickable container when it has NO interactive children AND its full child text fit in label!
                if (!scrollable && !editable && r.width() < sw * 0.92f && r.height() < sh * 0.35f
                        && label.length() < 136 && !hasInteractiveDescendant(node, 0)) {
                    return;
                }
            }
        } else if (validBounds && (!ownText.isEmpty() || !ownDesc.isEmpty())) {
            String label = !ownText.isEmpty() ? ownText : ownDesc;
            try {
                JSONObject item = new JSONObject();
                item.put("id", out.length() + 1);
                item.put("x", Math.max(0, Math.min(sw, (r.left + r.right) / 2)));
                item.put("y", Math.max(0, Math.min(sh, (r.top + r.bottom) / 2)));
                item.put("t", label.length() > 140 ? label.substring(0, 140) : label);
                out.put(item);
            } catch (Throwable ignored) {}
        }

        int count = node.getChildCount();
        for (int i = 0; i < count && out.length() < 380; i++) {
            AccessibilityNodeInfo child = null;
            try {
                child = node.getChild(i);
                if (child != null) collectNodes(child, out, sw, sh, depth + 1);
            } finally {
                if (child != null) try { child.recycle(); } catch (Throwable ignored) {}
            }
        }
    }

    private String collectSubtreeLabel(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 4) return "";
        StringBuilder sb = new StringBuilder();
        int count = node.getChildCount();
        for (int i = 0; i < count && sb.length() < 140; i++) {
            AccessibilityNodeInfo c = null;
            try {
                c = node.getChild(i);
                if (c == null || !c.isVisibleToUser()) continue;
                String t = c.getText() == null ? "" : c.getText().toString().trim();
                String d = c.getContentDescription() == null ? "" : c.getContentDescription().toString().trim();
                String part = !t.isEmpty() ? t : d;
                if (!part.isEmpty()) {
                    if (sb.length() > 0) sb.append(' ');
                    sb.append(part);
                } else {
                    String sub = collectSubtreeLabel(c, depth + 1);
                    if (!sub.isEmpty()) {
                        if (sb.length() > 0) sb.append(' ');
                        sb.append(sub);
                    }
                }
            } finally {
                if (c != null) try { c.recycle(); } catch (Throwable ignored) {}
            }
        }
        return sb.toString().trim();
    }

    /**
     * Captures a crisp 640px screenshot with Set-of-Mark (SoM) red [id] badges stamped directly over
     * interactive elements + subtle 0..1000 grid ticks so DeepSeek Vision achieves 98%+ pixel accuracy!
     */
    private String takeScaledScreenshotBase64(final JSONArray nodes, final int screenW, final int screenH) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return "";
        // Respect AOSP/Samsung/OPPO/vivo/Honor 1-second AccessibilityService.takeScreenshot() cooldown
        long sinceLast = System.currentTimeMillis() - lastScreenshotMs;
        if (sinceLast >= 0 && sinceLast < 1060L) {
            try { Thread.sleep(1060L - sinceLast); } catch (InterruptedException ignored) {}
        }
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<String> ref = new AtomicReference<>("");
        // Briefly hide our own floating pill so it NEVER blocks top search/nav bars in vision screenshots!
        boolean hidPill = setOverlayTemporarilyHidden(true);
        try {
            lastScreenshotMs = System.currentTimeMillis();
            takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
                @Override
                public void onSuccess(@NonNull ScreenshotResult result) {
                    Bitmap hw = null;
                    Bitmap soft = null;
                    Bitmap scaled = null;
                    Bitmap annotated = null;
                    try {
                        hw = Bitmap.wrapHardwareBuffer(result.getHardwareBuffer(), result.getColorSpace());
                        if (hw != null) {
                            soft = hw.copy(Bitmap.Config.ARGB_8888, false);
                            int w = soft.getWidth();
                            int h = soft.getHeight();
                            int maxH = 640;
                            if (h > maxH) {
                                float ratio = (float) maxH / (float) h;
                                scaled = Bitmap.createScaledBitmap(soft, Math.max(1, Math.round(w * ratio)), maxH, true);
                            } else {
                                scaled = soft;
                            }
                            annotated = scaled.copy(Bitmap.Config.ARGB_8888, true);
                            drawSetOfMarkOverlay(annotated, nodes, Math.max(1, screenW), Math.max(1, screenH));
                            ByteArrayOutputStream baos = new ByteArrayOutputStream();
                            annotated.compress(Bitmap.CompressFormat.JPEG, 56, baos);
                            ref.set(Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP));
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        try { result.getHardwareBuffer().close(); } catch (Throwable ignored) {}
                        if (annotated != null) annotated.recycle();
                        if (scaled != null && scaled != soft) scaled.recycle();
                        if (soft != null) soft.recycle();
                        if (hw != null) hw.recycle();
                        latch.countDown();
                    }
                }

                @Override
                public void onFailure(int errorCode) {
                    latch.countDown();
                }
            });
            latch.await(2200, TimeUnit.MILLISECONDS);
        } catch (Throwable ignored) {
        } finally {
            if (hidPill) setOverlayTemporarilyHidden(false);
        }
        return ref.get();
    }

    private void drawSetOfMarkOverlay(Bitmap bmp, JSONArray nodes, int screenW, int screenH) {
        if (bmp == null) return;
        Canvas c = new Canvas(bmp);
        int bw = bmp.getWidth();
        int bh = bmp.getHeight();

        // 1. Subtle 200/400/600/800 edge coordinate ticks for sub-1% coordinate reading
        Paint tickPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        tickPaint.setColor(0x8822D3EE);
        tickPaint.setStrokeWidth(1.2f);
        Paint tickTxt = new Paint(Paint.ANTI_ALIAS_FLAG);
        tickTxt.setColor(0xDD38BDF8);
        tickTxt.setTextSize(9.5f);
        tickTxt.setTypeface(Typeface.MONOSPACE);
        for (int g = 200; g <= 800; g += 200) {
            float gx = bw * (g / 1000f);
            float gy = bh * (g / 1000f);
            c.drawLine(gx, 0, gx, 8, tickPaint);
            c.drawText(String.valueOf(g), gx + 2, 10, tickTxt);
            c.drawLine(0, gy, 8, gy, tickPaint);
            c.drawText(String.valueOf(g), 2, gy - 2, tickTxt);
        }

        if (nodes == null || nodes.length() == 0) return;
        // 2. High-contrast compact red Set-of-Mark badges on interactive controls (collision-free)
        Paint boxBg = new Paint(Paint.ANTI_ALIAS_FLAG);
        boxBg.setColor(0xDCE11D48);
        Paint boxBorder = new Paint(Paint.ANTI_ALIAS_FLAG);
        boxBorder.setStyle(Paint.Style.STROKE);
        boxBorder.setColor(0xFFFFFFFF);
        boxBorder.setStrokeWidth(1.2f);
        Paint idTxt = new Paint(Paint.ANTI_ALIAS_FLAG);
        idTxt.setColor(0xFFFFFFFF);
        idTxt.setTextSize(10.5f);
        idTxt.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
        idTxt.setTextAlign(Paint.Align.CENTER);

        List<float[]> placed = new ArrayList<>();
        int count = 0;
        for (int i = 0; i < nodes.length() && count < 36; i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null) continue;
            if (n.optInt("c", 0) != 1 && n.optInt("e", 0) != 1) continue;
            int id = n.optInt("id", i + 1);
            float cx = n.optInt("x", 0) * (bw / (float) screenW);
            float cy = n.optInt("y", 0) * (bh / (float) screenH);
            if (cx < 4 || cy < 4 || cx > bw - 4 || cy > bh - 4) continue;
            boolean clash = false;
            for (float[] p : placed) {
                if (Math.abs(p[0] - cx) < 18f && Math.abs(p[1] - cy) < 15f) {
                    clash = true;
                    break;
                }
            }
            if (clash) continue;
            placed.add(new float[] { cx, cy });
            count++;

            String txt = String.valueOf(id);
            float halfW = Math.max(8.5f, idTxt.measureText(txt) * 0.5f + 3.5f);
            float halfH = 7.2f;
            float rx = Math.max(halfW + 1f, Math.min(bw - halfW - 1f, cx));
            float ry = Math.max(halfH + 1f, Math.min(bh - halfH - 1f, cy));
            RectF rf = new RectF(rx - halfW, ry - halfH, rx + halfW, ry + halfH);
            c.drawRoundRect(rf, 4f, 4f, boxBg);
            c.drawRoundRect(rf, 4f, 4f, boxBorder);
            c.drawText(txt, rx, ry + 3.6f, idTxt);
        }
    }

    public void showTapRipple(final float x, final float y) {
        mainHandler.post(() -> {
            if (wm == null) wm = (WindowManager) getSystemService(WINDOW_SERVICE);
            if (wm == null) return;
            try {
                final int size = dp(56);
                final View ring = new View(this);
                GradientDrawable bg = new GradientDrawable();
                bg.setShape(GradientDrawable.OVAL);
                bg.setColor(0x3338BDF8);
                bg.setStroke(dp(3), 0xFF38BDF8);
                ring.setBackground(bg);
                ring.setScaleX(0.28f);
                ring.setScaleY(0.28f);
                ring.setAlpha(0.95f);

                WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                        size,
                        size,
                        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                        PixelFormat.TRANSLUCENT);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                }
                lp.gravity = Gravity.TOP | Gravity.START;
                lp.x = Math.round(x - size / 2f);
                lp.y = Math.round(y - size / 2f);
                wm.addView(ring, lp);

                ring.animate()
                        .scaleX(1.25f)
                        .scaleY(1.25f)
                        .alpha(0f)
                        .setDuration(420L)
                        .withEndAction(() -> {
                            try { wm.removeViewImmediate(ring); } catch (Throwable ignored) {}
                        })
                        .start();
            } catch (Throwable ignored) {}
        });
    }

    public boolean tap(float x, float y, long durationMs) {
        return tap(x, y, durationMs, () -> true);
    }

    boolean tap(float x, float y, long durationMs, BooleanSupplier active) {
        if (!active.getAsBoolean()) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false;
        boolean nearOverlay = isPointNearOverlay(x, y);
        // 顶部栏控件（如微信折叠屏分栏的搜索/加号）优先走无障碍节点直点，完全无视胶囊遮挡
        if (nearOverlay && durationMs <= 200L && tryDirectNodeClickAt(x, y)) {
            showTapRipple(x, y);
            return true;
        }
        // 兜底：彻底隐藏胶囊并等待输入通道释放后再派发坐标手势
        boolean hidPill = nearOverlay && setOverlayTemporarilyHidden(true);
        try {
            showTapRipple(x, y);
            Path path = new Path();
            path.moveTo(x, y);
            GestureDescription.StrokeDescription stroke = new GestureDescription.StrokeDescription(
                    path, 0, Math.max(40, Math.min(2000, durationMs)));
            boolean ok = dispatchSync(new GestureDescription.Builder().addStroke(stroke).build(), active);
            if (hidPill) {
                try { Thread.sleep(50); } catch (InterruptedException ignored) {}
            }
            return ok;
        } finally {
            if (hidPill) setOverlayTemporarilyHidden(false);
        }
    }

    public boolean doubleTap(float x, float y) {
        return doubleTap(x, y, () -> true);
    }

    boolean doubleTap(float x, float y, BooleanSupplier active) {
        if (!active.getAsBoolean()) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false;
        if (!tap(x, y, 42L, active)) return false;
        try { Thread.sleep(75); }
        catch (InterruptedException ex) { Thread.currentThread().interrupt(); return false; }
        return tap(x, y, 42L, active);
    }

    public boolean swipe(float x1, float y1, float x2, float y2, long durationMs) {
        return swipe(x1, y1, x2, y2, durationMs, () -> true);
    }

    boolean swipe(float x1, float y1, float x2, float y2, long durationMs, BooleanSupplier active) {
        if (!active.getAsBoolean()) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false;
        boolean hidPill = (isPointNearOverlay(x1, y1) || isPointNearOverlay(x2, y2)) && setOverlayTemporarilyHidden(true);
        try {
            showTapRipple(x1, y1);
            Path path = new Path();
            path.moveTo(x1, y1);
            path.lineTo(x2, y2);
            GestureDescription.StrokeDescription stroke = new GestureDescription.StrokeDescription(
                    path, 0, Math.max(120, Math.min(2000, durationMs)));
            return dispatchSync(new GestureDescription.Builder().addStroke(stroke).build(), active);
        } finally {
            if (hidPill) setOverlayTemporarilyHidden(false);
        }
    }

    // A queued tap can outlive the voice turn, especially when the UI thread is busy.
    private boolean dispatchSync(GestureDescription gesture, BooleanSupplier active) {
        CountDownLatch latch = new CountDownLatch(1);
        AtomicBoolean ok = new AtomicBoolean();
        long deadline = android.os.SystemClock.elapsedRealtime() + 750;
        Runnable dispatch = () -> {
            try {
                if (!active.getAsBoolean() || android.os.SystemClock.elapsedRealtime() >= deadline) {
                    latch.countDown();
                    return;
                }
                boolean started = dispatchGesture(gesture, new GestureResultCallback() {
                    @Override public void onCompleted(GestureDescription d) { ok.set(true); latch.countDown(); }
                    @Override public void onCancelled(GestureDescription d) { latch.countDown(); }
                }, null);
                if (!started) latch.countDown();
            } catch (RuntimeException t) {
                latch.countDown();
            }
        };
        if (!mainHandler.post(dispatch)) return false;
        try {
            // A successful submit can itself change the window. Verify the result on the worker.
            return latch.await(3000, TimeUnit.MILLISECONDS) && ok.get();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        } finally {
            mainHandler.removeCallbacks(dispatch);
        }
    }

    private boolean setClipboardOnMainThread(String text, BooleanSupplier active) {
        CountDownLatch latch = new CountDownLatch(1);
        AtomicBoolean ok = new AtomicBoolean();
        long deadline = android.os.SystemClock.elapsedRealtime() + 1200;
        Runnable publish = () -> {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null && active.getAsBoolean() && android.os.SystemClock.elapsedRealtime() < deadline) {
                    cm.setPrimaryClip(ClipData.newPlainText("agent_input", text));
                    ok.set(true);
                }
            } catch (RuntimeException ignored) {
            } finally {
                latch.countDown();
            }
        };
        if (!mainHandler.post(publish)) return false;
        try {
            return latch.await(1200, TimeUnit.MILLISECONDS) && ok.get() && active.getAsBoolean();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        } finally {
            mainHandler.removeCallbacks(publish);
        }
    }

    private static boolean matchesLandedText(String expected, String actual) {
        if (expected == null || actual == null) return false;
        String exp = expected.trim();
        String val = actual.trim();
        if (exp.isEmpty()) return false;
        if (exp.equals(val)) return true;
        String cleanVal = val.replaceAll("[\\u200B-\\u200D\\uFEFF]", "").replaceAll("[,，;；\\s]+$", "").trim();
        if (exp.equals(cleanVal)) return true;
        // 手机号码/数字输入容错：兼容全品牌短信「收信人」框格式（空格、短横线、括号、+86、逗号、前缀）
        if (exp.matches("[+0-9\\s\\-()]{5,24}")) {
            String expDigits = exp.replaceAll("[^0-9]", "");
            String valDigits = val.replaceAll("[^0-9]", "");
            if (!expDigits.isEmpty() && !valDigits.isEmpty()) {
                if (valDigits.equals(expDigits) || valDigits.endsWith(expDigits)) return true;
                if (valDigits.length() >= 7 && expDigits.endsWith(valDigits)) return true;
            }
        }
        return false;
    }

    private static boolean didTextLand(AccessibilityNodeInfo node, String expected) {
        if (node == null || expected == null || expected.isEmpty()) return false;
        try {
            if (!node.refresh() || node.isPassword() || !node.isVisibleToUser()) return false;
            return matchesLandedText(expected, fieldValue(node));
        } catch (Throwable t) {
            return false;
        }
    }

    private boolean screenShowsPhoneChip(String expected) {
        if (expected == null) return false;
        String exp = expected.trim();
        if (!exp.matches("[+0-9\\s\\-]{7,24}")) return false;
        String expDigits = exp.replaceAll("[^0-9]", "");
        if (expDigits.length() < 7) return false;
        try {
            JSONObject cur = captureScreenState(false);
            JSONArray nodes = cur.optJSONArray("nodes");
            if (nodes == null) return false;
            for (int i = 0; i < nodes.length(); i++) {
                String t = nodes.optJSONObject(i).optString("t", "");
                if (t.isEmpty()) continue;
                String d = t.replaceAll("[^0-9]", "");
                if (d.contains(expDigits)) return true;
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private AccessibilityNodeInfo findEditableAcrossWindows(float tapX, float tapY, boolean focusedOnly) {
        // 0. Service-level findFocus(FOCUS_INPUT) queries WindowManager directly with ZERO tree-depth limit!
        //    Accept ANY non-IME focused input node even if WeChat/obfuscated views report isEditable() == false!
        try {
            AccessibilityNodeInfo directFocus = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (directFocus != null) {
                if (!isImePackage(directFocus.getPackageName()) && directFocus.isVisibleToUser()) {
                    return directFocus;
                }
                try { directFocus.recycle(); } catch (Throwable ignored) {}
            }
        } catch (Throwable ignored) {}

        List<AccessibilityNodeInfo> roots = new ArrayList<>();
        try {
            AccessibilityNodeInfo active = getRootInActiveWindow();
            if (active != null) roots.add(active);
        } catch (Throwable ignored) {}
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try {
                List<AccessibilityWindowInfo> wins = getWindows();
                if (wins != null) {
                    for (AccessibilityWindowInfo w : wins) {
                        if (w == null) continue;
                        int type = w.getType();
                        if (type == AccessibilityWindowInfo.TYPE_INPUT_METHOD
                                || type == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY
                                || type == AccessibilityWindowInfo.TYPE_SYSTEM) {
                            continue;
                        }
                        AccessibilityNodeInfo r = w.getRoot();
                        if (r != null) roots.add(r);
                    }
                }
            } catch (Throwable ignored) {}
        }

        AccessibilityNodeInfo best = null;
        try {
            // 1. Prefer already-focused input node (even if custom/obfuscated View reports isEditable() == false!)
            for (AccessibilityNodeInfo r : roots) {
                AccessibilityNodeInfo f = r.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
                if (f != null) {
                    if (!isImePackage(f.getPackageName()) && f.isVisibleToUser()) {
                        best = f;
                        break;
                    }
                    try { f.recycle(); } catch (Throwable ignored) {}
                }
            }
            if (best != null || focusedOnly) {
                return best;
            }
            // 2. If tap coordinates given, prefer visible editable node containing or nearest to (tapX, tapY)
            if (tapX > 0 && tapY > 0) {
                for (AccessibilityNodeInfo r : roots) {
                    AccessibilityNodeInfo hit = findEditableNearPoint(r, tapX, tapY, 0);
                    if (hit != null) {
                        best = hit;
                        break;
                    }
                }
            }
            // 3. Fallback: first visible editable node in app windows
            if (best == null) {
                for (AccessibilityNodeInfo r : roots) {
                    AccessibilityNodeInfo hit = findFirstEditable(r, 0);
                    if (hit != null) {
                        best = hit;
                        break;
                    }
                }
            }
            // 4. Last-resort node-at-point fallback for obfuscated search bars (e.g. WeChat FTSMainUI!)
            if (best == null && tapX > 0 && tapY > 0) {
                for (AccessibilityNodeInfo r : roots) {
                    AccessibilityNodeInfo hit = findSmallestNodeAtPoint(r, tapX, tapY, 0);
                    if (hit != null) {
                        best = hit;
                        break;
                    }
                }
            }
            return best;
        } finally {
            for (AccessibilityNodeInfo r : roots) {
                try { r.recycle(); } catch (Throwable ignored) {}
            }
        }
    }

    private AccessibilityNodeInfo findSmallestNodeAtPoint(AccessibilityNodeInfo node, float x, float y, int depth) {
        if (node == null || depth > 48 || !node.isVisibleToUser()) return null;
        Rect r = new Rect();
        node.getBoundsInScreen(r);
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
        AccessibilityNodeInfo bestChild = null;
        int n = node.getChildCount();
        for (int i = 0; i < n; i++) {
            AccessibilityNodeInfo c = node.getChild(i);
            if (c == null) continue;
            try {
                AccessibilityNodeInfo sub = findSmallestNodeAtPoint(c, x, y, depth + 1);
                if (sub != null) {
                    if (bestChild != null) try { bestChild.recycle(); } catch (Throwable ignored) {}
                    bestChild = sub;
                }
            } finally {
                try { c.recycle(); } catch (Throwable ignored) {}
            }
        }
        if (bestChild != null) return bestChild;
        if (node.isClickable() || node.isFocusable() || isNodeEditable(node)) {
            return AccessibilityNodeInfo.obtain(node);
        }
        return null;
    }

    /**
     * Universal Tier-4 fallback for obfuscated inputs (WeChat FTS search / custom XWeb / Flutter):
     * copies text to clipboard on main thread, long-presses the input box to open Android/WeChat's
     * native floating menu, and taps "粘贴" / "Paste"!
     */
    private boolean tryLongPressAndPaste(String text, float x, float y, String pkg, BooleanSupplier active) {
        if (x <= 0f || y <= 0f) return false;
        if (!setClipboardOnMainThread(text, active)) return false;
        try { Thread.sleep(60); } catch (InterruptedException ignored) {}
        if (!active.getAsBoolean() || !pkg.equals(captureScreenState(false).optString("packageName")) || !tap(x, y, 680L, active)) return false;
        try { Thread.sleep(380); } catch (InterruptedException ignored) {}
        return active.getAsBoolean() && pkg.equals(captureScreenState(false).optString("packageName")) && clickPastePopupButton(pkg, active);
    }

    private boolean clickPastePopupButton(String pkg, BooleanSupplier live) {
        List<AccessibilityNodeInfo> roots = new ArrayList<>();
        try {
            AccessibilityNodeInfo active = getRootInActiveWindow();
            if (active != null) roots.add(active);
        } catch (Throwable ignored) {}
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try {
                List<AccessibilityWindowInfo> wins = getWindows();
                if (wins != null) {
                    for (AccessibilityWindowInfo w : wins) {
                        if (w == null || w.getType() == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY) continue;
                        AccessibilityNodeInfo r = w.getRoot();
                        if (r != null) roots.add(r);
                    }
                }
            } catch (Throwable ignored) {}
        }
        try {
            for (AccessibilityNodeInfo r : roots) {
                if (!live.getAsBoolean() || !pkg.equals(String.valueOf(r.getPackageName()))) continue;
                AccessibilityNodeInfo pasteNode = findPasteNode(r, 0);
                if (pasteNode != null) {
                    try {
                        Rect b = new Rect();
                        pasteNode.getBoundsInScreen(b);
                        if (!live.getAsBoolean()) return false;
                        boolean clicked = pasteNode.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                        if (!clicked && live.getAsBoolean() && b.width() > 4 && b.height() > 4) {
                            clicked = tap((b.left + b.right) / 2f, (b.top + b.bottom) / 2f, 50L, live);
                        }
                        if (clicked) {
                            try { Thread.sleep(140); } catch (InterruptedException ignored) {}
                            return true;
                        }
                    } finally {
                        try { pasteNode.recycle(); } catch (Throwable ignored) {}
                    }
                }
            }
        } finally {
            for (AccessibilityNodeInfo r : roots) {
                try { r.recycle(); } catch (Throwable ignored) {}
            }
        }
        return false;
    }

    private AccessibilityNodeInfo findPasteNode(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 24 || !node.isVisibleToUser()) return null;
        CharSequence t = node.getText();
        CharSequence d = node.getContentDescription();
        String s = (t != null && t.length() > 0 ? t.toString() : (d != null ? d.toString() : "")).replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
        if ("粘贴".equals(s) || "黏贴".equals(s) || "paste".equals(s)) {
            return AccessibilityNodeInfo.obtain(node);
        }
        int n = node.getChildCount();
        for (int i = 0; i < n; i++) {
            AccessibilityNodeInfo c = node.getChild(i);
            if (c == null) continue;
            try {
                AccessibilityNodeInfo found = findPasteNode(c, depth + 1);
                if (found != null) return found;
            } finally {
                try { c.recycle(); } catch (Throwable ignored) {}
            }
        }
        return null;
    }

    private AccessibilityNodeInfo findEditableNearPoint(AccessibilityNodeInfo node, float x, float y, int depth) {
        if (node == null || depth > 48) return null;
        if (node.isVisibleToUser() && isNodeEditable(node)) {
            Rect r = new Rect();
            node.getBoundsInScreen(r);
            int pad = dp(36);
            if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) {
                return AccessibilityNodeInfo.obtain(node);
            }
        }
        int n = node.getChildCount();
        for (int i = 0; i < n; i++) {
            AccessibilityNodeInfo c = node.getChild(i);
            if (c == null) continue;
            try {
                AccessibilityNodeInfo found = findEditableNearPoint(c, x, y, depth + 1);
                if (found != null) return found;
            } finally {
                try { c.recycle(); } catch (Throwable ignored) {}
            }
        }
        return null;
    }

    static final class ImeSnapshot {
        final boolean connected;
        final boolean password;
        final boolean isSearch;
        final int imeAction;
        final String draft;
        ImeSnapshot(boolean connected, boolean password, boolean isSearch, int imeAction, String draft) {
            this.connected = connected;
            this.password = password;
            this.isSearch = isSearch;
            this.imeAction = imeAction;
            this.draft = draft == null ? "" : draft;
        }
    }

    static boolean isPasswordInputType(int inputType) {
        int cls = inputType & android.text.InputType.TYPE_MASK_CLASS;
        int var = inputType & android.text.InputType.TYPE_MASK_VARIATION;
        if (cls == android.text.InputType.TYPE_CLASS_TEXT) {
            return var == android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
                    || var == android.text.InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                    || var == android.text.InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD;
        }
        if (cls == android.text.InputType.TYPE_CLASS_NUMBER) {
            return var == android.text.InputType.TYPE_NUMBER_VARIATION_PASSWORD;
        }
        return false;
    }

    private ImeSnapshot readLiveImeOnMain(String expectedPkg) {
        if (Build.VERSION.SDK_INT < 33 || expectedPkg == null || expectedPkg.isEmpty()) return null;
        try {
            InputMethod ime = getInputMethod();
            if (ime == null) return null;
            InputMethod.AccessibilityInputConnection ic = ime.getCurrentInputConnection();
            android.view.inputmethod.EditorInfo ei = ime.getCurrentInputEditorInfo();
            if (ic == null || ei == null || !expectedPkg.equals(ei.packageName)) return null;
            boolean pwd = isPasswordInputType(ei.inputType);
            int imeAct = ei.imeOptions & android.view.inputmethod.EditorInfo.IME_MASK_ACTION;
            String hint = (ei.hintText != null ? ei.hintText.toString() : "")
                    + " " + (ei.label != null ? ei.label.toString() : "");
            boolean isSearch = imeAct == android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH
                    || imeAct == android.view.inputmethod.EditorInfo.IME_ACTION_GO
                    || AgentRules.searchField(hint);
            String draft = "";
            try {
                android.view.inputmethod.SurroundingText st = ic.getSurroundingText(64, 64, 0);
                if (st != null && st.getText() != null) {
                    draft = st.getText().toString().trim();
                }
            } catch (Throwable ignored) {}
            return new ImeSnapshot(true, pwd, isSearch, imeAct, draft);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private ImeSnapshot inspectLiveIme(String expectedPkg) {
        if (Build.VERSION.SDK_INT < 33 || expectedPkg == null || expectedPkg.isEmpty()) return null;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return readLiveImeOnMain(expectedPkg);
        }
        final AtomicReference<ImeSnapshot> ref = new AtomicReference<>();
        final CountDownLatch done = new CountDownLatch(1);
        Runnable task = () -> {
            try {
                ref.set(readLiveImeOnMain(expectedPkg));
            } finally {
                done.countDown();
            }
        };
        mainHandler.post(task);
        try {
            if (done.await(900, TimeUnit.MILLISECONDS)) return ref.get();
        } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
        mainHandler.removeCallbacks(task);
        return null;
    }

    boolean isPeerVisibleInHeader(JSONObject state, String peer) {
        return state != null && showsPeer(state, peer);
    }

    /**
     * Tier-0 (Android 13+ / API 33+): System-level AccessibilityInputConnection.commitText()!
     * Writes directly into ANY focused input box (even WeChat FTSMainUI / MMEditText that exposes 0 Accessibility nodes!)
     * without needing EditText nodes, clipboard, or tapping soft keyboard keys!
     */
    private int commitViaIme(String text, String pkg, BooleanSupplier active) {
        if (Build.VERSION.SDK_INT < 33) return -1;
        final int[] action = { -1 };
        final CountDownLatch done = new CountDownLatch(1);
        Runnable commit = () -> {
            try {
                InputMethod ime = getInputMethod();
                if (ime == null) return;
                InputMethod.AccessibilityInputConnection ic = ime.getCurrentInputConnection();
                android.view.inputmethod.EditorInfo ei = ime.getCurrentInputEditorInfo();
                if (!active.getAsBoolean() || ic == null || ei == null || !pkg.equals(ei.packageName)) return;
                // Once dispatched, never retry the text via another input path.
                action[0] = ei.imeOptions & android.view.inputmethod.EditorInfo.IME_MASK_ACTION;
                ic.commitText(text, 1, null);
            } catch (Throwable ignored) {
                action[0] = -2;
            } finally {
                done.countDown();
            }
        };
        mainHandler.post(commit);
        try {
            if (done.await(1200, TimeUnit.MILLISECONDS)) return action[0];
        } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
        mainHandler.removeCallbacks(commit);
        return -2;
    }

    /** Reads system clipboard text safely on main thread (works when our app has window focus or on Android <= 9). */
    public String readClipboardText() {
        final AtomicReference<String> ref = new AtomicReference<>("");
        Runnable read = () -> {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                if (cm == null || !cm.hasPrimaryClip()) return;
                ClipData clip = cm.getPrimaryClip();
                if (clip == null || clip.getItemCount() <= 0) return;
                CharSequence cs = clip.getItemAt(0).coerceToText(this);
                if (cs == null) return;
                String s = cs.toString().trim();
                if (s.length() > 1500) s = s.substring(0, 1500);
                ref.set(s);
            } catch (Throwable ignored) {}
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            read.run();
            return ref.get();
        }
        final CountDownLatch done = new CountDownLatch(1);
        Runnable task = () -> {
            try { read.run(); } finally { done.countDown(); }
        };
        mainHandler.post(task);
        try { done.await(600, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
        mainHandler.removeCallbacks(task);
        return ref.get();
    }

    /**
     * System-level cross-app paste into ANY foreground app's input field without requiring background clipboard read:
     * Tier 1: AccessibilityNodeInfo.ACTION_PASTE -> Tier 2: Android 13+ Live IME paste -> Tier 3: Long-press + tap "粘贴".
     */
    public boolean pasteClipboardIntoField(float tapX, float tapY, boolean submit, boolean searching,
                                           BooleanSupplier active, String expectedPkg, String peer) {
        lastTypeDebug = "";
        lastPeerDiag = "";
        AccessibilityNodeInfo target = null;
        try {
            if (active == null || !active.getAsBoolean()) {
                lastTypeDebug = "inactive";
                return false;
            }
            JSONObject initialState = captureScreenState(false);
            String pkg = initialState.optString("packageName", "");
            if (pkg.isEmpty() || (expectedPkg != null && !expectedPkg.isEmpty() && !expectedPkg.equals(pkg))) {
                lastTypeDebug = "windowChanged";
                return false;
            }
            if (submit && !searching && peer != null && !peer.isEmpty() && !showsPeer(initialState, peer)) {
                lastTypeDebug = "recipientChanged";
                return false;
            }
            JSONArray initialNodes = initialState.optJSONArray("nodes");
            if (tapX > 0 && tapY > 0) {
                if (!tap(tapX, tapY, 45L, active)) {
                    lastTypeDebug = "focusTapFailed";
                    return false;
                }
                try { Thread.sleep(160); } catch (InterruptedException ignored) {}
            }
            if (!active.getAsBoolean()) {
                lastTypeDebug = "inactive";
                return false;
            }
            // Locate focused or near-point editable target
            AccessibilityNodeInfo focused = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (focused != null) {
                if (focused.isVisibleToUser() && isNodeEditable(focused)
                        && pkg.equals(String.valueOf(focused.getPackageName()))) {
                    target = focused;
                } else {
                    try { focused.recycle(); } catch (Throwable ignored) {}
                }
            }
            if (target == null && tapX > 0 && tapY > 0) {
                AccessibilityNodeInfo root = getRootInActiveWindow();
                if (root != null) {
                    try { target = findEditableNearPoint(root, tapX, tapY, 0); }
                    finally { try { root.recycle(); } catch (Throwable ignored) {} }
                }
            }
            boolean pasted = false;
            String landedText = "";
            int imeAction = 0;

            // Tier 1: Native Accessibility ACTION_PASTE
            if (target != null) {
                if (target.isPassword()) {
                    lastTypeDebug = "invalidTarget";
                    return false;
                }
                String before = fieldValue(target);
                target.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
                if (target.performAction(AccessibilityNodeInfo.ACTION_PASTE)) {
                    try { Thread.sleep(160); } catch (InterruptedException ignored) {}
                    target.refresh();
                    String after = fieldValue(target);
                    if (!after.isEmpty() && !after.equals(before)) {
                        pasted = true;
                        landedText = after;
                        lastTypeDebug = "pasteActionOK";
                    }
                }
            }

            // Tier 2: Android 13+ Live IME context-menu paste (works on opaque WebView/WeChat/Flutter inputs!)
            if (!pasted && Build.VERSION.SDK_INT >= 33 && active.getAsBoolean()) {
                ImeSnapshot beforeSnap = inspectLiveIme(pkg);
                if (beforeSnap != null && beforeSnap.connected) {
                    if (beforeSnap.password) {
                        lastTypeDebug = "invalidTarget";
                        return false;
                    }
                    imeAction = beforeSnap.imeAction;
                    final CountDownLatch done = new CountDownLatch(1);
                    final boolean[] dispatched = { false };
                    Runnable doPaste = () -> {
                        try {
                            InputMethod ime = getInputMethod();
                            if (ime == null) return;
                            InputMethod.AccessibilityInputConnection ic = ime.getCurrentInputConnection();
                            android.view.inputmethod.EditorInfo ei = ime.getCurrentInputEditorInfo();
                            if (ic != null && ei != null && pkg.equals(ei.packageName) && !isPasswordInputType(ei.inputType)) {
                                ic.performContextMenuAction(android.R.id.paste);
                                dispatched[0] = true;
                            }
                        } catch (Throwable ignored) {} finally { done.countDown(); }
                    };
                    mainHandler.post(doPaste);
                    try { done.await(900, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                    mainHandler.removeCallbacks(doPaste);
                    if (dispatched[0]) {
                        try { Thread.sleep(180); } catch (InterruptedException ignored) {}
                        ImeSnapshot afterSnap = inspectLiveIme(pkg);
                        if (afterSnap != null && !afterSnap.draft.isEmpty() && !afterSnap.draft.equals(beforeSnap.draft)) {
                            pasted = true;
                            landedText = afterSnap.draft;
                            imeAction = afterSnap.imeAction;
                            lastTypeDebug = "pasteImeOK";
                        } else if (target != null) {
                            target.refresh();
                            String after = fieldValue(target);
                            if (!after.isEmpty()) {
                                pasted = true;
                                landedText = after;
                                lastTypeDebug = "pasteImeNodeOK";
                            }
                        }
                    }
                }
            }

            // Tier 3: Universal Long-Press -> Tap "粘贴" popup button
            if (!pasted && active.getAsBoolean() && tapX > 0 && tapY > 0) {
                if (tap(tapX, tapY, 650L, active)) {
                    try { Thread.sleep(360); } catch (InterruptedException ignored) {}
                    if (active.getAsBoolean() && pkg.equals(captureScreenState(false).optString("packageName"))
                            && clickPastePopupButton(pkg, active)) {
                        try { Thread.sleep(160); } catch (InterruptedException ignored) {}
                        if (target != null) {
                            target.refresh();
                            landedText = fieldValue(target);
                        }
                        if (landedText.isEmpty()) {
                            ImeSnapshot afterSnap = inspectLiveIme(pkg);
                            if (afterSnap != null) landedText = afterSnap.draft;
                        }
                        pasted = true;
                        lastTypeDebug = "pastePopupOK";
                    }
                }
            }

            if (!pasted) {
                lastTypeDebug = "pasteUnconfirmed";
                return false;
            }
            if (!submit) {
                if (lastTypeDebug.isEmpty()) lastTypeDebug = "pasteVerified";
                return true;
            }
            String checkText = landedText.isEmpty() ? readClipboardText() : landedText;
            if (target != null) {
                return submitAndVerify(checkText, pkg, target, imeAction, searching, active, peer, initialNodes);
            }
            // Opaque IME target (e.g. WeChat MMEditText / WebView / Flutter with no Accessibility EditText node):
            // trigger visible submit button or live IME editor action and verify!
            JSONObject beforeSubmit = captureScreenState(false);
            if (!pkg.equals(beforeSubmit.optString("packageName"))) {
                lastTypeDebug = "windowChanged";
                return false;
            }
            int sh = beforeSubmit.optInt("screenHeight", 2400);
            JSONObject btn = findVisibleSubmitButton(beforeSubmit.optJSONArray("nodes"), sh, searching);
            boolean sent = false;
            if (btn != null) {
                sent = tap(btn.optInt("x"), btn.optInt("y"), 45L, active);
            } else {
                int[] rawPt = findRawSubmitPointInWindows(pkg, sh, searching);
                if (rawPt != null) sent = tap(rawPt[0], rawPt[1], 45L, active);
            }
            if (!sent && Build.VERSION.SDK_INT >= 33 && imeAction > 0) {
                final int actId = imeAction;
                final CountDownLatch done = new CountDownLatch(1);
                final boolean[] okIme = { false };
                Runnable sendIme = () -> {
                    try {
                        InputMethod ime = getInputMethod();
                        if (ime != null && ime.getCurrentInputConnection() != null) {
                            ime.getCurrentInputConnection().performEditorAction(actId);
                            okIme[0] = true;
                        }
                    } catch (Throwable ignored) {} finally { done.countDown(); }
                };
                mainHandler.post(sendIme);
                try { done.await(800, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                mainHandler.removeCallbacks(sendIme);
                sent = okIme[0];
            }
            if (!sent) {
                lastTypeDebug = "pasteNoSubmitControl";
                return false;
            }
            int beforeHits = checkText.isEmpty() ? 0 : occurrenceCount(initialNodes, checkText);
            for (int r = 0; r < 6; r++) {
                try { Thread.sleep(160); } catch (InterruptedException ignored) {}
                if (!active.getAsBoolean()) return false;
                JSONObject after = captureScreenState(false);
                if (!pkg.equals(after.optString("packageName"))) {
                    lastTypeDebug = "pasteSubmitNavigated";
                    return true;
                }
                if (searching && hasLiveSearchResults(initialNodes, after.optJSONArray("nodes"), checkText)) {
                    lastTypeDebug = "pasteSearchResultsVisible";
                    return true;
                }
                if (!checkText.isEmpty() && occurrenceCount(after.optJSONArray("nodes"), checkText) > beforeHits) {
                    lastTypeDebug = "pasteOutgoingVisible";
                    return true;
                }
                if (Build.VERSION.SDK_INT >= 33) {
                    ImeSnapshot postSnap = inspectLiveIme(pkg);
                    if (postSnap != null && postSnap.draft.isEmpty()) {
                        lastTypeDebug = "pasteImeCleared";
                        return true;
                    }
                }
            }
            lastTypeDebug = "pasteSubmitUnconfirmed";
            return false;
        } catch (Throwable t) {
            lastTypeDebug = "pasteErr:" + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
            return false;
        } finally {
            if (target != null) try { target.recycle(); } catch (Throwable ignored) {}
        }
    }

    public boolean typeText(String text, float tapX, float tapY, boolean submit) {
        return typeText(text, tapX, tapY, submit, false, () -> true);
    }

    public boolean typeText(String text, float tapX, float tapY, boolean submit,
                            boolean searching, BooleanSupplier active) {
        return typeText(text, tapX, tapY, submit, searching, active, "", "");
    }

    static String normalizePeerToken(String s) {
        if (s == null || s.isEmpty()) return "";
        String nfkc = java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFKC);
        StringBuilder sb = new StringBuilder(nfkc.length());
        for (int i = 0; i < nfkc.length(); ) {
            int cp = nfkc.codePointAt(i);
            i += Character.charCount(cp);
            if (cp >= 0x1F1E6 && cp <= 0x1F1FF) sb.append((char) ('a' + (cp - 0x1F1E6)));
            else if (cp >= 0x1F130 && cp <= 0x1F149) sb.append((char) ('a' + (cp - 0x1F130)));
            else if (cp >= 0x1F150 && cp <= 0x1F169) sb.append((char) ('a' + (cp - 0x1F150)));
            else if (cp >= 0x1F170 && cp <= 0x1F189) sb.append((char) ('a' + (cp - 0x1F170)));
            else if (cp >= 0x24B6 && cp <= 0x24CF) sb.append((char) ('a' + (cp - 0x24B6)));
            else if (cp >= 0x24D0 && cp <= 0x24E9) sb.append((char) ('a' + (cp - 0x24D0)));
            else sb.appendCodePoint(cp);
        }
        return sb.toString()
                .replaceAll("[\\s\\-_·•()（）\\[\\]【】.,，。!！?？:：;；/\\\\'\"“”「」\\u200B-\\u200D\\uFEFF]+", "")
                .toLowerCase(Locale.ROOT);
    }

    static boolean peerLabelMatches(String rawLabel, String rawPeer) {
        if (rawLabel == null || rawPeer == null) return false;
        String t = rawLabel.trim();
        String peerTrim = rawPeer.trim();
        if (t.isEmpty() || peerTrim.isEmpty()) return false;
        boolean isPhonePeer = peerTrim.matches("[+0-9\\s\\-()]{7,24}");
        if (isPhonePeer) {
            String peerDigits = peerTrim.replaceAll("[^0-9]", "");
            if (peerDigits.length() >= 7) {
                String tDigits = t.replaceAll("[^0-9]", "");
                if (!tDigits.isEmpty() && (tDigits.contains(peerDigits) || (tDigits.length() >= 7 && peerDigits.endsWith(tDigits)))) {
                    return true;
                }
            }
        }
        String tLow = t.toLowerCase(Locale.ROOT);
        String peerLow = peerTrim.toLowerCase(Locale.ROOT);
        if (tLow.equals(peerLow)
                || tLow.startsWith(peerLow + "(")
                || tLow.startsWith(peerLow + "（")
                || (peerLow.length() >= 2 && tLow.contains(peerLow))) {
            return true;
        }
        // 归一化去除空格/连字符/零宽字符（如语音识别 "c c y e r c o d e尹俊星" 匹配 "cc-YerCode尹聚鑫"）
        String normT = normalizePeerToken(t);
        String normP = normalizePeerToken(peerTrim);
        if (normT.isEmpty() || normP.isEmpty()) return false;
        if (normT.equals(normP) || (normP.length() >= 2 && normT.contains(normP))) return true;
        // 共享 >= 4 字符的英文/数字标识段（处理语音把中文名听错但英文 ID 完全一致的情况，如 ccyercode）
        String asciiP = normP.replaceAll("[^a-z0-9]+", "");
        String asciiT = normT.replaceAll("[^a-z0-9]+", "");
        if (asciiP.length() >= 4 && asciiT.length() >= 4
                && (asciiT.contains(asciiP) || asciiP.contains(asciiT))) {
            return true;
        }
        // 中文联系人名 >= 3 字且仅 1 字语音同音误差（且非系统通用标题）
        if (normP.length() >= 3 && normT.length() >= 3 && Math.abs(normP.length() - normT.length()) <= 1
                && !normT.matches("微信|通讯录|发现|聊天信息|消息列表|搜索|更多|返回")) {
            int same = 0;
            int minL = Math.min(normP.length(), normT.length());
            for (int i = 0; i < minL; i++) {
                if (normP.charAt(i) == normT.charAt(i)) same++;
            }
            if (same >= Math.max(normP.length(), normT.length()) - 1) return true;
        }
        return false;
    }

    private boolean showsPeer(JSONObject state, String peer) {
        if (peer == null || peer.isEmpty()) {
            lastPeerDiag = "";
            return true;
        }
        JSONArray nodes = state == null ? null : state.optJSONArray("nodes");
        int[] sz = getRealScreenSize();
        String peerTrim = peer.trim();
        boolean isPhonePeer = peerTrim.matches("[+0-9\\s\\-()]{7,24}");
        // 支持分屏/小窗/折叠屏展开：以当前窗口最小可见非输入节点 y 作为基准，绝不被底部虚拟输入框(e=1)带偏！
        int minNodeY = Integer.MAX_VALUE;
        int maxNodeY = 0;
        for (int i = 0; nodes != null && i < nodes.length(); ++i) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null || n.has("imeActive") || (!isPhonePeer && n.has("e"))) continue;
            int ny = n.optInt("y", 0);
            if (ny > 0 && ny < minNodeY) minNodeY = ny;
            if (ny > maxNodeY) maxNodeY = ny;
        }
        int baseTopY = (minNodeY < Integer.MAX_VALUE && minNodeY > Math.round(sz[1] * 0.25f)) ? minNodeY : 0;
        int winH = (maxNodeY > baseTopY + dp(120)) ? (maxNodeY - baseTopY) : sz[1];
        int headerSpan = isPhonePeer
                ? Math.max(getStatusBarHeight() + dp(160), Math.round(winH * 0.28f))
                : Math.max(getStatusBarHeight() + dp(150), Math.round(winH * 0.24f));
        int maxHeaderY = baseTopY + headerSpan;
        StringBuilder topHeaders = new StringBuilder();
        int headerCount = 0;
        for (int i = 0; nodes != null && i < nodes.length(); ++i) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null) continue;
            int ny = n.optInt("y", 0);
            if (ny <= 0 || ny > maxHeaderY) continue;
            if (!isPhonePeer && n.has("e")) continue;
            String t = n.optString("t").trim();
            String d = n.optString("d").trim();
            if (!t.isEmpty() && headerCount < 8) {
                if (topHeaders.length() > 0) topHeaders.append('|');
                topHeaders.append(t).append('@').append(ny);
                headerCount++;
            }
            if (peerLabelMatches(t, peerTrim) || peerLabelMatches(d, peerTrim)) {
                lastPeerDiag = "matched=" + (!t.isEmpty() ? t : d);
                return true;
            }
        }
        // 折叠屏平行视界/多窗口无上限原始节点兜底：不依赖 380 节点截断，直接遍历同包名所有应用窗口顶部文字
        String pkg = state == null ? "" : state.optString("packageName", "");
        if (!pkg.isEmpty() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try {
                List<AccessibilityWindowInfo> wins = getWindows();
                if (wins != null) {
                    for (AccessibilityWindowInfo w : wins) {
                        if (w == null || w.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
                        AccessibilityNodeInfo root = w.getRoot();
                        if (root == null) continue;
                        try {
                            if (!pkg.equals(String.valueOf(root.getPackageName()))) continue;
                            Rect wb = new Rect();
                            w.getBoundsInScreen(wb);
                            int wMaxY = wb.top + Math.max(dp(160), Math.round(Math.max(wb.height(), sz[1]) * 0.25f));
                            String hit = scanRawHeaderForPeer(root, peerTrim, isPhonePeer, wMaxY, topHeaders, 0);
                            if (hit != null) {
                                lastPeerDiag = "matchedRaw=" + hit;
                                return true;
                            }
                        } finally {
                            try { root.recycle(); } catch (Throwable ignored) {}
                        }
                    }
                }
            } catch (Throwable ignored) {}
        }
        lastPeerDiag = "peer=" + peerTrim + ",maxY=" + maxHeaderY + ",top=[" + topHeaders + "]";
        return false;
    }

    private String scanRawHeaderForPeer(AccessibilityNodeInfo node, String peer, boolean isPhonePeer,
                                        int maxY, StringBuilder diagHeaders, int depth) {
        if (node == null || depth > 42 || !node.isVisibleToUser()) return null;
        if (!isPhonePeer && isNodeEditable(node)) return null;
        Rect r = new Rect();
        node.getBoundsInScreen(r);
        int cy = (r.top + r.bottom) / 2;
        if (cy > 0 && cy <= maxY) {
            String t = node.getText() == null ? "" : node.getText().toString().trim();
            String d = node.getContentDescription() == null ? "" : node.getContentDescription().toString().trim();
            if (!t.isEmpty() && diagHeaders.length() < 160) {
                if (diagHeaders.length() > 0) diagHeaders.append('|');
                diagHeaders.append(t).append('@').append(cy);
            }
            if (peerLabelMatches(t, peer)) return t;
            if (peerLabelMatches(d, peer)) return d;
        }
        int n = node.getChildCount();
        for (int i = 0; i < n; i++) {
            AccessibilityNodeInfo c = node.getChild(i);
            if (c == null) continue;
            try {
                String hit = scanRawHeaderForPeer(c, peer, isPhonePeer, maxY, diagHeaders, depth + 1);
                if (hit != null) return hit;
            } finally {
                try { c.recycle(); } catch (Throwable ignored) {}
            }
        }
        return null;
    }

    boolean typeText(String text, float tapX, float tapY, boolean submit, boolean searching,
                     BooleanSupplier active, String expectedPackage, String peer) {
        lastTypeDebug = "";
        if (text == null || (submit && text.trim().isEmpty())) return false;
        AccessibilityNodeInfo target = null;
        try {
            JSONObject initial = captureScreenState(false);
            JSONArray initialNodes = initial.optJSONArray("nodes");
            String initialLabels = screenLabels(initialNodes);
            String pkg = initial.optString("packageName", "");
            if ((!expectedPackage.isEmpty() && !expectedPackage.equals(pkg)) || !showsPeer(initial, peer)) {
                lastTypeDebug = "recipientChanged";
                return false;
            }
            if (pkg.isEmpty() || !active.getAsBoolean() || (submit && getPackageName().equals(pkg))) {
                lastTypeDebug = "targetUnavailable";
                return false;
            }
            // Check if an editable field is ALREADY focused (avoid redundant tap that pops up WeChat's paste toolbar!)
            AccessibilityNodeInfo focused = findEditableAcrossWindows(tapX, tapY, true);
            ImeSnapshot imeSnap = (focused == null && Build.VERSION.SDK_INT >= 33) ? inspectLiveIme(pkg) : null;
            boolean needTap = (tapX > 0 && tapY > 0);
            if (focused != null) {
                if (!needTap) {
                    target = focused;
                } else {
                    Rect r = new Rect();
                    focused.getBoundsInScreen(r);
                    int pad = dp(48);
                    if (tapX >= r.left - pad && tapX <= r.right + pad && tapY >= r.top - pad && tapY <= r.bottom + pad) {
                        target = focused;
                        needTap = false;
                    } else {
                        try { focused.recycle(); } catch (Throwable ignored) {}
                    }
                }
            } else if (imeSnap != null && imeSnap.connected && !imeSnap.password
                    && (tapX <= 0 || tapY <= 0 || imeSnap.isSearch == searching)) {
                // 微信搜索框 / 隐藏输入框已通过系统 InputMethod 聚焦，免去盲点坐标导致失焦
                needTap = false;
            }

            if (needTap) {
                if (!active.getAsBoolean() || !tap(tapX, tapY, 50L, active)) return false;
                try { Thread.sleep(280); } catch (InterruptedException ignored) {}
            }
            if (target == null) {
                target = findEditableAcrossWindows(tapX, tapY, false);
            }
            if (target == null && Build.VERSION.SDK_INT >= 33) {
                imeSnap = inspectLiveIme(pkg);
            }
            // In WeChat/QQ chat voice-input mode ("按住 说话"), no EditText exists until tapping "切换到键盘"!
            if (target == null && (imeSnap == null || !imeSnap.connected) && !searching && active.getAsBoolean()
                    && trySwitchChatVoiceToKeyboard(active)) {
                try { Thread.sleep(360); } catch (InterruptedException ignored) {}
                target = findEditableAcrossWindows(0, 0, false);
                if (target == null && Build.VERSION.SDK_INT >= 33) imeSnap = inspectLiveIme(pkg);
            }
            // Some OEMs/WeChat builds hide EditText focus until the bottom chat input bar is explicitly tapped.
            if (target == null && (imeSnap == null || !imeSnap.connected) && !searching && tapX <= 0 && tapY <= 0
                    && active.getAsBoolean() && tryTapBottomChatInput(active)) {
                try { Thread.sleep(320); } catch (InterruptedException ignored) {}
                target = findEditableAcrossWindows(0, 0, false);
                if (target == null && Build.VERSION.SDK_INT >= 33) imeSnap = inspectLiveIme(pkg);
            }
            JSONObject inputPage = captureScreenState(false);
            if (!active.getAsBoolean() || !pkg.equals(inputPage.optString("packageName"))
                    || initial.optInt("windowId", -1) != inputPage.optInt("windowId", -1)
                    || !showsPeer(inputPage, peer)) return false;
            if (target != null) {
                if (!pkg.equals(String.valueOf(target.getPackageName())) || target.isPassword() || !target.isEnabled()) {
                    lastTypeDebug = "invalidTarget";
                    return false;
                }
                String hint = String.valueOf(target.getHintText()) + String.valueOf(target.getContentDescription());
                boolean searchBox = AgentRules.searchField(hint + " " + target.getViewIdResourceName()
                        + (target.isShowingHintText() ? " " + target.getText() : ""));
                Rect bounds = new Rect();
                target.getBoundsInScreen(bounds);
                if (searching && !searchBox) {
                    JSONObject current = captureScreenState(false);
                    if (!pkg.equals(current.optString("packageName")) || target.getWindowId() != current.optInt("windowId", -1)
                            || nearbySubmit(current.optJSONArray("nodes"), bounds.centerY(), true) == null
                            || !fieldValue(target).isEmpty()) {
                        lastTypeDebug = "notSearchBox";
                        return false;
                    }
                }
                searching |= searchBox;
                if (submit && tapX > 0 && tapY > 0 && !needTap &&
                        !bounds.contains(Math.round(tapX), Math.round(tapY))) return false;
                if (!searching && !fieldValue(target).isEmpty()) {
                    if (matchesLandedText(text, fieldValue(target))) {
                        return !submit || submitAndVerify(text, pkg, target, 0, false, active, peer, initialNodes);
                    }
                    boolean ownLeftover = pkg.equals(lastOwnImeDraftPkg)
                            && matchesLandedText(lastOwnImeDraft, fieldValue(target));
                    if (!ownLeftover) {
                        lastTypeDebug = "draftConflict";
                        return false;
                    }
                    // 上一轮由本服务写入且未发出的残留草稿：清空后按新指令重填，而不是中止
                    Bundle clearArgs = new Bundle();
                    clearArgs.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "");
                    target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, clearArgs);
                    try { Thread.sleep(90); } catch (InterruptedException ignored) {}
                    lastOwnImeDraft = "";
                }
            }
            if (target == null && (submit || searching)) {
                // 微信 FTSMainUI 搜索框 / MMEditText 聊天框隐藏无障碍节点时，通过系统 InputMethod 实时核验包名、非密码、草稿后再输入与校验提交！
                if (imeSnap != null && imeSnap.connected) {
                    return typeViaOpaqueIme(text, pkg, submit, searching, active, peer, imeSnap, initialNodes, initialLabels);
                }
                lastTypeDebug = "targetUnconfirmed(noIme)";
                return false;
            }
            boolean useIme = target == null || (target.isFocused() && fieldValue(target).isEmpty());
            int action = useIme ? commitViaIme(text, pkg, active) : -1;
            if (action == -2) { lastTypeDebug = "imeUnconfirmed"; return false; }
            if (action >= 0) {
                if (target == null) {
                    try { Thread.sleep(150); } catch (InterruptedException ignored) {}
                    target = findEditableAcrossWindows(tapX, tapY, true);
                }
                if (submit) return submitAndVerify(text, pkg, target, action, searching, active, peer, initialNodes);
                try { Thread.sleep(150); } catch (InterruptedException ignored) {}
                boolean landed = target != null && didTextLand(target, text);
                if (!landed) {
                    // 三星/OPPO/vivo/Google Messages 在输入收信人时可能动态切换焦点到子输入框，重取当前焦点节点再校验
                    AccessibilityNodeInfo refocused = findEditableAcrossWindows(tapX, tapY, true);
                    if (refocused != null) {
                        if (didTextLand(refocused, text)) {
                            landed = true;
                        } else if (target == null) {
                            target = refocused;
                        }
                    }
                }
                if (!landed && screenShowsPhoneChip(text)) {
                    lastTypeDebug = "inputChipVerified";
                    return true;
                }
                if (landed) {
                    lastTypeDebug = "inputVerified";
                    lastOwnImeDraft = text;
                    lastOwnImeDraftPkg = pkg;
                    return true;
                }
                String observed = target != null ? fieldValue(target) : "";
                if (!observed.isEmpty()) {
                    lastTypeDebug = "inputUnconfirmed(val=" + (observed.length() > 24 ? observed.substring(0, 24) : observed) + ")";
                    return false;
                }
                // IME 静默未落字（输入框仍为空）：继续回落到 ACTION_SET_TEXT / 剪贴板粘贴兜底，不直接放弃！
                lastTypeDebug = "imeEmptyFallback";
            }
            if (!active.getAsBoolean()) return false;
            if (target == null) {
                // Even if Accessibility exposes ZERO nodes for the input box, try universal long-press -> "粘贴"!
                if (tapX > 0 && tapY > 0 && tryLongPressAndPaste(text, tapX, tapY, pkg, active)) {
                    target = findEditableAcrossWindows(tapX, tapY, true);
                    lastTypeDebug = "pasteUnconfirmed";
                    return target != null && didTextLand(target, text);
                }
                lastTypeDebug = "noEditableFound";
                return false;
            }

            Rect targetBounds = new Rect();
            target.getBoundsInScreen(targetBounds);
            float boxX = tapX > 0 ? tapX : (targetBounds.left + targetBounds.right) / 2f;
            float boxY = tapY > 0 ? tapY : (targetBounds.top + targetBounds.bottom) / 2f;

            if (!target.isFocused()) {
                if (!active.getAsBoolean() || !target.refresh() || !target.isVisibleToUser()) return false;
                target.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
                try { Thread.sleep(60); } catch (InterruptedException ignored) {}
            }

            // 1. Try standard ACTION_SET_TEXT and VERIFY text actually landed (WeChat MMEditText often ignores it!)
            Bundle args = new Bundle();
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
            if (!active.getAsBoolean() || !target.refresh() || !target.isVisibleToUser()) return false;
            boolean ok = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
            if (ok && !text.isEmpty()) {
                try { Thread.sleep(70); } catch (InterruptedException ignored) {}
                if (!didTextLand(target, text)) {
                    ok = false;
                } else {
                    lastTypeDebug = "setTextOK";
                }
            } else if (ok) {
                lastTypeDebug = "setTextOK";
            }

            // 2. Reliable Clipboard + ACTION_PASTE fallback (runs ClipboardManager on Main Looper!)
            if (!ok && active.getAsBoolean()) {
                if (setClipboardOnMainThread(text, active)) {
                    try { Thread.sleep(55); } catch (InterruptedException ignored) {}
                    if (!target.isFocused()) {
                        if (!active.getAsBoolean() || !target.refresh() || !target.isVisibleToUser()) return false;
                        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
                        try { Thread.sleep(50); } catch (InterruptedException ignored) {}
                    }
                    CharSequence existing = target.getText();
                    CharSequence hint = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? target.getHintText() : null;
                    if (existing != null && existing.length() > 0 && (hint == null || !existing.toString().equals(hint.toString()))) {
                        Bundle sel = new Bundle();
                        sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0);
                        sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, existing.length());
                        if (!active.getAsBoolean() || !target.refresh() || !target.isVisibleToUser()) return false;
                        target.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel);
                    }
                    if (!active.getAsBoolean() || !target.refresh() || !target.isVisibleToUser()) return false;
                    boolean pasted = target.performAction(AccessibilityNodeInfo.ACTION_PASTE);
                    try { Thread.sleep(85); } catch (InterruptedException ignored) {}
                    ok = didTextLand(target, text);
                    if (pasted && !ok) { lastTypeDebug = "pasteUnconfirmed"; return false; }
                    if (ok) lastTypeDebug = "pasteOK";
                    // 3. Retry with ACTION_CLICK + focus + SET_TEXT/PASTE
                    if (!ok) {
                        if (!active.getAsBoolean() || !target.refresh() || !target.isVisibleToUser()) return false;
                        target.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                        if (!active.getAsBoolean() || !target.refresh() || !target.isVisibleToUser()) return false;
                        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
                        try { Thread.sleep(100); } catch (InterruptedException ignored) {}
                        if (!active.getAsBoolean() || !target.refresh() || !target.isVisibleToUser()) return false;
                        target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
                        try { Thread.sleep(70); } catch (InterruptedException ignored) {}
                        if (!didTextLand(target, text)) {
                            if (!active.getAsBoolean() || !target.refresh() || !target.isVisibleToUser()) return false;
                            target.performAction(AccessibilityNodeInfo.ACTION_PASTE);
                            try { Thread.sleep(85); } catch (InterruptedException ignored) {}
                        }
                        ok = didTextLand(target, text);
                        if (ok) lastTypeDebug = "retryOK";
                    }
                } else {
                    lastTypeDebug = "clipboardBlocked";
                }
            }

            // 4. Universal Long-Press -> Tap "粘贴" fallback when WeChat/obfuscated View blocks both SET_TEXT & ACTION_PASTE!
            if (!ok && active.getAsBoolean() && boxX > 0 && boxY > 0) {
                if (tryLongPressAndPaste(text, boxX, boxY, pkg, active)) {
                    ok = true;
                    lastTypeDebug = "longPressPasteOK";
                } else if (lastTypeDebug.isEmpty()) {
                    lastTypeDebug = "allInputMethodsFailed";
                }
            }

            if (ok && submit) return submitAndVerify(text, pkg, target, 0, searching, active, peer, initialNodes);
            return ok && didTextLand(target, text);
        } catch (Throwable t) {
            lastTypeDebug = "err:" + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
            return false;
        } finally {
            if (target != null) try { target.recycle(); } catch (Throwable ignored) {}
        }
    }

    private static String fieldValue(AccessibilityNodeInfo n) {
        if (n == null || n.isShowingHintText() || n.getText() == null) return "";
        return n.getText().toString().trim();
    }

    String focusedDraft(String pkg) {
        AccessibilityNodeInfo field = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (field == null) return "";
        try {
            if (!field.isVisibleToUser() || !field.isEnabled() || field.isPassword() || !isNodeEditable(field)
                    || !pkg.equals(String.valueOf(field.getPackageName()))) return "";
            return fieldValue(field);
        } finally { field.recycle(); }
    }

    private static int occurrenceCount(JSONArray nodes, String text) {
        String prefix = text.trim().substring(0, Math.min(48, text.trim().length()));
        if (prefix.isEmpty()) return 0;
        int hits = 0;
        for (int i = 0; nodes != null && i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null || n.has("e")) continue;
            String t = n.optString("t");
            if (prefix.equals(t) || (prefix.length() >= 2 && t.contains(prefix))) hits++;
        }
        return hits;
    }

    private JSONObject findVisibleSubmitButton(JSONArray nodes, int sh, boolean search) {
        JSONObject best = null;
        int bestScore = Integer.MIN_VALUE;
        for (int i = 0; nodes != null && i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null || n.has("disabled") || n.optInt("c") != 1) continue;
            int x = n.optInt("x"), y = n.optInt("y");
            if (x <= 0 || y <= 0) continue;
            String t = n.optString("t");
            String d = n.optString("d");
            boolean hit = search
                    ? (AgentRules.searchLabel(t) || AgentRules.searchLabel(d))
                    : (AgentRules.sendLabel(t) || AgentRules.sendLabel(d));
            if (!hit) continue;
            if (!search && sh > 0 && y < Math.round(sh * 0.35f)) continue;
            int score = search ? (x - y) : (y * 2 + x);
            if (score > bestScore) {
                bestScore = score;
                best = n;
            }
        }
        return best;
    }

    /** 无 380 节点上限直接遍历应用窗口找「发送/搜索」按钮，解决折叠屏双栏微信底部「发送」被截断导致 noSubmitControl(ime)！ */
    private int[] findRawSubmitPointInWindows(String pkg, int sh, boolean search) {
        if (pkg == null || pkg.isEmpty()) return null;
        List<AccessibilityNodeInfo> roots = new ArrayList<>();
        try {
            AccessibilityNodeInfo act = getRootInActiveWindow();
            if (act != null && pkg.equals(String.valueOf(act.getPackageName()))) roots.add(act);
            else if (act != null) try { act.recycle(); } catch (Throwable ignored) {}
        } catch (Throwable ignored) {}
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try {
                List<AccessibilityWindowInfo> wins = getWindows();
                if (wins != null) {
                    for (AccessibilityWindowInfo w : wins) {
                        if (w == null || w.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
                        AccessibilityNodeInfo r = w.getRoot();
                        if (r == null) continue;
                        if (pkg.equals(String.valueOf(r.getPackageName()))) roots.add(r);
                        else try { r.recycle(); } catch (Throwable ignored) {}
                    }
                }
            } catch (Throwable ignored) {}
        }
        int[] best = null;
        int bestScore = Integer.MIN_VALUE;
        try {
            for (AccessibilityNodeInfo r : roots) {
                int[] cand = scanRawSubmit(r, sh, search, 0);
                if (cand != null && cand[2] > bestScore) {
                    bestScore = cand[2];
                    best = new int[]{cand[0], cand[1]};
                }
            }
        } finally {
            for (AccessibilityNodeInfo r : roots) try { r.recycle(); } catch (Throwable ignored) {}
        }
        return best;
    }

    private int[] scanRawSubmit(AccessibilityNodeInfo node, int sh, boolean search, int depth) {
        if (node == null || depth > 48 || !node.isVisibleToUser()) return null;
        int[] best = null;
        if (node.isEnabled()) {
            String t = node.getText() == null ? "" : node.getText().toString().trim();
            String d = node.getContentDescription() == null ? "" : node.getContentDescription().toString().trim();
            boolean hit = search
                    ? (AgentRules.searchLabel(t) || AgentRules.searchLabel(d))
                    : (AgentRules.sendLabel(t) || AgentRules.sendLabel(d));
            if (hit) {
                Rect r = new Rect();
                node.getBoundsInScreen(r);
                int cx = (r.left + r.right) / 2;
                int cy = (r.top + r.bottom) / 2;
                if (cx > 0 && cy > 0 && (search || sh <= 0 || cy >= Math.round(sh * 0.35f))) {
                    int score = (search ? (cx - cy) : (cy * 2 + cx)) + (node.isClickable() ? 1000 : 0);
                    best = new int[]{cx, cy, score};
                }
            }
        }
        int n = node.getChildCount();
        for (int i = 0; i < n; i++) {
            AccessibilityNodeInfo c = node.getChild(i);
            if (c == null) continue;
            try {
                int[] sub = scanRawSubmit(c, sh, search, depth + 1);
                if (sub != null && (best == null || sub[2] > best[2])) best = sub;
            } finally {
                try { c.recycle(); } catch (Throwable ignored) {}
            }
        }
        return best;
    }

    /**
     * 无标签兜底：草稿已落字但所有窗口里都没有带「发送」文案的按钮（图标化发送键 / 折叠屏节点截断）时，
     * 按几何位置定位发送键——键盘窗口顶缘上方一行内、屏幕右侧、越靠右越可能是发送键。
     * 不依赖任何文案标签，纯结构 + 几何约束；误触由调用方的「消息已发出」校验兜底。
     */
    private int[] findSendButtonGeometrically(String pkg, int sh) {
        if (pkg == null || pkg.isEmpty() || sh <= 0) return null;
        if (Build.VERSION.SDK_INT < 34) return null;
        Rect imeBounds = null;
        try {
            List<AccessibilityWindowInfo> wins = getWindows();
            if (wins != null) {
                for (AccessibilityWindowInfo w : wins) {
                    if (w == null || w.getType() != AccessibilityWindowInfo.TYPE_INPUT_METHOD) continue;
                    android.graphics.Region rg = new android.graphics.Region();
                    w.getRegionInScreen(rg);
                    Rect b = rg.getBounds();
                    if (b.top > 0 && b.top < sh && (imeBounds == null || b.top < imeBounds.top)) imeBounds = b;
                }
            }
        } catch (Throwable ignored) {}
        if (imeBounds == null) return null;
        int[] sz = getRealScreenSize();
        int sw = sz[0];
        List<AccessibilityNodeInfo> roots = new ArrayList<>();
        try {
            AccessibilityNodeInfo act = getRootInActiveWindow();
            if (act != null && pkg.equals(String.valueOf(act.getPackageName()))) roots.add(act);
            else if (act != null) try { act.recycle(); } catch (Throwable ignored) {}
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                List<AccessibilityWindowInfo> wins2 = getWindows();
                if (wins2 != null) {
                    for (AccessibilityWindowInfo w : wins2) {
                        if (w == null || w.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
                        AccessibilityNodeInfo r = w.getRoot();
                        if (r == null) continue;
                        if (pkg.equals(String.valueOf(r.getPackageName()))) roots.add(r);
                        else try { r.recycle(); } catch (Throwable ignored) {}
                    }
                }
            }
        } catch (Throwable ignored) {}
        int[] best = null;
        try {
            for (AccessibilityNodeInfo r : roots) {
                int[] cand = scanGeometricSubmit(r, imeBounds.top, sw, 0);
                if (cand != null && (best == null || cand[2] > best[2])) best = cand;
            }
        } finally {
            for (AccessibilityNodeInfo r : roots) try { r.recycle(); } catch (Throwable ignored) {}
        }
        return best == null ? null : new int[]{best[0], best[1]};
    }

    /** 键盘顶缘上方一行内（允许输入法联想条把输入栏再抬高一些）的最右可点击节点，优先贴近键盘顶缘。 */
    private int[] scanGeometricSubmit(AccessibilityNodeInfo node, int baseY, int sw, int depth) {
        if (node == null || depth > 48) return null;
        int[] best = null;
        if (node.isEnabled() && node.isClickable()) {
            Rect r = new Rect();
            node.getBoundsInScreen(r);
            int cx = (r.left + r.right) / 2;
            int cy = (r.top + r.bottom) / 2;
            // 不要求 isVisibleToUser：折叠屏/键盘遮挡时发送键边界可能延伸出屏幕被硬过滤掉
            if (cx > 0 && cy > 0 && cx >= Math.round(sw * 0.55f)
                    && cy >= baseY - dp(110) && cy <= baseY + dp(8)
                    && r.width() > dp(24) && r.height() > dp(16)) {
                int score = -Math.abs(cy - (baseY - dp(36))) * 100 + cx;
                best = new int[]{cx, cy, score};
            }
        }
        int n = node.getChildCount();
        for (int i = 0; i < n; i++) {
            AccessibilityNodeInfo c = node.getChild(i);
            if (c == null) continue;
            try {
                int[] sub = scanGeometricSubmit(c, baseY, sw, depth + 1);
                if (sub != null && (best == null || sub[2] > best[2])) best = sub;
            } finally {
                try { c.recycle(); } catch (Throwable ignored) {}
            }
        }
        return best;
    }

    /**
     * 在主线程请求 IME 编辑器动作（发送/搜索）。带包名、窗口稳定与落字复核守卫；
     * 返回 false 表示请求未发出（调用方回退到几何兜底或如实报告失败）。
     */
    private boolean requestImeEditorAction(String text, String pkg, int action, boolean searchMode,
                                           long windowMark, BooleanSupplier active) {
        CountDownLatch done = new CountDownLatch(1);
        AtomicBoolean requested = new AtomicBoolean();
        Runnable submitKey = () -> {
            try {
                InputMethod ime = getInputMethod();
                if (ime == null || !active.getAsBoolean()) return;
                android.view.inputmethod.EditorInfo info = ime.getCurrentInputEditorInfo();
                InputMethod.AccessibilityInputConnection ic = ime.getCurrentInputConnection();
                if (ic == null || info == null || !pkg.equals(info.packageName)
                        || windowMark != lastWindowStateMs) {
                    lastTypeDebug = "imeActionRejected(pkg/window)";
                    return;
                }
                if (!searchMode) {
                    android.view.inputmethod.SurroundingText st = ic.getSurroundingText(64, 64, 0);
                    String cur = (st != null && st.getText() != null) ? st.getText().toString().trim() : "";
                    if (!matchesLandedText(text, cur)) {
                        lastTypeDebug = "imeActionDraftGone";
                        return;
                    }
                }
                ic.performEditorAction(action);
                requested.set(true);
            } catch (Throwable ignored) {
            } finally {
                done.countDown();
            }
        };
        mainHandler.post(submitKey);
        try {
            if (!done.await(750, TimeUnit.MILLISECONDS) || !requested.get()) {
                return false;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        } finally {
            mainHandler.removeCallbacks(submitKey);
        }
        return true;
    }

    static boolean hasLiveSearchResults(JSONArray beforeNodes, JSONArray afterNodes, String query) {
        if (afterNodes == null || afterNodes.length() == 0) return false;
        java.util.HashSet<String> prev = new java.util.HashSet<>();
        for (int i = 0; beforeNodes != null && i < beforeNodes.length(); i++) {
            JSONObject n = beforeNodes.optJSONObject(i);
            if (n == null || n.has("e")) continue;
            String t = n.optString("t", "").trim();
            if (!t.isEmpty()) prev.add(t);
        }
        String qLow = query == null ? "" : query.trim().toLowerCase(Locale.ROOT);
        int meaningfulNew = 0;
        boolean matchedQuery = false;
        for (int i = 0; i < afterNodes.length(); i++) {
            JSONObject n = afterNodes.optJSONObject(i);
            if (n == null || n.has("e")) continue;
            String t = n.optString("t", "").trim();
            if (t.isEmpty() || prev.contains(t)) continue;
            String norm = t.replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
            if (norm.matches("清除|清空|删除|取消|图标|搜索|查找|clear|delete|cancel|search")) continue;
            meaningfulNew++;
            if (!qLow.isEmpty() && norm.contains(qLow)) matchedQuery = true;
        }
        return meaningfulNew >= 2 || (meaningfulNew >= 1 && matchedQuery);
    }

    /**
     * 安全处理隐藏无障碍 EditText 节点的输入框（微信 FTSMainUI 搜索框 / 微信 MMEditText 聊天框等）：
     * 通过 Android 13+ AccessibilityService.InputMethod 校验包名、非密码、草稿冲突与联系人标题，
     * 落字后再核验实时搜索结果或发送按钮/草稿清空。
     */
    private boolean typeViaOpaqueIme(String text, String pkg, boolean submit, boolean searching,
                                     BooleanSupplier active, String peer, ImeSnapshot snap,
                                     JSONArray initialNodes, String initialLabels) throws InterruptedException {
        if (Build.VERSION.SDK_INT < 33 || snap == null || !snap.connected) {
            lastTypeDebug = "targetUnconfirmed(noIme)";
            return false;
        }
        if (snap.password) {
            lastTypeDebug = "invalidTarget";
            return false;
        }
        searching |= snap.isSearch;
        boolean alreadyMatches = !snap.draft.isEmpty() && matchesLandedText(text, snap.draft);
        // 残留草稿若是上一轮本服务自己写入且未发出的（发送失败重试的典型场景），应自动替换而非中止
        boolean ownLeftover = !snap.draft.isEmpty() && !alreadyMatches
                && pkg.equals(lastOwnImeDraftPkg) && matchesLandedText(lastOwnImeDraft, snap.draft);
        if (!searching && !snap.draft.isEmpty() && !alreadyMatches && !ownLeftover) {
            lastTypeDebug = "draftConflict";
            return false;
        }
        final boolean replaceExisting = !snap.draft.isEmpty() && !alreadyMatches
                && (searching || ownLeftover);
        int imeAction = snap.imeAction;
        if (!alreadyMatches) {
            final int[] actBox = { -1 };
            final CountDownLatch done = new CountDownLatch(1);
            Runnable commit = () -> {
                try {
                    InputMethod ime = getInputMethod();
                    if (ime == null) return;
                    InputMethod.AccessibilityInputConnection ic = ime.getCurrentInputConnection();
                    android.view.inputmethod.EditorInfo ei = ime.getCurrentInputEditorInfo();
                    if (!active.getAsBoolean() || ic == null || ei == null
                            || !pkg.equals(ei.packageName) || isPasswordInputType(ei.inputType)) return;
                    actBox[0] = ei.imeOptions & android.view.inputmethod.EditorInfo.IME_MASK_ACTION;
                    if (replaceExisting) {
                        ic.performContextMenuAction(android.R.id.selectAll);
                    }
                    ic.commitText(text, 1, null);
                } catch (Throwable ignored) {
                    actBox[0] = -2;
                } finally {
                    done.countDown();
                }
            };
            mainHandler.post(commit);
            try {
                if (!done.await(1200, TimeUnit.MILLISECONDS)) {
                    mainHandler.removeCallbacks(commit);
                    lastTypeDebug = "imeTimeout";
                    return false;
                }
            } catch (InterruptedException e) {
                mainHandler.removeCallbacks(commit);
                Thread.currentThread().interrupt();
                return false;
            }
            if (actBox[0] < 0) {
                lastTypeDebug = "imeUnconfirmed";
                return false;
            }
            imeAction = actBox[0];
            Thread.sleep(220);
        }

        if (!active.getAsBoolean()) return false;
        ImeSnapshot afterCommit = inspectLiveIme(pkg);
        boolean landed = afterCommit != null && matchesLandedText(text, afterCommit.draft);
        if (landed) {
            lastOwnImeDraft = text;
            lastOwnImeDraftPkg = pkg;
        }
        JSONObject before = captureScreenState(false);
        if (!pkg.equals(before.optString("packageName"))) {
            lastTypeDebug = "packageChanged";
            return false;
        }
        if (!searching && !showsPeer(before, peer)) {
            lastTypeDebug = "recipientChanged";
            return false;
        }
        JSONArray oldNodes = before.optJSONArray("nodes");
        String afterCommitLabels = screenLabels(oldNodes);
        if (!submit) {
            if (landed || (searching && !initialLabels.equals(afterCommitLabels))) {
                lastTypeDebug = "imeInputVerified";
                return true;
            }
            lastTypeDebug = "inputUnconfirmed(ime)";
            return false;
        }

        // 微信 FTSMainUI 等即时搜索页：输入关键词后结果立刻刷出，不必硬按回车跳进搜一搜
        if (searching && hasLiveSearchResults(initialNodes, oldNodes, text)) {
            lastTypeDebug = "searchLiveResults(ime)";
            return true;
        }

        if (!searching && !landed) {
            lastTypeDebug = "inputUnconfirmed(ime)";
            return false;
        }

        int[] sz = getRealScreenSize();
        int sh = sz[1];
        long windowMark = lastWindowStateMs;
        int prior = occurrenceCount(oldNodes, text);
        // 微信落字后右侧「+」号切换为绿色「发送」按钮需要 ~150-450ms，轮询等待按钮出现并结合原始节点树无上限检索！
        int submitX = -1, submitY = -1;
        for (int poll = 0; poll < 5 && active.getAsBoolean(); poll++) {
            JSONObject btn = findVisibleSubmitButton(oldNodes, sh, searching);
            if (btn != null) {
                submitX = btn.optInt("x");
                submitY = btn.optInt("y");
                break;
            }
            int[] rawPt = findRawSubmitPointInWindows(pkg, sh, searching);
            if (rawPt != null) {
                submitX = rawPt[0];
                submitY = rawPt[1];
                break;
            }
            if (poll < 4) {
                Thread.sleep(140);
                before = captureScreenState(false);
                if (!pkg.equals(before.optString("packageName"))) {
                    lastTypeDebug = "packageChanged";
                    return false;
                }
                oldNodes = before.optJSONArray("nodes");
                afterCommitLabels = screenLabels(oldNodes);
                prior = occurrenceCount(oldNodes, text);
                windowMark = lastWindowStateMs;
            }
        }
        boolean sendKey = !searching && imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_SEND;
        boolean searchKey = searching && (imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH
                || imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_GO
                || imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_DONE
                || imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);

        if (submitX <= 0 && !searching && active.getAsBoolean()) {
            // 文案两路（节点 JSON + 原始树）都找不到带「发送」文案的按钮（图标化发送键 / 折叠屏节点截断）时，
            // 按几何位置兜底：键盘窗口顶缘上方一行内、屏幕右侧的最右可点击节点即发送键，
            // 是否真的发出由下方「消息已发出」校验把关，不会误报成功
            int[] geo = findSendButtonGeometrically(pkg, sh);
            if (geo != null) {
                submitX = geo[0];
                submitY = geo[1];
            }
        }

        if (submitX > 0 && submitY > 0) {
            if (!active.getAsBoolean()) return false;
            final long tapWindowMark = windowMark;
            if (!tap(submitX, submitY, 50L,
                    () -> active.getAsBoolean() && tapWindowMark == lastWindowStateMs)) {
                lastTypeDebug = "submitUnconfirmed(ime)";
                return false;
            }
        } else {
            boolean actionRequested = false;
            if (sendKey || searchKey) {
                actionRequested = requestImeEditorAction(text, pkg, imeAction, searching, windowMark, active);
            } else if (!searching && landed) {
                // 无可见「发送」按钮且 EditorInfo 未声明 SEND 动作（部分微信构建如此）：直接请求
                // IME_ACTION_SEND——聊天输入框会按发送处理；即使无效果，也由下方「消息已发出」校验兜底，
                // 不再直接判死 noSubmitControl(ime)
                actionRequested = requestImeEditorAction(text, pkg,
                        android.view.inputmethod.EditorInfo.IME_ACTION_SEND, searching, windowMark, active);
            }
            if (!actionRequested) {
                if (searching && landed) {
                    // 搜索词已落入搜索框且无独立搜索键（如即时联想搜索），稍等片刻让候选刷新
                    Thread.sleep(350);
                    JSONObject after = captureScreenState(false);
                    if (pkg.equals(after.optString("packageName"))
                            && !initialLabels.equals(screenLabels(after.optJSONArray("nodes")))) {
                        lastTypeDebug = "searchLiveResults(ime)";
                        return true;
                    }
                    lastTypeDebug = "searchTextLanded(ime)";
                    return true;
                }
                lastTypeDebug = "noSubmitControl(ime)";
                return false;
            }
        }

        lastTypeDebug = "submitUnconfirmed(ime)";
        int lastCnt = prior;
        String lastDraft = text;
        for (int i = 0; i < 14 && active.getAsBoolean(); i++) {
            Thread.sleep(150);
            JSONObject after = captureScreenState(false);
            if (!pkg.equals(after.optString("packageName"))) return false;
            JSONArray nodes = after.optJSONArray("nodes");
            if (searching) {
                String curLabels = screenLabels(nodes);
                if (nodes != null && nodes.length() > 0
                        && (!afterCommitLabels.equals(curLabels) || !initialLabels.equals(curLabels))) {
                    lastTypeDebug = "searchResultsChanged(ime)";
                    return true;
                }
                continue;
            }
            if (!showsPeer(after, peer)) continue;
            ImeSnapshot curIme = inspectLiveIme(pkg);
            String curDraft = curIme != null ? curIme.draft : "";
            int curCnt = occurrenceCount(nodes, text);
            lastCnt = curCnt;
            lastDraft = curDraft;
            boolean countIncreased = curDraft.isEmpty() && curCnt > prior;
            boolean fullScreenRepeat = curDraft.isEmpty() && prior >= 1 && curCnt >= prior
                    && (!afterCommitLabels.equals(screenLabels(nodes))
                        || findVisibleSubmitButton(nodes, sh, false) == null
                        || i >= 4);
            if (countIncreased || fullScreenRepeat) {
                lastTypeDebug = "outgoingMessageVisible(ime)";
                return true;
            }
        }
        lastTypeDebug = "submitUnconfirmed(ime,cnt=" + lastCnt + "/" + prior + ",draftLen=" + lastDraft.length() + ")";
        return false;
    }

    private boolean inputHasLandedText(AccessibilityNodeInfo input, String pkg, String text, boolean searching) {
        String fv = fieldValue(input);
        if (matchesLandedText(text, fv)) return true;
        if (searching && !fv.isEmpty() && fv.contains(text.trim())) return true;
        if (Build.VERSION.SDK_INT >= 33) {
            ImeSnapshot ime = inspectLiveIme(pkg);
            if (ime != null && (matchesLandedText(text, ime.draft)
                    || (searching && !ime.draft.isEmpty() && ime.draft.contains(text.trim())))) {
                return true;
            }
        }
        return false;
    }

    private boolean submitAndVerify(String text, String pkg, AccessibilityNodeInfo input, int imeAction,
                                    boolean searching, BooleanSupplier active, String peer,
                                    JSONArray initialNodes) throws InterruptedException {
        lastTypeDebug = "inputUnconfirmed";
        if (input == null || !input.isEnabled() || input.isPassword() || !pkg.equals(String.valueOf(input.getPackageName()))) return false;
        // 自动补全实时 IME 动作键（覆盖所有 Flutter/Compose/WebView/原生搜索框无独立「搜索」按钮的场景）
        if (imeAction == 0 && Build.VERSION.SDK_INT >= 33) {
            ImeSnapshot liveIme = inspectLiveIme(pkg);
            if (liveIme != null && liveIme.imeAction > 0) imeAction = liveIme.imeAction;
        }
        searching |= imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH;
        boolean sendKey = !searching && imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_SEND;
        boolean searchKey = searching && (imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH
                || imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_GO
                || imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_DONE
                || imeAction == android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
        JSONObject before = null, best = null;
        for (int retry = 0; retry < 6; retry++) {
            Thread.sleep(100);
            if (!active.getAsBoolean() || !input.refresh() || !input.isVisibleToUser()) return false;
            if (!inputHasLandedText(input, pkg, text, searching)) continue;
            before = captureScreenState(false);
            if (!pkg.equals(before.optString("packageName"))) return false;
            Rect box = new Rect();
            input.getBoundsInScreen(box);
            best = nearbySubmit(before.optJSONArray("nodes"), box.centerY(), searching);
            if (best != null) break;
        }
        if (before == null) {
            String fv = fieldValue(input);
            ImeSnapshot ime = Build.VERSION.SDK_INT >= 33 ? inspectLiveIme(pkg) : null;
            lastTypeDebug = "inputUnconfirmed(fv=" + (fv.length() > 16 ? fv.substring(0, 16) : fv)
                    + ",ime=" + (ime == null ? "null" : ime.draft) + ")";
            return false;
        }
        if (!active.getAsBoolean() || !input.refresh() || !input.isVisibleToUser()
                || !input.isEnabled() || input.isPassword() || !inputHasLandedText(input, pkg, text, searching)) return false;
        long windowMark = lastWindowStateMs;
        JSONObject fresh = captureScreenState(false);
        if (!showsPeer(fresh, peer)) { lastTypeDebug = "recipientChanged"; return false; }
        if (!pkg.equals(fresh.optString("packageName")) || input.getWindowId() != before.optInt("windowId", -1)
                || input.getWindowId() != fresh.optInt("windowId", -1)) return false;
        Rect currentBox = new Rect();
        input.getBoundsInScreen(currentBox);
        JSONObject button = nearbySubmit(fresh.optJSONArray("nodes"), currentBox.centerY(), searching);
        if ((button == null) != (best == null)) return false;
        // 联想下拉词动态刷新会导致按钮 DFS id 偏移 ±1 或坐标微动 1~2px：改按按钮文案 + ±24px 空间位置核对，避免系统级误报！
        if (best != null && (!best.optString("t").equals(button.optString("t"))
                || Math.abs(best.optInt("x") - button.optInt("x")) > 24
                || Math.abs(best.optInt("y") - button.optInt("y")) > 24)) return false;
        if (button != null) best = button;
        before = fresh;
        // 即时搜索页（如微信 FTSMainUI）：文字刚输入就已经刷新出结果列表，直接确认成功，不再重复触发回车/搜一搜
        if (searching && hasLiveSearchResults(initialNodes, before.optJSONArray("nodes"), text)) {
            lastTypeDebug = "searchLiveResults";
            return true;
        }
        lastTypeDebug = "noSubmitControl";
        JSONArray old = before.optJSONArray("nodes");
        int prior = occurrenceCount(old, text);
        if (best != null) {
            if (!active.getAsBoolean()) return false;
            if (!tap(best.optInt("x"), best.optInt("y"), 50L,
                    () -> active.getAsBoolean() && windowMark == lastWindowStateMs)) {
                lastTypeDebug = "submitUnconfirmed";
                return false;
            }
        } else if (sendKey || searchKey) {
            if (Build.VERSION.SDK_INT < 33) return false;
            final int finalImeAction = imeAction;
            final boolean isSearchMode = searching;
            CountDownLatch done = new CountDownLatch(1);
            AtomicBoolean requested = new AtomicBoolean();
            Runnable submitKey = () -> {
                try {
                    InputMethod ime = getInputMethod();
                    if (ime == null || !active.getAsBoolean()) return;
                    android.view.inputmethod.EditorInfo info = ime.getCurrentInputEditorInfo();
                    InputMethod.AccessibilityInputConnection ic = ime.getCurrentInputConnection();
                    if (ic == null || info == null || !pkg.equals(info.packageName)
                            || (info.imeOptions & android.view.inputmethod.EditorInfo.IME_MASK_ACTION) != finalImeAction) return;
                    if (!active.getAsBoolean() || windowMark != lastWindowStateMs || !input.refresh() || !input.isFocused()
                            || !inputHasLandedText(input, pkg, text, isSearchMode)) return;
                    ic.performEditorAction(finalImeAction);
                    requested.set(true);
                } catch (Throwable ignored) {
                } finally { done.countDown(); }
            };
            mainHandler.post(submitKey);
            try {
                if (!done.await(750, TimeUnit.MILLISECONDS) || !requested.get()) return false;
            } finally {
                mainHandler.removeCallbacks(submitKey);
            }
        } else return false;
        // A dispatched tap or a dismissed keyboard alone proves nothing. Never submit twice.
        lastTypeDebug = "submitUnconfirmed";
        String oldLabels = screenLabels(old);
        int lastCnt = prior;
        boolean lastRef = false;
        boolean lastWinSame = true;
        boolean lastPeerOk = true;
        String lastDraft = "";
        for (int i = 0; i < 14 && active.getAsBoolean(); i++) {
            Thread.sleep(150);
            JSONObject after = captureScreenState(false);
            if (!pkg.equals(after.optString("packageName"))) return false;
            JSONArray nodes = after.optJSONArray("nodes");
            boolean refreshed = input.refresh();
            boolean winSame = after.optInt("windowId", -1) == before.optInt("windowId", -1);
            boolean peerOk = showsPeer(after, peer);
            int curCnt = occurrenceCount(nodes, text);
            String curDraft = refreshed ? fieldValue(input) : focusedDraft(pkg);
            lastCnt = curCnt; lastRef = refreshed; lastWinSame = winSame; lastPeerOk = peerOk; lastDraft = curDraft;
            if (!searching && !peerOk) continue;
            boolean verified;
            if (searching) {
                boolean liveNow = hasLiveSearchResults(initialNodes, nodes, text);
                verified = nodes != null && nodes.length() > 0
                        && ((!oldLabels.equals(screenLabels(nodes))
                             && (lastWindowStateMs > windowMark || !refreshed || !input.isFocused()
                                 || nodes.length() != (old == null ? 0 : old.length())))
                            || liveNow);
            } else if (winSame && refreshed) {
                // 正常发送：草稿清空且消息数增加；
                // 满屏重复内容（如连续发多条「测试」）：新消息顶掉顶部旧消息导致可见条数不变（如 4/4），
                // 只要草稿已清空、页面仍有该消息，且页面文本变化或发送按钮消失（变回语音/+号）即确认发送成功。
                boolean countIncreased = AgentRules.submissionVisible(true, curDraft, prior, curCnt);
                boolean fullScreenRepeatSent = curDraft.isEmpty() && prior >= 1 && curCnt >= prior
                        && (!oldLabels.equals(screenLabels(nodes))
                            || nearbySubmit(nodes, currentBox.centerY(), false) == null
                            || i >= 4);
                verified = countIncreased || fullScreenRepeatSent;
            } else {
                // 新建短信（小米/三星/华为/OPPO/vivo/Google Messages）点发送后会切到会话窗口（windowId 变化且旧输入框销毁）
                verified = peerOk && curDraft.isEmpty() && (curCnt > prior || (!winSame && curCnt >= 1));
            }
            if (verified) {
                lastTypeDebug = searching ? "searchResultsChanged" : "outgoingMessageVisible";
                return true;
            }
        }
        lastTypeDebug = "submitUnconfirmed(ref=" + lastRef + ",win=" + lastWinSame + ",peer=" + lastPeerOk
                + ",cnt=" + lastCnt + "/" + prior + ",draftLen=" + lastDraft.length() + ")";
        return false;
    }

    private static String screenLabels(JSONArray nodes) {
        StringBuilder labels = new StringBuilder();
        for (int i = 0; nodes != null && i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n != null && !n.has("e")) labels.append(n.optString("t")).append('\n');
        }
        return labels.toString();
    }

    private boolean trySwitchChatVoiceToKeyboard(BooleanSupplier active) {
        try {
            JSONObject st = captureScreenState(false);
            JSONArray nodes = st.optJSONArray("nodes");
            if (nodes == null) return false;
            int[] sz = getRealScreenSize();
            int sw = sz[0], sh = sz[1];
            int holdToTalkY = -1;
            int holdToTalkX = -1;
            for (int i = 0; i < nodes.length(); i++) {
                JSONObject n = nodes.optJSONObject(i);
                if (n == null) continue;
                String t = n.optString("t", "").replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
                if (t.contains("按住说话")) {
                    holdToTalkX = n.optInt("x", -1);
                    holdToTalkY = n.optInt("y", -1);
                }
                if (n.optInt("c", 0) != 1) continue;
                if (t.contains("切换到键盘") || t.contains("切换键盘") || t.equals("键盘")
                        || t.contains("文字输入") || t.contains("输入文字")) {
                    return tap((float) n.optDouble("x", 0), (float) n.optDouble("y", 0), 50L, active);
                }
            }
            // 微信/QQ 处于「按住 说话」语音输入模式但左侧键盘按钮无文字标签时，点「按住 说话」同一行最左侧的切换按钮
            if (holdToTalkY > sh * 0.65f) {
                JSONObject leftBtn = null;
                for (int i = 0; i < nodes.length(); i++) {
                    JSONObject n = nodes.optJSONObject(i);
                    if (n == null || n.optInt("c", 0) != 1) continue;
                    int x = n.optInt("x", 0), y = n.optInt("y", 0);
                    if (x > 0 && x < Math.min(holdToTalkX, Math.round(sw * 0.22f))
                            && Math.abs(y - holdToTalkY) <= dp(40)) {
                        if (leftBtn == null || x < leftBtn.optInt("x", sw)) leftBtn = n;
                    }
                }
                if (leftBtn != null) {
                    return tap((float) leftBtn.optDouble("x", 0), (float) leftBtn.optDouble("y", 0), 50L, active);
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private boolean tryTapBottomChatInput(BooleanSupplier active) {
        try {
            JSONObject st = captureScreenState(false);
            JSONArray nodes = st.optJSONArray("nodes");
            if (nodes == null) return false;
            int[] sz = getRealScreenSize();
            int sw = sz[0], sh = sz[1];
            for (int i = 0; i < nodes.length(); i++) {
                JSONObject n = nodes.optJSONObject(i);
                if (n == null) continue;
                int y = n.optInt("y", 0);
                if (y < sh * 0.72f || y > sh * 0.97f) continue;
                String t = n.optString("t", "").replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
                if (n.has("e") || t.contains("发消息") || t.contains("输入消息") || t.contains("说点什么")) {
                    return tap((float) n.optDouble("x", sw * 0.45f), (float) y, 50L, active);
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private JSONObject nearbySubmit(JSONArray nodes, int y, boolean search) {
        int distance = Integer.MAX_VALUE;
        JSONObject best = null;
        for (int i = 0; nodes != null && i < nodes.length(); i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null) continue;
            int d = AgentRules.submitDistance(search, n.optString("t"), !n.has("disabled"),
                    n.optInt("c") == 1, n.optInt("x"), n.optInt("y"), y, dp(120));
            if (d < 0 || d > distance) continue;
            if (d == distance) { best = null; continue; }
            distance = d;
            best = n;
        }
        return best;
    }

    private AccessibilityNodeInfo findFirstEditable(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 48) return null;
        if (node.isVisibleToUser() && isNodeEditable(node)) return AccessibilityNodeInfo.obtain(node);
        int n = node.getChildCount();
        for (int i = 0; i < n; i++) {
            AccessibilityNodeInfo c = node.getChild(i);
            if (c == null) continue;
            try {
                AccessibilityNodeInfo found = findFirstEditable(c, depth + 1);
                if (found != null) return found;
            } finally {
                try { c.recycle(); } catch (Throwable ignored) {}
            }
        }
        return null;
    }

    public boolean performSystemAction(String name) {
        if (name == null) return false;
        switch (name.toLowerCase(Locale.ROOT)) {
            case "back": return performGlobalAction(GLOBAL_ACTION_BACK);
            case "home": return performGlobalAction(GLOBAL_ACTION_HOME);
            case "recents": return performGlobalAction(GLOBAL_ACTION_RECENTS);
            case "notifications": return performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS);
            case "lock_screen":
                return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN);
            case "screenshot":
                return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && performGlobalAction(GLOBAL_ACTION_TAKE_SCREENSHOT);
            default: return false;
        }
    }

    private static class InstalledApp {
        final String label;
        final String lower;
        final String pkg;
        InstalledApp(String label, String pkg) {
            this.label = label;
            this.lower = label.toLowerCase(Locale.ROOT);
            this.pkg = pkg;
        }
    }

    private static volatile List<InstalledApp> cachedApps = new ArrayList<>();
    private static volatile long lastAppScanMs = 0L;

    private static List<InstalledApp> getInstalledApps(Context ctx, boolean force) {
        long now = System.currentTimeMillis();
        if (!force && !cachedApps.isEmpty() && now - lastAppScanMs < 60000L) {
            return cachedApps;
        }
        List<InstalledApp> list = new ArrayList<>();
        try {
            PackageManager pm = ctx.getPackageManager();
            Intent main = new Intent(Intent.ACTION_MAIN, null);
            main.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> apps = pm.queryIntentActivities(main, 0);
            for (ResolveInfo ri : apps) {
                CharSequence lbl = ri.loadLabel(pm);
                String label = lbl == null ? "" : lbl.toString().trim();
                String pkg = ri.activityInfo == null ? "" : ri.activityInfo.packageName;
                if (!label.isEmpty() && !pkg.isEmpty()) {
                    list.add(new InstalledApp(label, pkg));
                }
            }
            cachedApps = list;
            lastAppScanMs = now;
        } catch (Throwable ignored) {}
        return list;
    }

    private List<InstalledApp> getInstalledApps(boolean force) {
        return getInstalledApps(this, force);
    }

    /**
     * Dynamically matches ANY installed app or game on the phone (e.g. "三角洲" -> "三角洲行动", "王者" -> "王者荣耀")
     * when the user starts a compound command like "打开三角洲行动..." or "打开小红书搜穿搭".
     */
    public String matchInstalledAppAtStart(String restText) {
        if (restText == null || restText.trim().isEmpty()) return "";
        String r = restText.trim().replaceFirst("^[，,\\s]+", "").toLowerCase(Locale.ROOT);
        // Never mis-trigger app launch on common in-app phrases like "打开我的收藏/第一个/这个"
        if (r.startsWith("我的") || r.startsWith("这个") || r.startsWith("那个")
                || r.startsWith("第一") || r.startsWith("第二") || r.startsWith("第三")
                || r.startsWith("全部") || r.startsWith("更多") || r.startsWith("上面") || r.startsWith("下面")) {
            return "";
        }
        String[] knownAliases = {
                "三角洲行动", "王者荣耀", "网易云音乐", "哔哩哔哩", "高德地图", "百度地图", "滴滴出行", "抖音极速版",
                "小红书", "支付宝", "拼多多", "qq音乐", "饿了么", "三角洲",
                "微信", "抖音", "淘宝", "美团", "京东", "微博", "知乎", "快手", "高德", "钉钉", "飞书", "b站", "王者", "设置", "qq"
        };
        for (String alias : knownAliases) {
            if (r.startsWith(alias) && r.length() > alias.length()) {
                return alias;
            }
        }
        List<InstalledApp> apps = getInstalledApps(false);
        String bestLabel = "";
        int bestLen = 0;
        for (InstalledApp app : apps) {
            if (app.lower.length() >= 2 && r.startsWith(app.lower) && r.length() > app.lower.length() && app.lower.length() > bestLen) {
                bestLabel = app.label;
                bestLen = app.lower.length();
            }
        }
        if (!bestLabel.isEmpty()) return bestLabel;
        // Try 3-4 char prefix match (e.g. "三角洲" matching installed "三角洲行动")
        for (int len = Math.min(4, r.length() - 1); len >= 3; len--) {
            String prefix = r.substring(0, len);
            for (InstalledApp app : apps) {
                if (app.lower.startsWith(prefix)) {
                    return app.label;
                }
            }
        }
        return "";
    }

    private static String resolveKnownAppPackage(String q) {
        if (q == null) return "";
        switch (q) {
            case "微信": case "wechat": return "com.tencent.mm";
            case "抖音": case "douyin": return "com.ss.android.ugc.aweme";
            case "抖音极速版": return "com.ss.android.ugc.aweme.lite";
            case "b站": case "哔哩哔哩": case "bilibili": return "tv.danmaku.bili";
            case "淘宝": return "com.taobao.taobao";
            case "美团": return "com.sankuai.meituan";
            case "支付宝": return "com.eg.android.AlipayGphone";
            case "小红书": return "com.xingin.xhs";
            case "京东": return "com.jingdong.app.mall";
            case "拼多多": return "com.xunmeng.pinduoduo";
            case "高德": case "高德地图": return "com.autonavi.minimap";
            case "百度地图": return "com.baidu.BaiduMap";
            case "qq": return "com.tencent.mobileqq";
            case "网易云": case "网易云音乐": return "com.netease.cloudmusic";
            case "qq音乐": return "com.tencent.qqmusic";
            case "微博": return "com.sina.weibo";
            case "知乎": return "com.zhihu.android";
            case "快手": return "com.smile.gifmaker";
            case "饿了么": return "me.ele";
            case "滴滴": case "滴滴出行": return "com.sdu.didi.psnger";
            case "钉钉": return "com.alibaba.android.rimet";
            case "飞书": return "com.ss.android.lark";
            case "设置": case "系统设置": return "com.android.settings";
            case "三角洲": case "三角洲行动": return "com.tencent.tmgp.dfm";
            case "王者": case "王者荣耀": return "com.tencent.tmgp.sgame";
            default: return "";
        }
    }

    // Return only launchable matches in user preference order. No installed-app list leaves Android.
    static List<String> lookupPackages(Context context, String[] names) {
        List<String> matches = new ArrayList<>();
        if (names.length == 0) return matches;
        List<InstalledApp> apps = getInstalledApps(context, false);
        PackageManager pm = context.getPackageManager();
        for (String name : names) {
            for (InstalledApp app : apps) {
                String label = AgentRules.normalized(app.label);
                if (!label.equals(name) && !app.pkg.equals(resolveKnownAppPackage(name))
                        && !label.startsWith(name + "-") && !label.startsWith(name + "·")) continue;
                if (!matches.contains(app.pkg) && !AgentRules.browser(app.pkg)
                        && pm.getLaunchIntentForPackage(app.pkg) != null) matches.add(app.pkg);
            }
        }
        if ("天气".equals(names[0])) {
            for (InstalledApp app : apps) {
                if (app.label.matches(".+天气(预报)?") && !matches.contains(app.pkg)
                        && !AgentRules.browser(app.pkg) && pm.getLaunchIntentForPackage(app.pkg) != null) {
                    matches.add(app.pkg);
                }
            }
        }
        return matches;
    }

    /**
     * 后台虚拟屏执行用：从目标语句里解析出要启动的 App（纯静态查询，不依赖无障碍服务实例）。
     * 支持 “打开计算器算 8×7” / “打开设置” / “启动 xxx” 等；返回 {显示名, 包名, "包名/Activity"}，解析不到返回 null。
     */
    public static String[] resolveLaunchTargetForBackground(Context ctx, String goal) {
        if (ctx == null || goal == null) return null;
        String g = goal.trim().replace("（后台）", "").replace("(后台)", "").trim();
        g = g.replaceFirst("^(后台执行|后台运行)[：:，,\\s]*", "").trim();
        g = g.replaceFirst("^(请帮我|请|帮我|麻烦你?|小袋|口袋)[，,：:\\s]*", "");
        String lower = g.toLowerCase(Locale.ROOT);
        if (lower.isEmpty()) return null;
        String rest = "";
        for (String verb : new String[]{"打开", "启动", "进入", "开启", "点开", "查看", "看看", "检查", "用", "在", "去"}) {
            if (lower.startsWith(verb)) {
                rest = lower.substring(verb.length()).replaceFirst("^[，,\\s]+", "");
                break;
            }
        }
        // 剥离「手机/系统/自带/内置/本机」等泛化修饰词以及中英文引号，防止「打开「用钱计划」App」匹配不到应用！
        rest = rest.replaceFirst("^(?:我的)?(?:手机上?的?|系统|内置|本机|安卓)?(?:自带的?)?[的\\s「」『』“”\"'《》【】]*", "");
        rest = rest.replaceAll("[「」『』“”\"'《》【】]", "").trim();
        if (rest.startsWith("我的") || rest.startsWith("这个") || rest.startsWith("那个")
                || rest.startsWith("第一") || rest.startsWith("第二") || rest.startsWith("全部")
                || rest.startsWith("更多") || rest.startsWith("上面") || rest.startsWith("下面")) {
            rest = "";
        }
        try {
            PackageManager pm = ctx.getPackageManager();
            List<InstalledApp> apps = getInstalledApps(ctx, false);
            InstalledApp best = null;
            if (!rest.isEmpty()) {
                // 0) 拆分斜杠/逗号/空格首段候选词（如 "短信/信息应用" -> ["短信", "信息"]），优先命中同义词与精确包名
                String headChunk = rest.split("[，,。！？?!\\s]")[0].replaceAll("(?:应用|软件|app)$", "");
                String[] headTokens = headChunk.split("[/、|]+");
                for (String tok : headTokens) {
                    String tk = tok.trim();
                    if (tk.length() < 2) continue;
                    String known = resolveKnownAppPackage(tk);
                    if (!known.isEmpty()) {
                        for (InstalledApp app : apps) if (app.pkg.equals(known)) { best = app; break; }
                        if (best != null) break;
                        Intent li = pm.getLaunchIntentForPackage(known);
                        android.content.ComponentName cn = li == null ? null : li.getComponent();
                        if (cn != null) return new String[]{tk, known, cn.getPackageName() + "/" + cn.getClassName()};
                    }
                    String[] syns = null;
                    if ("短信".equals(tk) || "信息".equals(tk)) syns = new String[]{"短信", "信息"};
                    else if ("相册".equals(tk) || "图库".equals(tk)) syns = new String[]{"相册", "图库"};
                    else if ("闹钟".equals(tk) || "时钟".equals(tk)) syns = new String[]{"闹钟", "时钟"};
                    else if ("电话".equals(tk) || "拨号".equals(tk)) syns = new String[]{"电话", "拨号"};
                    else if ("备忘录".equals(tk) || "笔记".equals(tk) || "便签".equals(tk)) syns = new String[]{"备忘录", "笔记", "便签", "原子笔记", "三星笔记"};
                    else if ("文件管理".equals(tk) || "我的文件".equals(tk)) syns = new String[]{"文件管理", "我的文件"};
                    if (syns != null) {
                        for (String syn : syns) {
                            for (InstalledApp app : apps) {
                                if (app.lower.equals(syn) && !AgentRules.browser(app.pkg)) { best = app; break; }
                            }
                            if (best != null) break;
                        }
                        if (best != null) break;
                    }
                }
                // 1) 已安装 App 名称匹配（完整名相等或作为前缀），取最长匹配，避免 "计算器" 被 "计算器xx" 抢走
                if (best == null) {
                    for (InstalledApp app : apps) {
                        if (app.lower.length() < 2 || AgentRules.browser(app.pkg)) continue;
                        if ((rest.equals(app.lower) || rest.startsWith(app.lower))
                                && (best == null || app.lower.length() > best.lower.length())) {
                            best = app;
                        }
                    }
                }
                // 2) 已知别名（系统设置等）
                if (best == null) {
                    String known = resolveKnownAppPackage(rest);
                    if (!known.isEmpty()) {
                        for (InstalledApp app : apps) if (app.pkg.equals(known)) { best = app; break; }
                        if (best == null) {
                            Intent li = pm.getLaunchIntentForPackage(known);
                            android.content.ComponentName cn = li == null ? null : li.getComponent();
                            if (cn != null) return new String[]{known, known, cn.getPackageName() + "/" + cn.getClassName()};
                        }
                    }
                }
                // 3) 2~4 字前缀模糊匹配（如 "三角洲" -> "三角洲行动"），排除 "手机/系统/应用/软件" 等泛化前缀
                if (best == null) {
                    for (int len = Math.min(4, rest.length()); len >= 2 && best == null; len--) {
                        String prefix = rest.substring(0, len);
                        if (prefix.matches("手机|系统|应用|软件|我的|本机|内置|安卓|自带|功能")) continue;
                        for (InstalledApp app : apps) {
                            if (app.lower.length() >= 2 && app.lower.startsWith(prefix) && !AgentRules.browser(app.pkg)) {
                                best = app;
                                break;
                            }
                        }
                    }
                }
            }
            // 4) 全句通用匹配（覆盖「查看短信应用中…」「给我的微信好友Catch发消息」「在备忘录里写…」等非「打开」开头的任意自然句式）
            if (best == null) {
                String cleanSentence = lower.replaceAll("[「」『』“”\"'《》【】]", "");
                String[][] sentenceAliases = new String[][]{
                        {"企业微信", "com.tencent.wework"},
                        {"微信", "com.tencent.mm"},
                        {"qq", "com.tencent.mobileqq"},
                        {"短信", "com.android.mms"},
                        {"支付宝", "com.eg.android.AlipayGphone"},
                        {"淘宝", "com.taobao.taobao"},
                        {"闲鱼", "com.taobao.idlefish"},
                        {"抖音", "com.ss.android.ugc.aweme"},
                        {"小红书", "com.xingin.xhs"},
                        {"美团", "com.sankuai.meituan"},
                        {"高德", "com.autonavi.minimap"}
                };
                for (String[] pair : sentenceAliases) {
                    if (!cleanSentence.contains(pair[0])) continue;
                    for (InstalledApp app : apps) {
                        if (app.pkg.equals(pair[1])) { best = app; break; }
                    }
                    if (best != null) break;
                    Intent li = pm.getLaunchIntentForPackage(pair[1]);
                    android.content.ComponentName cn = li == null ? null : li.getComponent();
                    if (cn != null) return new String[]{pair[0], pair[1], cn.getPackageName() + "/" + cn.getClassName()};
                }
                if (best == null && (cleanSentence.contains("短信") || cleanSentence.contains("信息应用"))) {
                    for (String syn : new String[]{"短信", "信息"}) {
                        for (InstalledApp app : apps) {
                            if (app.lower.equals(syn) && !AgentRules.browser(app.pkg)) { best = app; break; }
                        }
                        if (best != null) break;
                    }
                }
                if (best == null) {
                    String ownPkg = ctx.getPackageName();
                    for (InstalledApp app : apps) {
                        if (app.lower.length() < 2 || ownPkg.equals(app.pkg) || AgentRules.browser(app.pkg)) continue;
                        if (cleanSentence.contains(app.lower)
                                && (best == null || app.lower.length() > best.lower.length())) {
                            best = app;
                        }
                    }
                }
            }
            if (best == null) return null;
            Intent li = pm.getLaunchIntentForPackage(best.pkg);
            if (li == null || li.getComponent() == null) return null;
            android.content.ComponentName cn = li.getComponent();
            return new String[]{best.label, best.pkg, cn.getPackageName() + "/" + cn.getClassName()};
        } catch (Throwable t) {
            return null;
        }
    }

    /** 最近一次由助手成功拉起的 App 包名（空串=没有）。聊天入口 oneShot 收尾时用它判断要不要把屏幕切回任务前的页面。 */
    private static volatile String lastLaunchedPackage = "";
    public static String lastLaunchedPackage() { String p = lastLaunchedPackage; return p == null ? "" : p; }
    public static void resetLastLaunchedPackage() { lastLaunchedPackage = ""; }

    public String launchAppByName(String query) {
        return launchAppByName(this, query);
    }

    /** Launches any installed app/game by name or alias without requiring AccessibilityService. */
    public static String launchAppByName(Context ctx, String query) {
        if (ctx == null || query == null || query.trim().isEmpty()) return "";
        String q = query.trim().toLowerCase(Locale.ROOT);
        PackageManager pm = ctx.getPackageManager();
        // 0. 自身应用自反识别：绝不让「口袋妖怪 / 本应用 / 自身包名」误匹配或启动失败
        String ownPkg = ctx.getPackageName();
        String ownLabel = "";
        try {
            CharSequence lbl = ctx.getApplicationInfo().loadLabel(pm);
            if (lbl != null) ownLabel = lbl.toString().trim();
        } catch (Throwable ignored) {}
        String ownLow = ownLabel.toLowerCase(Locale.ROOT);
        if (q.equals(ownPkg.toLowerCase(Locale.ROOT))
                || (!ownLow.isEmpty() && q.equals(ownLow))
                || "口袋妖怪".equals(q) || "口袋".equals(q) || "本应用".equals(q) || "当前应用".equals(q)) {
            Intent selfLaunch = pm.getLaunchIntentForPackage(ownPkg);
            if (selfLaunch != null) {
                try {
                    selfLaunch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
                    ctx.startActivity(selfLaunch);
                    lastLaunchedPackage = ownPkg;
                    return ownLabel.isEmpty() ? "口袋妖怪" : ownLabel;
                } catch (Throwable ignored) {}
            }
        }
        // 1. Direct package name or well-known Chinese app alias (works across all OEMs & locales!)
        String knownPkg = resolveKnownAppPackage(q);
        Intent direct = pm.getLaunchIntentForPackage(knownPkg.isEmpty() ? query.trim() : knownPkg);
        if (direct != null) {
            try {
                direct.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
                ctx.startActivity(direct);
                lastLaunchedPackage = direct.getPackage() == null ? (knownPkg.isEmpty() ? query.trim() : knownPkg) : direct.getPackage();
                return query.trim();
            } catch (Throwable ignored) {}
        }
        // 2. Normalize common OEM app name synonyms across Xiaomi, Huawei/HarmonyOS, Honor, OPPO, vivo, Samsung
        String[] alts;
        if ("相册".equals(q) || "图库".equals(q)) alts = new String[] { "相册", "图库" };
        else if ("闹钟".equals(q) || "时钟".equals(q)) alts = new String[] { "闹钟", "时钟" };
        else if ("短信".equals(q) || "信息".equals(q)) alts = new String[] { "短信", "信息" };
        else if ("电话".equals(q) || "拨号".equals(q)) alts = new String[] { "电话", "拨号" };
        else if ("备忘录".equals(q) || "笔记".equals(q) || "便签".equals(q)) alts = new String[] { "备忘录", "笔记", "便签", "原子笔记", "三星笔记" };
        else if ("应用商店".equals(q) || "应用市场".equals(q) || "软件商店".equals(q)) alts = new String[] { "应用商店", "应用市场", "软件商店" };
        else if ("文件管理".equals(q) || "我的文件".equals(q)) alts = new String[] { "文件管理", "我的文件" };
        else if ("浏览器".equals(q)) alts = new String[] { "浏览器", "三星浏览器", "chrome" };
        else alts = new String[] { q };

        List<InstalledApp> apps = getInstalledApps(ctx, false);
        String bestPkg = "";
        String bestLabel = "";
        int bestScore = 0;
        for (InstalledApp app : apps) {
            int score = 0;
            for (String alt : alts) {
                int s = 0;
                if (app.lower.equals(alt) || app.pkg.toLowerCase(Locale.ROOT).equals(alt)) s = 100;
                else if (app.lower.startsWith(alt)) s = 85;
                else if (alt.length() >= 3 && app.lower.contains(alt)) s = 70 - Math.min(20, app.lower.length() - alt.length());
                if (s > score) score = s;
            }
            if (score > bestScore) {
                bestScore = score;
                bestPkg = app.pkg;
                bestLabel = app.label;
            }
        }
        // Require high confidence (exact/prefix, or >= 3-char substring) so in-app "打开视频/进入商城" doesn't hijack unrelated apps!
        if (!bestPkg.isEmpty() && bestScore >= 60) {
            Intent launch = pm.getLaunchIntentForPackage(bestPkg);
            if (launch != null) {
                try {
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
                    ctx.startActivity(launch);
                    lastLaunchedPackage = bestPkg;
                    return bestLabel.isEmpty() ? bestPkg : bestLabel;
                } catch (Throwable ignored) {}
            }
        }
        return "";
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
