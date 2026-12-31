package com.harness.backend.hermes;

import com.harness.backend.BackendProperties;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/**
 * Hermes 호출. 응답 본문은 완료를 기다리지 않고 도착하는 조각 그대로 흘려보냄.
 * 본문 구독이 취소되면 Hermes 연결도 끊겨 답변 생성이 중단됨.
 */
@Component
public class HermesClient {

	public static final String SESSION_HEADER = "X-Hermes-Session-Id";

	private final WebClient webClient;

	public HermesClient(WebClient.Builder builder, BackendProperties properties) {
		this.webClient = builder
			.baseUrl(properties.hermes().url())
			.defaultHeaders(headers -> headers.setBearerAuth(properties.hermes().apiKey()))
			.build();
	}

	public Mono<ResponseEntity<Flux<byte[]>>> chat(byte[] body, String sessionId) {
		return this.webClient.post()
			.uri("/v1/chat/completions")
			.contentType(MediaType.APPLICATION_JSON)
			.headers(headers -> {
				if (sessionId != null) {
					headers.set(SESSION_HEADER, sessionId);
				}
			})
			.bodyValue(body)
			.retrieve()
			// 오류 응답도 예외로 바꾸지 않고 상태 코드와 본문을 그대로 전달
			.onStatus(HttpStatusCode::isError, response -> Mono.empty())
			.toEntityFlux(byte[].class);
	}

}
