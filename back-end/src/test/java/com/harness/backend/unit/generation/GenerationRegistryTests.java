package com.harness.backend.unit.generation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;

import com.harness.backend.BackendProperties;
import com.harness.backend.generation.ChatRequest;
import com.harness.backend.generation.GenerationLimiter;
import com.harness.backend.generation.GenerationMetrics;
import com.harness.backend.generation.GenerationRegistry;
import com.harness.backend.generation.RejectedException;
import com.harness.backend.hermes.AnswerPart;
import com.harness.backend.hermes.HermesClient;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import reactor.core.Disposable;
import reactor.core.publisher.Flux;
import reactor.test.publisher.TestPublisher;
import reactor.test.scheduler.VirtualTimeScheduler;

/** 시간은 가상 시계로 흘려보내므로 실제로 기다리지 않음 */
class GenerationRegistryTests {

    private static final Duration GRACE = Duration.ofSeconds(10);

    private static final ChatRequest REQUEST = request("u1", "s1", "질문");

    /** Hermes 호출마다 하나씩 생김. 테스트가 조각을 직접 내보냄 */
    private final List<TestPublisher<AnswerPart>> hermesCalls = new ArrayList<>();

    private VirtualTimeScheduler clock;

    private GenerationRegistry registry;

    private SimpleMeterRegistry meters;

    @BeforeEach
    void setUp() {
        this.clock = VirtualTimeScheduler.getOrSet();
        this.registry = registry(0, 0);
    }

    private GenerationRegistry registry(int total, int perUser) {
        HermesClient hermes = mock(HermesClient.class);
        given(hermes.chat(any(), any())).willAnswer(call -> {
            TestPublisher<AnswerPart> answer = TestPublisher.create();
            this.hermesCalls.add(answer);
            return answer.flux();
        });
        BackendProperties properties =
                new BackendProperties(GRACE, new BackendProperties.Limits(String.valueOf(total), perUser, 1), null);
        GenerationLimiter limiter = new GenerationLimiter(properties);
        this.meters = new SimpleMeterRegistry();
        return new GenerationRegistry(hermes, limiter, new GenerationMetrics(this.meters, limiter), properties);
    }

    @AfterEach
    void resetClock() {
        VirtualTimeScheduler.reset();
    }

    @Test
    @DisplayName("같은 요청이 또 오면 새로 생성하지 않고 처음부터 이어서 보여준다")
    void joinsSameRequest() {
        Viewer first = watch(REQUEST);
        emit(0, "1");
        Viewer second = watch(REQUEST);
        emit(0, "2");
        this.hermesCalls.get(0).complete();

        assertThat(this.hermesCalls).hasSize(1);
        assertThat(first.received).containsExactly("1", "2", "완료");
        assertThat(second.received).containsExactly("1", "2", "완료");
    }

    @Test
    @DisplayName("사용자, 대화, 질문 중 하나라도 다르면 따로 생성한다")
    void startsSeparatelyForDifferentRequests() {
        watch(REQUEST);
        watch(request("u2", "s1", "질문"));
        watch(request("u1", "s2", "질문"));
        watch(request("u1", "s1", "다른 질문"));

        assertThat(this.hermesCalls).hasSize(4);
    }

    @Test
    @DisplayName("사용자나 대화를 모르면 공유하지 않고, 연결이 끊기면 바로 취소한다")
    void doesNotShareUnidentifiedRequests() {
        Viewer viewer = watch(request(null, "s1", "질문"));
        watch(request(null, "s1", "질문"));
        watch(request("u1", null, "질문"));
        viewer.leave();

        assertThat(this.hermesCalls).hasSize(3);
        this.hermesCalls.get(0).assertCancelled();
    }

    @Test
    @DisplayName("모두 떠나면 유예 시간이 지난 뒤에 취소하고, 그다음 요청은 새로 생성한다")
    void cancelsAfterGrace() {
        watch(REQUEST).leave();

        this.clock.advanceTimeBy(GRACE.minusMillis(1));
        this.hermesCalls.get(0).assertNotCancelled();
        this.clock.advanceTimeBy(Duration.ofMillis(1));
        this.hermesCalls.get(0).assertCancelled();

        watch(REQUEST);
        assertThat(this.hermesCalls).hasSize(2);
    }

    @Test
    @DisplayName("유예 시간 안에 돌아오면 취소하지 않고 처음부터 보여준다")
    void keepsGeneratingWhenViewerReturns() {
        Viewer reloaded = watch(REQUEST);
        emit(0, "1");
        reloaded.leave();
        this.clock.advanceTimeBy(GRACE.dividedBy(2));
        emit(0, "2");
        Viewer returned = watch(REQUEST);
        this.clock.advanceTimeBy(GRACE.multipliedBy(2));
        emit(0, "3");

        this.hermesCalls.get(0).assertNotCancelled();
        assertThat(this.hermesCalls).hasSize(1);
        assertThat(returned.received).containsExactly("1", "2", "3");
    }

    @Test
    @DisplayName("한 명이라도 보고 있으면 취소하지 않는다")
    void keepsGeneratingWhileSomeoneWatches() {
        Viewer first = watch(REQUEST);
        watch(REQUEST);
        first.leave();
        this.clock.advanceTimeBy(GRACE.multipliedBy(2));

        this.hermesCalls.get(0).assertNotCancelled();
    }

    @Test
    @DisplayName("자리를 비운 사이 완성된 답변은 유예 시간 동안 돌아와서 볼 수 있다")
    void keepsAnswerFinishedWhileAway() {
        watch(REQUEST).leave();
        this.clock.advanceTimeBy(GRACE.dividedBy(2));
        emit(0, "1");
        this.hermesCalls.get(0).complete();
        this.clock.advanceTimeBy(GRACE.dividedBy(2).minusMillis(1));

        assertThat(watch(REQUEST).received).containsExactly("1", "완료");
        assertThat(this.hermesCalls).hasSize(1);
    }

    @Test
    @DisplayName("자리를 비운 사이 완성된 답변도 유예 시간이 지나면 버린다")
    void discardsUnseenAnswerAfterGrace() {
        watch(REQUEST).leave();
        this.hermesCalls.get(0).complete();
        this.clock.advanceTimeBy(GRACE);
        watch(REQUEST);

        assertThat(this.hermesCalls).hasSize(2);
    }

    @Test
    @DisplayName("답변을 끝까지 본 뒤 같은 질문을 하면 새로 생성한다")
    void isNotCache() {
        watch(REQUEST);
        this.hermesCalls.get(0).complete();
        watch(REQUEST);

        assertThat(this.hermesCalls).hasSize(2);
    }

    @Test
    @DisplayName("끝난 답변을 정리해도 같은 질문으로 새로 시작한 답변은 남는다")
    void closingOldGenerationKeepsNewOne() {
        watch(REQUEST);
        this.hermesCalls.get(0).complete();
        watch(REQUEST);
        this.clock.advanceTimeBy(GRACE.multipliedBy(2)); // 첫 답변의 정리가 끝날 때까지
        watch(REQUEST);

        assertThat(this.hermesCalls).hasSize(2);
    }

    @Test
    @DisplayName("생성이 실패하면 보던 사람 모두에게 알리고, 다음 요청은 새로 생성한다")
    void startsAgainAfterFailure() {
        Viewer first = watch(REQUEST);
        Viewer second = watch(REQUEST);
        this.hermesCalls.get(0).error(new IllegalStateException());
        watch(REQUEST);

        assertThat(first.received).containsExactly("실패");
        assertThat(second.received).containsExactly("실패");
        assertThat(this.hermesCalls).hasSize(2);
    }

    @Test
    @DisplayName("이어 붙인 요청은 생성 수에 세지 않는다")
    void doesNotCountJoinedRequests() {
        this.registry = registry(1, 1);
        watch(REQUEST);

        assertThat(watch(REQUEST).received).isEmpty();
        assertThat(this.hermesCalls).hasSize(1);
    }

    @Test
    @DisplayName("한도를 넘으면 Hermes를 호출하지 않고 거절하며, 자리가 나면 같은 요청도 받는다")
    void rejectsOverLimit() {
        this.registry = registry(0, 1);
        ChatRequest other = request("u1", "s2", "다른 질문");
        watch(REQUEST);

        assertThat(watch(other).received).containsExactly("거절 USER_LIMIT");
        assertThat(this.hermesCalls).hasSize(1);

        this.hermesCalls.get(0).complete();
        assertThat(watch(other).received).isEmpty();
        assertThat(this.hermesCalls).hasSize(2);
    }

    @Test
    @DisplayName("실패하거나 취소돼도 자리를 돌려준다. 유예 시간 동안은 아직 생성 중이므로 차지한다")
    void returnsSlotAfterFailureAndCancel() {
        this.registry = registry(1, 0);
        watch(REQUEST);
        this.hermesCalls.get(0).error(new IllegalStateException());

        watch(REQUEST).leave();
        assertThat(watch(request("u2", "s2", "질문")).received).containsExactly("거절 TOTAL_LIMIT");
        this.clock.advanceTimeBy(GRACE);
        assertThat(watch(request("u2", "s2", "질문")).received).isEmpty();
    }

    @Test
    @DisplayName("완료를 받자마자 보낸 다음 질문은 거절되지 않는다")
    void returnsSlotBeforeNotifyingCompletion() {
        this.registry = registry(1, 1);
        List<Viewer> next = new ArrayList<>();
        this.registry
                .startOrJoin(REQUEST)
                .subscribe(part -> {}, error -> {}, () -> next.add(watch(request("u1", "s1", "다음 질문"))));
        this.hermesCalls.get(0).complete();

        assertThat(next).hasSize(1);
        assertThat(next.get(0).received).isEmpty();
    }

    @Test
    @DisplayName("취소되는 순간에 들어와 다시 시작된 답변도 한도에 센다")
    void countsRestartedGeneration() {
        this.registry = registry(1, 0);
        watch(REQUEST).leave();
        Flux<AnswerPart> joinedTooLate = this.registry.startOrJoin(REQUEST);
        this.clock.advanceTimeBy(GRACE);
        joinedTooLate.subscribe();

        assertThat(watch(request("u2", "s2", "질문")).received).containsExactly("거절 TOTAL_LIMIT");
    }

    @Test
    @DisplayName("요청을 어떻게 처리했는지와 생성 중인 답변 수를 지표로 남긴다")
    void recordsMetrics() {
        this.registry = registry(2, 1);
        watch(REQUEST); // 생성
        watch(REQUEST); // 이어 붙임
        watch(request("u1", "s2", "질문")); // 사용자 한도
        watch(request("u2", "s1", "질문")); // 생성
        watch(request("u3", "s1", "질문")); // 전체 한도

        assertThat(requests("started")).isEqualTo(2);
        assertThat(requests("joined")).isEqualTo(1);
        assertThat(requests("user_limit")).isEqualTo(1);
        assertThat(requests("total_limit")).isEqualTo(1);
        assertThat(this.meters.get("generation.active").gauge().value()).isEqualTo(2);

        this.hermesCalls.get(0).complete();
        assertThat(this.meters.get("generation.active").gauge().value()).isEqualTo(1);
    }

    private double requests(String result) {
        return this.meters
                .get("generation.requests")
                .tag("result", result)
                .counter()
                .count();
    }

    private void emit(int call, String text) {
        this.hermesCalls.get(call).next(new AnswerPart.Chunk(text.getBytes()));
    }

    private Viewer watch(ChatRequest request) {
        return new Viewer(this.registry, request);
    }

    private static ChatRequest request(String userId, String sessionId, String question) {
        return new ChatRequest(userId, sessionId, question.getBytes());
    }

    private static final class Viewer {

        private final List<String> received = new ArrayList<>();

        private final Disposable connection;

        private Viewer(GenerationRegistry registry, ChatRequest request) {
            this.connection = registry.startOrJoin(request)
                    .subscribe(
                            part -> this.received.add(new String(((AnswerPart.Chunk) part).bytes())),
                            error -> this.received.add(
                                    error instanceof RejectedException rejected ? "거절 " + rejected.reason() : "실패"),
                            () -> this.received.add("완료"));
        }

        private void leave() {
            this.connection.dispose();
        }
    }
}
