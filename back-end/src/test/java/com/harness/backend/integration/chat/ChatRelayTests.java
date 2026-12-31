package com.harness.backend.integration.chat;

import static org.assertj.core.api.Assertions.assertThat;

import com.harness.backend.integration.FakeHermes;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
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
import reactor.core.publisher.Sinks;
import reactor.test.StepVerifier;

@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"backend.limits.total=0", "backend.limits.per-user=0"})
class ChatRelayTests {

    private static final Duration TIMEOUT = Duration.ofSeconds(5);

    private static final FakeHermes hermes = new FakeHermes();

    @LocalServerPort
    int port;

    WebClient client;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("backend.hermes.url", hermes::url);
        registry.add("backend.hermes.api-key", () -> "hermes-key");
    }

    @BeforeEach
    void setUp() {
        this.client = WebClient.create("http://localhost:" + this.port);
    }

    @AfterAll
    static void stop() {
        hermes.close();
    }

    @Test
    @DisplayName("조각을 모으지 않고 도착하는 대로 전달한다")
    void relaysChunksAsTheyArrive() {
        Sinks.Many<String> answer = Sinks.many().unicast().onBackpressureBuffer();
        hermes.handler = (request, response) -> response.sse().sendString(answer.asFlux());

        // 앞 조각을 받은 것을 확인한 뒤에야 다음 조각을 보냄 → 중간에서 모으면 시간 초과로 실패
        StepVerifier.create(stream())
                .then(() -> answer.tryEmitNext("data: 1\n\n"))
                .expectNext("data: 1\n\n")
                .then(() -> answer.tryEmitNext(": keepalive\n\n"))
                .expectNext(": keepalive\n\n")
                .then(() -> answer.tryEmitNext("data: [DONE]\n\n"))
                .expectNext("data: [DONE]\n\n")
                .then(answer::tryEmitComplete)
                .expectComplete()
                .verify(TIMEOUT);
    }

    @Test
    @DisplayName("본문과 세션은 그대로 넘기고 키는 Hermes 키로 바꾼다")
    void forwardsBodyAndSessionWithHermesKey() {
        CompletableFuture<String> received = new CompletableFuture<>();
        hermes.handler =
                (request, response) -> request.receive().aggregate().asString().flatMap(body -> {
                    received.complete(String.join(
                            "|",
                            request.requestHeaders().get("Authorization"),
                            request.requestHeaders().get("X-Hermes-Session-Id"),
                            body));
                    return response.sse()
                            .header("X-Hermes-Session-Id", "s1")
                            .sendString(Mono.just("data: ok\n\n"))
                            .then();
                });

        ResponseEntity<String> response =
                request().retrieve().toEntity(String.class).block(TIMEOUT);

        assertThat(received).isCompletedWithValue("Bearer hermes-key|s1|{\"stream\":true}");
        assertThat(response.getHeaders().getContentType()).isEqualTo(MediaType.TEXT_EVENT_STREAM);
        assertThat(response.getHeaders().getFirst("X-Hermes-Session-Id")).isEqualTo("s1");
    }

    @Test
    @DisplayName("Hermes의 오류 응답을 그대로 전달한다")
    void relaysHermesErrors() {
        hermes.handler = (request, response) -> response.status(429)
                .header("Content-Type", "application/json")
                .header("Retry-After", "1")
                .sendString(Mono.just("{\"error\":{}}"));

        ResponseEntity<String> response = request()
                .exchangeToMono(result -> result.toEntity(String.class))
                .block(TIMEOUT);

        assertThat(response.getStatusCode().value()).isEqualTo(429);
        assertThat(response.getHeaders().getFirst("Retry-After")).isEqualTo("1");
        assertThat(response.getBody()).isEqualTo("{\"error\":{}}");
    }

    @Test
    @DisplayName("사용자가 연결을 끊으면 Hermes 요청도 취소한다")
    void cancelsHermesWhenClientDisconnects() throws InterruptedException {
        CountDownLatch cancelled = new CountDownLatch(1);
        hermes.handler = (request, response) -> {
            request.withConnection(connection -> connection.onDispose(cancelled::countDown));
            return response.sse().sendString(Flux.just("data: 1\n\n").concatWith(Flux.never()));
        };

        // 첫 조각만 받고 연결을 끊음. 그 뒤로 Hermes가 아무것도 보내지 않아도 끊긴 것을 알아야 함
        StepVerifier.create(stream()).expectNext("data: 1\n\n").thenCancel().verify(TIMEOUT);

        assertThat(cancelled.await(TIMEOUT.toSeconds(), TimeUnit.SECONDS)).isTrue();
    }

    @Test
    @DisplayName("답변이 시작되기 전에 끊어도 Hermes 요청을 취소한다")
    void cancelsHermesWhenClientDisconnectsBeforeAnswer() throws InterruptedException {
        CountDownLatch arrived = new CountDownLatch(1);
        CountDownLatch cancelled = new CountDownLatch(1);
        hermes.handler = (request, response) -> {
            request.withConnection(connection -> connection.onDispose(cancelled::countDown));
            arrived.countDown();
            return Mono.never();
        };

        var connection = stream().subscribe();
        assertThat(arrived.await(TIMEOUT.toSeconds(), TimeUnit.SECONDS)).isTrue();
        connection.dispose();

        assertThat(cancelled.await(TIMEOUT.toSeconds(), TimeUnit.SECONDS)).isTrue();
    }

    private WebClient.RequestHeadersSpec<?> request() {
        return this.client
                .post()
                .uri("/v1/chat/completions")
                .contentType(MediaType.APPLICATION_JSON)
                .header("Authorization", "Bearer client-key")
                .header("X-Hermes-Session-Id", "s1")
                .bodyValue("{\"stream\":true}");
    }

    private Flux<String> stream() {
        return request().retrieve().bodyToFlux(byte[].class).map(chunk -> new String(chunk, StandardCharsets.UTF_8));
    }
}
