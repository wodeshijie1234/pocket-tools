package com.framegif.studio;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name="MonitorBackground")
public class MonitorBackgroundPlugin extends Plugin {
    @PluginMethod public void sync(PluginCall call) {
        JSObject state = call.getObject("state");
        if (state == null) { call.reject("缺少巡检配置"); return; }
        getBridge().execute(() -> {
            try {
                call.resolve(JSObject.fromJSONObject(MonitorBackgroundStore.sync(getContext(), state)));
            } catch (Exception error) {
                call.reject("后台巡检配置未能保存，请重新打开应用后重试");
            }
        });
    }
}
