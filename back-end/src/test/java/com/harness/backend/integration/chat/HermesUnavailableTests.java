package com.harness.backend.integration.chat;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.MediaType;
import org.springframework.web.reactive.function.client.WebClient;

@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"backend.hermes.url=http://localhost:1", "backend.hermes.api-key=test"})
class HermesUnavailableTests {

    @LocalServerPort
    int port;

    @Test
    @DisplayName("Hermes에 연결할 수 없으면 502를 준다")
    void returnsBadGatewayWhenHermesIsDown() {
        var response = WebClient.create("http://localhost:" + this.port)
                .post()
                .uri("/v1/chat/completions")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{}")
                .exchangeToMono(result -> result.toEntity(String.class))
                .block();

        assertThat(response.getStatusCode().value()).isEqualTo(502);
        assertThat(response.getBody()).contains("llm server unavailable");
    }
}
