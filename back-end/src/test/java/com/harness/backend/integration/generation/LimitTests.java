package com.harness.backend.integration.generation;

import static org.assertj.core.api.Assertions.assertThat;

import com.harness.backend.integration.FakeHermes;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/** 기본 설정(전체 2, 사용자당 1)으로 확인 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = "backend.hermes.api-key=test")
class LimitTests {

    private static final Duration TIMEOUT = Duration.ofSeconds(10);

    private static final FakeHermes hermes = new FakeHermes();

    @LocalServerPort
    int port;

    private final AtomicInteger hermesCalls = new AtomicInteger();

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("backend.hermes.url", hermes::url);
    }

    @BeforeEach
    void setUp() {
        hermes.handler = (request, response) -> {
            this.hermesCalls.incrementAndGet();
            // 모든 요청이 도착할 때까지 자리를 차지하고 있다가 끝남
            return response.sse()
                    .sendString(Flux.just("data: 1\n\n")
                            .concatWith(Mono.delay(Duration.ofMillis(700)).thenReturn("data: [DONE]\n\n")));
        };
    }

    @AfterAll
    static void stop() {
        hermes.close();
    }

    @Test
    @DisplayName("한 사용자가 탭 4개로 동시에 물으면 1개만 생성하고 나머지는 429")
    void limitsOneUserWithManyTabs() {
        List<ResponseEntity<String>> responses = Flux.range(0, 4)
                .flatMap(tab -> ask("hog", "tab-" + tab))
                .collectList()
                .block(TIMEOUT);

        assertThat(responses)
                .extracting(response -> response.getStatusCode().value())
                .containsExactlyInAnyOrder(200, 429, 429, 429);
        assertThat(responses)
                .filteredOn(response -> response.getStatusCode().value() == 429)
                .allSatisfy(response -> {
                    assertThat(response.getHeaders().getFirst("Retry-After")).isEqualTo("5");
                    assertThat(response.getBody()).contains("\"error\"", "still in progress");
                });
        assertThat(this.hermesCalls).hasValue(1);
    }

    @Test
    @DisplayName("서로 다른 사용자 30명이 동시에 물으면 2개만 생성하고 나머지는 503, 끝나면 다시 받는다")
    void limitsTotal() {
        List<Integer> statuses = Flux.range(0, 30)
                .flatMap(user -> ask("user-" + user, "s"), 30)
                .map(response -> response.getStatusCode().value())
                .collectList()
                .block(TIMEOUT);

        assertThat(statuses).filteredOn(status -> status == 200).hasSize(2);
        assertThat(statuses).filteredOn(status -> status == 503).hasSize(28);
        assertThat(this.hermesCalls).hasValue(2);
        assertThat(ask("next", "s").block(TIMEOUT).getStatusCode().value()).isEqualTo(200);
    }

    private Mono<ResponseEntity<String>> ask(String user, String session) {
        return WebClient.create("http://localhost:" + this.port)
                .post()
                .uri("/v1/chat/completions")
                .contentType(MediaType.APPLICATION_JSON)
                .header("X-User-Id", user)
                .header("X-Hermes-Session-Id", session)
                .bodyValue("{\"stream\":true}")
                .exchangeToMono(response -> response.toEntity(String.class));
    }
}
