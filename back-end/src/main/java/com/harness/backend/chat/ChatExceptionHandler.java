package com.harness.backend.chat;

import com.harness.backend.generation.RejectedException;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.reactive.function.client.WebClientRequestException;

/** 오류를 OpenAI와 같은 형식({"error":{"message":...}})으로 바꿈 */
@RestControllerAdvice
public class ChatExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(ChatExceptionHandler.class);

    private static final String RETRY_AFTER_SECONDS = "5";

    @ExceptionHandler
    ResponseEntity<Map<String, Object>> hermesUnavailable(WebClientRequestException exception) {
        log.warn("Hermes 연결 실패: {}", exception.getMessage());
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(error("llm server unavailable"));
    }

    @ExceptionHandler
    ResponseEntity<Map<String, Object>> rejected(RejectedException exception) {
        return switch (exception.reason()) {
            case USER_LIMIT -> retryLater(HttpStatus.TOO_MANY_REQUESTS, "your previous answer is still in progress");
            case TOTAL_LIMIT -> retryLater(HttpStatus.SERVICE_UNAVAILABLE, "server busy, retry later");
        };
    }

    private static ResponseEntity<Map<String, Object>> retryLater(HttpStatus status, String message) {
        return ResponseEntity.status(status)
                .header(HttpHeaders.RETRY_AFTER, RETRY_AFTER_SECONDS)
                .body(error(message));
    }

    private static Map<String, Object> error(String message) {
        return Map.of("error", Map.of("message", message));
    }
}
