package com.harness.backend;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * @param reconnectGrace 보던 사람이 모두 떠난 답변을 취소하지 않고 기다리는 시간
 */
@ConfigurationProperties("backend")
public record BackendProperties(Duration reconnectGrace, Limits limits, Hermes hermes) {

    /**
     * 동시에 생성할 수 있는 답변 수. 0 = 제한 없음
     *
     * @param total 전체 한도. auto = modelParallel × 2 (처리 중 1건 + 바로 다음 대기 1건)
     * @param perUser 사용자당 한도
     * @param modelParallel 모델이 동시에 처리하는 요청 수 (OLLAMA_NUM_PARALLEL)
     */
    public record Limits(String total, int perUser, int modelParallel) {

        public int maxTotal() {
            return "auto".equals(this.total) ? this.modelParallel * 2 : Integer.parseInt(this.total);
        }
    }

    public record Hermes(String url, String apiKey) {

        /** 키 없이 떠서 요청마다 인증 오류를 내기보다 시작할 때 바로 실패함 */
        public Hermes {
            if (apiKey == null || apiKey.isBlank()) {
                throw new IllegalArgumentException("HERMES_API_KEY is required");
            }
        }
    }
}
