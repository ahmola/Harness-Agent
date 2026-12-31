package com.harness.backend.chat;

import com.harness.backend.hermes.HermesClient;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

@RestController
public class ChatController {

	private final HermesClient hermes;

	public ChatController(HermesClient hermes) {
		this.hermes = hermes;
	}

	/** 요청 본문은 해석하지 않고 그대로 넘김. OpenAI 형식이 바뀌어도 이 서비스는 고칠 필요가 없음 */
	@PostMapping("/v1/chat/completions")
	public Mono<ResponseEntity<Flux<byte[]>>> chat(@RequestBody byte[] body,
			@RequestHeader(name = HermesClient.SESSION_HEADER, required = false) String sessionId) {
		return this.hermes.chat(body, sessionId).map(ChatController::toClientResponse);
	}

	/** 연결에 딸린 헤더(Transfer-Encoding 등)는 빼고, 클라이언트에 의미 있는 것만 전달 */
	private static ResponseEntity<Flux<byte[]>> toClientResponse(ResponseEntity<Flux<byte[]>> hermes) {
		HttpHeaders headers = new HttpHeaders();
		for (String name : new String[] { HttpHeaders.CONTENT_TYPE, HttpHeaders.RETRY_AFTER,
				HermesClient.SESSION_HEADER }) {
			String value = hermes.getHeaders().getFirst(name);
			if (value != null) {
				headers.set(name, value);
			}
		}
		return ResponseEntity.status(hermes.getStatusCode()).headers(headers).body(hermes.getBody());
	}

}
