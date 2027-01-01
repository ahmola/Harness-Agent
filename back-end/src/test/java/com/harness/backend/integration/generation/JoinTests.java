package com.harness.backend.integration.generation;

import static org.assertj.core.api.Assertions.assertThat;

import com.harness.backend.integration.ChatIntegrationTest;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import reactor.core.publisher.Sinks;

@TestPropertySource(properties = {"backend.reconnect-grace=1s", "backend.limits.total=0", "backend.limits.per-user=0"})
class JoinTests extends ChatIntegrationTest {

    private static final Duration TIMEOUT = Duration.ofSeconds(5);

    private final AtomicInteger hermesCalls = new AtomicInteger();

    private final CountDownLatch cancelled = new CountDownLatch(1);

    private final Sinks.Many<String> answer = Sinks.many().unicast().onBackpressureBuffer();

    @BeforeEach
    void setUp() {
        hermes.handler = (request, response) -> {
            this.hermesCalls.incrementAndGet();
            request.withConnection(connection -> connection.onDispose(this.cancelled::countDown));
            return response.sse().sendString(this.answer.asFlux());
        };
    }

    @Test
    @DisplayName("답변 도중 같은 요청을 다시 보내면 Hermes는 한 번만 호출하고 둘 다 전체 답변을 받는다")
    void joinsResubmittedRequest() {
        this.answer.tryEmitNext("data: 1\n\n");
        Flux<String> first = ask("join").replay().autoConnect(1);
        assertThat(first.blockFirst(TIMEOUT)).isEqualTo("data: 1\n\n");

        Flux<String> second = ask("join").replay().autoConnect(1);
        assertThat(second.blockFirst(TIMEOUT)).isEqualTo("data: 1\n\n");
        this.answer.tryEmitNext("data: [DONE]\n\n");
        this.answer.tryEmitComplete();

        assertThat(text(first)).isEqualTo("data: 1\n\ndata: [DONE]\n\n");
        assertThat(text(second)).isEqualTo("data: 1\n\ndata: [DONE]\n\n");
        assertThat(this.hermesCalls).hasValue(1);
    }

    @Test
    @DisplayName("새로고침: 연결을 끊었다가 바로 다시 보내면 생성 중이던 답변을 처음부터 받는다")
    void joinsAfterReload() {
        this.answer.tryEmitNext("data: 1\n\n");
        ask("reload").blockFirst(TIMEOUT); // 첫 조각만 받고 연결을 끊음

        this.answer.tryEmitNext("data: 2\n\n");
        this.answer.tryEmitComplete();

        assertThat(text(ask("reload"))).isEqualTo("data: 1\n\ndata: 2\n\n");
        assertThat(this.hermesCalls).hasValue(1);
    }

    @Test
    @DisplayName("떠난 뒤 돌아오지 않으면 유예 시간이 지나고 Hermes 요청을 취소한다")
    void cancelsAbandonedAnswer() throws InterruptedException {
        this.answer.tryEmitNext("data: 1\n\n");
        ask("leave").blockFirst(TIMEOUT);

        assertThat(this.cancelled.await(500, TimeUnit.MILLISECONDS)).isFalse();
        assertThat(this.cancelled.await(TIMEOUT.toSeconds(), TimeUnit.SECONDS)).isTrue();
    }

    @Test
    @DisplayName("동시에 도착한 같은 요청도 Hermes는 한 번만 호출한다")
    void joinsSimultaneousRequests() {
        this.answer.tryEmitNext("data: 1\n\n");
        Mono.delay(Duration.ofMillis(500)).subscribe(tick -> this.answer.tryEmitComplete());

        List<String> answers = Flux.range(0, 20)
                .flatMap(i -> ask("same-time").collectList().map(chunks -> String.join("", chunks)), 20)
                .collectList()
                .block(TIMEOUT);

        assertThat(answers).hasSize(20).containsOnly("data: 1\n\n");
        assertThat(this.hermesCalls).hasValue(1);
    }

    private Flux<String> ask(String session) {
        return stream("u1", session);
    }

    private static String text(Flux<String> chunks) {
        return String.join("", chunks.collectList().block(TIMEOUT));
    }
}
