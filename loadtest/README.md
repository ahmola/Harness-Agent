# Load Test

| 도구 | 역할 | 결과 전달 |
|---|---|---|
| k6 | 서버 부하. 가상 사용자 다수 | Prometheus remote write |
| Playwright | 실제 브라우저로 채팅 화면 사용. 사용자 체감 지연 | Pushgateway → Prometheus |

부하는 k6가 만들고, 브라우저는 소수만 띄워 체감 속도만 측정합니다. 브라우저 하나가 메모리를 수백 MB씩 써서, 브라우저로 부하를 만들면 측정 대상과 자원을 나눠 쓰게 되어 결과가 왜곡되기 때문입니다.

## 실행: k6

```bash
docker compose run --rm k6 run /scripts/chat.js                    # Hermes 경유
docker compose run --rm -e TARGET=ollama k6 run /scripts/chat.js   # Ollama 직접 (기준선)
```

## 시나리오: `k6/chat.js`

- 동시 사용자 1 → 5 → 10명으로 단계적으로 증가
- 스트리밍 요청, 응답 길이 고정(`max_tokens: 256`)

## 측정 지표

| 지표 | 의미 |
|---|---|
| `llm_ttfb` | 첫 바이트까지 시간 (TTFT 근사. 정확한 TTFT는 api-server에서 측정 예정) |
| `http_req_duration` | 전체 응답 시간 |
| `llm_tokens_per_sec` | 생성 속도 (스트림 청크 기준 근사) |
| `http_req_failed` | 실패율 (대기열 초과 등) |

## 주의: Hermes는 실패해도 HTTP 200을 반환함

스트리밍 응답은 시작할 때 이미 200을 보냈기 때문에, Hermes는 모델 호출 실패를 마지막 청크의 `finish_reason: "error"`로만 알립니다. 상태 코드만 검사하면 전부 실패한 테스트가 실패율 0%로 보입니다. 그래서 스크립트는 본문까지 검사합니다(`no stream error` check).

## 실행: Playwright (사용자 체감 지연)

```bash
docker compose run --rm playwright                                   # 부하 없이 (기준선)
docker compose run --rm k6 run /scripts/chat.js &                    # k6로 부하를 거는 동안
docker compose run --rm -e SCENARIO=k6-10vus playwright              # 같은 화면을 브라우저로 사용
```

테스트(`playwright/tests/chat-latency.spec.js`)는 채팅 화면에 질문을 보내고, 프런트엔드가 남기는 Performance mark로 아래를 측정합니다. 측정 규약은 `front-end/README.md`에 있습니다.

| 지표 | 의미 |
|---|---|
| `browser_ttft_seconds` | 전송 → 첫 글자가 화면에 보일 때까지 (p50, p95) |
| `browser_complete_seconds` | 전송 → 답변이 모두 그려질 때까지 (p50, p95) |

## 시작 전 확인 (k6 `setup`)

부하를 걸기 전에 대상의 `/v1/models`를 한 번 호출합니다. 401이나 연결 실패면 요청 1건만 보내고 원인과 함께 바로 중단합니다. Hermes의 401은 대부분 Hermes 데이터 폴더의 `.env`(`/opt/data/.env`)에 남은 예전 `API_SERVER_KEY` 때문입니다(루트 README 트러블슈팅 참고).

## 단일 요청 점검 (`smoke`)

부하를 걸기 전에 요청 한 건이 제대로, 얼마나 걸려서 처리되는지 확인합니다. 같은 질문을 Ollama에 직접, 그리고 Hermes를 거쳐 보내 구간별 시간을 비교합니다. k6와 같은 경로(컨테이너 네트워크 안의 HTTP API)를 쓰므로, Hermes CLI로 직접 질문하는 것과 달리 실제 아키텍처의 동작을 그대로 봅니다.

```bash
docker compose run --rm smoke                          # Ollama 직접 + Hermes 경유
docker compose run --rm smoke hermes                   # Hermes만
docker compose run --rm -e PROMPT="도커가 뭐야?" smoke    # 질문 바꾸기
```

```
Ollama 상태(요청 전): qwen3:4b-... | 메모리 7.0GB | CPU | context 65536
[ollama] TTFB   0.21s | TTFT   0.21s | total   0.71s | prompt_tokens 44  | ...
[hermes] TTFB   0.00s | TTFT   0.43s | total   1.00s | prompt_tokens 702 | ...
```

| 항목 | 보는 것 |
|---|---|
| Ollama 상태 | 모델이 메모리에 있는지, CPU/GPU 중 어디서 도는지, 실제 컨텍스트 크기 |
| TTFT 차이 | Hermes가 더하는 지연 (첫 요청은 Hermes 자체 준비로 몇 초 더 걸림) |
| `prompt_tokens` 차이 | Hermes가 붙이는 시스템 프롬프트·도구 정의의 크기 |

Hermes CLI(`hermes` 명령)는 `platform_toolsets.cli` 설정을 따르므로, API 요청용으로 도구를 뺀 설정(`api_server: []`)이 적용되지 않습니다. CLI가 훨씬 느린 이유입니다.
