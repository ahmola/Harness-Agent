package com.harness.backend.chat;

import com.harness.backend.generation.ChatRequest;
import com.harness.backend.generation.GenerationRegistry;
import com.harness.backend.hermes.AnswerPart;
import com.harness.backend.hermes.HermesClient;
import org.springframework.http.HttpHeaders;
import org.springframework.http.server.reactive.ServerHttpResponse;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

@RestController
public class ChatController {

    static final String USER_HEADER = "X-User-Id";

    /** 연결에 딸린 헤더(Transfer-Encoding 등)는 빼고, 클라이언트에 의미 있는 것만 전달 */
    private static final String[] RELAYED_HEADERS = {
        HttpHeaders.CONTENT_TYPE, HttpHeaders.RETRY_AFTER, HermesClient.SESSION_HEADER
    };

    private final GenerationRegistry generations;

    public ChatController(GenerationRegistry generations) {
        this.generations = generations;
    }

    /** 요청 본문은 해석하지 않고 그대로 넘김. OpenAI 형식이 바뀌어도 이 서비스는 고칠 필요가 없음 */
    @PostMapping("/v1/chat/completions")
    public Mono<Void> chat(
            @RequestBody byte[] body,
            @RequestHeader(name = USER_HEADER, required = false) String userId,
            @RequestHeader(name = HermesClient.SESSION_HEADER, required = false) String sessionId,
            ServerHttpResponse response) {
        return this.generations
                .startOrJoin(new ChatRequest(userId, sessionId, body))
                .switchOnFirst((first, parts) -> {
                    if (first.get() instanceof AnswerPart.Head head) {
                        writeHead(head, response);
                        return writeChunks(parts, response);
                    }
                    return parts.then(); // 시작도 못 하고 실패: 오류를 그대로 흘려 ChatExceptionHandler가 처리
                })
                .then();
    }

    private static void writeHead(AnswerPart.Head head, ServerHttpResponse response) {
        response.setStatusCode(head.status());
        for (String name : RELAYED_HEADERS) {
            String value = head.headers().getFirst(name);
            if (value != null) {
                response.getHeaders().set(name, value);
            }
        }
    }

    /** 조각마다 바로 내보냄(flush) */
    private static Mono<Void> writeChunks(Flux<AnswerPart> parts, ServerHttpResponse response) {
        return response.writeAndFlushWith(parts.ofType(AnswerPart.Chunk.class)
                .map(chunk -> Mono.just(response.bufferFactory().wrap(chunk.bytes()))));
    }
}
