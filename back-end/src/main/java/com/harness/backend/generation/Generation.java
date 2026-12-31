package com.harness.backend.generation;

import com.harness.backend.hermes.AnswerPart;
import java.time.Duration;
import java.util.function.Consumer;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Signal;

/**
 * 생성 중인 답변 1개. 여러 연결이 함께 볼 수 있고, 늦게 들어온 연결도 처음부터 받음.
 * 보던 연결이 모두 끊기면 grace만큼 기다렸다가, 아무도 돌아오지 않으면 생성을 취소함.
 */
class Generation {

    private final Consumer<Generation> onClosed;

    private final Flux<Signal<AnswerPart>> shared;

    /**
     * @param onClosed 더 이상 이어 붙일 수 없게 됐을 때 실행. 여러 번 불릴 수 있음
     */
    Generation(Flux<AnswerPart> source, Duration grace, Consumer<Generation> onClosed) {
        this.onClosed = onClosed;
        this.shared = source.doOnError(error -> onClosed.accept(this))
                // 완료도 조각처럼 보관하고 흐름은 열어 둠
                //   → 자리를 비운 사이 완성돼도, 아래 refCount의 유예 시간 안에 돌아오면 볼 수 있음
                .materialize()
                .concatWith(Flux.never())
                .doOnCancel(() -> onClosed.accept(this))
                .replay() // 지나간 조각을 보관했다가 늦게 온 연결에 처음부터 보냄
                .refCount(1, grace); // 첫 연결에서 시작, 마지막 연결이 떠나고 grace가 지나면 취소
    }

    Flux<AnswerPart> watch() {
        return this.shared.<AnswerPart>dematerialize().doOnComplete(() -> this.onClosed.accept(this));
    }
}
