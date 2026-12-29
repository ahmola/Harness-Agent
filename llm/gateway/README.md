# LLM Gateway

Stack: FastAPI (Python)

클라이언트(k6, 웹 화면)와 Hermes 사이에서 **모델 호출에 대한 공통 처리**를 맡습니다. 회원, 대화 기록 같은 서비스 로직은 두지 않습니다. 업계에서 LLM(AI) 게이트웨이라고 부르는 계층으로, LiteLLM Proxy, Kong AI Gateway 같은 제품이 같은 역할을 합니다.

Hermes의 `api_server`(설정의 `platform_toolsets.api_server`, `.env`의 `API_SERVER_KEY`)는 Hermes 자체의 OpenAI 호환 API 기능 이름이고, 이 게이트웨이와는 별개입니다.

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

## 단계별 구조

| 단계 | 구성 |
|---|---|
| 지금 | k6 → **게이트웨이** → Hermes → Ollama |
| 체감 측정 | 브라우저(Playwright) → 웹 서버(nginx: 화면 파일 + `/v1`을 게이트웨이로 전달) → **게이트웨이** → Hermes |
| 실 서비스형 (선택) | 브라우저 → 웹 서버 → API 서버(로그인, 대화 기록, DB) → **게이트웨이** → Hermes |

어느 단계에서도 게이트웨이의 역할은 같습니다. 대화 기록 같은 서비스 기능이 필요해지면 게이트웨이에 넣지 않고 앞단에 API 서버를 따로 둡니다.

- 느려졌을 때 DB 때문인지 모델 대기 때문인지 구간이 나뉘어 보임
- 동시 실행 제한과 캐시가 모델 호출에만 걸리고, 대화 목록 조회 같은 가벼운 요청은 막지 않음
