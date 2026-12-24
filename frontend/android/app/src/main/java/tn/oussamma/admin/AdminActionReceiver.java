package tn.oussamma.admin;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.Executors;

public class AdminActionReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!"ACTION_MARK_READ".equals(intent.getAction())) return;
        int notifId = intent.getIntExtra("notif_id", 0);
        if (notifId <= 0) return;

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(notifId);
        }

        SharedPreferences prefs = context.getSharedPreferences(AdminPushService.PREFS_NAME, Context.MODE_PRIVATE);
        String token = prefs.getString(AdminPushService.KEY_TOKEN, "");
        String apiBase = prefs.getString(AdminPushService.KEY_API_BASE, "https://admin.oussamma.tn");
        if (token == null || token.isEmpty()) return;

        PendingResult pendingResult = goAsync();
        Executors.newSingleThreadExecutor().execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(apiBase + "/api/push/" + notifId + "/read");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Authorization", "Bearer " + token);
                conn.getResponseCode();
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
                pendingResult.finish();
            }
        });
    }
}
