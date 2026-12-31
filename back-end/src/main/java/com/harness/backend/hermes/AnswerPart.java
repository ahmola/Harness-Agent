package com.harness.backend.hermes;

import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatusCode;

/** Hermes 응답의 흐름. Head 하나가 먼저 오고 Chunk가 이어짐 */
public sealed interface AnswerPart {

    record Head(HttpStatusCode status, HttpHeaders headers) implements AnswerPart {}

    record Chunk(byte[] bytes) implements AnswerPart {}
}
