# API Server

Stack: FastAPI (Python)

클라이언트(k6, 웹 화면)와 Hermes 사이의 진입점입니다.

| 역할 | 내용 |
|---|---|
| 요청 중계 | Hermes API 키를 서버에만 두고, 스트리밍(SSE) 응답을 그대로 전달 |
| 지표 노출 | `/metrics`: TTFT(첫 내용 청크 기준), 전체 응답 시간, 동시 요청 수, 실패 수 |
| 실패 판별 | Hermes의 스트림 내 실패(`finish_reason: "error"`)를 실패로 집계 |
| 성능 개선 실험 | 동시 실행 제한(세마포어), 응답 캐시 |

## 노출할 지표 (`/metrics`)

Grafana 대시보드(`monitoring/grafana/dashboards/llm-load-test.json`)가 아래 이름을 사용합니다.

| 지표 | 타입 | 내용 |
|---|---|---|
| `llm_ttft_seconds` | Histogram | 요청 수신 → 첫 **내용** 청크 (Hermes의 빈 첫 청크 제외) |
| `llm_request_duration_seconds` | Histogram | 전체 응답 시간 |
| `llm_inflight_requests` | Gauge | 처리 중인 요청 수 |
| `llm_prompt_tokens_total` | Counter | 입력 토큰 누적 (응답 마지막 청크의 `usage`) |
| `llm_completion_tokens_total` | Counter | 출력 토큰 누적 (응답 마지막 청크의 `usage`) |
| `llm_requests_failed_total` | Counter | 실패 수 (스트림 안의 `finish_reason: "error"` 포함) |
