# LLM Gateway

Stack: [LiteLLM](https://github.com/BerriAI/litellm) Proxy `v1.108.35-lts` (공식 이미지, 설정 파일로만 구성)

클라이언트(k6, 웹 화면)와 Hermes 사이에서 **모델 호출에 대한 공통 처리**를 맡습니다. 회원, 대화 기록 같은 서비스 로직은 두지 않습니다. 업계에서 LLM(AI) 게이트웨이라고 부르는 계층입니다.

Hermes의 `api_server`(설정의 `platform_toolsets.api_server`, `.env`의 `API_SERVER_KEY`)는 Hermes 자체의 OpenAI 호환 API 기능 이름이고, 이 게이트웨이와는 별개입니다.

## 왜 직접 만들지 않았나

중계, 지표, 응답 캐시, 동시 실행 제한은 어떤 서비스 앞에 둬도 같은 공통 처리라 이미 잘 만들어진 오픈소스가 있습니다. 이 프로젝트의 초점은 게이트웨이 구현이 아니라 측정과 개선이므로 LiteLLM을 넣고, **이 환경에서 제대로 재는지 직접 확인해 잘못 재는 부분만 보완**했습니다.

## 파일

| 파일 | 내용 |
|---|---|
| `config.yaml` | 연결 대상(Hermes), 지표, 헤더 전달, 재시도, 실험 스위치(응답 캐시, 동시 실행 제한) |
| `hermes_ttft.py` | 첫 내용 조각 기준 TTFT를 재는 콜백 (LiteLLM 기본 TTFT 보완) |

## 역할

| 역할 | 방법 |
|---|---|
| 요청 중계 | 모델 `harness-chat` → Hermes. Hermes 키는 게이트웨이에만 두고, 클라이언트는 `GATEWAY_API_KEY`를 씀 |
| 세션 헤더 전달 | `forward_client_headers_to_llm_api: true` → `X-Hermes-Session-Id`가 Hermes까지 감 (없으면 같은 질문끼리 Hermes에서 줄을 섬) |
| 지표 | LiteLLM `prometheus` 콜백 + `hermes_ttft.py`. 지표 전용 포트 4001 (인증 없음, 외부에 열지 않음) |
| 실패 판별 | Hermes의 스트림 안 실패(`finish_reason: "error"`)를 LiteLLM이 실패로 집계하고 클라이언트에는 `{"error": ...}` 이벤트로 보냄 |
| 응답 캐시 (실험) | `cache: true`, `cache_params.type: local` (게이트웨이 메모리) |
| 동시 실행 제한 (실험) | 모델별 `max_parallel_requests: N`. 넘치면 바로 429 |

실험 스위치는 `config.yaml`에서 주석을 풀고 `docker compose up -d --force-recreate gateway`로 다시 만듭니다. `.env`로 빼지 않은 이유는, LiteLLM이 `os.environ/` 값을 문자열 그대로 넘겨 숫자·참거짓 설정에 쓰면 요청이 실패하기 때문입니다(이 버전에서 확인).

## 지표 (Grafana "게이트웨이 (LiteLLM)" 행)

| 지표 | 출처 | 내용 |
|---|---|---|
| `gateway_ttft_seconds` | `hermes_ttft.py` | 게이트웨이 수신 → 첫 **내용** 조각. 끝까지 정상으로 받은 응답만 기록. 캐시 적중 응답 포함 |
| `litellm_in_flight_requests` | LiteLLM | 처리 중인 요청 수 |
| `litellm_cache_hits_metric_total` / `litellm_cache_misses_metric_total` | LiteLLM | 응답 캐시 적중 / 미적중 |
| `litellm_proxy_failed_requests_metric_total` | LiteLLM | 실패 (스트림 안 실패, 동시 실행 제한의 429 포함) |
| `litellm_request_total_latency_metric` | LiteLLM | 전체 응답 시간 |
| `litellm_llm_api_time_to_first_token_metric` | LiteLLM | **쓰지 않음.** Hermes의 빈 첫 조각을 세서 0.1초대로 나옴 |

## 확인한 것 (가짜 Ollama 앞에 실제 Hermes와 LiteLLM을 띄워 측정)

| 항목 | 결과 |
|---|---|
| 게이트웨이를 거치는 비용 | Hermes 직접 대비 요청당 약 0.01초 (6건씩 2회 중앙값) |
| 메모리 | 대기 약 0.6GB, 요청 처리 후 약 0.8GB |
| TTFT | 첫 내용이 3.5초에 나온 요청을 LiteLLM 기본 지표는 0.07초로 기록 → `hermes_ttft.py`는 3.1초대 |
| 실패 판별 | Hermes가 실패를 알리자 LiteLLM 실패 지표에 집계되고, 클라이언트에는 `{"error": ...}` 이벤트가 감 |
| 세션 헤더 | 게이트웨이로 보낸 `X-Hermes-Session-Id`가 Hermes 세션 목록에 그대로 나타남 |
| 동시 실행 제한 | 상한 2에 4건 동시 → 2건 처리, 2건 즉시 429. 재시도를 켜 두면 거절까지 4~5초, 끄면 0.04초 |
| 응답 캐시 | 같은 질문 두 번째부터 0.04초, Hermes로 요청이 가지 않음 |

### 주의할 점

- **캐시된 응답은 Hermes를 거치지 않으므로 Langfuse에 기록되지 않습니다.**
- 같은 질문이 **동시에** 들어오면 첫 응답이 저장되기 전이라 둘 다 캐시를 놓칩니다. k6의 반복 질문은 연달아 보내므로 사용자 수가 많을 때는 일부만 적중할 수 있습니다.
- 응답 캐시는 질문만 같으면 같은 답을 줘도 되는 경우(FAQ 등)에 맞습니다. 사용자별 맥락이 들어가는 대화에는 캐시 조건을 따로 정해야 합니다.
- LiteLLM의 전역 상한(`global_max_parallel_requests`)과 키별 상한(`general_settings.max_parallel_requests`)은 이 구성(DB 없음)에서 동작하지 않았습니다. 모델별 상한을 씁니다.

## 단계별 구조

| 단계 | 구성 |
|---|---|
| 지금 | k6 → **게이트웨이** → Hermes → Ollama |
| 체감 측정 | 브라우저(Playwright) → 웹 서버(nginx: 화면 파일 + `/v1`을 게이트웨이로 전달) → **게이트웨이** → Hermes |
| 실 서비스형 (선택) | 브라우저 → 웹 서버 → API 서버(로그인, 대화 기록, DB) → **게이트웨이** → Hermes |

어느 단계에서도 게이트웨이의 역할은 같습니다. 대화 기록 같은 서비스 기능이 필요해지면 게이트웨이에 넣지 않고 앞단에 API 서버를 따로 둡니다.

- 느려졌을 때 DB 때문인지 모델 대기 때문인지 구간이 나뉘어 보임
- 동시 실행 제한과 캐시가 모델 호출에만 걸리고, 대화 목록 조회 같은 가벼운 요청은 막지 않음
