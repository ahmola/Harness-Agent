package com.harness.backend.unit.hermes;

import static org.assertj.core.api.Assertions.assertThat;

import com.harness.backend.BackendProperties;
import com.harness.backend.hermes.AnswerPart;
import com.harness.backend.hermes.HermesClient;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.web.reactive.function.client.ClientRequest;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Mono;

class HermesClientTests {

    private final AtomicReference<ClientRequest> sent = new AtomicReference<>();

    private HttpStatus status = HttpStatus.OK;

    private final HermesClient hermes = new HermesClient(
            WebClient.builder().exchangeFunction(request -> {
                this.sent.set(request);
                return Mono.just(ClientResponse.create(this.status).body("body").build());
            }),
            new BackendProperties(
                    Duration.ZERO, null, new BackendProperties.Hermes("http://hermes:8642", "hermes-key")));

    @Test
    @DisplayName("Hermes 키와 세션 ID를 붙여 채팅 API를 호출한다")
    void sendsKeyAndSession() {
        this.hermes.chat(new byte[0], "s1").blockLast();

        assertThat(this.sent.get().url()).hasToString("http://hermes:8642/v1/chat/completions");
        assertThat(this.sent.get().headers().getFirst(HttpHeaders.AUTHORIZATION))
                .isEqualTo("Bearer hermes-key");
        assertThat(this.sent.get().headers().getFirst(HermesClient.SESSION_HEADER))
                .isEqualTo("s1");
    }

    @Test
    @DisplayName("세션 ID가 없으면 세션 헤더를 보내지 않는다")
    void omitsMissingSession() {
        this.hermes.chat(new byte[0], null).blockLast();

        assertThat(this.sent.get().headers().getFirst(HermesClient.SESSION_HEADER))
                .isNull();
    }

    @Test
    @DisplayName("Hermes의 오류 응답을 예외로 바꾸지 않는다")
    void returnsErrorResponse() {
        this.status = HttpStatus.TOO_MANY_REQUESTS;

        assertThat(this.hermes.chat(new byte[0], "s1").blockFirst())
                .isInstanceOfSatisfying(
                        AnswerPart.Head.class,
                        head -> assertThat(head.status()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS));
    }
}
