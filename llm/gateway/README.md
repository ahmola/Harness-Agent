# API Gateway

Stack: [Caddy](https://caddyserver.com/) `2.11.9` (공식 이미지, 설정 파일 `Caddyfile` 하나)

클라이언트(k6, 웹 화면)의 진입점입니다. 회원, 대화 기록 같은 서비스 로직은 두지 않습니다.

Hermes의 `api_server`(설정의 `platform_toolsets.api_server`, `.env`의 `API_SERVER_KEY`)는 Hermes 자체의 OpenAI 호환 API 기능 이름이고, 이 게이트웨이와는 별개입니다.

## 역할

| 역할 | 방법 |
|---|---|
| 키 확인·교체 | 클라이언트의 `GATEWAY_API_KEY`를 확인하고, Hermes에는 `HERMES_API_KEY`로 바꿔 보냄. Hermes 키는 게이트웨이에만 둠 |
| 스트리밍 중계 | `flush_interval -1`: 응답 조각을 모으지 않고 바로 전달 |
| 과부하 방지 | 채팅 요청의 전체 동시 수 제한(`GATEWAY_MAX_CONCURRENT`). 넘는 요청은 기다리지 않고 바로 503 + `Retry-After`. 모델 목록 같은 가벼운 요청은 막지 않음 |
| 지표 | Caddy 내장 Prometheus 지표, 9180 포트 (외부에 열지 않음) |

`.env`를 바꾸면 `docker compose up -d --force-recreate gateway`로 다시 만듭니다.

## 왜 LLM 게이트웨이(LiteLLM)가 아니라 API 게이트웨이(Caddy)인가

처음에는 LiteLLM을 Hermes 앞에 붙였습니다. 그런데 LLM 게이트웨이는 원래 에이전트 **뒤**, 모델 앞에서 모델 교체·모델 호출 관리를 맡는 계층입니다. 이 프로젝트에서는 모델 호출 분석을 Langfuse가, 모델 교체와 장애 시 전환을 Hermes가 이미 맡고 있어서, Hermes 앞에 필요한 건 API 게이트웨이의 역할뿐이었습니다.

| | LiteLLM (처음) | Caddy (지금) |
|---|---|---|
| 메모리 | 0.6~0.8GB | 약 10MB |
| 동시 요청 제한 | 모델별 상한. 자체 재시도를 꺼야 바로 거절 | 기본 기능(`unhealthy_request_count`), 바로 503 |
| 지표 | 많음. 단 TTFT가 Hermes의 빈 첫 조각을 세서 틀림 | 요청 수·응답 코드·처리 중 요청 수·응답 시간 |
| 실험 값 설정 | 설정 파일 (환경 변수 값을 숫자로 못 바꿈) | `.env` |

nginx도 같은 일을 할 수 있지만, 오픈소스판은 Prometheus 지표를 내려면 별도 exporter가 필요합니다. Caddy는 지표가 내장돼 있고 설정이 짧습니다.

## 지표 (Grafana "게이트웨이 (Caddy)" 행)

| 지표 | 내용 |
|---|---|
| `caddy_http_request_duration_seconds_count{code}` | 응답 코드별 요청 수. `code="503"` = 동시 요청 제한으로 거절 |
| `caddy_http_requests_in_flight` | 처리 중인 요청 수 |
| `caddy_http_response_duration_seconds` | 첫 바이트까지 시간. **TTFT로 쓰지 않음** (Hermes가 빈 첫 조각을 바로 보내 거의 0초) |

헬스체크 요청(`GET /health`)도 집계되므로 대시보드는 `method="POST"`만 봅니다.

## 확인한 것 (가짜 Ollama 앞에 실제 Hermes와 Caddy를 띄워 측정)

| 항목 | 결과 |
|---|---|
| 거치는 비용 | Hermes 직접 대비 요청당 0.01초 미만 (6건씩 2회 중앙값) |
| 메모리 | 약 10MB |
| 키 확인 | 키 없음 → 401, 맞는 키 → Hermes까지 전달 |
| 스트리밍 | 첫 내용 조각이 Hermes 직접과 같은 시점에 도착 |
| 세션 헤더 | `X-Hermes-Session-Id`가 그대로 Hermes까지 전달 |
| 동시 요청 제한 | 상한 2에 4건 동시 → 2건 처리, 2건 0.02초 만에 503. 0이면 4건 모두 처리 |

## 단계별 구조

| 단계 | 구성 |
|---|---|
| 지금 | k6 → **게이트웨이** → Hermes → Ollama |
| 체감 측정 | 브라우저(Playwright) → **게이트웨이**(화면 파일 제공 + `/v1`을 Hermes로 전달) → Hermes |
| 실 서비스형 (선택) | 브라우저 → **게이트웨이** → API 서버(로그인, 대화 기록, DB) → Hermes |

어느 단계에서도 게이트웨이의 역할은 같습니다. 대화 기록 같은 서비스 기능이 필요해지면 게이트웨이에 넣지 않고 게이트웨이 뒤에 API 서버를 따로 둡니다.

- 느려졌을 때 DB 때문인지 모델 대기 때문인지 구간이 나뉘어 보임
- 지금처럼 동시 요청 제한을 채팅 요청에만 걸면, 대화 목록 조회 같은 가벼운 요청은 과부하 중에도 막히지 않음
