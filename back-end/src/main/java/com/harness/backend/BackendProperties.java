package com.harness.backend;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties("backend")
public record BackendProperties(Hermes hermes) {

	public record Hermes(String url, String apiKey) {
	}

}
