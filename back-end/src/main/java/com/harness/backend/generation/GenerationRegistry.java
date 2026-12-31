package com.harness.backend.generation;

import com.harness.backend.BackendProperties;
import com.harness.backend.generation.GenerationMetrics.Result;
import com.harness.backend.hermes.AnswerPart;
import com.harness.backend.hermes.HermesClient;
import java.time.Duration;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import org.springframework.stereotype.Component;
import reactor.core.publisher.Flux;

/**
 * 생성 중인 답변 목록. 같은 요청이 또 오면 새로 생성하지 않고 진행 중인 답변에 이어 붙임.
 * 이어 붙인 요청은 모델을 더 쓰지 않으므로 생성 수 제한에 세지 않음.
 * 응답 캐시가 아님: 답변을 끝까지 보여준 뒤에는 목록에서 빠지고, 같은 질문도 새로 생성함.
 */
@Component
public class GenerationRegistry {

    private final ConcurrentMap<ChatRequest.Key, Generation> inProgress = new ConcurrentHashMap<>();

    private final HermesClient hermes;

    private final GenerationLimiter limiter;

    private final GenerationMetrics metrics;

    private final Duration grace;

    public GenerationRegistry(
            HermesClient hermes, GenerationLimiter limiter, GenerationMetrics metrics, BackendProperties properties) {
        this.hermes = hermes;
        this.limiter = limiter;
        this.metrics = metrics;
        this.grace = properties.reconnectGrace();
    }

    public Flux<AnswerPart> startOrJoin(ChatRequest request) {
        if (!request.isIdentifiable()) {
            return start(request); // 돌아와도 알아볼 수 없으므로 공유하지 않고, 끊기면 바로 취소
        }
        // putIfAbsent는 같은 키를 하나만 남김 → 동시에 온 두 요청도 답변 1개를 공유 (생성은 watch()를 구독할 때 시작)
        ChatRequest.Key key = request.key();
        Generation created = new Generation(start(request), this.grace, closed -> this.inProgress.remove(key, closed));
        Generation existing = this.inProgress.putIfAbsent(key, created);
        if (existing == null) {
            return created.watch();
        }
        this.metrics.count(Result.JOINED);
        return existing.watch();
    }

    /**
     * 자리를 확보하고 Hermes를 호출함.
     * 완료·실패·취소 중 무엇으로 끝나든 자리를 돌려주며, 완료를 알리기 전에 돌려줘야 바로 이어지는 질문이 거절되지 않음
     */
    private Flux<AnswerPart> start(ChatRequest request) {
        return Flux.using(() -> acquireSlot(request), slot -> this.hermes.chat(request.body(), request.sessionId()));
    }

    /** 한도를 넘으면 RejectedException */
    private GenerationLimiter.Slot acquireSlot(ChatRequest request) {
        try {
            GenerationLimiter.Slot slot = this.limiter.acquire(request.userId());
            this.metrics.count(Result.STARTED);
            return slot;
        } catch (RejectedException rejected) {
            this.metrics.count(
                    switch (rejected.reason()) {
                        case USER_LIMIT -> Result.USER_LIMIT;
                        case TOTAL_LIMIT -> Result.TOTAL_LIMIT;
                    });
            throw rejected;
        }
    }
}
