package com.harness.backend.integration;

import java.util.function.BiFunction;
import org.reactivestreams.Publisher;
import reactor.netty.DisposableServer;
import reactor.netty.http.server.HttpServer;
import reactor.netty.http.server.HttpServerRequest;
import reactor.netty.http.server.HttpServerResponse;

/** 실제 HTTP로 응답하는 가짜 Hermes. 테스트마다 응답 방식을 바꿔 씀 */
public class FakeHermes implements AutoCloseable {

    public volatile BiFunction<HttpServerRequest, HttpServerResponse, Publisher<Void>> handler;

    private final DisposableServer server = HttpServer.create()
            .host("localhost")
            .port(0)
            .route(routes ->
                    routes.post("/v1/chat/completions", (request, response) -> this.handler.apply(request, response)))
            .bindNow();

    public String url() {
        return "http://localhost:" + this.server.port();
    }

    @Override
    public void close() {
        this.server.disposeNow();
    }
}
