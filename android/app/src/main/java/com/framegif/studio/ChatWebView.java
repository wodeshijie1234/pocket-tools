package com.framegif.studio;

import android.content.Context;
import android.graphics.Rect;
import android.util.AttributeSet;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

/** Keep Chromium's selection handles, but let chat draw its own actions for message text. */
public final class ChatWebView extends CapacitorWebView {
    public ChatWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        if (type != ActionMode.TYPE_FLOATING) return super.startActionMode(callback, type);
        SelectionCallback wrapper = new SelectionCallback(callback);
        ActionMode mode = super.startActionMode(wrapper, type);
        if (mode != null) {
            // Only ask for a boolean. Neither the selection nor the clipboard crosses the bridge.
            evaluateJavascript("!!document.getElementById('chat-sel-bar')?.ownsSelection?.()",
                    result -> wrapper.resolve(mode, "true".equals(result)));
        }
        return mode;
    }

    private static final class SelectionCallback extends ActionMode.Callback2 {
        private final ActionMode.Callback delegate;
        private boolean systemMenu, chatMenu, destroyed;

        SelectionCallback(ActionMode.Callback delegate) {
            this.delegate = delegate;
        }

        void resolve(ActionMode mode, boolean chat) {
            if (destroyed) return;
            chatMenu = chat;
            systemMenu = !chat;
            if (chat) mode.invalidate();
            else mode.invalidateContentRect();
        }

        @Override public boolean onCreateActionMode(ActionMode mode, Menu menu) {
            return delegate.onCreateActionMode(mode, menu);
        }

        @Override public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
            boolean changed = delegate.onPrepareActionMode(mode, menu);
            if (!chatMenu) return changed;
            menu.clear();
            return true;
        }

        @Override public void onGetContentRect(ActionMode mode, View view, Rect outRect) {
            if (!systemMenu) {
                // Keep the floating toolbar offscreen while the renderer answers, including on drag.
                outRect.set(-10000, -10000, -9999, -9999);
            } else if (delegate instanceof ActionMode.Callback2) {
                ((ActionMode.Callback2) delegate).onGetContentRect(mode, view, outRect);
            } else {
                super.onGetContentRect(mode, view, outRect);
            }
        }

        @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
            return delegate.onActionItemClicked(mode, item);
        }

        @Override public void onDestroyActionMode(ActionMode mode) {
            destroyed = true;
            delegate.onDestroyActionMode(mode);
        }
    }
}
