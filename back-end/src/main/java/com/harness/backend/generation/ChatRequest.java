package com.harness.backend.generation;

import java.nio.ByteBuffer;

/** 채팅 요청 1건. userId와 sessionId는 없을 수 있음(null) */
public record ChatRequest(String userId, String sessionId, byte[] body) {

    /** 같은 사용자가 같은 대화에서 같은 질문을 보냈는지 비교하는 값 */
    record Key(String userId, String sessionId, ByteBuffer body) {}

    /** 누구의 어떤 대화인지 모르면 같은 요청인지 판단할 수 없음 */
    boolean isIdentifiable() {
        return this.userId != null && this.sessionId != null;
    }

    Key key() {
        return new Key(this.userId, this.sessionId, ByteBuffer.wrap(this.body));
    }
}
