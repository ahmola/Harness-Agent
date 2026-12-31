package com.harness.backend.chat;

import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.reactive.function.client.WebClientRequestException;

/** 오류를 OpenAI와 같은 형식({"error":{"message":...}})으로 바꿈 */
@RestControllerAdvice
public class ChatExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(ChatExceptionHandler.class);

    @ExceptionHandler
    ResponseEntity<Map<String, Object>> hermesUnavailable(WebClientRequestException exception) {
        log.warn("Hermes 연결 실패: {}", exception.getMessage());
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                .body(Map.of("error", Map.of("message", "llm server unavailable")));
    }
}
