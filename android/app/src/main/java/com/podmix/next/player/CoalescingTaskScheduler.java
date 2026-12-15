package com.podmix.next.player;

import java.util.Objects;
import java.util.concurrent.Executor;

/**
 * Runs one rebuild at a time and coalesces every request received while it
 * is running into at most one following run.
 *
 * The task itself is responsible for re-reading the current data (and for
 * skipping work when nothing changed), so a following run is always enough
 * to observe the latest generation: requests never need to be queued one
 * by one. This is what keeps a burst of library/favorites/completion
 * invalidations from stacking full library parses.
 */
final class CoalescingTaskScheduler {
    private final Executor executor;
    private final Runnable task;
    private boolean running;
    private boolean pending;
    private long requestedGeneration;
    private long runningGeneration;

    CoalescingTaskScheduler(Executor executor, Runnable task) {
        this.executor = Objects.requireNonNull(executor);
        this.task = Objects.requireNonNull(task);
    }

    void request() {
        synchronized (this) {
            requestedGeneration++;
            if (running) {
                pending = true;
                return;
            }
            running = true;
        }
        try {
            executor.execute(this::drain);
        } catch (RuntimeException error) {
            synchronized (this) {
                running = false;
                pending = false;
            }
            throw error;
        }
    }

    private void drain() {
        while (true) {
            synchronized (this) {
                pending = false;
                runningGeneration = requestedGeneration;
            }
            boolean completed = false;
            try {
                task.run();
                completed = true;
            } finally {
                if (!completed) {
                    // Never leave the scheduler wedged in "running" state: a
                    // later request must be able to start a fresh rebuild.
                    synchronized (this) {
                        running = false;
                        pending = false;
                    }
                }
            }
            synchronized (this) {
                if (!pending) {
                    running = false;
                    return;
                }
            }
        }
    }

    synchronized long requestedGeneration() {
        return requestedGeneration;
    }

    synchronized long runningGeneration() {
        return runningGeneration;
    }

    synchronized boolean isRunning() {
        return running;
    }
}
