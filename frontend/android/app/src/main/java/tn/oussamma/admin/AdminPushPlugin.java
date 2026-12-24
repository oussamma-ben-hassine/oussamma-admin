package tn.oussamma.admin;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "AdminPush",
    permissions = {
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class AdminPushPlugin extends Plugin {

    @PluginMethod
    public void startService(PluginCall call) {
        String token = call.getString("token", "");
        String apiBase = call.getString("apiBase", "https://admin.oussamma.tn");
        if (token == null || token.isEmpty()) {
            call.reject("Token required");
            return;
        }

        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(AdminPushService.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putString(AdminPushService.KEY_TOKEN, token)
            .putString(AdminPushService.KEY_API_BASE, apiBase)
            .apply();

        Intent svc = new Intent(ctx, AdminPushService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ctx.startForegroundService(svc);
        } else {
            ctx.startService(svc);
        }

        JSObject ret = new JSObject();
        ret.put("started", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopService(PluginCall call) {
        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(AdminPushService.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().remove(AdminPushService.KEY_TOKEN).apply();
        ctx.stopService(new Intent(ctx, AdminPushService.class));
        call.resolve();
    }

    @PluginMethod
    public void getServiceStatus(PluginCall call) {
        Context ctx = getContext();
        boolean ignoringBattery = AdminPushService.isIgnoringBattery(ctx);
        boolean notifEnabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            notifEnabled = notifEnabled && ContextCompat.checkSelfPermission(
                ctx,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;
        }

        JSObject ret = new JSObject();
        ret.put("running", AdminPushService.isRunning);
        ret.put("ignoringBatteryOptimizations", ignoringBattery);
        ret.put("notificationsEnabled", notifEnabled);
        ret.put("deviceId", AdminPushService.getOrCreateDeviceId(ctx));
        ret.put("deviceName", AdminPushService.getDeviceDisplayName());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        if (getPermissionState("notifications") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationsPermCallback");
    }

    @PermissionCallback
    private void notificationsPermCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("notifications") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !AdminPushService.isIgnoringBattery(ctx)) {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        }
        call.resolve();
    }

    @PluginMethod
    public void sendLocalTest(PluginCall call) {
        String title = call.getString("title", "Oussamma Admin");
        String body = call.getString("body", "Notification de test");
        AdminPushService.showPushNotification(
            getContext(),
            (int) (System.currentTimeMillis() % 100000),
            title,
            body,
            "normal",
            "Test local"
        );
        JSObject ret = new JSObject();
        ret.put("sent", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getCaptureStatus(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        ret.put("granted", DeviceNotifListenerService.isNotificationAccessGranted(ctx));
        ret.put("enabled", DeviceNotifListenerService.isCaptureEnabled(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void setCaptureEnabled(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", false);
        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(AdminPushService.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putBoolean(DeviceNotifListenerService.KEY_CAPTURE_ENABLED, enabled).apply();
        JSObject ret = new JSObject();
        ret.put("granted", DeviceNotifListenerService.isNotificationAccessGranted(ctx));
        ret.put("enabled", enabled);
        call.resolve(ret);
    }

    @PluginMethod
    public void openNotificationListenerSettings(PluginCall call) {
        Context ctx = getContext();
        Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
        call.resolve();
    }
}
