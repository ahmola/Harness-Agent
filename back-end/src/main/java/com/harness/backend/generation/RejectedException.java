package com.harness.backend.generation;

/** 한도에 걸려 답변을 생성하지 않고 거절함 */
public class RejectedException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public enum Reason {
        /** 이 사용자가 이미 다른 답변을 생성 중 */
        USER_LIMIT,
        /** 전체 생성 수가 한도에 닿음 */
        TOTAL_LIMIT
    }

    private final Reason reason;

    public RejectedException(Reason reason) {
        // 과부하 때 자주 생기는 정상적인 결과이므로 비싼 스택 트레이스는 남기지 않음
        super(reason.name(), null, false, false);
        this.reason = reason;
    }

    public Reason reason() {
        return this.reason;
    }
}
