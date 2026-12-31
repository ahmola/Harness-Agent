package com.harness.backend.unit.chat;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;

import com.harness.backend.chat.ChatController;
import com.harness.backend.generation.ChatRequest;
import com.harness.backend.generation.GenerationRegistry;
import com.harness.backend.hermes.AnswerPart;
import com.harness.backend.hermes.HermesClient;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.mock.http.server.reactive.MockServerHttpResponse;
import reactor.core.publisher.Flux;

class ChatControllerTests {

    private final GenerationRegistry generations = mock(GenerationRegistry.class);

    private final ChatController controller = new ChatController(this.generations);

    @Test
    @DisplayName("상태 코드와 필요한 헤더만 전달하고, 연결에 딸린 헤더는 뺀다")
    void relaysOnlyMeaningfulHeaders() {
        HttpHeaders headers = new HttpHeaders();
        headers.set(HttpHeaders.CONTENT_TYPE, "application/json");
        headers.set(HttpHeaders.RETRY_AFTER, "1");
        headers.set(HermesClient.SESSION_HEADER, "s1");
        headers.set(HttpHeaders.TRANSFER_ENCODING, "chunked");
        headers.set(HttpHeaders.SERVER, "hermes");
        byte[] body = "{}".getBytes();
        given(this.generations.startOrJoin(new ChatRequest("u1", "s1", body)))
                .willReturn(Flux.just(
                        new AnswerPart.Head(HttpStatus.TOO_MANY_REQUESTS, headers),
                        new AnswerPart.Chunk("answer".getBytes())));
        MockServerHttpResponse response = new MockServerHttpResponse();

        this.controller.chat(body, "u1", "s1", response).block();

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(response.getHeaders().headerNames())
                .containsExactlyInAnyOrder(
                        HttpHeaders.CONTENT_TYPE, HttpHeaders.RETRY_AFTER, HermesClient.SESSION_HEADER);
        assertThat(response.getBodyAsString().block()).isEqualTo("answer");
    }
}
