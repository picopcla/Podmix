package com.podmix.next.player;

import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.annotation.Nullable;

import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Immediate offline downloads.
 *
 * Started directly by the download tap, while the app is still visible,
 * and put in the foreground in onStartCommand before any transfer work.
 * That is the whole point: a regular WorkManager job is only scheduled,
 * Android may defer it or stop it when the user leaves the screen, and
 * setForegroundAsync then fails under background foreground-service
 * restrictions. A foreground service started from the visible app keeps
 * downloading with the screen left or off. WorkManager remains only the
 * deferred retry after a transient network failure; the partial file and
 * the Range resume are shared by both engines.
 */
public final class OfflineDownloadService extends Service {
    private static final String TAG = "OfflineDownloadService";
    static final String EXTRA_ID = "id";
    static final String EXTRA_URL = "url";
    static final String EXTRA_EXTRACT_FROM = "extractFrom";
    static final String EXTRA_PATH = "path";
    private static final int NOTIFICATION_ID = 41999;
    private static final ConcurrentHashMap<String, AtomicBoolean> ACTIVE = new ConcurrentHashMap<>();
    private static final Object LIFECYCLE = new Object();
    private final ExecutorService executor = Executors.newCachedThreadPool();

    static boolean isActive(String id) {
        return ACTIVE.containsKey(id);
    }

    static void cancel(String id) {
        AtomicBoolean cancelled = ACTIVE.get(id);
        if (cancelled != null) cancelled.set(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Foreground first, unconditionally: Android requires it promptly
        // after startForegroundService, and it is what protects the
        // transfer once the user leaves the screen.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, OfflineDownloadWorker.notification(this),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION_ID, OfflineDownloadWorker.notification(this));
        }
        String id = intent == null ? null : intent.getStringExtra(EXTRA_ID);
        String url = intent == null ? null : intent.getStringExtra(EXTRA_URL);
        String extractFrom = intent == null ? null : intent.getStringExtra(EXTRA_EXTRACT_FROM);
        String path = intent == null ? null : intent.getStringExtra(EXTRA_PATH);
        if (id == null || id.isBlank() || url == null || url.isBlank() || path == null || path.isBlank()) {
            stopIfIdle();
            return START_NOT_STICKY;
        }
        AtomicBoolean cancelled = new AtomicBoolean(false);
        synchronized (LIFECYCLE) {
            if (ACTIVE.putIfAbsent(id, cancelled) != null) return START_NOT_STICKY;
        }
        executor.execute(() -> {
            try {
                OfflineDownloadWorker.Outcome outcome = OfflineDownloadWorker.runDownload(
                    getApplicationContext(), id, url, extractFrom, path, cancelled::get, 0);
                if (outcome == OfflineDownloadWorker.Outcome.RETRY && !cancelled.get()) {
                    OfflineDownloadWorker.enqueueRetry(getApplicationContext(), id, url, extractFrom, path);
                }
            } catch (Exception error) {
                Log.e(TAG, "Download service failure", error);
            } finally {
                synchronized (LIFECYCLE) {
                    ACTIVE.remove(id, cancelled);
                }
                stopIfIdle();
            }
        });
        return START_NOT_STICKY;
    }

    private void stopIfIdle() {
        synchronized (LIFECYCLE) {
            if (!ACTIVE.isEmpty()) return;
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
        }
    }

    @Override
    public void onDestroy() {
        executor.shutdown();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
