# Load Test

Stack: k6 → Prometheus (remote write) → Grafana

## 실행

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
