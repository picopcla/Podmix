package com.podmix.next.player;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.Test;

public class CoalescingTaskSchedulerTest {
    @Test
    public void aBurstDuringARebuildBecomesExactlyOneFollowingRebuild() {
        List<Runnable> submitted = new ArrayList<>();
        AtomicInteger runs = new AtomicInteger();
        AtomicReference<CoalescingTaskScheduler> scheduler = new AtomicReference<>();
        scheduler.set(new CoalescingTaskScheduler(submitted::add, () -> {
            if (runs.incrementAndGet() == 1) {
                // Library commit, favorites sync and a finished episode all
                // invalidate while the first parse is still running.
                for (int index = 0; index < 5; index++) scheduler.get().request();
            }
        }));

        scheduler.get().request();
        scheduler.get().request();
        assertEquals(1, submitted.size());
        assertTrue(scheduler.get().isRunning());

        submitted.get(0).run();

        assertEquals(2, runs.get());
        assertEquals(1, submitted.size());
        assertFalse(scheduler.get().isRunning());
        assertEquals(7, scheduler.get().requestedGeneration());
        assertEquals(7, scheduler.get().runningGeneration());
    }

    @Test
    public void aSingleRequestRunsOnceAndTheNextRequestRunsAgain() {
        List<Runnable> submitted = new ArrayList<>();
        AtomicInteger runs = new AtomicInteger();
        CoalescingTaskScheduler scheduler =
            new CoalescingTaskScheduler(submitted::add, runs::incrementAndGet);

        scheduler.request();
        submitted.get(0).run();
        assertEquals(1, runs.get());

        scheduler.request();
        assertEquals(2, submitted.size());
        submitted.get(1).run();
        assertEquals(2, runs.get());
        assertFalse(scheduler.isRunning());
    }

    @Test
    public void aFailingRebuildDoesNotWedgeTheScheduler() {
        List<Runnable> submitted = new ArrayList<>();
        AtomicInteger runs = new AtomicInteger();
        CoalescingTaskScheduler scheduler = new CoalescingTaskScheduler(submitted::add, () -> {
            if (runs.incrementAndGet() == 1) throw new IllegalStateException("parse");
        });

        scheduler.request();
        try {
            submitted.get(0).run();
            fail("the failure must surface");
        } catch (IllegalStateException expected) {
            // Expected.
        }
        assertFalse(scheduler.isRunning());

        scheduler.request();
        submitted.get(1).run();
        assertEquals(2, runs.get());
    }
}
