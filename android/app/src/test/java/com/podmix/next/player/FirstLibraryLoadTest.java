package com.podmix.next.player;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import com.google.common.util.concurrent.ListenableFuture;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.Test;

public class FirstLibraryLoadTest {
    @Test
    public void aColdBrowseWaitsForTheFirstSnapshotInsteadOfAnsweringEmpty() throws Exception {
        ExecutorService waiters = Executors.newCachedThreadPool();
        try {
            FirstLibraryLoad gate = new FirstLibraryLoad(waiters);
            AtomicBoolean libraryReady = new AtomicBoolean(false);
            AtomicInteger loadRequests = new AtomicInteger();

            ListenableFuture<String> future = gate.afterLoad(
                loadRequests::incrementAndGet,
                5_000,
                Runnable::run,
                () -> libraryReady.get() ? "Podcasts" : "Aucun élément"
            );

            // The car asked before the parse landed: no answer yet, and a
            // load was requested rather than serving the empty snapshot.
            assertFalse(future.isDone());
            assertEquals(1, loadRequests.get());

            libraryReady.set(true);
            gate.markLoaded();

            assertEquals("Podcasts", future.get(5, TimeUnit.SECONDS));
        } finally {
            waiters.shutdownNow();
        }
    }

    @Test
    public void aColdRootIsImmediateWhileItsChildrenWaitForRealData() throws Exception {
        // The 2026-12-16 car failure: Media3's legacy stub blocks the
        // main thread in future.get() on the root, so a root held for
        // the snapshot can never be answered by the runnable posted
        // back to that thread. The root must already be done when it is
        // returned; only the detached children may wait.
        ExecutorService waiters = Executors.newCachedThreadPool();
        try {
            FirstLibraryLoad gate = new FirstLibraryLoad(waiters);
            AtomicBoolean libraryReady = new AtomicBoolean(false);
            AtomicInteger loadRequests = new AtomicInteger();
            List<Runnable> mainThread = new ArrayList<>();

            ListenableFuture<String> root = gate.rootNow(
                loadRequests::incrementAndGet, () -> "podmix-root");
            assertTrue(root.isDone());
            assertEquals("podmix-root", root.get());
            assertFalse(gate.isLoaded());
            assertEquals(1, loadRequests.get());

            ListenableFuture<String> children = gate.afterLoad(
                loadRequests::incrementAndGet,
                5_000,
                mainThread::add,
                () -> libraryReady.get() ? "Podcasts" : "Aucun élément"
            );
            assertFalse(children.isDone());

            libraryReady.set(true);
            gate.markLoaded();
            long deadline = System.currentTimeMillis() + 5_000;
            while (mainThread.isEmpty() && System.currentTimeMillis() < deadline) {
                Thread.sleep(5);
            }
            assertEquals(1, mainThread.size());
            mainThread.get(0).run();
            assertEquals("Podcasts", children.get());
        } finally {
            waiters.shutdownNow();
        }
    }

    @Test
    public void warmBrowseAnswersImmediatelyWithoutRequestingALoad() throws Exception {
        FirstLibraryLoad gate = new FirstLibraryLoad(Runnable::run);
        gate.markLoaded();
        AtomicInteger loadRequests = new AtomicInteger();

        ListenableFuture<String> future = gate.afterLoad(
            loadRequests::incrementAndGet, 5_000, Runnable::run, () -> "Podcasts");

        assertTrue(future.isDone());
        assertEquals("Podcasts", future.get());
        assertEquals(0, loadRequests.get());
    }

    @Test
    public void aLibraryThatNeverLoadsAnswersAfterTheTimeout() throws Exception {
        ExecutorService waiters = Executors.newCachedThreadPool();
        try {
            FirstLibraryLoad gate = new FirstLibraryLoad(waiters);

            ListenableFuture<String> future = gate.afterLoad(
                () -> { }, 50, Runnable::run, () -> "current snapshot");

            assertEquals("current snapshot", future.get(5, TimeUnit.SECONDS));
            assertFalse(gate.isLoaded());
        } finally {
            waiters.shutdownNow();
        }
    }

    @Test
    public void theAnswerRunsOnTheAnswerExecutor() throws Exception {
        ExecutorService waiters = Executors.newCachedThreadPool();
        try {
            FirstLibraryLoad gate = new FirstLibraryLoad(waiters);
            List<Runnable> mainThread = new ArrayList<>();

            ListenableFuture<String> future = gate.afterLoad(
                () -> { }, 5_000, mainThread::add, () -> "Podcasts");
            gate.markLoaded();

            // The waiter hands the answer to the main thread; nothing is
            // computed (the player is not touched) off it.
            long deadline = System.currentTimeMillis() + 5_000;
            while (mainThread.isEmpty() && System.currentTimeMillis() < deadline) {
                Thread.sleep(5);
            }
            assertEquals(1, mainThread.size());
            assertFalse(future.isDone());
            mainThread.get(0).run();
            assertEquals("Podcasts", future.get());
        } finally {
            waiters.shutdownNow();
        }
    }
}
