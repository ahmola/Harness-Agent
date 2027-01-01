package com.harness.backend.integration;

import java.nio.charset.StandardCharsets;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Flux;

/** 통합 테스트의 공통 부분: 서버를 띄우고, 가짜 Hermes에 연결하고, 채팅 요청을 만듦 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
public abstract class ChatIntegrationTest {

    /** 모든 통합 테스트가 함께 씀. 테스트가 끝나면 JVM과 함께 종료됨 */
    protected static final FakeHermes hermes = new FakeHermes();

    @LocalServerPort
    private int port;

    @DynamicPropertySource
    static void connectToFakeHermes(DynamicPropertyRegistry registry) {
        registry.add("backend.hermes.url", hermes::url);
        registry.add("backend.hermes.api-key", () -> "hermes-key");
    }

    /** user가 null이면 사용자 헤더를 보내지 않음 */
    protected WebClient.RequestHeadersSpec<?> chat(String user, String session) {
        return WebClient.create("http://localhost:" + this.port)
                .post()
                .uri("/v1/chat/completions")
                .contentType(MediaType.APPLICATION_JSON)
                .header("Authorization", "Bearer client-key")
                .header("X-Hermes-Session-Id", session)
                .headers(headers -> {
                    if (user != null) {
                        headers.set("X-User-Id", user);
                    }
                })
                .bodyValue("{\"stream\":true}");
    }

    /** 답변을 도착하는 조각 그대로 받음 */
    protected Flux<String> stream(String user, String session) {
        return chat(user, session)
                .retrieve()
                .bodyToFlux(byte[].class)
                .map(chunk -> new String(chunk, StandardCharsets.UTF_8));
    }
}
