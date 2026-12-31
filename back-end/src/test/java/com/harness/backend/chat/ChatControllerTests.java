package com.harness.backend.chat;

import com.harness.backend.hermes.HermesClient;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;

class ChatControllerTests {

	private final HermesClient hermes = mock(HermesClient.class);

	private final ChatController controller = new ChatController(this.hermes);

	@Test
	@DisplayName("상태 코드와 필요한 헤더만 전달하고, 연결에 딸린 헤더는 뺀다")
	void relaysOnlyMeaningfulHeaders() {
		byte[] body = "{}".getBytes();
		given(this.hermes.chat(body, "s1")).willReturn(Mono.just(ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
			.header(HttpHeaders.CONTENT_TYPE, "application/json")
			.header(HttpHeaders.RETRY_AFTER, "1")
			.header(HermesClient.SESSION_HEADER, "s1")
			.header(HttpHeaders.TRANSFER_ENCODING, "chunked")
			.header(HttpHeaders.SERVER, "hermes")
			.body(Flux.empty())));

		var response = this.controller.chat(body, "s1").block();

		assertThat(response.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
		assertThat(response.getHeaders().headerNames()).containsExactlyInAnyOrder(HttpHeaders.CONTENT_TYPE,
				HttpHeaders.RETRY_AFTER, HermesClient.SESSION_HEADER);
	}

}
