package com.podmix.next.player;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Pure decisions behind the artwork cache: which registrations are really
 * missing, how far an image must be sampled down, what a cached file
 * actually contains and which files leave the cache when it is full.
 * Kept free of Android types so it is unit-testable on the JVM.
 */
final class ArtworkCachePolicy {
    private ArtworkCachePolicy() {
    }

    /** One cached file, as seen by the eviction policy. */
    static final class CacheFile {
        final String name;
        final long sizeBytes;
        final long lastModifiedMs;

        CacheFile(String name, long sizeBytes, long lastModifiedMs) {
            this.name = name;
            this.sizeBytes = sizeBytes;
            this.lastModifiedMs = lastModifiedMs;
        }
    }

    /**
     * Registrations that still need to be written: a URL already stored
     * under its key is not rewritten, so a whole library can be registered
     * with a single preferences write (and none at all when nothing is new).
     */
    static Map<String, String> missingRegistrations(
        Map<String, String> wanted,
        Map<String, String> existing
    ) {
        Map<String, String> missing = new LinkedHashMap<>();
        for (Map.Entry<String, String> entry : wanted.entrySet()) {
            if (!entry.getValue().equals(existing.get(entry.getKey()))) {
                missing.put(entry.getKey(), entry.getValue());
            }
        }
        return missing;
    }

    /**
     * Power-of-two sample size that brings the largest dimension close to
     * the target without decoding the full original. The caller scales the
     * sampled bitmap to the exact target afterwards.
     */
    static int sampleSize(int width, int height, int maxDimension) {
        if (width <= 0 || height <= 0 || maxDimension <= 0) return 1;
        int largest = Math.max(width, height);
        int sample = 1;
        while (largest / (sample * 2) >= maxDimension) {
            sample *= 2;
        }
        return sample;
    }

    /** Dimensions fitting inside {@code maxDimension}, aspect ratio kept. */
    static int[] scaledDimensions(int width, int height, int maxDimension) {
        if (width <= 0 || height <= 0 || maxDimension <= 0
            || Math.max(width, height) <= maxDimension) {
            return new int[] {width, height};
        }
        double scale = (double) maxDimension / Math.max(width, height);
        return new int[] {
            Math.max(1, (int) Math.round(width * scale)),
            Math.max(1, (int) Math.round(height * scale))
        };
    }

    /**
     * MIME type from the file header. A cached thumbnail is usually JPEG
     * even when the remote URL ended in .png, so the extension must not be
     * trusted for a file we produced. Returns null when unknown.
     */
    static String sniffMimeType(byte[] header, int length) {
        if (header == null) return null;
        int size = Math.min(length, header.length);
        if (size >= 3
            && (header[0] & 0xff) == 0xff
            && (header[1] & 0xff) == 0xd8
            && (header[2] & 0xff) == 0xff) {
            return "image/jpeg";
        }
        if (size >= 8
            && (header[0] & 0xff) == 0x89
            && header[1] == 'P' && header[2] == 'N' && header[3] == 'G'
            && header[4] == 0x0d && header[5] == 0x0a
            && header[6] == 0x1a && header[7] == 0x0a) {
            return "image/png";
        }
        if (size >= 12
            && header[0] == 'R' && header[1] == 'I' && header[2] == 'F' && header[3] == 'F'
            && header[8] == 'W' && header[9] == 'E' && header[10] == 'B' && header[11] == 'P') {
            return "image/webp";
        }
        if (size >= 4
            && header[0] == 'G' && header[1] == 'I' && header[2] == 'F' && header[3] == '8') {
            return "image/gif";
        }
        return null;
    }

    /**
     * Least-recently-used files to delete so the cache fits in
     * {@code maxBytes}. The file that was just requested is never evicted,
     * even if it alone is larger than the budget.
     */
    static List<String> namesToEvict(
        List<CacheFile> files,
        long maxBytes,
        String protectedName
    ) {
        long total = 0;
        for (CacheFile file : files) total += Math.max(0, file.sizeBytes);
        List<String> evicted = new ArrayList<>();
        if (total <= maxBytes) return evicted;
        List<CacheFile> oldestFirst = new ArrayList<>(files);
        oldestFirst.sort(Comparator
            .comparingLong((CacheFile file) -> file.lastModifiedMs)
            .thenComparing(file -> file.name));
        for (CacheFile file : oldestFirst) {
            if (total <= maxBytes) break;
            if (file.name.equals(protectedName)) continue;
            evicted.add(file.name);
            total -= Math.max(0, file.sizeBytes);
        }
        return evicted;
    }
}
