package com.harness.backend.unit.generation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatExceptionOfType;

import com.harness.backend.BackendProperties;
import com.harness.backend.generation.GenerationLimiter;
import com.harness.backend.generation.RejectedException;
import com.harness.backend.generation.RejectedException.Reason;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

class GenerationLimiterTests {

    @Test
    @DisplayName("사용자 한도를 넘으면 그 사용자만 거절한다")
    void limitsPerUser() {
        GenerationLimiter limiter = limiter("0", 1);
        limiter.acquire("u1");

        assertRejected(limiter, "u1", Reason.USER_LIMIT);
        limiter.acquire("u2");
    }

    @Test
    @DisplayName("전체 한도를 넘으면 누구든 거절하고, 자리를 돌려주면 다시 받는다")
    void limitsTotal() {
        GenerationLimiter limiter = limiter("2", 0);
        limiter.acquire("u1");
        GenerationLimiter.Slot slot = limiter.acquire("u2");

        assertRejected(limiter, "u3", Reason.TOTAL_LIMIT);
        slot.close();
        limiter.acquire("u3");
    }

    @Test
    @DisplayName("거절된 요청은 자리를 차지하지 않는다")
    void rejectionTakesNoSlot() {
        GenerationLimiter limiter = limiter("2", 1);
        limiter.acquire("u1");
        assertRejected(limiter, "u1", Reason.USER_LIMIT);

        limiter.acquire("u2");
    }

    @Test
    @DisplayName("사용자를 모르는 요청은 모두 한 사람으로 센다")
    void countsUnknownUsersAsOne() {
        GenerationLimiter limiter = limiter("0", 1);
        limiter.acquire(null);

        assertRejected(limiter, null, Reason.USER_LIMIT);
    }

    @Test
    @DisplayName("auto는 모델의 동시 처리 수 × 2, 0은 제한 없음")
    void resolvesTotal() {
        assertThat(new BackendProperties.Limits("auto", 1, 3).maxTotal()).isEqualTo(6);

        GenerationLimiter unlimited = limiter("0", 0);
        for (int i = 0; i < 100; i++) {
            unlimited.acquire("u1");
        }
    }

    @Test
    @DisplayName("여러 스레드가 동시에 요청해도 한도를 넘지 않는다")
    void holdsLimitUnderConcurrency() throws InterruptedException {
        GenerationLimiter limiter = limiter("5", 0);
        AtomicInteger running = new AtomicInteger();
        AtomicInteger peak = new AtomicInteger();
        AtomicInteger accepted = new AtomicInteger();
        CountDownLatch start = new CountDownLatch(1);
        try (var threads = Executors.newFixedThreadPool(32)) {
            for (int i = 0; i < 32; i++) {
                String user = "u" + i;
                threads.submit(() -> {
                    start.await();
                    for (int n = 0; n < 2_000; n++) {
                        try (var slot = limiter.acquire(user)) {
                            peak.accumulateAndGet(running.incrementAndGet(), Math::max);
                            accepted.incrementAndGet();
                            Thread.yield();
                            running.decrementAndGet();
                        } catch (RejectedException rejected) {
                            Thread.yield();
                        }
                    }
                    return null;
                });
            }
            start.countDown();
        }

        assertThat(accepted.get()).isPositive();
        assertThat(peak.get()).isLessThanOrEqualTo(5);
        // 모두 돌려줬다면 한도만큼 다시 확보할 수 있음
        for (int i = 0; i < 5; i++) {
            limiter.acquire("after");
        }
        assertRejected(limiter, "after", Reason.TOTAL_LIMIT);
    }

    private static GenerationLimiter limiter(String total, int perUser) {
        return new GenerationLimiter(
                new BackendProperties(Duration.ZERO, new BackendProperties.Limits(total, perUser, 1), null));
    }

    private static void assertRejected(GenerationLimiter limiter, String user, Reason reason) {
        assertThatExceptionOfType(RejectedException.class)
                .isThrownBy(() -> limiter.acquire(user))
                .satisfies(rejected -> assertThat(rejected.reason()).isEqualTo(reason));
    }
}
