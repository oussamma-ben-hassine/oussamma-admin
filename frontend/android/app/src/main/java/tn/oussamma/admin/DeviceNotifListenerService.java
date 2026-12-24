package tn.oussamma.admin;

import android.app.Notification;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.text.TextUtils;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Captures notifications posted on the user's Android device (only when explicitly enabled
 * by the user + granted Android Notification Access) and forwards them to admin.oussamma.tn.
 */
public class DeviceNotifListenerService extends NotificationListenerService {
    public static final String KEY_CAPTURE_ENABLED = "capture_device_notifs_enabled";

    private ExecutorService executor;

    public static boolean isNotificationAccessGranted(Context ctx) {
        try {
            ComponentName cn = new ComponentName(ctx, DeviceNotifListenerService.class);
            String flat = Settings.Secure.getString(
                ctx.getContentResolver(),
                "enabled_notification_listeners"
            );
            return flat != null && flat.contains(cn.flattenToString());
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean isCaptureEnabled(Context ctx) {
        SharedPreferences prefs = ctx.getSharedPreferences(AdminPushService.PREFS_NAME, MODE_PRIVATE);
        return prefs.getBoolean(KEY_CAPTURE_ENABLED, false);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        executor = Executors.newSingleThreadExecutor();
    }

    @Override
    public void onDestroy() {
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
        super.onDestroy();
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        if (!isCaptureEnabled(this)) return;

        // Ignore our own notifications to prevent infinite feedback loops
        String pkg = sbn.getPackageName();
        if (pkg == null || pkg.isEmpty() || pkg.equals(getPackageName())) return;

        Notification notif = sbn.getNotification();
        if (notif == null) return;

        // Skip ongoing background service indicators & group summary placeholders
        if ((notif.flags & Notification.FLAG_ONGOING_EVENT) != 0) return;
        if ((notif.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;

        Bundle extras = notif.extras;
        if (extras == null) return;

        CharSequence titleCs = extras.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence textCs = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (TextUtils.isEmpty(textCs)) {
            textCs = extras.getCharSequence(Notification.EXTRA_TEXT);
        }
        if (TextUtils.isEmpty(textCs)) {
            textCs = extras.getCharSequence(Notification.EXTRA_SUB_TEXT);
        }

        String title = titleCs != null ? titleCs.toString().trim() : "";
        String body = textCs != null ? textCs.toString().trim() : "";
        if (title.isEmpty() && body.isEmpty()) return;

        String appName = resolveAppLabel(pkg);
        String key = sbn.getKey() + ":" + sbn.getPostTime() + ":" + (title + body).hashCode();
        String postedAt = formatIsoUtc(sbn.getPostTime());

        if (executor == null || executor.isShutdown()) {
            executor = Executors.newSingleThreadExecutor();
        }
        executor.execute(() -> uploadNotification(pkg, appName, title, body, key, postedAt));
    }

    private String resolveAppLabel(String packageName) {
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(packageName, 0);
            CharSequence label = pm.getApplicationLabel(ai);
            if (label != null && label.length() > 0) {
                return label.toString();
            }
        } catch (Exception ignored) {
        }
        return packageName;
    }

    private String formatIsoUtc(long epochMs) {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
        return sdf.format(new Date(epochMs > 0 ? epochMs : System.currentTimeMillis()));
    }

    private void uploadNotification(
        String pkg,
        String appName,
        String title,
        String body,
        String notifKey,
        String postedAt
    ) {
        SharedPreferences prefs = getSharedPreferences(AdminPushService.PREFS_NAME, MODE_PRIVATE);
        String token = prefs.getString(AdminPushService.KEY_TOKEN, "");
        String apiBase = prefs.getString(AdminPushService.KEY_API_BASE, "https://admin.oussamma.tn");
        if (token == null || token.isEmpty()) return;

        HttpURLConnection conn = null;
        try {
            JSONObject payload = new JSONObject();
            payload.put("device_id", AdminPushService.getOrCreateDeviceId(this));
            payload.put("device_name", AdminPushService.getDeviceDisplayName());
            payload.put("package_name", pkg);
            payload.put("app_name", appName);
            payload.put("title", title);
            payload.put("body", body);
            payload.put("notif_key", notifKey);
            payload.put("posted_at", postedAt);

            byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            URL url = new URL(apiBase + "/api/device-notifications");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setRequestProperty("Authorization", "Bearer " + token);

            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
                os.flush();
            }
            conn.getResponseCode();
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
