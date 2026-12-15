package com.podmix.next.player;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.FileInputStream;
import java.security.MessageDigest;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

public class ArtworkProvider extends ContentProvider {
    private static final String PREFERENCES = "podmix-artwork";
    // A remote original may be large; it is streamed to disk and reduced to
    // a thumbnail before it becomes the cached file, so this only bounds
    // the download itself.
    private static final long MAX_DOWNLOAD_BYTES = 10L * 1024L * 1024L;
    // Whole on-disk cache, least recently used first out. Artwork used to
    // accumulate originals without any bound.
    private static final long MAX_CACHE_BYTES = 64L * 1024L * 1024L;
    // Hard bound for a base64 data URI handed to the WebView: about 1 MiB of
    // text at most, instead of a 3 MiB original (4 MiB of base64) per cover.
    private static final long MAX_WEB_DATA_BYTES = 768L * 1024L;
    // An original this small, within the thumbnail size, is kept as is.
    private static final long MAX_STORED_ORIGINAL_BYTES = 512L * 1024L;
    private static final int MAX_THUMBNAIL_DIMENSION = 800;
    private static final int THUMBNAIL_JPEG_QUALITY = 85;
    private static final char[] HEX = "0123456789abcdef".toCharArray();
    // Downloads, thumbnailing and eviction touch the same files. Prefetch
    // already runs on a single executor and Android Auto asks for covers one
    // by one, so one lock costs nothing visible and removes the races
    // between a prefetch and an openFile for the same cover.
    private static final Object CACHE_LOCK = new Object();
    private static final OkHttpClient client = new OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build();

    /**
     * Content URI for a remote cover, without writing anything. Building the
     * Android Auto library calls this for every entry: it must stay free of
     * preferences writes (the old code applied one write per library entry).
     * The URL itself is recorded by {@link #register} or
     * {@link #registerAll}, which is what lets {@link #openFile} find it.
     */
    @Nullable
    public static Uri uriFor(Context context, @Nullable String remoteUrl) {
        String key = keyFor(remoteUrl);
        return key == null ? null : contentUri(context, key);
    }

    @Nullable
    public static Uri register(Context context, @Nullable String remoteUrl) {
        String key = keyFor(remoteUrl);
        if (key == null) return null;
        SharedPreferences preferences = preferences(context);
        if (!remoteUrl.equals(preferences.getString(key, null))) {
            preferences.edit().putString(key, remoteUrl).apply();
        }
        return contentUri(context, key);
    }

    /**
     * Records every URL that is not known yet in a single preferences write,
     * and writes nothing at all when they are all known. Returns how many
     * registrations were added.
     */
    public static int registerAll(Context context, Collection<String> remoteUrls) {
        Map<String, String> wanted = new LinkedHashMap<>();
        for (String remoteUrl : remoteUrls) {
            String key = keyFor(remoteUrl);
            if (key != null) wanted.put(key, remoteUrl);
        }
        if (wanted.isEmpty()) return 0;
        SharedPreferences preferences = preferences(context);
        Map<String, String> existing = new LinkedHashMap<>();
        for (String key : wanted.keySet()) {
            String stored = preferences.getString(key, null);
            if (stored != null) existing.put(key, stored);
        }
        Map<String, String> missing = ArtworkCachePolicy.missingRegistrations(wanted, existing);
        if (missing.isEmpty()) return 0;
        SharedPreferences.Editor editor = preferences.edit();
        for (Map.Entry<String, String> entry : missing.entrySet()) {
            editor.putString(entry.getKey(), entry.getValue());
        }
        editor.apply();
        return missing.size();
    }

    @Nullable
    private static String keyFor(@Nullable String remoteUrl) {
        if (remoteUrl == null || remoteUrl.isBlank()) return null;
        String scheme = Uri.parse(remoteUrl).getScheme();
        if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) return null;
        return sha256(remoteUrl);
    }

    private static Uri contentUri(Context context, String key) {
        return new Uri.Builder()
            .scheme("content")
            .authority(context.getPackageName() + ".artwork")
            .appendPath(key)
            .build();
    }

    /**
     * Télécharge une illustration dans le stockage privé persistant de
     * l'application. L'URI retournée reste lisible par le WebView et Android
     * Auto, même lorsqu'il n'y a plus de réseau.
     */
    @Nullable
    public static Uri prefetch(Context context, @Nullable String remoteUrl) throws FileNotFoundException {
        Uri uri = register(context, remoteUrl);
        if (uri == null) return null;
        String key = uri.getLastPathSegment();
        if (key == null) return null;
        synchronized (CACHE_LOCK) {
            File directory = artworkDirectory(context);
            if (!directory.exists() && !directory.mkdirs()) {
                throw new FileNotFoundException("Cache d'illustrations indisponible");
            }
            File cached = new File(directory, key);
            if (!cached.isFile() || cached.length() == 0) download(remoteUrl, cached);
            // Also reduces an oversized original cached by an older release.
            normalizeCachedImage(cached);
            // Last use drives the eviction order.
            cached.setLastModified(System.currentTimeMillis());
            evictOverflow(directory, key);
        }
        return uri;
    }

    /** Une data URI est la forme la plus fiable pour le WebView Capacitor :
     * elle garde la vraie jaquette hors connexion sans dépendre de content://.
     * Elle ne transporte que la vignette mise en cache, jamais un original
     * énorme : au-delà de la borne, l'appelant garde l'URI content://. */
    @Nullable
    public static String webDataUrl(Context context, @Nullable String remoteUrl) throws FileNotFoundException {
        Uri uri = prefetch(context, remoteUrl);
        if (uri == null || remoteUrl == null) return null;
        String key = uri.getLastPathSegment();
        if (key == null) return null;
        File cached = new File(artworkDirectory(context), key);
        if (!cached.isFile() || cached.length() == 0 || cached.length() > MAX_WEB_DATA_BYTES) return null;
        byte[] bytes = new byte[(int) cached.length()];
        try (FileInputStream input = new FileInputStream(cached)) {
            int offset = 0;
            while (offset < bytes.length) {
                int read = input.read(bytes, offset, bytes.length - offset);
                if (read < 0) throw new IOException("Illustration incomplète");
                offset += read;
            }
        } catch (IOException error) {
            FileNotFoundException failure = new FileNotFoundException("Lecture de l'illustration impossible");
            failure.initCause(error);
            throw failure;
        }
        String mimeType = ArtworkCachePolicy.sniffMimeType(bytes, bytes.length);
        return "data:" + (mimeType == null ? mimeType(remoteUrl) : mimeType)
            + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Nullable
    @Override
    public Cursor query(
        @NonNull Uri uri,
        @Nullable String[] projection,
        @Nullable String selection,
        @Nullable String[] selectionArgs,
        @Nullable String sortOrder
    ) {
        return null;
    }

    @Nullable
    @Override
    public String getType(@NonNull Uri uri) {
        Context context = getContext();
        if (context == null) return "image/*";
        String key = uri.getLastPathSegment();
        if (key != null && key.matches("[a-f0-9]{64}")) {
            // The cached file is a thumbnail we encoded, so its header is
            // the truth; the remote extension may say .png for a JPEG.
            String sniffed = sniffMimeType(new File(artworkDirectory(context), key));
            if (sniffed != null) return sniffed;
        }
        String remoteUrl = preferences(context).getString(key, "");
        return mimeType(remoteUrl == null ? "" : remoteUrl);
    }

    @Nullable
    @Override
    public Uri insert(@NonNull Uri uri, @Nullable ContentValues values) {
        return null;
    }

    @Override
    public int delete(@NonNull Uri uri, @Nullable String selection, @Nullable String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(
        @NonNull Uri uri,
        @Nullable ContentValues values,
        @Nullable String selection,
        @Nullable String[] selectionArgs
    ) {
        return 0;
    }

    @NonNull
    @Override
    public ParcelFileDescriptor openFile(@NonNull Uri uri, @NonNull String mode)
        throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("Lecture seule");
        Context context = getContext();
        if (context == null) throw new FileNotFoundException("Contexte indisponible");
        String key = uri.getLastPathSegment();
        if (key == null || !key.matches("[a-f0-9]{64}")) {
            throw new FileNotFoundException("Illustration inconnue");
        }
        String remoteUrl = preferences(context).getString(key, "");
        if (remoteUrl == null || remoteUrl.isBlank()) {
            throw new FileNotFoundException("Illustration non enregistrée");
        }
        // prefetch downloads only what is missing, then keeps the cache
        // bounded; it serializes on CACHE_LOCK, so openFile no longer needs
        // to hold the provider monitor during a download.
        prefetch(context, remoteUrl);
        return ParcelFileDescriptor.open(
            new File(artworkDirectory(context), key),
            ParcelFileDescriptor.MODE_READ_ONLY
        );
    }

    private static File artworkDirectory(Context context) {
        return new File(context.getFilesDir(), "podmix-artwork");
    }

    @Nullable
    private static String sniffMimeType(File file) {
        if (!file.isFile()) return null;
        byte[] header = new byte[12];
        try (FileInputStream input = new FileInputStream(file)) {
            int read = input.read(header);
            return read <= 0 ? null : ArtworkCachePolicy.sniffMimeType(header, read);
        } catch (IOException error) {
            return null;
        }
    }

    private static String mimeType(String remoteUrl) {
        String path = Uri.parse(remoteUrl).getPath();
        if (path != null && path.toLowerCase().endsWith(".png")) return "image/png";
        if (path != null && path.toLowerCase().endsWith(".webp")) return "image/webp";
        if (path != null && path.toLowerCase().endsWith(".gif")) return "image/gif";
        return "image/jpeg";
    }

    /**
     * Reduces a cached original to a thumbnail in place. A cover that is
     * already small is left untouched, and so is a file Android cannot
     * decode: the cache bound and the data-URI bound still apply to it, and
     * keeping it preserves the previous visible behaviour.
     */
    private static void normalizeCachedImage(File cached) {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(cached.getAbsolutePath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return;
        if (Math.max(bounds.outWidth, bounds.outHeight) <= MAX_THUMBNAIL_DIMENSION
            && cached.length() <= MAX_STORED_ORIGINAL_BYTES) {
            return;
        }
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = ArtworkCachePolicy.sampleSize(
            bounds.outWidth, bounds.outHeight, MAX_THUMBNAIL_DIMENSION);
        Bitmap decoded = BitmapFactory.decodeFile(cached.getAbsolutePath(), options);
        if (decoded == null) return;
        Bitmap thumbnail = decoded;
        File temporary = new File(cached.getParentFile(), cached.getName() + ".thumb");
        try {
            int[] size = ArtworkCachePolicy.scaledDimensions(
                decoded.getWidth(), decoded.getHeight(), MAX_THUMBNAIL_DIMENSION);
            if (size[0] != decoded.getWidth() || size[1] != decoded.getHeight()) {
                thumbnail = Bitmap.createScaledBitmap(decoded, size[0], size[1], true);
            }
            // Transparency only survives PNG; an opaque cover is far smaller
            // as JPEG, which is what Android Auto and the WebView display.
            boolean alpha = thumbnail.hasAlpha();
            try (FileOutputStream output = new FileOutputStream(temporary)) {
                if (!thumbnail.compress(
                        alpha ? Bitmap.CompressFormat.PNG : Bitmap.CompressFormat.JPEG,
                        THUMBNAIL_JPEG_QUALITY,
                        output)) {
                    return;
                }
            }
            if (temporary.length() == 0) return;
            if (!cached.delete() || !temporary.renameTo(cached)) {
                // The original is gone or the rename failed: keep whichever
                // complete file exists rather than losing the cover.
                if (!cached.isFile()) temporary.renameTo(cached);
            }
        } catch (IOException | RuntimeException ignored) {
            // A cover that cannot be reduced stays as downloaded.
        } finally {
            temporary.delete();
            if (thumbnail != decoded) thumbnail.recycle();
            decoded.recycle();
        }
    }

    private static void evictOverflow(File directory, String protectedName) {
        File[] files = directory.listFiles();
        if (files == null) return;
        List<ArtworkCachePolicy.CacheFile> cached = new ArrayList<>();
        for (File file : files) {
            if (file.isFile() && file.getName().matches("[a-f0-9]{64}")) {
                cached.add(new ArtworkCachePolicy.CacheFile(
                    file.getName(), file.length(), file.lastModified()));
            }
        }
        // The URL registration is kept: an evicted cover is simply
        // downloaded again the next time it is displayed.
        for (String name : ArtworkCachePolicy.namesToEvict(cached, MAX_CACHE_BYTES, protectedName)) {
            new File(directory, name).delete();
        }
    }

    private static void download(String remoteUrl, File destination) throws FileNotFoundException {
        File temporary = new File(destination.getParentFile(), destination.getName() + ".part");
        Request request = new Request.Builder()
            .url(remoteUrl)
            .header("User-Agent", "Podmix/1.0 (Android Auto artwork)")
            .build();
        try (Response response = client.newCall(request).execute()) {
            ResponseBody body = response.body();
            if (!response.isSuccessful() || body == null) {
                throw new IOException("HTTP " + response.code());
            }
            if (body.contentLength() > MAX_DOWNLOAD_BYTES) {
                throw new IOException("Illustration trop volumineuse");
            }
            try (
                InputStream input = body.byteStream();
                FileOutputStream output = new FileOutputStream(temporary)
            ) {
                byte[] buffer = new byte[16 * 1024];
                long total = 0;
                int read;
                while ((read = input.read(buffer)) != -1) {
                    total += read;
                    if (total > MAX_DOWNLOAD_BYTES) throw new IOException("Illustration trop volumineuse");
                    output.write(buffer, 0, read);
                }
            }
            if (!temporary.renameTo(destination)) {
                throw new IOException("Mise en cache impossible");
            }
        } catch (Exception error) {
            temporary.delete();
            FileNotFoundException failure = new FileNotFoundException(
                "Téléchargement de l’illustration impossible"
            );
            failure.initCause(error);
            throw failure;
        }
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    private static String sha256(String value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                .digest(value.getBytes(StandardCharsets.UTF_8));
            char[] result = new char[digest.length * 2];
            for (int index = 0; index < digest.length; index++) {
                int item = digest[index] & 0xff;
                result[index * 2] = HEX[item >>> 4];
                result[index * 2 + 1] = HEX[item & 0x0f];
            }
            return new String(result);
        } catch (Exception error) {
            throw new IllegalStateException("SHA-256 indisponible", error);
        }
    }
}
