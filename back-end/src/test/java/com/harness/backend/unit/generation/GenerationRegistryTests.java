package com.harness.backend.unit.generation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;

import com.harness.backend.BackendProperties;
import com.harness.backend.generation.ChatRequest;
import com.harness.backend.generation.GenerationRegistry;
import com.harness.backend.hermes.AnswerPart;
import com.harness.backend.hermes.HermesClient;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import reactor.core.Disposable;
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

    @BeforeEach
    void setUp() {
        this.clock = VirtualTimeScheduler.getOrSet();
        HermesClient hermes = mock(HermesClient.class);
        given(hermes.chat(any(), any())).willAnswer(call -> {
            TestPublisher<AnswerPart> answer = TestPublisher.create();
            this.hermesCalls.add(answer);
            return answer.flux();
        });
        this.registry = new GenerationRegistry(hermes, new BackendProperties(GRACE, null));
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
                            error -> this.received.add("실패"),
                            () -> this.received.add("완료"));
        }

        private void leave() {
            this.connection.dispose();
        }
    }
}
