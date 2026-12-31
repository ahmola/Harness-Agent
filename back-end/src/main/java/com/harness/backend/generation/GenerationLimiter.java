package com.harness.backend.generation;

import com.harness.backend.BackendProperties;
import com.harness.backend.generation.RejectedException.Reason;
import java.util.HashMap;
import java.util.Map;
import org.springframework.stereotype.Component;

/** 지금 생성 중인 답변 수를 전체와 사용자별로 세고, 한도를 넘으면 거절함 */
@Component
public class GenerationLimiter {

    /** 사용자를 모르는 요청은 모두 한 사람으로 봄 (헤더를 빼서 제한을 피하지 못하게) */
    private static final String ANONYMOUS = "anonymous";

    private final int maxTotal;

    private final int maxPerUser;

    private int total;

    private final Map<String, Integer> perUser = new HashMap<>();

    public GenerationLimiter(BackendProperties properties) {
        this.maxTotal = properties.limits().maxTotal();
        this.maxPerUser = properties.limits().perUser();
    }

    /** 확인과 자리 확보를 한 번에 함. 나누면 동시에 온 요청들이 모두 확인을 통과해 한도를 넘을 수 있음 */
    public synchronized Slot acquire(String userId) {
        String user = userId == null ? ANONYMOUS : userId;
        if (isFull(this.perUser.getOrDefault(user, 0), this.maxPerUser)) {
            throw new RejectedException(Reason.USER_LIMIT);
        }
        if (isFull(this.total, this.maxTotal)) {
            throw new RejectedException(Reason.TOTAL_LIMIT);
        }
        this.total++;
        this.perUser.merge(user, 1, Integer::sum);
        return new Slot(user);
    }

    /** 지금 생성 중인 답변 수 */
    synchronized int active() {
        return this.total;
    }

    private synchronized void release(String user) {
        this.total--;
        // 0이 되면 지움: 다녀간 사용자가 메모리에 계속 쌓이지 않게
        this.perUser.computeIfPresent(user, (key, count) -> count == 1 ? null : count - 1);
    }

    private static boolean isFull(int current, int max) {
        return max > 0 && current >= max;
    }

    /** 확보한 자리. 생성이 어떻게 끝나든 한 번 닫아야 함 */
    public final class Slot implements AutoCloseable {

        private final String user;

        private Slot(String user) {
            this.user = user;
        }

        @Override
        public void close() {
            release(this.user);
        }
    }
}
