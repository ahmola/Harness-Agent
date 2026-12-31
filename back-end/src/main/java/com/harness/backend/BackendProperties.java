package com.harness.backend;

import java.time.Duration;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * @param reconnectGrace 보던 사람이 모두 떠난 답변을 취소하지 않고 기다리는 시간
 */
@ConfigurationProperties("backend")
public record BackendProperties(Duration reconnectGrace, Hermes hermes) {

	public record Hermes(String url, String apiKey) {
	}

}
