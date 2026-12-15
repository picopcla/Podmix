package com.podmix.next.player;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.IOException;

import org.junit.Test;

public class OfflineDownloadWorkerTest {
    @Test
    public void retriesNetworkFailuresAndTemporaryHttpStatuses() {
        assertTrue(OfflineDownloadWorker.isTransient(new IOException("connection reset")));
        assertTrue(OfflineDownloadWorker.isTransient(new OfflineDownloadWorker.HttpStatusException(408)));
        assertTrue(OfflineDownloadWorker.isTransient(new OfflineDownloadWorker.HttpStatusException(429)));
        assertTrue(OfflineDownloadWorker.isTransient(new OfflineDownloadWorker.HttpStatusException(503)));
    }

    @Test
    public void doesNotRetryPermanentHttpFailures() {
        assertFalse(OfflineDownloadWorker.isTransient(new OfflineDownloadWorker.HttpStatusException(401)));
        assertFalse(OfflineDownloadWorker.isTransient(new OfflineDownloadWorker.HttpStatusException(404)));
        assertFalse(OfflineDownloadWorker.isTransient(new IllegalArgumentException("bad url")));
    }

    @Test
    public void resumesOnlyOnExactPartialContent() {
        assertTrue(OfflineDownloadWorker.isResume(206, 1000, "bytes 1000-4999/5000"));
        assertFalse(OfflineDownloadWorker.isResume(200, 1000, null));
        assertFalse(OfflineDownloadWorker.isResume(206, 1000, "bytes 0-4999/5000"));
        assertFalse(OfflineDownloadWorker.isResume(206, 0, "bytes 0-4999/5000"));
        assertFalse(OfflineDownloadWorker.isResume(206, 1000, "garbage"));
    }

    @Test
    public void totalComesFromContentRangeWhenResumed() {
        assertEquals(5000, OfflineDownloadWorker.totalBytes(true, 1000, 4000, "bytes 1000-4999/5000"));
        assertEquals(5000, OfflineDownloadWorker.totalBytes(true, 1000, 4000, "bytes 1000-4999/*"));
        assertEquals(4000, OfflineDownloadWorker.totalBytes(false, 1000, 4000, null));
    }
    @Test
    public void staleQueuedRecordIsRestartableForegroundOneIsNot() {
        assertTrue(OfflineDownloadWorker.shouldReturnExisting("completed", false));
        assertTrue(OfflineDownloadWorker.shouldReturnExisting("downloading", true));
        assertTrue(OfflineDownloadWorker.shouldReturnExisting("queued", true));
        assertFalse(OfflineDownloadWorker.shouldReturnExisting("downloading", false));
        assertFalse(OfflineDownloadWorker.shouldReturnExisting("queued", false));
        assertFalse(OfflineDownloadWorker.shouldReturnExisting("failed", true));
    }
}
