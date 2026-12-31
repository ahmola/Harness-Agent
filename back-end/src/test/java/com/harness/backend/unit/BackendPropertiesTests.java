package com.harness.backend.unit;

import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import com.harness.backend.BackendProperties;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

class BackendPropertiesTests {

    @Test
    @DisplayName("Hermes 키가 없으면 시작하지 않는다")
    void requiresHermesApiKey() {
        assertThatIllegalArgumentException()
                .isThrownBy(() -> new BackendProperties.Hermes("http://hermes", ""))
                .withMessageContaining("HERMES_API_KEY");
    }
}
