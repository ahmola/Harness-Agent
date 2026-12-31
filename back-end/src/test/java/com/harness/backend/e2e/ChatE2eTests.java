package com.harness.backend.e2e;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.MediaType;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Flux;

/** 백엔드 → 실제 Hermes → 실제 모델. 답변 내용은 매번 다르므로 형식과 흐름만 확인 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ChatE2eTests {

    /** 모델을 메모리에 올리는 시간까지 포함 */
    private static final Duration TIMEOUT = Duration.ofMinutes(10);

    @LocalServerPort
    int port;

    @Test
    @DisplayName("질문을 보내면 답변을 조각으로 받고 정상 종료된다")
    void streamsAnswer() {
        List<String> events = ask(newSession()).collectList().block(TIMEOUT);

        assertThat(events).hasSizeGreaterThan(2).last().isEqualTo("[DONE]");
        // Hermes는 실패해도 200을 주고 마지막 조각에 finish_reason: error를 넣음
        assertThat(events).noneMatch(event -> event.matches("(?s).*\"finish_reason\":\\s*\"error\".*"));
        assertThat(events).anyMatch(event -> event.matches("(?s).*\"finish_reason\":\\s*\"stop\".*"));
    }

    @Test
    @DisplayName("답변 도중 연결을 끊고 다시 보내면 생성 중이던 바로 그 답변을 받는다")
    void rejoinsAnswerAfterReload() {
        String session = newSession();
        String firstEvent = ask(session).blockFirst(TIMEOUT); // 첫 조각만 받고 연결을 끊음

        List<String> events = ask(session).collectList().block(TIMEOUT);

        // 조각마다 답변 고유 ID가 들어 있으므로, 새로 생성했다면 첫 조각이 달라짐
        assertThat(events).first().isEqualTo(firstEvent);
        assertThat(events).last().isEqualTo("[DONE]");
    }

    /** SSE 이벤트의 data 부분만 받음 */
    private Flux<String> ask(String session) {
        return WebClient.create("http://localhost:" + this.port)
                .post()
                .uri("/v1/chat/completions")
                .contentType(MediaType.APPLICATION_JSON)
                .header("X-User-Id", "e2e")
                .header("X-Hermes-Session-Id", session)
                .bodyValue("""
					{"model":"hermes-agent","stream":true,"messages":[{"role":"user","content":"한 문장으로 인사해 줘"}]}""")
                .retrieve()
                .bodyToFlux(String.class);
    }

    private static String newSession() {
        return "e2e-" + UUID.randomUUID();
    }
}
