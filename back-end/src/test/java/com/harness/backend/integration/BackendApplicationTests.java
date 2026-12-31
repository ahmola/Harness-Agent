package com.harness.backend.integration;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;

@SpringBootTest(properties = "backend.hermes.api-key=test")
class BackendApplicationTests {

    @Test
    void contextLoads() {}
}
