package com.podmix.next.player;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.Test;

public class ArtworkCachePolicyTest {
    @Test
    public void onlyUnknownCoversAreWrittenAndKnownOnesNeedNoWrite() {
        Map<String, String> wanted = new LinkedHashMap<>();
        wanted.put("a", "https://example.com/a.jpg");
        wanted.put("b", "https://example.com/b.jpg");
        wanted.put("c", "https://example.com/c.jpg");
        Map<String, String> existing = new LinkedHashMap<>();
        existing.put("a", "https://example.com/a.jpg");
        existing.put("b", "https://example.com/old-b.jpg");

        Map<String, String> missing = ArtworkCachePolicy.missingRegistrations(wanted, existing);

        assertEquals(2, missing.size());
        assertEquals("https://example.com/b.jpg", missing.get("b"));
        assertEquals("https://example.com/c.jpg", missing.get("c"));
        // A library whose covers are all known writes no preferences at all.
        assertTrue(ArtworkCachePolicy.missingRegistrations(wanted, wanted).isEmpty());
    }

    @Test
    public void evictionRemovesTheLeastRecentlyUsedAndKeepsTheRequestedCover() {
        List<ArtworkCachePolicy.CacheFile> files = List.of(
            new ArtworkCachePolicy.CacheFile("oldest", 400, 1_000),
            new ArtworkCachePolicy.CacheFile("middle", 400, 2_000),
            new ArtworkCachePolicy.CacheFile("newest", 400, 3_000)
        );

        assertEquals(List.of("oldest"), ArtworkCachePolicy.namesToEvict(files, 800, "newest"));
        assertEquals(List.of(), ArtworkCachePolicy.namesToEvict(files, 1_200, "newest"));
        // The cover being displayed survives even when it is the oldest.
        assertEquals(
            List.of("middle", "newest"),
            ArtworkCachePolicy.namesToEvict(files, 400, "oldest"));
        // And even when it alone is bigger than the whole budget.
        assertEquals(
            List.of("middle", "newest"),
            ArtworkCachePolicy.namesToEvict(files, 100, "oldest"));
    }

    @Test
    public void largeOriginalsAreSampledAndScaledToTheThumbnailBound() {
        assertEquals(4, ArtworkCachePolicy.sampleSize(4_000, 4_000, 800));
        assertEquals(2, ArtworkCachePolicy.sampleSize(1_600, 900, 800));
        assertEquals(1, ArtworkCachePolicy.sampleSize(800, 800, 800));
        assertEquals(1, ArtworkCachePolicy.sampleSize(0, 0, 800));
        assertArrayEquals(new int[] {800, 400}, ArtworkCachePolicy.scaledDimensions(2_000, 1_000, 800));
        assertArrayEquals(new int[] {300, 800}, ArtworkCachePolicy.scaledDimensions(300, 800, 800));
        assertArrayEquals(new int[] {640, 640}, ArtworkCachePolicy.scaledDimensions(640, 640, 800));
    }

    @Test
    public void cachedThumbnailsAreTypedByTheirHeaderNotTheRemoteExtension() {
        assertEquals("image/jpeg", ArtworkCachePolicy.sniffMimeType(
            new byte[] {(byte) 0xff, (byte) 0xd8, (byte) 0xff, (byte) 0xe0}, 4));
        assertEquals("image/png", ArtworkCachePolicy.sniffMimeType(
            new byte[] {(byte) 0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}, 8));
        assertEquals("image/webp", ArtworkCachePolicy.sniffMimeType(
            "RIFFxxxxWEBP".getBytes(java.nio.charset.StandardCharsets.US_ASCII), 12));
        assertNull(ArtworkCachePolicy.sniffMimeType(new byte[] {1, 2, 3}, 3));
        assertNull(ArtworkCachePolicy.sniffMimeType(null, 0));
    }
}
