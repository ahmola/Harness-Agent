# Backend

Stack: Java 21 · Spring Boot 4.2.1 (WebFlux, WebClient) · Gradle

게이트웨이(Caddy)와 Hermes 사이에서 **답변 생성**을 관리하는 서비스입니다.

## 왜 필요한가

도구로 풀 수 있는 문제는 도구로 풉니다. 이미 검증돼 안정적이고, 직접 유지보수할 코드가 줄어듭니다. 부하 테스트에서 드러난 문제 중 과부하는 Caddy 설정으로 해결했습니다. 남은 두 가지는 **누가 어떤 답변을 생성 중인지** 알아야 풀 수 있어 직접 만듭니다.

| 문제 | k6 시나리오 | 맡는 곳 |
|---|---|---|
| 사용자가 몰려 대기가 끝없이 길어짐 | `basic` | Caddy. 백엔드를 거칠 때는 백엔드 ([이유](#생성-수-제한)) |
| 기다리다 다시 보내면 같은 답변을 또 생성함 | `resubmit` | 백엔드 |
| 한 사용자가 여러 탭으로 모델을 독점함 | `hog` | 백엔드 |

Caddy는 연결을 세고, 백엔드는 답변 생성을 관리합니다. 새로고침하면 연결은 2개가 되지만 필요한 답변은 1개인데, 연결만 보는 프록시는 이 둘을 구분하지 못합니다.

Hermes에도 진행 중인 실행에 다시 붙는 `/v1/runs` API가 있습니다. 하지만 OpenAI 형식이 아니고, 클라이언트가 실행 ID를 기억해야 하며, 사용자별 제한이 없습니다. 이 서비스는 클라이언트가 쓰는 OpenAI 형식(`/v1/chat/completions`)을 그대로 두고 문제를 풉니다.

## 진행 상황

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 스트리밍 중계, 연결이 끊기면 Hermes 요청도 취소 | 완료 |
| 2 | 진행 중인 답변에 이어 붙이기, 연결이 끊긴 뒤 잠시 유지 | 완료 |
| 3 | 사용자별(429)·전체(503) 생성 수 제한 | 완료 |
| 4 | Docker Compose·Caddy·지표 연결 | 완료 |
| 5 | 실제 모델로 k6 전후 비교 | 완료 ([결과](../README.md#결과)) |

## 왜 WebFlux인가

- 답변 하나가 수십 초 걸리므로, 기다리는 동안 스레드를 붙잡지 않습니다.
- 답변 공유와 취소를 Reactor 기능(`replay`, `refCount`)으로 처리해, 직접 짜는 동시성 코드를 줄입니다.
- 모델이 빨라지지는 않습니다. 과부하는 생성 수 제한으로 막습니다.

## 이어 붙이기

같은 사용자(`X-User-Id`)가 같은 대화(`X-Hermes-Session-Id`)에서 같은 본문을 또 보내면, 새로 생성하지 않고 진행 중인 답변을 처음부터 보여줍니다.

| 상황 | 동작 |
|---|---|
| 답변 도중 다시 보냄 | 두 연결이 같은 답변을 함께 받음. Hermes 호출은 1번 |
| 연결이 끊겼다가 `RECONNECT_GRACE`(기본 10초) 안에 돌아옴 | 생성 중이던 답변을 처음부터 받음. 그 사이 완성됐어도 볼 수 있음 |
| 돌아오지 않음 | 유예 시간이 지나면 Hermes 요청을 취소 |
| 답변을 끝까지 받은 뒤 같은 질문 | 새로 생성 (응답 캐시가 아님) |
| 사용자나 대화 헤더가 없음 | 같은 요청인지 알 수 없으므로 공유하지 않고, 끊기면 바로 취소 |

유예 시간 동안은 사용자가 정말 떠났어도 모델을 차지합니다. 새로고침을 살리는 대가이며, 줄이려면 `RECONNECT_GRACE`를 낮춥니다. 진행 중인 답변은 메모리에만 있으므로 서버 1대를 전제로 합니다.

실제 Hermes에 같은 질문을 1초 간격으로 두 번 보냈을 때(모델은 건당 약 3.5초 걸리는 가짜):

| | Hermes 직접 | 백엔드 |
|---|---|---|
| 모델 실행 | 2번 | **1번** |
| 두 번째 요청이 끝날 때까지 | 6.4초 | **2.8초** |

## 생성 수 제한

새로 생성하기 전에 확인하고, 넘으면 기다리게 하지 않고 바로 거절합니다(`Retry-After: 5`).

| 설정 | 기본값 | 넘으면 |
|---|---|---|
| `MAX_GENERATIONS_PER_USER` | 1 | 429. 탭을 여러 개 열어도 모델을 독점하지 못함 |
| `MAX_GENERATIONS` | `auto` = `OLLAMA_NUM_PARALLEL × 2` | 503. 2배수인 이유는 [게이트웨이 문서](../llm/gateway/README.md) 참고 |

둘 다 `0`이면 제한하지 않습니다.

- **연결이 아니라 생성을 셉니다.** 이어 붙인 요청은 모델을 더 쓰지 않으므로 세지 않습니다. 연결 수만 세는 Caddy의 제한은 이것까지 거절하므로, 전체 제한도 여기서 맡고 Caddy의 제한은 끕니다(`GATEWAY_MAX_CONCURRENT=auto`일 때 자동).
- 확인과 자리 확보는 락 하나 안에서 함께 합니다. 자리는 완료·실패·취소 중 무엇으로 끝나든 돌려줍니다.
- 연결을 끊고 떠난 답변도 유예 시간 동안은 생성 중이므로 자리를 차지합니다. 새로고침한 뒤 **다른** 질문을 바로 보내면 그동안 429를 받을 수 있습니다.
- `X-User-Id`가 없는 요청은 모두 한 사용자로 셉니다. 이 값을 검증하지는 않으므로, 바꿔 보내면 사용자별 제한을 피할 수 있습니다(로그인이 생기면 해결).

## 구조

| 클래스 | 역할 |
|---|---|
| `chat/ChatController` | 요청을 받고 응답 조각을 그대로 흘려보냄. 본문은 해석하지 않음 |
| `generation/GenerationRegistry` | 생성 중인 답변 목록. 새로 생성할지 이어 붙일지 결정 |
| `generation/GenerationLimiter` | 생성 중인 답변 수를 전체와 사용자별로 세고 한도를 넘으면 거절 |
| `generation/GenerationMetrics` | 요청 처리 결과와 생성 중인 답변 수를 지표로 남김 |
| `generation/Generation` | 답변 1개를 여러 연결이 나눠 보게 함. 모두 떠나면 유예 시간 뒤 취소 |
| `chat/ChatExceptionHandler` | 거절과 오류를 OpenAI 형식으로 바꿈 (429, 503, Hermes에 연결할 수 없으면 502) |
| `hermes/HermesClient` | Hermes를 비동기로 호출. 구독이 취소되면 Hermes 연결도 끊음 |
| `BackendProperties` | 설정값 (`application.yaml`의 `backend`) |

클라이언트의 키는 Hermes로 넘기지 않고 `HERMES_API_KEY`로 바꿉니다. 이 서비스는 키를 검사하지 않으므로 게이트웨이 뒤에서만 사용합니다. `compose.yaml`에서도 포트를 열지 않습니다.

## 지표

`/actuator/prometheus`로 내보내고 Grafana의 "백엔드 (답변 생성)" 행에서 봅니다. 토큰 같은 모델 지표는 다루지 않습니다.

| 지표 | 내용 |
|---|---|
| `generation_requests_total{result}` | 채팅 요청 처리 결과. `started`(새로 생성), `joined`(이어 붙임), `user_limit`(429), `total_limit`(503) |
| `generation_active` | 지금 생성 중인 답변 수. 연결이 끊겨 유예 중인 답변도 포함 |

## 실행

```bash
./gradlew build
HERMES_API_KEY=<.env의 값> ./gradlew bootRun
```

전체 구성으로 실행할 때는 저장소 루트에서 Docker Compose를 씁니다. JDK와 Gradle을 설치할 필요가 없습니다.

```bash
docker compose up -d --build
```

이미지는 Java 21 slim JRE(`liberica-runtime-container:jre-21-slim-glibc`)에 애플리케이션만 담고, root가 아닌 사용자로 실행합니다.

Hermes 주소는 `HERMES_URL`로 바꿉니다(기본 `http://localhost:8642`).

## 테스트

`src/test/java/com/harness/backend` 아래에서 패키지로 나눕니다.

| 구분 | 위치 | 확인하는 것 | 실행 |
|---|---|---|---|
| 단위 | `unit/` | 클래스 하나의 판단. 서버를 띄우지 않음 | `./gradlew test` |
| 통합 | `integration/` | 서버를 띄우고 가짜 Hermes와 실제 HTTP로 통신. 조각 전달, 연결 끊김, 이어 붙이기, 제한, 오류 | `./gradlew integrationTest` |
| E2E | `e2e/` | 실제 Hermes와 모델까지 거친 답변 | `HERMES_API_KEY=<.env의 값> ./gradlew e2eTest` |

`./gradlew build`는 정적 검사와 단위·통합 테스트까지 실행합니다. E2E는 먼저 `docker compose up -d`로 Hermes를 띄워야 하고, 모델 속도에 따라 수십 초 이상 걸립니다.

## 정적 검사

| 도구 | 확인하는 것 | 실행 |
|---|---|---|
| Spotless | 코드 형식 (Palantir Java Format) | `./gradlew spotlessCheck`, 자동 수정은 `./gradlew spotlessApply` |
| SpotBugs | 버그 가능성 (`src/main`만) | `./gradlew spotbugsMain`, 보고서는 `build/reports/spotbugs/main.html` |

문제가 아니라고 판단한 SpotBugs 경고는 이유와 함께 `config/spotbugs/exclude.xml`에 적습니다.

PR과 main 푸시에서 GitHub Actions(`.github/workflows/CI.yaml`)가 형식 → 버그 검사 → 단위 → 통합 순서로 실행하고, 마지막에 Docker 이미지가 빌드되는지 확인합니다.
