package com.harness.backend.generation;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.EnumMap;
import java.util.Locale;
import java.util.Map;
import org.springframework.stereotype.Component;

/** 채팅 요청을 어떻게 처리했는지와 지금 생성 중인 답변 수. 모델 지표(토큰 등)는 다루지 않음 */
@Component
public class GenerationMetrics {

    enum Result {
        /** 새로 생성 */
        STARTED,
        /** 진행 중인 답변에 이어 붙임 */
        JOINED,
        /** 사용자 한도로 거절 (429) */
        USER_LIMIT,
        /** 전체 한도로 거절 (503) */
        TOTAL_LIMIT
    }

    private final Map<Result, Counter> requests = new EnumMap<>(Result.class);

    public GenerationMetrics(MeterRegistry meters, GenerationLimiter limiter) {
        Gauge.builder("generation.active", limiter, GenerationLimiter::active).register(meters);
        // 0부터 보이게 미리 등록. 없으면 첫 발생이 그래프에서 빠짐
        for (Result result : Result.values()) {
            String name = result.name().toLowerCase(Locale.ROOT);
            this.requests.put(result, meters.counter("generation.requests", "result", name));
        }
    }

    void count(Result result) {
        this.requests.get(result).increment();
    }
}
