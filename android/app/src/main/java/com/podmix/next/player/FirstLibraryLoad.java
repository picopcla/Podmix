package com.podmix.next.player;

import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.common.util.concurrent.SettableFuture;

import java.util.Objects;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/**
 * Holds Media3 browse answers until the first library snapshot exists.
 *
 * Android Auto starts the playback service cold and asks for the root
 * within milliseconds, while parsing several megabytes of library JSON
 * on the background thread takes roughly half a second. Answering from
 * the still-empty snapshot is not recoverable in the car: the head unit
 * caches "Aucun élément" and the notifyChildrenChanged sent when the
 * library lands does not refresh the screen (observed 2026-12-15:
 * service bound by the car at 20:05:12, 11,898 items loaded at
 * 20:05:13, screen still empty minutes later). The only reliable
 * contract is the one UAMP uses: do not complete the browse future
 * until the library is parsed.
 *
 * Once the first snapshot is published every answer is immediate again,
 * so warm browsing and later rebuilds behave exactly as before. A
 * bounded wait keeps a broken library file from hanging the car
 * forever: after the timeout the current (possibly empty) snapshot is
 * served, which is no worse than answering empty straight away.
 *
 * The library root is the one exception: it must never wait. Media3's
 * legacy browser stub calls onGetLibraryRoot on the main thread and
 * then blocks that same thread in ListenableFuture.get() with no
 * timeout, while a held answer can only be computed by a runnable
 * posted back to the main thread. Holding the root therefore deadlocks
 * the service for good (observed 2026-12-16: black Android Auto screen
 * with a spinner, main thread unresponsive, no crash). The root item
 * is static, so it is answered at once and only its children, whose
 * legacy result is detached, wait for the snapshot.
 */
final class FirstLibraryLoad {
    private final CountDownLatch loaded = new CountDownLatch(1);
    private final Executor waiters;

    FirstLibraryLoad(Executor waiters) {
        this.waiters = Objects.requireNonNull(waiters);
    }

    void markLoaded() {
        loaded.countDown();
    }

    boolean isLoaded() {
        return loaded.getCount() == 0;
    }

    /**
     * Answers the static library root immediately, loaded or not, after
     * making sure a first load is on its way for the children that will
     * be asked next. See the class comment: a held root future
     * deadlocks Media3's legacy stub on the main thread.
     */
    <T> ListenableFuture<T> rootNow(Runnable requestLoad, Supplier<T> answer) {
        if (!isLoaded()) requestLoad.run();
        return Futures.immediateFuture(answer.get());
    }

    /**
     * Answers now when the first snapshot exists; otherwise requests a
     * load, waits for it off the calling thread, then computes the
     * answer on {@code answerExecutor} (the main thread in the service,
     * because browse answers may touch the player).
     */
    <T> ListenableFuture<T> afterLoad(
        Runnable requestLoad,
        long timeoutMs,
        Executor answerExecutor,
        Supplier<T> answer
    ) {
        if (isLoaded()) return Futures.immediateFuture(answer.get());
        requestLoad.run();
        // The load may have landed while the request was being made.
        if (isLoaded()) return Futures.immediateFuture(answer.get());
        SettableFuture<T> future = SettableFuture.create();
        try {
            waiters.execute(() -> {
                try {
                    loaded.await(timeoutMs, TimeUnit.MILLISECONDS);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
                answerExecutor.execute(() -> {
                    try {
                        future.set(answer.get());
                    } catch (RuntimeException error) {
                        future.setException(error);
                    }
                });
            });
        } catch (RuntimeException rejected) {
            // Waiter pool gone (service destroying): answer with what we
            // have rather than leaving the browser hanging.
            return Futures.immediateFuture(answer.get());
        }
        return future;
    }
}
