package com.podmix.next.player;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.content.SharedPreferences;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.ForegroundInfo;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

import org.schabi.newpipe.extractor.MediaFormat;
import org.schabi.newpipe.extractor.NewPipe;
import org.schabi.newpipe.extractor.downloader.Downloader;
import org.schabi.newpipe.extractor.stream.AudioStream;
import org.schabi.newpipe.extractor.stream.StreamExtractor;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Télécharge l'audio avec l'UID de Podmix plutôt qu'avec le DownloadManager
 * système. Ce dernier peut laisser une requête bloquée à 0 % sur certains
 * appareils Samsung lorsque le téléphone utilise un VPN.
 */
public final class OfflineDownloadWorker extends Worker {
    private static final String TAG = "OfflineDownloadWorker";
    public static final String INPUT_ID = "id";
    public static final String INPUT_URL = "url";
    public static final String INPUT_EXTRACT_FROM = "extractFrom";
    public static final String INPUT_PATH = "path";
    private static final int BUFFER_SIZE = 32 * 1024;
    private static final int MAX_RETRY_ATTEMPTS = 10;
    private static final String CHANNEL_ID = "podmix_downloads";
    private static final int PREFERRED_AUDIO_BITRATE_KBPS = 128;
    private static final String USER_AGENT =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
    private static final OkHttpClient HTTP_CLIENT = new OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .followRedirects(true)
        .build();
    private static volatile boolean newPipeInitialized;
    // One writer per episode, whichever engine runs it: the foreground
    // service started by a tap, or this worker as the network retry.
    private static final ConcurrentHashMap<String, Object> LOCKS = new ConcurrentHashMap<>();

    enum Outcome { SUCCESS, RETRY, FAILURE, CANCELLED }

    static String workName(String id) {
        return "podmix-offline-" + Integer.toHexString(id.hashCode());
    }

    /** A queued/downloading record only counts as running if the
     *  foreground service really holds it; a stale WorkManager record
     *  must be restartable by tapping download again. */
    static boolean shouldReturnExisting(String status, boolean foregroundActive) {
        return "completed".equals(status)
            || (foregroundActive && ("queued".equals(status) || "downloading".equals(status)));
    }

    /** Deferred retry, used only when the immediate foreground download
     *  could not start or hit a transient network failure. */
    static void enqueueRetry(Context context, String id, String url, String extractFrom, String path) {
        Data input = new Data.Builder()
            .putString(INPUT_ID, id)
            .putString(INPUT_URL, url)
            .putString(INPUT_EXTRACT_FROM, extractFrom)
            .putString(INPUT_PATH, path)
            .build();
        OneTimeWorkRequest work = new OneTimeWorkRequest.Builder(OfflineDownloadWorker.class)
            .setInputData(input)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
            .build();
        WorkManager.getInstance(context).enqueueUniqueWork(workName(id), ExistingWorkPolicy.REPLACE, work);
    }

    public OfflineDownloadWorker(@NonNull Context context, @NonNull WorkerParameters parameters) {
        super(context, parameters);
    }

    @NonNull
    @Override
    public Result doWork() {
        String id = getInputData().getString(INPUT_ID);
        String url = getInputData().getString(INPUT_URL);
        String extractFrom = getInputData().getString(INPUT_EXTRACT_FROM);
        String path = getInputData().getString(INPUT_PATH);
        if (id == null || id.isBlank() || url == null || url.isBlank() || path == null || path.isBlank()) {
            return Result.failure();
        }
        // Retry path only: promotion may be refused in the background,
        // the resumable partial still carries the download.
        promoteToForeground(id);
        Outcome outcome = runDownload(getApplicationContext(), id, url, extractFrom, path,
            this::isStopped, getRunAttemptCount());
        return switch (outcome) {
            case SUCCESS -> Result.success();
            case RETRY, CANCELLED -> Result.retry();
            case FAILURE -> Result.failure();
        };
    }

    /**
     * The transfer itself, shared by the foreground service (started
     * directly by the tap, so leaving the screen cannot stop it) and by
     * this worker (deferred network retry).
     */
    static Outcome runDownload(Context context, String id, String url, String extractFrom,
            String path, BooleanSupplier stopped, int attempt) {
        synchronized (LOCKS.computeIfAbsent(id, key -> new Object())) {
            return runDownloadLocked(context, id, url, extractFrom, path, stopped, attempt);
        }
    }

    private static Outcome runDownloadLocked(Context context, String id, String url,
            String extractFrom, String path, BooleanSupplier stopped, int attempt) {
        SharedPreferences preferences = context.getSharedPreferences("podmix_downloads", Context.MODE_PRIVATE);
        File destination = new File(path);
        File partial = new File(path + ".part");
        File parent = destination.getParentFile();
        if (parent == null || (!parent.exists() && !parent.mkdirs())) {
            saveFailure(preferences, id, "Dossier hors connexion inaccessible");
            return Outcome.FAILURE;
        }

        preferences.edit().putString(id + ".status", "downloading").remove(id + ".error").apply();
        String downloadUrl = url;
        boolean extractedOnDevice = false;
        if (extractFrom != null && !extractFrom.isBlank()) {
            try {
                downloadUrl = resolveAudioUrl(extractFrom);
                extractedOnDevice = true;
            } catch (Exception error) {
                Log.w(TAG, "Embedded extraction failed; using relay fallback", error);
                // Le relais historique reste le filet de sécurité si un site
                // change ou si l'extracteur embarqué ne peut pas répondre.
                downloadUrl = url;
            }
        }
        Request.Builder request = new Request.Builder()
            .url(downloadUrl)
            .header("User-Agent", extractedOnDevice ? USER_AGENT : "Podmix/1.0 Android")
            .header("Accept", "audio/*,*/*;q=0.8")
            .header("Accept-Encoding", "identity");
        // The relay fallback can be the protected PodMix API stream, while
        // an extracted or RSS URL is a third party. Only a URL of the
        // configured API gets the token, and OkHttp drops Authorization by
        // itself if a redirect changes host.
        String authorization = ApiCredentialStore.load(context)
            .authorizationFor(downloadUrl);
        if (authorization != null) request.header("Authorization", authorization);
        // Android stops regular WorkManager jobs when the app leaves the
        // screen. The partial file is therefore the download: keep it and
        // ask the source for the missing tail instead of starting over.
        long existing = partial.isFile() ? partial.length() : 0;
        if (existing > 0) request.header("Range", "bytes=" + existing + "-");
        try (Response response = HTTP_CLIENT.newCall(request.build()).execute()) {
            if (response.code() == 416 && existing > 0) {
                long knownTotal = preferences.getLong(id + ".totalBytes", -1);
                if (knownTotal == existing) {
                    finishDownload(preferences, id, partial, destination, existing, knownTotal);
                    return Outcome.SUCCESS;
                }
                // Partial longer than the source (file changed): only then
                // is it unusable. Drop it and let the retry start clean.
                partial.delete();
                throw new IOException("Fichier partiel incompatible");
            }
            if (!response.isSuccessful()) throw new HttpStatusException(response.code());
            ResponseBody body = response.body();
            if (body == null) throw new IOException("Réponse audio vide");
            boolean resumed = isResume(response.code(), existing, response.header("Content-Range"));
            long total = totalBytes(resumed, existing, body.contentLength(), response.header("Content-Range"));
            long downloaded = resumed ? existing : 0;
            preferences.edit().putLong(id + ".totalBytes", total).putLong(id + ".bytesDownloaded", downloaded).apply();

            long lastSavedAt = 0;
            try (InputStream input = body.byteStream(); FileOutputStream output = new FileOutputStream(partial, resumed)) {
                byte[] buffer = new byte[BUFFER_SIZE];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    if (stopped.getAsBoolean()) throw new IOException("Téléchargement interrompu");
                    output.write(buffer, 0, read);
                    downloaded += read;
                    long now = System.currentTimeMillis();
                    if (now - lastSavedAt >= 250) {
                        preferences.edit().putLong(id + ".bytesDownloaded", downloaded).apply();
                        lastSavedAt = now;
                    }
                }
                output.getFD().sync();
            }
            if (total > 0 && downloaded < total) throw new IOException("Flux audio interrompu");
            finishDownload(preferences, id, partial, destination, downloaded, total);
            return Outcome.SUCCESS;
        } catch (Exception error) {
            // Never delete the partial file: a stop by Android, a network
            // cut or a retry must resume from it, not from zero.
            if (partial.isFile()) {
                preferences.edit().putLong(id + ".bytesDownloaded", partial.length()).apply();
            }
            if (stopped.getAsBoolean()) return Outcome.CANCELLED;
            if (isTransient(error) && attempt < MAX_RETRY_ATTEMPTS) {
                preferences.edit()
                    .putString(id + ".status", "queued")
                    .putString(id + ".error", "Nouvelle tentative automatique")
                    .apply();
                return Outcome.RETRY;
            }
            saveFailure(preferences, id, error.getMessage());
            return Outcome.FAILURE;
        }
    }


    static android.app.Notification notification(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            manager.createNotificationChannel(new NotificationChannel(
                CHANNEL_ID, "Téléchargements", NotificationManager.IMPORTANCE_LOW));
        }
        return new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(com.podmix.next.R.mipmap.ic_launcher)
            .setContentTitle("Podmix")
            .setContentText("Téléchargement en cours…")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build();
    }

    private void promoteToForeground(String id) {
        try {
            int notificationId = 42000 + Math.floorMod(id.hashCode(), 10000);
            ForegroundInfo info = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? new ForegroundInfo(notificationId, notification(getApplicationContext()),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
                : new ForegroundInfo(notificationId, notification(getApplicationContext()));
            setForegroundAsync(info).get();
        } catch (Exception error) {
            Log.w(TAG, "Foreground promotion refused", error);
        }
    }

    private static void finishDownload(SharedPreferences preferences, String id, File partial,
            File destination, long downloaded, long total) throws IOException {
        if (destination.exists() && !destination.delete()) throw new IOException("Impossible de remplacer le fichier audio");
        if (!partial.renameTo(destination)) throw new IOException("Finalisation du fichier audio impossible");
        preferences.edit()
            .putString(id + ".status", "completed")
            .putLong(id + ".bytesDownloaded", downloaded)
            .putLong(id + ".totalBytes", total >= 0 ? total : downloaded)
            .remove(id + ".error")
            .apply();
    }

    /** A 206 whose Content-Range starts exactly at the partial size. */
    static boolean isResume(int code, long existing, String contentRange) {
        if (code != 206 || existing <= 0 || contentRange == null) return false;
        java.util.regex.Matcher m = java.util.regex.Pattern
            .compile("bytes (\\d+)-(\\d+)/(\\d+|\\*)").matcher(contentRange.trim());
        return m.matches() && Long.parseLong(m.group(1)) == existing;
    }

    static long totalBytes(boolean resumed, long existing, long contentLength, String contentRange) {
        if (resumed && contentRange != null) {
            int slash = contentRange.lastIndexOf('/');
            if (slash >= 0) {
                try { return Long.parseLong(contentRange.substring(slash + 1).trim()); }
                catch (NumberFormatException ignored) { }
            }
            return contentLength >= 0 ? existing + contentLength : -1;
        }
        return contentLength;
    }

    private static String resolveAudioUrl(String pageUrl) throws Exception {
        ensureNewPipeInitialized();
        StreamExtractor extractor = NewPipe.getServiceByUrl(pageUrl).getStreamExtractor(pageUrl);
        extractor.fetchPage();
        List<AudioStream> streams = extractor.getAudioStreams();
        if (streams == null || streams.isEmpty()) throw new IOException("Aucun flux audio direct");

        AudioStream preferred = null;
        int preferredDistance = Integer.MAX_VALUE;
        AudioStream highest = null;
        int highestBitrate = Integer.MIN_VALUE;
        for (AudioStream stream : streams) {
            if (stream == null || !stream.isUrl() || stream.getUrl() == null || stream.getUrl().isBlank()) continue;
            int bitrate = bitrateKbps(stream);
            if (highest == null || bitrate > highestBitrate) {
                highest = stream;
                highestBitrate = bitrate;
            }
            if (isM4a(stream)) {
                int distance = Math.abs(bitrate - PREFERRED_AUDIO_BITRATE_KBPS);
                if (preferred == null || distance < preferredDistance
                        || (distance == preferredDistance && bitrate > bitrateKbps(preferred))) {
                    preferred = stream;
                    preferredDistance = distance;
                }
            }
        }
        AudioStream selected = preferred != null ? preferred : highest;
        if (selected == null) throw new IOException("Aucune URL audio directe");
        return selected.getUrl();
    }

    private static int bitrateKbps(AudioStream stream) {
        int bitrate = stream.getAverageBitrate();
        if (bitrate <= 0) bitrate = stream.getBitrate();
        if (bitrate <= 0) return 0;
        return bitrate > 10_000 ? Math.round(bitrate / 1_000f) : bitrate;
    }

    private static boolean isM4a(AudioStream stream) {
        if (stream.getFormat() == MediaFormat.M4A) return true;
        String codec = stream.getCodec();
        return codec != null && codec.toLowerCase(Locale.ROOT).contains("mp4a");
    }

    private static void ensureNewPipeInitialized() {
        if (newPipeInitialized) return;
        synchronized (OfflineDownloadWorker.class) {
            if (!newPipeInitialized) {
                NewPipe.init(new OkHttpNewPipeDownloader(HTTP_CLIENT));
                newPipeInitialized = true;
            }
        }
    }

    private static final class OkHttpNewPipeDownloader extends Downloader {
        private final OkHttpClient client;

        OkHttpNewPipeDownloader(OkHttpClient client) {
            this.client = client;
        }

        @NonNull
        @Override
        public org.schabi.newpipe.extractor.downloader.Response execute(
                @NonNull org.schabi.newpipe.extractor.downloader.Request request) throws IOException {
            Request.Builder builder = new Request.Builder().url(request.url());
            boolean hasUserAgent = false;
            for (Map.Entry<String, List<String>> header : request.headers().entrySet()) {
                if (header.getKey().equalsIgnoreCase("User-Agent")) hasUserAgent = true;
                for (String value : header.getValue()) builder.addHeader(header.getKey(), value);
            }
            if (!hasUserAgent) builder.header("User-Agent", USER_AGENT);

            String method = request.httpMethod().toUpperCase(Locale.ROOT);
            RequestBody body = ("GET".equals(method) || "HEAD".equals(method))
                ? null
                : RequestBody.create(request.dataToSend() == null ? new byte[0] : request.dataToSend(), null);
            builder.method(method, body);
            try (Response response = client.newCall(builder.build()).execute()) {
                ResponseBody responseBody = response.body();
                return new org.schabi.newpipe.extractor.downloader.Response(
                    response.code(),
                    response.message(),
                    response.headers().toMultimap(),
                    responseBody == null ? "" : responseBody.string(),
                    response.request().url().toString()
                );
            }
        }
    }

    static boolean isTransient(Exception error) {
        if (error instanceof HttpStatusException status) {
            return status.code == 408 || status.code == 429 || status.code >= 500;
        }
        return error instanceof IOException;
    }

    static final class HttpStatusException extends IOException {
        final int code;

        HttpStatusException(int code) {
            super("Serveur audio : HTTP " + code);
            this.code = code;
        }
    }

    private static void saveFailure(SharedPreferences preferences, String id, String message) {
        preferences.edit().putString(id + ".status", "failed")
            .putString(id + ".error", message == null ? "Téléchargement impossible" : message).apply();
    }
}
