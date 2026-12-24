package tn.oussamma.admin;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;

import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public class AdminPushService extends Service {
    public static final String PREFS_NAME = "oussamma_admin_push_prefs";
    public static final String KEY_TOKEN = "jwt_token";
    public static final String KEY_API_BASE = "api_base";
    public static final String KEY_SEEN_IDS = "seen_notif_ids";
    public static final String KEY_LAST_ID = "last_notif_id";
    public static final String KEY_DEVICE_ID = "device_id";

    public static final String CHANNEL_BG = "admin_bg_service_v1";
    public static final String CHANNEL_NORMAL = "admin_push_normal_v1";
    public static final String CHANNEL_URGENT = "admin_push_urgent_v1";
    private static final int FG_NOTIFICATION_ID = 7001;

    private ScheduledExecutorService poller;
    private ExecutorService sseExecutor;
    private ExecutorService ackExecutor;
    private volatile boolean stopRequested = false;
    private volatile HttpURLConnection activeSseConn = null;
    public static volatile boolean isRunning = false;

    public static String getOrCreateDeviceId(Context ctx) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String id = prefs.getString(KEY_DEVICE_ID, "");
        if (id == null || id.isEmpty()) {
            try {
                id = Settings.Secure.getString(ctx.getContentResolver(), Settings.Secure.ANDROID_ID);
            } catch (Exception ignored) {
            }
            if (id == null || id.isEmpty()) {
                id = "android-" + UUID.randomUUID().toString().substring(0, 12);
            }
            prefs.edit().putString(KEY_DEVICE_ID, id).apply();
        }
        return id;
    }

    public static String getDeviceDisplayName() {
        String manuf = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
        String model = Build.MODEL != null ? Build.MODEL.trim() : "Android";
        if (!manuf.isEmpty() && !model.toLowerCase().startsWith(manuf.toLowerCase())) {
            return Character.toUpperCase(manuf.charAt(0)) + manuf.substring(1) + " " + model;
        }
        return model;
    }

    public static boolean isIgnoringBattery(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                return pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
            }
        }
        return true;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannels(this);
        stopRequested = false;
        isRunning = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification fg = buildForegroundNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(FG_NOTIFICATION_ID, fg, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(FG_NOTIFICATION_ID, fg);
        }

        if (ackExecutor == null || ackExecutor.isShutdown()) {
            ackExecutor = Executors.newSingleThreadExecutor();
        }

        if (poller == null || poller.isShutdown()) {
            poller = Executors.newSingleThreadScheduledExecutor();
            poller.scheduleWithFixedDelay(this::pollPendingNotifications, 1, 20, TimeUnit.SECONDS);
        }

        if (sseExecutor == null || sseExecutor.isShutdown()) {
            sseExecutor = Executors.newSingleThreadExecutor();
            sseExecutor.execute(this::runSseLoop);
        }

        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String token = prefs.getString(KEY_TOKEN, "");
        if (!token.isEmpty()) {
            Intent restartIntent = new Intent(getApplicationContext(), AdminPushService.class);
            PendingIntent pi = PendingIntent.getService(
                getApplicationContext(),
                7002,
                restartIntent,
                PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE
            );
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.set(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + 3000, pi);
            }
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        stopRequested = true;
        isRunning = false;
        if (activeSseConn != null) {
            try {
                activeSseConn.disconnect();
            } catch (Exception ignored) {
            }
            activeSseConn = null;
        }
        if (poller != null) {
            poller.shutdownNow();
            poller = null;
        }
        if (sseExecutor != null) {
            sseExecutor.shutdownNow();
            sseExecutor = null;
        }
        if (ackExecutor != null) {
            ackExecutor.shutdownNow();
            ackExecutor = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    public static void createChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel bg = new NotificationChannel(
            CHANNEL_BG,
            "Liaison Tour de Contrôle (arrière-plan)",
            NotificationManager.IMPORTANCE_MIN
        );
        bg.setShowBadge(false);
        bg.setSound(null, null);
        nm.createNotificationChannel(bg);

        Uri notifSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        AudioAttributes notifAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();

        NotificationChannel normal = new NotificationChannel(
            CHANNEL_NORMAL,
            "Notifications Push Tour de Contrôle",
            NotificationManager.IMPORTANCE_HIGH
        );
        normal.setDescription("Notifications push instantanées envoyées depuis admin.oussamma.tn");
        normal.enableVibration(true);
        normal.setVibrationPattern(new long[]{0, 250, 150, 250});
        normal.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        normal.setSound(notifSound, notifAttrs);
        nm.createNotificationChannel(normal);

        Uri alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
        if (alarmSound == null) alarmSound = notifSound;
        AudioAttributes urgentAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();

        NotificationChannel urgent = new NotificationChannel(
            CHANNEL_URGENT,
            "Alertes Urgentes Super-Admin",
            NotificationManager.IMPORTANCE_HIGH
        );
        urgent.setDescription("Alertes prioritaires critiques de la Tour de Contrôle");
        urgent.enableVibration(true);
        urgent.setVibrationPattern(new long[]{0, 400, 180, 400, 180, 600});
        urgent.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        urgent.setSound(alarmSound, urgentAttrs);
        nm.createNotificationChannel(urgent);
    }

    private Notification buildForegroundNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new NotificationCompat.Builder(this, CHANNEL_BG)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Oussamma Admin actif")
            .setContentText("Connecté à la Tour de Contrôle (admin.oussamma.tn)")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(pi)
            .build();
    }

    private void attachDeviceHeaders(HttpURLConnection conn, String token) {
        conn.setRequestProperty("Authorization", "Bearer " + token);
        conn.setRequestProperty("X-Device-Id", getOrCreateDeviceId(this));
        conn.setRequestProperty("X-Device-Name", getDeviceDisplayName());
        conn.setRequestProperty("X-App-Version", "1.0.0");
        conn.setRequestProperty("X-Ignoring-Battery", isIgnoringBattery(this) ? "1" : "0");
    }

    /** Real-time SSE listener for sub-second push notification delivery */
    private void runSseLoop() {
        long backoffMs = 3000;
        while (!stopRequested) {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            String token = prefs.getString(KEY_TOKEN, "");
            String apiBase = prefs.getString(KEY_API_BASE, "https://admin.oussamma.tn");
            if (token == null || token.isEmpty()) {
                try {
                    Thread.sleep(5000);
                } catch (InterruptedException e) {
                    break;
                }
                continue;
            }

            HttpURLConnection conn = null;
            try {
                URL url = new URL(apiBase + "/api/push/stream");
                conn = (HttpURLConnection) url.openConnection();
                activeSseConn = conn;
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(65000);
                conn.setRequestProperty("Accept", "text/event-stream");
                attachDeviceHeaders(conn, token);

                int code = conn.getResponseCode();
                if (code == 200) {
                    backoffMs = 3000;
                    BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()));
                    String currentEvent = "message";
                    StringBuilder dataBuf = new StringBuilder();
                    String line;
                    while (!stopRequested && (line = br.readLine()) != null) {
                        if (line.isEmpty()) {
                            if ("push".equals(currentEvent) && dataBuf.length() > 0) {
                                try {
                                    JSONObject item = new JSONObject(dataBuf.toString());
                                    handleIncomingNotification(item);
                                } catch (Exception ignored) {
                                }
                            }
                            currentEvent = "message";
                            dataBuf.setLength(0);
                        } else if (line.startsWith("event:")) {
                            currentEvent = line.substring(6).trim();
                        } else if (line.startsWith("data:")) {
                            if (dataBuf.length() > 0) dataBuf.append('\n');
                            dataBuf.append(line.substring(5).trim());
                        }
                    }
                    br.close();
                } else if (code == 401 || code == 403) {
                    backoffMs = 30000;
                }
            } catch (Exception ignored) {
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
                activeSseConn = null;
            }

            if (stopRequested) break;
            try {
                Thread.sleep(backoffMs);
            } catch (InterruptedException e) {
                break;
            }
            backoffMs = Math.min(backoffMs + 2000, 15000);
        }
    }

    /** Periodic safety poller & heartbeat in case SSE briefly dropped */
    private void pollPendingNotifications() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String token = prefs.getString(KEY_TOKEN, "");
        String apiBase = prefs.getString(KEY_API_BASE, "https://admin.oussamma.tn");
        if (token == null || token.isEmpty()) return;

        long lastId = prefs.getLong(KEY_LAST_ID, 0);
        HttpURLConnection conn = null;
        try {
            URL url = new URL(apiBase + "/api/push/pending?since_id=" + lastId);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            attachDeviceHeaders(conn, token);

            if (conn.getResponseCode() != 200) return;

            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            br.close();

            JSONObject root = new JSONObject(sb.toString());
            JSONArray arr = root.optJSONArray("notifications");
            if (arr == null || arr.length() == 0) return;

            for (int i = 0; i < arr.length(); i++) {
                handleIncomingNotification(arr.getJSONObject(i));
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private synchronized void handleIncomingNotification(JSONObject item) {
        long id = item.optLong("id", 0);
        if (id <= 0) return;

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String idKey = String.valueOf(id);
        Set<String> seen = new HashSet<>(prefs.getStringSet(KEY_SEEN_IDS, new HashSet<>()));
        if (seen.contains(idKey)) return;

        String title = item.optString("title", "Oussamma Admin");
        String body = item.optString("body", "");
        String priority = item.optString("priority", "normal");
        String source = item.optString("source", "Tour de Contrôle");
        String eventType = item.optString("event_type", "system");
        String label = formatEventLabel(eventType);
        String subText = label.isEmpty() ? source : (label + " · " + source);

        showPushNotification(this, (int) id, title, body, priority, subText);

        seen.add(idKey);
        if (seen.size() > 300) {
            Set<String> trimmed = new HashSet<>();
            int idx = 0;
            for (String s : seen) {
                if (idx++ >= 120) trimmed.add(s);
            }
            seen = trimmed;
        }
        long prevLast = prefs.getLong(KEY_LAST_ID, 0);
        prefs.edit()
            .putStringSet(KEY_SEEN_IDS, seen)
            .putLong(KEY_LAST_ID, Math.max(prevLast, id))
            .apply();

        ackDeliveredAsync(id);
    }

    private void ackDeliveredAsync(long notifId) {
        if (ackExecutor == null || ackExecutor.isShutdown()) return;
        ackExecutor.execute(() -> {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            String token = prefs.getString(KEY_TOKEN, "");
            String apiBase = prefs.getString(KEY_API_BASE, "https://admin.oussamma.tn");
            if (token == null || token.isEmpty()) return;

            HttpURLConnection conn = null;
            try {
                URL url = new URL(apiBase + "/api/push/" + notifId + "/delivered");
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
            }
        });
    }

    public static String formatEventLabel(String eventType) {
        if (eventType == null) return "";
        switch (eventType.toLowerCase()) {
            case "login": return "Connexion";
            case "change": return "Changement";
            case "report": return "Rapport";
            case "alert": return "Alerte";
            default: return "";
        }
    }

    public static void showPushNotification(
        Context ctx,
        int notifId,
        String title,
        String body,
        String priority,
        String source
    ) {
        createChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;

        boolean urgent = "urgent".equalsIgnoreCase(priority);
        String channelId = urgent ? CHANNEL_URGENT : CHANNEL_NORMAL;

        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
            ctx,
            notifId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, channelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setSubText(source != null && !source.isEmpty() ? source : "Tour de Contrôle")
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(urgent ? NotificationCompat.PRIORITY_MAX : NotificationCompat.PRIORITY_HIGH)
            .setCategory(urgent ? NotificationCompat.CATEGORY_ALARM : NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(openPi);

        if (notifId > 0) {
            Intent readIntent = new Intent(ctx, AdminActionReceiver.class);
            readIntent.setAction("ACTION_MARK_READ");
            readIntent.putExtra("notif_id", notifId);
            PendingIntent readPi = PendingIntent.getBroadcast(
                ctx,
                notifId + 100000,
                readIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            builder.addAction(0, "✓ Marquer lu", readPi);
        }

        nm.notify(notifId, builder.build());
    }
}
