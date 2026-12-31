package com.harness.backend;

import java.time.Duration;
import java.util.List;
import java.util.UUID;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.MediaType;
import org.springframework.web.reactive.function.client.WebClient;

import static org.assertj.core.api.Assertions.assertThat;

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
		List<String> events = WebClient.create("http://localhost:" + this.port)
			.post()
			.uri("/v1/chat/completions")
			.contentType(MediaType.APPLICATION_JSON)
			.header("X-Hermes-Session-Id", "e2e-" + UUID.randomUUID())
			.bodyValue("""
					{"model":"hermes-agent","stream":true,"messages":[{"role":"user","content":"한 문장으로 인사해 줘"}]}""")
			.retrieve()
			.bodyToFlux(String.class)      // SSE 이벤트의 data 부분
			.collectList()
			.block(TIMEOUT);

		assertThat(events).hasSizeGreaterThan(2).last().isEqualTo("[DONE]");
		// Hermes는 실패해도 200을 주고 마지막 조각에 finish_reason: error를 넣음
		assertThat(events).noneMatch(event -> event.matches("(?s).*\"finish_reason\":\\s*\"error\".*"));
		assertThat(events).anyMatch(event -> event.matches("(?s).*\"finish_reason\":\\s*\"stop\".*"));
	}

}
