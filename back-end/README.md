# Backend

Stack: Java 21 · Spring Boot 4.2.1 (WebFlux, WebClient) · Gradle

게이트웨이(Caddy)와 Hermes 사이에서 **답변 생성**을 관리하는 서비스입니다.

## 왜 필요한가

도구로 풀 수 있는 문제는 도구로 풉니다. 이미 검증돼 안정적이고, 직접 유지보수할 코드가 줄어듭니다. 부하 테스트에서 드러난 문제 중 과부하는 Caddy 설정으로 해결했습니다. 남은 두 가지는 **누가 어떤 답변을 생성 중인지** 알아야 풀 수 있어 직접 만듭니다.

| 문제 | k6 시나리오 | 맡는 곳 |
|---|---|---|
| 사용자가 몰려 대기가 끝없이 길어짐 | `basic` | Caddy |
| 기다리다 다시 보내면 같은 답변을 또 생성함 | `resubmit` | 백엔드 |
| 한 사용자가 여러 탭으로 모델을 독점함 | `hog` | 백엔드 |

Caddy는 연결을 세고, 백엔드는 답변 생성을 관리합니다. 새로고침하면 연결은 2개가 되지만 필요한 답변은 1개인데, 연결만 보는 프록시는 이 둘을 구분하지 못합니다.

Hermes에도 진행 중인 실행에 다시 붙는 `/v1/runs` API가 있습니다. 하지만 OpenAI 형식이 아니고, 클라이언트가 실행 ID를 기억해야 하며, 사용자별 제한이 없습니다. 이 서비스는 클라이언트가 쓰는 OpenAI 형식(`/v1/chat/completions`)을 그대로 두고 문제를 풉니다.

## 진행 상황

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 스트리밍 중계, 연결이 끊기면 Hermes 요청도 취소 | 완료 |
| 2 | 진행 중인 답변에 이어 붙이기, 연결이 끊긴 뒤 잠시 유지 | 예정 |
| 3 | 사용자별(429)·전체(503) 생성 수 제한 | 예정 |
| 4 | Docker Compose·Caddy·지표 연결 | 예정 |
| 5 | k6 전후 비교 | 예정 |

## 왜 WebFlux인가

- 답변 하나가 수십 초 걸리므로, 기다리는 동안 스레드를 붙잡지 않습니다.
- 답변 공유와 취소(2단계)를 Reactor 기능(`replay`, `refCount`)으로 처리해, 직접 짜는 동시성 코드를 줄입니다.
- 모델이 빨라지지는 않습니다. 과부하는 생성 수 제한으로 막습니다.

## 구조

| 클래스 | 역할 |
|---|---|
| `chat/ChatController` | 요청을 받고 응답 조각을 그대로 흘려보냄. 본문은 해석하지 않음 |
| `chat/ChatExceptionHandler` | 오류를 OpenAI 형식으로 바꿈 (Hermes에 연결할 수 없으면 502) |
| `hermes/HermesClient` | Hermes를 비동기로 호출. 구독이 취소되면 Hermes 연결도 끊음 |
| `BackendProperties` | 설정값 (`application.yaml`의 `backend`) |

클라이언트의 키는 Hermes로 넘기지 않고 `HERMES_API_KEY`로 바꿉니다. 이 서비스는 키를 검사하지 않으므로 게이트웨이 뒤에서만 사용합니다.

## 실행

```bash
./gradlew build
HERMES_API_KEY=<.env의 값> ./gradlew bootRun
```

Hermes 주소는 `HERMES_URL`로 바꿉니다(기본 `http://localhost:8642`). 
## 테스트

| 구분 | 위치 | 확인하는 것 | 실행 |
|---|---|---|---|
| 단위 | `src/test` | 클래스 하나의 판단. 서버를 띄우지 않음 | `./gradlew test` |
| 통합 | `src/integrationTest` | 서버를 띄우고 가짜 Hermes와 실제 HTTP로 통신. 조각 전달, 연결 끊김, 오류 | `./gradlew integrationTest` |
| E2E | `src/e2eTest` | 실제 Hermes와 모델까지 거친 답변 | `HERMES_API_KEY=<.env의 값> ./gradlew e2eTest` |

`./gradlew build`는 단위와 통합까지만 실행합니다. E2E는 먼저 `docker compose up -d`로 Hermes를 띄워야 하고, 모델 속도에 따라 수십 초 이상 걸립니다.
