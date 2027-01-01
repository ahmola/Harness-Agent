# Harness-Agent

**로컬 LLM 서비스 부하 테스트와 성능 개선**

로컬 LLM 인프라(Ollama)와 Harness 계층(Hermes Agent, MCP)으로 구성한 LLM 서비스에 부하를 주고, **측정 → 병목 분석 → 개선 → 재측정** 과정을 수치로 기록하는 프로젝트입니다. 개선한 동작은 채팅 화면에서 실제 브라우저로도 확인합니다.

## 배경

실무에서 AI팀이 구축한 로컬 LLM 인프라를 기존 서비스에 연동하는 Harness 계층(Hermes Agent, MCP Server, Langfuse)을 설계해 PoC를 진행했습니다. PoC는 단일 사용자 기준으로 동작을 확인하는 데서 끝났습니다.

- 여러 사용자가 동시에 요청하면 응답 시간이 어떻게 변하는지 확인하지 못했습니다.
- GPU 자원이 제한된 환경에서 어디가 먼저 병목이 되는지 알 수 없었습니다.
- 설정을 바꿨을 때 좋아졌는지 판단할 측정 기준이 없었습니다.

이 프로젝트는 같은 구조를 최소 구성으로 재현하고, 운영 부하를 기준으로 성능을 검증하고 개선합니다.

## 아키텍처

```mermaid
flowchart LR
    K[k6<br/>서버 부하]
    W[Playwright<br/>E2E 테스트]
    subgraph SV[테스트 대상: LLM 서비스]
        F[Web<br/>Vue 채팅 화면]
        A[API Gateway<br/>Caddy]
        B[Backend<br/>Spring WebFlux]
        H[Hermes Agent<br/>Orchestration]
        M[MCP Server]
        O[Ollama<br/>Runtime]
    end
    subgraph OB[측정]
        P[Prometheus]
        G[Grafana]
        C[cAdvisor]
    end
    L[Langfuse<br/>선택 실행]

    K --> A --> B --> H --> O
    W --> A
    A -- 화면 파일 --> F
    H --> M
    K -. 결과 .-> P
    A -. /metrics .-> P
    B -. 생성·이어 붙임·거절 수 .-> P
    C -. 컨테이너 지표 .-> P
    P --> G
    H -. 요청 단계별 trace .-> L
```

| 구분 | 구성요소 | 역할 |
|---|---|---|
| **부하 생성** | k6 | 동시 사용자를 단계적으로 늘리며 스트리밍 요청 |
| **E2E 테스트** | Playwright | 실제 브라우저로 질문하고 새로고침. 부하는 만들지 않음 |
| **테스트 대상** | Web (Vue) | 채팅 화면. 답변을 스트리밍으로 표시하고, 새로고침해도 이어서 보여줌 ([front-end/README.md](front-end/README.md)) |
| | API Gateway (Caddy) | 클라이언트의 진입점. 키 확인·교체(클라이언트는 Hermes 키를 모름), 스트리밍 중계, 요청 지표. 백엔드 없이 비교할 때는 전체 동시 요청 제한도 맡음. 서비스 로직은 두지 않음 |
| | Backend (Spring WebFlux) | 답변 생성 관리. 다시 보낸 요청을 진행 중인 답변에 이어 붙이고, 사용자별·전체 생성 수를 제한 ([back-end/README.md](back-end/README.md)) |
| | Hermes Agent | 에이전트 루프, 도구 호출. OpenAI 호환 API |
| | MCP Server | 도구 호출이 섞인 실제 에이전트 부하 재현 |
| | Ollama | 로컬 모델 서빙 (`qwen3:4b` 2507 instruct, GPU 없이 CPU로 동작) |
| **측정** | Prometheus + Grafana | k6 결과, 컨테이너 자원, 게이트웨이·백엔드 지표를 **대시보드 하나**에서 비교 (자동 등록) |
| **원인 분석** | Langfuse | 요청 하나를 단계별로 쪼개 기록. 느린 요청이 어디서 시간을 썼는지, 입력이 왜 큰지 분석. 컨테이너 6개·메모리 약 2.5GB를 써서 측정을 왜곡하므로 분석할 때만 실행 |

### Grafana와 Langfuse의 역할

| | Grafana (메트릭) | Langfuse (트레이스) |
|---|---|---|
| 질문 | 부하를 걸면 시스템이 **얼마나** 느려지나 | 그 요청은 **왜** 느렸나 |
| 데이터 | 많은 요청을 합친 숫자와 추이 | 요청 하나의 단계와 내용 |
| 볼 수 있는 범위 | Hermes 밖 (k6가 본 응답, 게이트웨이 요청·거절 수, 컨테이너 자원) | Hermes 안 (Hermes 자체 처리, LLM 호출, 실제 프롬프트) |

일반 백엔드의 Prometheus와 분산 추적(Jaeger 등)의 관계와 같습니다. 요청마다 내용을 남기면 지표 저장소가 감당할 수 없어서 따로 둡니다.

## 측정 지표

| 지표 | 의미 | 출처 |
|---|---|---|
| TTFT | 첫 토큰까지 시간. 사용자가 체감하는 응답 시작 속도 | smoke (요청 1건), E2E 테스트 (첫 글자가 보일 때까지) |
| 응답 시간 p50 / p95 | 전체 응답 시간 분포 | k6 |
| 초당 토큰 수 | 생성 속도 | k6 |
| 처리량 | 초당 완료 요청 수 | k6 |
| 실패율 | 대기열 초과, 스트림 내 실패 포함 | k6 |
| **굿풋** | 타임아웃 안에 끝난 성공 요청. 처리량은 같아도 부하 조절로 달라짐 | k6 |
| 타임아웃 비율 | 사용자가 기다리다 포기한 요청 비율. 사용자 유형별로 나눠 봄 | k6 |
| 거절률 | 바로 거절된 비율. 503(전체 제한), 429(사용자별 제한) | Gateway |
| 자원 사용 | CPU, 메모리, GPU 사용률 | cAdvisor, DCGM exporter |

원인 분석용 지표 (Langfuse, Grafana로는 볼 수 없는 Hermes 내부):

| 지표 | 보는 곳 | 개선으로 이어지는 예 |
|---|---|---|
| 요청 내부 단계별 시간 | trace의 `Hermes turn`과 `LLM call`(모델 호출)의 개수·시간 | 한 요청에 모델을 몇 번 불렀고 각각 얼마나 걸렸는지(대기열 대기 포함). Hermes 자체 처리 시간은 Langfuse에 잡히지 않아 k6·smoke 전체 시간에서 빼서 봄 |
| 입력 토큰 구성 | `LLM call`의 입력(실제 프롬프트)과 입력 토큰 수 | 질문 14자에 입력 약 700토큰 중 대부분이 시스템 프롬프트(약 2,600자) |
| 느린 요청 | Grafana에서 p95가 튄 시간대의 trace를 응답 시간 순으로 정렬 | 느린 요청만의 공통점(긴 출력, 여러 번의 LLM 호출, 대기)을 찾음 |

## 실험 계획

**기준선**: 동시 사용자 1 → 5 → 10명, 응답 길이는 고정하지 않음(실제 서비스처럼 모델이 원래 길이대로 답함). 요청마다 응답 길이가 달라 전체 응답 시간이 흔들리므로, 실험 비교는 **출력 토큰 처리량**(초당 토큰)과 대기 시간을 중심으로 봅니다. 응답 길이를 줄여 시간을 줄이는 것은 일을 덜 시킨 것이라 개선으로 보지 않습니다.

| 실험 | 바꾸는 것 | 확인하려는 것 |
|---|---|---|
| 구간별 비용 | 대상: Ollama 직접 / Hermes 경유 / 게이트웨이 경유 (`LOADTEST_TARGET`) | 오케스트레이션·게이트웨이 계층이 각각 더하는 지연 |
| 동시 처리 수 | `OLLAMA_NUM_PARALLEL` | TTFT와 처리량의 트레이드오프 (KV 캐시가 슬롯 수만큼 늘어 메모리도 함께 확인) |
| 동시 요청 제한 | `CHAT_UPSTREAM=hermes`에서 `GATEWAY_MAX_CONCURRENT` (0 = 개선 전, auto = 개선 후) | 넘치는 요청을 기다리게 하지 않고 바로 거절(503)했을 때 받은 요청의 응답 시간이 안정되는지, 거절률은 얼마인지 |
| 답변 생성 관리 | `CHAT_UPSTREAM` (hermes = 게이트웨이만, backend = 백엔드 추가) | 한 사용자의 독점(`hog`)과 다시 보낸 요청의 중복 생성(`resubmit`)이 줄어드는지 |
| 콜드 스타트 | `OLLAMA_KEEP_ALIVE` | 모델 재적재로 생기는 첫 요청 지연 |
| 컨텍스트 길이 | `OLLAMA_CONTEXT_LENGTH` | 메모리 사용과 속도 변화 |
| KV 캐시 정밀도 | `OLLAMA_KV_CACHE_TYPE` (f16 / q8_0 / q4_0) | 메모리 절감과 속도·품질 변화 |
| 요청 크기 | Hermes 도구 정의 유무 (`platform_toolsets.api_server`) | 입력 토큰 수가 첫 응답 시간에 주는 영향 (44KB vs 2.8KB) |

실험 변수는 모두 `.env`에서 바꿔가며 측정합니다.

**과부하 시나리오** (`LOADTEST_SCENARIO`): 일반 백엔드와 다른 LLM 하네스의 과부하 상황을 재현하고, 부하 조절 전후를 비교합니다.

| 시나리오 | 재현하는 상황 | 보는 것 |
|---|---|---|
| `basic` | 사용자 1 → 5 → 10명 | 대기열이 생기는 지점, 굿풋과 타임아웃 |
| `control` | 일반 사용자만 (과부하가 아닌 인원) | 아래 두 시나리오와 비교할 대조군 |
| `resubmit` | 답변을 기다리던 중 같은 세션으로 다시 보냄 (중복 클릭, 다른 탭) | 중복 요청이 거절되거나 같은 답변을 또 생성하는지, 일반 사용자가 얼마나 밀리는지 |
| `hog` | 한 사용자가 여러 대화를 동시에 보냄 | 일반 사용자의 응답 시간과 타임아웃이 얼마나 나빠지는지 |

**비교는 절대값이 아니라 상대값으로** 합니다. 노트북(CPU)과 서버(GPU)의 속도는 다르지만, 같은 환경에서 부하 조절 전후의 굿풋·타임아웃 비율·응답 시간 배율은 비교할 수 있습니다. 클라이언트 타임아웃도 "대기열 없을 때 요청 1건 시간 × 3"으로 정해, 하드웨어가 바뀌어도 같은 의미가 되게 합니다(`LOADTEST_TIMEOUT_FACTOR`, 자세한 내용은 [tests/load/README.md](tests/load/README.md#타임아웃과-굿풋-하드웨어가-바뀌어도-같은-의미로)).

## 결과

같은 환경에서 **실제 모델**로 측정한 전후 비교입니다. 절대 속도가 아니라 같은 조건에서 무엇이 달라졌는지를 봅니다.

| 문제 | 시나리오 | 개선한 것 | Before | After |
|---|---|---|---|---|
| 사용자가 몰리면 대기가 끝없이 길어짐 | `basic` | 동시 처리 수 제한 | 성공 7건, 타임아웃 22건 | **성공 16건, 타임아웃 0건** |
| 기다리다 다시 보내면 같은 답변을 또 생성함 | `resubmit` | 진행 중인 답변에 이어 붙이기 | 중복 요청 5건 중 1건 성공 | **5건 중 5건 성공** |
| 한 사용자가 모델을 독점함 | `hog` | 사용자별 생성 수 제한 | 일반 사용자 성공 4건 (전체의 27%) | **7건 (전체의 54%)** |

### 개선 과정

1. **병목 찾기** (아래 결과와 다른 초기 환경): 혼자 쓰면 8초인 요청이 사용자 10명일 때 259초까지 늘었습니다. 늘어난 시간은 모델 계산이 아니라 앞 요청을 기다린 시간이었습니다.
2. **동시 처리 수 늘려 보기**: `OLLAMA_NUM_PARALLEL`을 2로 올려도 토큰 처리량은 약 2%만 늘었습니다. 처리량의 한계는 모델이 정하므로, 더 빨리 처리하는 대신 **받는 양을 조절하는** 방향으로 바꿨습니다.
3. **과부하 상황 정의**: 모델 하나를 모두가 나눠 쓰는 LLM 서비스의 문제를 과부하(`basic`), 중복 생성(`resubmit`), 독점(`hog`)으로 나눠 k6 시나리오로 재현했습니다.
4. **도구로 먼저 해결**: 과부하는 Caddy의 동시 요청 제한만으로 막을 수 있었습니다(가짜 모델로 확인). 하지만 Caddy는 연결만 세므로, 누가 어떤 답변을 생성 중인지 알아야 하는 중복 생성과 독점은 풀지 못했습니다.
5. **남은 문제만 직접 구현**: 백엔드(Spring WebFlux)에 이어 붙이기와 사용자별 제한을 만들었습니다. 이어 붙인 요청은 모델을 더 쓰지 않으므로, 전체 제한도 연결 수가 아니라 생성 수를 세는 백엔드로 옮겼습니다.
6. **재측정**: 같은 시나리오를 실제 모델로 다시 실행해 아래 결과를 얻었습니다.

### 과부하 (`basic`, 사용자 1 → 5 → 10명)

| | 제한 없음 | 제한 있음 (백엔드) |
|---|---|---|
| 성공 | 7 | **16** |
| 타임아웃 | 22 | **0** |
| 바로 거절 | 1 | 179 |
| 응답 시간 p95 (성공한 요청) | 57.3초 | 49.3초 |

제한이 없을 때는 마지막 약 2분 30초 동안 성공이 한 건도 없었는데, 그동안에도 Ollama의 CPU 사용량은 그대로였습니다. 사용자가 떠날 요청까지 받아 계산을 낭비한 것입니다. 제한을 두면 넘치는 요청은 60초를 기다리다 실패하는 대신 바로 거절되어 다시 시도할 수 있습니다.

### 중복 요청 (`resubmit`, 일반 사용자 2명 + 다시 보내는 사용자 1명)

| | Caddy만 | 백엔드 추가 |
|---|---|---|
| 중복 요청 성공 / 거절 | 1 / 4 | **5 / 0** |
| 전체 성공 | 15 | **19** |
| 일반 사용자 성공 | 9 | 9 |
| 전체 타임아웃 | 1 | 0 |

백엔드는 답변 **14개를 생성해 19건에 응답**했습니다. 중복 요청이 새로 생성하지 않고 진행 중인 답변을 함께 받았기 때문입니다.

### 독점 (`hog`, 일반 사용자 2명 + 탭 4개로 동시에 보내는 사용자 1명)

| | Caddy만 | 백엔드 추가 |
|---|---|---|
| 일반 사용자 성공 | 4 | **7** |
| 독점 사용자 성공 | 11 | 6 |
| 일반 사용자 거절 | 80 | **39** |
| 일반 사용자 타임아웃 | 0 | 1 |

처리량이 아니라 **공정성**의 개선입니다. 전체 성공은 15건에서 13건으로 오히려 조금 줄었고, 독점 사용자가 차지하던 몫이 일반 사용자에게 돌아갔습니다. 독점 사용자가 없을 때(`control`)의 일반 사용자 성공은 14건입니다.

### 측정 조건과 한계

- **환경**: GPU 없이 CPU로 실행(측정 중 Ollama가 약 3.8코어 사용), 모델 `harness-chat`(`qwen3:4b` 2507 instruct), `OLLAMA_NUM_PARALLEL=1`, 컨텍스트 65536, KV 캐시 `q4_0`
- **타임아웃**: 60초 (기준 응답 시간 20초 × 3, 모든 측정에 같은 값)
- **상태마다 1회씩 측정**했습니다. `hog`처럼 건수가 적은 결과는 실행마다 몇 건씩 달라질 수 있습니다.
- `basic`의 After는 백엔드를 거친 결과입니다. 실제 모델로 Caddy의 제한만 켠 `basic`은 측정하지 않았습니다(가짜 모델 결과는 [gateway/README.md](gateway/README.md#전후-비교-가짜-모델)).
- 새로고침처럼 연결이 끊겼다가 돌아오는 경우는 부하 시나리오에 없고, 통합 테스트와 [E2E 테스트](tests/README.md#e2e-playwright)로 확인합니다.
- 재현 방법은 [tests/load/README.md](tests/load/README.md#전후-비교)에 있습니다.

## 트러블슈팅

**Hermes는 실패해도 HTTP 200을 반환함**
스트리밍 응답은 시작할 때 이미 200을 보내기 때문에, Hermes는 모델 호출 실패를 마지막 청크의 `finish_reason: "error"`로만 알립니다. 처음에는 상태 코드만 검사해서, 모델이 없어 전부 실패한 테스트가 실패율 0%로 집계됐습니다. k6 스크립트에 본문 검사를 추가하고, 합격 기준을 상태 코드가 아닌 검사 성공률로 바꿨습니다.

**첫 바이트 시간이 첫 토큰 시간과 다름**
Hermes는 LLM이 답을 시작하기 전에 빈 첫 청크를 바로 보냅니다. k6는 응답을 끝까지 받은 뒤 처리해서 청크별 도착 시간을 알 수 없으므로, k6에서는 첫 바이트 시간(TTFB)만 기록하고 정확한 TTFT는 첫 내용 청크 기준으로 smoke(요청 1건)와 Playwright(화면)에서 측정합니다. 게이트웨이(Caddy)의 응답 시간 지표도 첫 바이트 기준이라 같은 이유로 TTFT로 쓰지 않습니다. 그래서 부하 중의 서버 측 TTFT 분포는 아직 재지 못하고, k6를 돌리는 동안 smoke를 함께 실행해 표본으로 봅니다.

**API 키가 짧으면 Hermes API 서버가 조용히 뜨지 않음**
`API_SERVER_KEY`가 16자 미만이면 컨테이너는 정상으로 보이지만 API 서버가 시작되지 않습니다. 로그 경고로 원인을 확인하고 `.env.example`에 조건을 명시했습니다.

**Hermes가 시작할 때 설정 파일을 고쳐 씀**
마운트한 `config.yaml`을 Hermes가 스키마 마이그레이션하며 수정해 git 변경이 생겼습니다. 이미지 버전을 고정하고 스키마 버전을 맞춰 해결했습니다.

**모델의 최대 컨텍스트가 Hermes 최소 요구(64k)보다 작음**
처음 고른 `qwen3:8b`는 최대 컨텍스트가 40,960 토큰이라, `OLLAMA_CONTEXT_LENGTH=65536`으로 설정해도 Ollama가 모델 최대값으로 낮춰 띄웠습니다. Hermes는 시작 시 64k 미만을 거부하고, 대화 화면에는 "conversation has grown too long"으로만 표시돼 원인을 찾기 어려웠습니다. 설정값이 아니라 모델이 실제로 제공하는 값을 확인해야 했고, 최대 컨텍스트 128k인 `llama3.1:8b`로 바꿨습니다(이후 GPU 없는 환경을 위해 최대 컨텍스트 256k인 `qwen3:4b` 2507 instruct로 다시 변경).

**모델 다운로드 전에 테스트가 시작됨**
Hermes가 Ollama 컨테이너 시작만 기다려서, 모델을 받는 중에 실행한 부하 테스트가 전부 실패로 집계됐습니다. healthcheck로 Ollama(모델이 디스크에 있음) → Hermes(API 응답) → k6·Playwright 순서가 보장되게 했습니다.

**Hermes 데이터 폴더의 `.env`가 compose 환경 변수를 덮어씀**
키 해시가 Hermes 컨테이너와 k6에서 같은데도 k6 요청 24만 건이 모두 401로 거절됐습니다. Hermes는 시작할 때 데이터 폴더의 `.env`(`/opt/data/.env`)를 **환경 변수보다 우선해서** 읽습니다. 컨테이너 안에서 Hermes CLI를 직접 쓰는 동안 이 파일에 예전 키가 저장됐고, `printenv`로는 compose가 넣은 새 키만 보여서 원인이 가려졌습니다. 그 줄을 지우고 Hermes를 재시작해 해결했습니다. 또 인증이 실패한 채로 돌리면 401이 수 ms 만에 돌아와 초당 수백 건을 보내므로, k6 시작 전에 인증을 한 번 확인하고 실패하면 바로 중단하게 했습니다.

```bash
docker compose exec hermes grep -n "^API_SERVER" /opt/data/.env                  # 있으면 해당 줄 삭제
docker compose exec hermes sed -i "/^API_SERVER_KEY=/d" /opt/data/.env
docker compose restart hermes
```

**Hermes 상태 DB(SQLite)가 호스트 폴더에 있으면 동시 쓰기가 느려짐**
처음에는 Hermes 데이터 폴더를 호스트 폴더(`./runtime/hermes`)에 연결했습니다. Docker Desktop은 호스트 폴더를 VM 경계 너머로 공유하기 때문에, Hermes가 DB 손상을 막으려고 SQLite WAL 대신 `journal_mode=DELETE`로 바꿨습니다. 이 모드는 쓰기를 하나씩 처리해서, 요청마다 세션을 기록하는 부하 테스트에서 병목이 될 수 있습니다. Docker named volume(`hermes_data`)으로 옮겨 WAL을 유지했습니다.

**GPU 없는 환경에서 Hermes가 한참 동안 응답하지 않음**
CPU로 돌리자 Ollama는 CPU를 계속 쓰는데 Hermes는 아무것도 출력하지 않았습니다. 가짜 Ollama로 Hermes의 요청을 받아 보니, "안녕" 한 마디에도 도구 19개의 정의를 실어 **약 44KB(약 1만 2천 토큰)**를 보내고 있었습니다. 모델이 첫 글자를 내기 전에 이걸 전부 읽어야 해서 CPU에서는 몇 분이 걸렸습니다. 부하 테스트에는 도구가 필요 없으므로 API 요청의 도구를 비워(`platform_toolsets.api_server: []`) **약 2.8KB로 줄였고**, 모델도 CPU에서 돌아가는 4B급(`qwen3:4b` 2507 instruct)으로 바꿨습니다.

**Hermes CLI로 질문하면 5분 넘게 응답이 없음**
API 경로의 도구 정의를 뺀 뒤에도 Hermes CLI에서는 여전히 느렸습니다. CLI는 별도 설정(`platform_toolsets.cli`)을 따라 도구 전체를 붙이기 때문입니다. CLI는 실제 서비스 경로가 아니므로, k6와 같은 HTTP 경로로 요청 한 건을 보내 구간별 시간(TTFB, TTFT, 입력 토큰)을 비교하는 점검 도구(`smoke`)를 만들었습니다. 이 도구로 Hermes의 첫 요청에만 자체 준비 시간이 몇 초 붙고, 이후에는 Hermes가 더하는 지연이 거의 없다는 것도 확인했습니다.

**컨테이너 CPU·메모리가 수집되지 않음 (cAdvisor)**
cAdvisor가 `failed to identify the read-write layer ID` 오류를 반복하며 컨테이너를 수집에서 뺐습니다. 최근 Docker 엔진은 이미지를 containerd 저장소에 두는 것이 기본값인데, cAdvisor v0.52는 예전 저장 경로(`image/overlay2`)만 읽기 때문입니다. 엔진 설정을 바꾸지 않고 cAdvisor를 v0.55로 올리고, 설치 방식마다 다른 containerd 소켓 위치를 찾아 넘겨 해결했습니다. 처음에는 패널이 비는 원인을 "중첩 컨테이너 환경이라서"로 잘못 판단했는데, 같은 저장 방식을 쓰는 환경에서 오류를 재현해 진짜 원인을 확인했습니다.

**Windows에서 받은 셸 스크립트가 컨테이너 안에서 실행되지 않음**
k6 실행 스크립트가 `set: illegal option -o pipefail`, `^M: not found`로 실패했습니다. Windows Git의 기본 설정(`core.autocrlf=true`)이 체크아웃할 때 줄 끝을 CRLF로 바꿔, 리눅스 컨테이너의 셸이 `\r`을 명령의 일부로 읽은 것입니다. `.gitattributes`로 모든 텍스트 파일을 LF로 체크아웃하게 고정했습니다. 다만 이미 받아 둔 파일은 pull만으로는 바뀌지 않아 같은 오류가 계속됐습니다. 그래서 k6 컨테이너가 실행 직전에 `\r`을 지우고 스크립트를 돌리게 해서, 파일 상태와 운영체제에 관계없이 동작하게 했습니다.

**Hermes가 실제 컨텍스트 크기를 모름**
Hermes가 Ollama에 보내는 요청을 확인해 보니, 컨텍스트 크기를 지정하지 않고 모델 최대값(256k)을 기준으로 동작하는 것을 확인했습니다. Ollama는 `.env`의 64k로 동작하므로, 대화가 길어지면 Hermes가 요약하기 전에 Ollama에서 입력이 잘립니다. Hermes 설정에 `ollama_num_ctx: ${OLLAMA_CONTEXT_LENGTH}`를 넣어 두 값을 맞췄습니다. 이제 요청마다 `num_ctx: 65536`을 함께 보냅니다.

**하위 폴더의 compose 파일이 `.env`를 읽지 못함**
Langfuse를 `-f observability/langfuse/compose.yaml`로 띄우자 Postgres(`superuser password is not specified`), MinIO(`Missing credential`), Redis(`wrong number of arguments`)가 함께 실패했습니다. Compose는 `.env`를 실행 위치가 아니라 지정한 compose 파일의 폴더에서 찾아서, 루트의 `.env`를 읽지 못하고 비밀번호가 모두 빈 값이 됐습니다. 도메인별 파일은 그대로 두고, 루트 `compose.yaml`이 include로 모아 profile로 골라 띄우게 바꿨습니다. 명령이 항상 루트에서 실행되니 `--env-file` 없이도 `.env`를 읽습니다. 그래도 `llm/observability` 폴더 안에서 실행하면 그 폴더의 파일만 읽혀 같은 오류가 납니다. 이때는 컨테이너를 만들기 전에 "레포 루트에서 실행하세요"라는 메시지로 바로 멈추게 했습니다(`${POSTGRES_PASSWORD:?...}`).

**Langfuse가 뜨지 않음 (ClickHouse unhealthy)**
최신 ClickHouse 이미지에서 셸과 `wget`이 빠져, `wget`으로 검사하던 헬스체크가 항상 실패했습니다. `clickhouse client`로 직접 확인하게 바꿨습니다.

**Hermes Langfuse 플러그인이 켜지지 않음**
`hermes plugins enable`이 설정 파일을 고쳐 쓰려다 `Device or resource busy`로 실패합니다. 설정 파일을 파일 단위로 마운트해서 바꿔치기할 수 없기 때문입니다. 설정 파일에 `plugins.enabled`로 미리 켜 두고, 설치는 `--yes-deps`로 의존성까지 한 번에 받게 했습니다.

**Hermes의 보조 LLM 호출(세션 제목 생성)이 본 요청과 자리를 다툼**
Hermes는 첫 응답 뒤 세션 제목을 만들려고 같은 Ollama에 요청을 한 번 더 보냅니다. `OLLAMA_NUM_PARALLEL=1`이면 본 요청이 자리를 차지하는 동안 이 요청이 대기하다 30초 타임아웃으로 실패했습니다. 부하 테스트에서는 요청마다 새 세션이라 LLM 호출이 두 배가 되어 측정이 왜곡되므로, `hermes-config.yaml`에서 `auxiliary.title_generation.enabled: false`로 껐습니다.

**같은 질문을 보낸 사용자들이 Hermes에서 한 줄로 처리됨**
Hermes는 별도 지정이 없으면 시스템 프롬프트와 첫 질문으로 세션 ID를 만들고(`api-<해시>`), 같은 세션의 요청은 한 번에 하나씩 처리합니다. k6는 사용자들이 같은 질문 목록을 돌려 보내서, 같은 질문을 보낸 사용자끼리 같은 세션에 묶여 줄을 섰습니다. 가짜 Ollama로 같은 질문 3개를 동시에 보내자 3.7초/7.3초/10.9초로 하나씩 끝났고, 다른 질문 3개는 모두 3.9초에 끝났습니다. 실제 서비스에서는 사용자마다 대화가 다르므로, 이 대기는 테스트 도구가 만든 왜곡입니다. 또 Hermes가 강제 종료되면 처리 중이던 세션이 잠기는데(`unknown_execution`), 매번 `"안녕"`을 보내는 smoke가 그 세션에 계속 걸렸습니다. k6와 smoke가 요청마다 고유한 `X-Hermes-Session-Id`를 보내게 해서 요청마다 새 대화가 되게 했습니다. 이 수정 전의 k6 결과에는 이 대기가 섞여 있을 수 있습니다.

**Docker 메모리 8GB에서 컨테이너가 차례로 강제 종료됨**
Ollama(KV 캐시 `q8_0`)·Langfuse·모니터링을 함께 띄우고 k6를 돌리자 Postgres(`database system was not properly shut down`), Redis(worker의 `Socket timeout`), Ollama(`llama-server process has terminated: signal: killed`), Hermes(`exited UNCLEANLY`)가 차례로 메모리 부족으로 죽었습니다. Hermes 로그의 `mem_total_kib: 8127900`으로 Docker 메모리가 8GB인 것을 확인했고, 계산해 보니 `q8_0`일 때 Ollama 하나만 약 7.7GB였습니다. KV 캐시를 `q4_0`으로 낮추고(Ollama 약 5.4GB), ClickHouse에 1.5GB 상한을 걸고, 모니터링과 Langfuse를 번갈아 띄우게 바꿨습니다.

**부하 중 응답 시간의 대부분이 Ollama 앞의 대기였음**
Langfuse로 요청별 시간을 보니, 혼자 보낸 요청은 8초인데 사용자 10명일 때는 45초에서 259초까지 계속 늘었습니다. 출력 길이(65~425토큰)는 비슷했으므로, 늘어난 시간은 계산이 아니라 `OLLAMA_NUM_PARALLEL=1`에서 앞 요청이 끝나기를 기다린 시간입니다. Hermes는 Ollama 응답을 기다리는 시간을 모델 호출 시간(`LLM call`)으로 기록해서, 대기와 계산이 한 숫자에 섞여 보입니다. 동시 처리 수를 2로 올려 다시 측정했지만, 출력 토큰 처리량은 약 7.5 → 7.7토큰/초(+2%)로 거의 같았고 메모리만 약 2.4GB 늘었습니다. CPU에서는 동시에 처리해도 코어를 나눠 쓸 뿐이라 병목은 대기열이 아니라 모델 연산 자체였습니다. 그래서 기본값은 1로 되돌렸습니다. GPU는 여러 요청을 묶어 계산해도 속도가 크게 떨어지지 않아 결과가 다를 수 있으므로, GPU 환경에서는 다시 측정할 대상입니다.

**Hermes가 클라이언트의 `max_tokens`를 무시함**
k6는 `max_tokens: 256`을 보냈는데 411·425토큰짜리 응답이 나왔습니다. Hermes가 Ollama로 보내는 요청을 캡처해 보니 `options.num_ctx`만 있고 출력 상한은 없었습니다. 클라이언트가 길이를 제한해도 중간 계층이 지키지 않는 연동 문제이고, 모델이 같은 말을 끝없이 반복해도 막을 방법이 없다는 뜻입니다.
처음에는 상한을 256으로 걸어 응답 시간을 줄이려 했지만, 이는 시스템을 빠르게 한 것이 아니라 일을 덜 시켜 답을 자른 것이라 개선으로 보지 않기로 했습니다. 실제 서비스의 출력 상한은 평소에는 걸리지 않는 보호장치입니다. 그래서 `llm/serving/Modelfile`에 원본 모델과 넉넉한 상한(`num_predict` 2048)을 넣은 서비스용 모델(`harness-chat`)을 정의해 폭주만 막고, 부하 도구는 `max_tokens`를 보내지 않아 모델이 원래 길이대로 답하게 했습니다.

**입력 토큰이 1~34로 기록됨 (프롬프트 캐시)**
시스템 프롬프트가 약 3,000자인데 입력 토큰이 1~34로 기록됐습니다. Ollama는 직전 요청과 앞부분이 같으면 그 부분의 KV 캐시를 재사용하고, 새로 계산한 토큰 수만 보고합니다. 첫 요청만 731토큰이었습니다. 그래서 이 값은 "모델이 읽은 입력 크기"가 아니라 "새로 계산한 입력 크기"이고, 시스템 프롬프트를 줄여도 지금은 효과가 작습니다. 또 당시 k6 질문은 3개뿐이고 모든 사용자가 같은 순서로 보내서, 질문까지 통째로 캐시된 요청(1토큰)이 많았습니다. 실제 서비스보다 캐시가 잘 맞는 조건이라, 질문을 고유 질문 50개 + 확인용 반복 질문 3개로 바꾸고 테스트 전체 순번으로 고르게 했습니다(`tests/load/prompts.json`).

**LLM 게이트웨이를 붙였다가 API 게이트웨이로 바꿈**
처음에는 Hermes 앞에 오픈소스 LLM 게이트웨이(LiteLLM)를 붙였습니다. 띄워서 확인해 보니 LiteLLM의 TTFT 지표가 Hermes의 빈 첫 조각을 첫 토큰으로 세서 3.5초짜리 요청을 0.07초로 기록했고, 동시 실행 제한에 걸린 요청도 LiteLLM 자체 재시도 때문에 4~5초 뒤에야 거절됐습니다. 둘 다 보완할 수는 있었지만, 이 문제들을 계기로 위치와 역할을 다시 따져 봤습니다. LLM 게이트웨이는 원래 에이전트 **뒤**, 모델 앞에서 모델 교체·모델 호출 관리를 맡는 계층입니다. 그런데 모델 호출 분석은 Langfuse가, 모델 교체와 장애 시 전환은 Hermes가 이미 하고 있었습니다. 결국 이 자리에 필요한 일은 키 확인, 스트리밍 중계, 동시 요청 제한, 지표라는 **API 게이트웨이**의 역할이었습니다. 그래서 LiteLLM을 빼고 Caddy로 바꿨습니다. Caddy는 설정 몇 줄로 위 기능을 모두 제공하고(Prometheus 지표 내장, 추가 플러그인 없음), 메모리는 약 10MB로 LiteLLM(0.6~0.8GB)보다 훨씬 적습니다. 거치는 비용은 요청당 0.01초 미만이었습니다.

**`.env`를 바꿔도 실행 중인 컨테이너에는 반영되지 않음**
API 키를 바꾼 뒤 k6 요청이 모두 401로 거절됐습니다. k6는 매번 새로 만들어져 새 키를 읽지만, Hermes는 처음 만들어질 때의 키를 그대로 갖고 있었습니다. `docker compose up -d --force-recreate hermes`로 컨테이너를 다시 만들어 해결했습니다.

**브라우저에서만 403이 돌아옴**
채팅 화면을 백엔드 없이(`CHAT_UPSTREAM=hermes`) 써 보니 k6와 curl은 되는데 브라우저 요청만 403으로 거절됐습니다. 브라우저는 POST 요청에 `Origin` 헤더를 붙이고, Hermes는 허용하지 않은 `Origin`이 있는 요청을 막기 때문입니다. 키는 게이트웨이가 이미 확인하므로, 게이트웨이가 Hermes로 보낼 때 이 헤더를 빼게 했습니다.

## 빠른 시작

요구사항: Docker, Docker Compose, Docker 메모리 8GB 이상(10GB 권장), GPU 불필요

Windows(WSL2)의 Docker Desktop은 기본으로 PC 메모리의 일부만 씁니다. 늘리려면 `C:\Users\<사용자>\.wslconfig`에 아래를 적고, `wsl --shutdown` 후 Docker Desktop을 다시 켭니다.

```ini
[wsl2]
memory=12GB
```

compose 파일을 도메인별 폴더로 나누고, 루트 `compose.yaml`이 include로 모아 **profile로 골라 띄웁니다.** 명령은 항상 레포 루트에서 실행하므로 `.env`를 자동으로 읽습니다. 모든 서비스가 이름을 고정한 같은 네트워크(`harness-agent`)에 붙어 이름으로 연결됩니다(Hermes → `langfuse-web`, k6 → `prometheus`).

| 파일 | 도메인 | 구성 | profile |
|---|---|---|---|
| `compose.yaml` | LLM 서비스 | Ollama, Hermes, Backend, Gateway, Web | (항상) |
| `observability/monitoring/compose.yaml` | 시스템 지표 | Prometheus, Grafana, cAdvisor | `monitoring` |
| `observability/langfuse/compose.yaml` | 요청 추적 | Langfuse (원인 분석할 때만) | `langfuse` |
| `tests/compose.yaml` | 테스트 도구 | smoke, k6, Playwright | `test` (`run`으로 실행) |

```bash
cp .env.example .env                       # 로컬 기본값이 채워져 있어 그대로 실행 가능
docker compose --profile monitoring up -d  # LLM 서비스 + 모니터링. 첫 실행 시 모델을 받음 (약 2.5GB)
```

| 하고 싶은 것 | 명령 |
|---|---|
| LLM 서비스만 | `docker compose up -d` |
| 모니터링 → Langfuse로 바꾸기 (원인 분석) | `docker compose stop prometheus grafana cadvisor` 후 `docker compose --profile langfuse up -d` |
| Langfuse → 모니터링으로 되돌리기 (본 측정) | `docker compose stop langfuse-web langfuse-worker postgres clickhouse redis minio` 후 `docker compose --profile monitoring up -d` |
| 전체 종료 | `docker compose --profile "*" down` |

**메모리.** KV 캐시는 동시 처리 수(`OLLAMA_NUM_PARALLEL`)만큼 따로 잡히고, Docker VM 자체도 0.5~1GB를 씁니다. 아래는 계산값입니다.

| 구성 | 동시 처리 1 (기본) | 동시 처리 2 |
|---|---|---|
| Ollama: 모델 2.5GB + 64k KV 캐시(`q4_0`) 2.4GB × 동시 처리 수 + 작업 공간 0.5GB | 약 5.4GB | 약 7.8GB |
| Hermes | 약 0.5GB | 약 0.5GB |
| Gateway (Caddy) | 약 0.01GB | 약 0.01GB |
| 모니터링 3개 | 약 0.5GB | 약 0.5GB |
| Langfuse 6개 (ClickHouse 상한 1.5GB) | 약 2.5GB | 약 2.5GB |
| **LLM 서비스 + 모니터링 (본 측정)** | **약 6.4GB** | **약 8.8GB** |
| **LLM 서비스 + Langfuse (원인 분석)** | **약 8.4GB** | **약 10.8GB** |

| Docker 메모리 | 권장 설정 |
|---|---|
| 8GB | 기본값(동시 처리 1) 그대로, 모니터링과 Langfuse를 번갈아 사용 (Langfuse는 약한 부하만) |
| 10GB | 동시 처리 1로 본 측정 권장(CPU에서는 2로 올려도 처리량이 거의 같음), Langfuse는 모니터링 대신 사용 |
| 12GB 이상 | 동시 처리 2에 모니터링 또는 Langfuse. 셋을 함께 쓰려면 14GB 이상 |

`docker compose down`만 하면 LLM 서비스만 내려가고 모니터링·Langfuse는 남습니다. `docker compose --profile langfuse down`은 Langfuse와 함께 LLM 서비스까지 내리므로, 하나만 끌 때는 위처럼 서비스 이름으로 `stop`합니다.

시작 순서는 healthcheck로 보장됩니다: Ollama(서버 실행, 모델 다운로드, `harness-chat` 등록) → Hermes(API 응답) → Gateway(Caddy) → 부하 테스트 도구. 첫 실행의 `up -d`는 다운로드가 끝날 때까지 기다리며, 진행 상황은 `docker compose logs -f ollama`로 확인합니다.

모델은 `llm/serving/Modelfile`에서 정의합니다. 원본 모델(`FROM`)에 폭주 방지용 응답 길이 상한을 넣은 서비스용 모델 `harness-chat`을 Hermes와 부하 도구가 함께 씁니다. Ollama 컨테이너가 시작할 때 `llm/serving/start.sh`가 이 파일로 `harness-chat`을 등록합니다. 모델을 바꾸려면 이 파일의 `FROM`만 바꾸고 `docker compose restart ollama`를 실행합니다.

GPU 없이 CPU만으로 돌아가는 `qwen3:4b` 2507 instruct(약 2.5GB)를 씁니다. 마지막에 Langfuse로 응답과 도구 호출까지 보므로, 1B급보다 한국어·도구 호출이 쓸 만한 4B를 골랐습니다. 생각 모드(`<think>`)가 없는 instruct 버전이라 TTFT가 생각 길이에 따라 흔들리지 않습니다. Hermes가 64k 컨텍스트를 요구해서 컨텍스트는 줄일 수 없고, 대신 KV 캐시 정밀도를 `OLLAMA_KV_CACHE_TYPE=q4_0`으로 낮춰 약 2.4GB로 줄였습니다(f16 약 9.4GB, q8_0 약 4.7GB). 아주 긴 대화에서는 정확도가 조금 떨어질 수 있지만, 이 테스트의 입력은 약 700토큰이라 영향이 작습니다. Docker 메모리가 12GB 이상이면 `q8_0`으로 올려도 됩니다.

부하 테스트:

```bash
docker compose run --rm smoke                                        # 먼저 요청 한 건 점검 (Ollama 직접 / Hermes / Gateway)
docker compose run --rm k6 run /scripts/chat.js                    # Gateway 경유 (결과: tests/load/results/*.txt, 대시보드 데이터 *.json)
docker compose run --rm -e SCENARIO=resubmit k6 run /scripts/chat.js   # 과부하 시나리오: control | resubmit | hog
docker compose run --rm -e TARGET=hermes k6 run /scripts/chat.js   # Hermes 직접 (게이트웨이 비용 비교)
docker compose run --rm -e TARGET=ollama k6 run /scripts/chat.js   # Ollama 직접 (기준선)
docker compose run --rm playwright                                 # E2E 테스트 (질문하기, 새로고침)
```

| 서비스 | 주소 |
|---|---|
| 채팅 화면 | http://localhost:8080 (첫 화면에서 `.env`의 `GATEWAY_API_KEY` 입력) |
| Grafana | http://localhost:3001 (대시보드: "LLM 서비스 부하 테스트") |
| Prometheus | http://localhost:9090 |
| Gateway API | http://localhost:8080/v1 (키: `.env`의 `GATEWAY_API_KEY`) |
| Hermes API | http://localhost:8642/v1 |
| Ollama | http://localhost:11434 |

Langfuse (원인 분석할 때만, 처음 한 번 플러그인 설치 필요): [observability/langfuse/README.md](observability/langfuse/README.md)

## 디렉터리 구조

```
├─ compose.yaml                   # LLM 서비스 (Ollama, Hermes, Backend, Gateway, Web) + 도메인별 compose include
├─ front-end/                     # 채팅 화면 (Vue)
├─ gateway/                       # 진입점 (Caddy)
├─ back-end/                      # 답변 생성 관리 (Spring WebFlux)
├─ llm/
│  ├─ serving/                    # Ollama 서비스용 모델 정의 (Modelfile)와 시작 스크립트
│  ├─ orchestration/              # Hermes 설정 (모델, 실행 예산)
│  └─ mcp-server/                 # MCP 도구 (구현 예정)
├─ observability/
│  ├─ monitoring/                 # 시스템 지표: Prometheus, Grafana, cAdvisor (별도 compose)
│  └─ langfuse/                   # 요청 추적: Langfuse (원인 분석할 때만, 별도 compose)
└─ tests/                         # 전체를 띄워야 하는 테스트 (단위·통합 테스트는 각 코드 옆에)
   ├─ e2e/                        # 화면부터 모델까지 맞게 동작하는지 (Playwright)
   ├─ load/                       # 사용자가 몰려도 버티는지 (k6)
   └─ smoke/                      # 부하 전 단일 요청 점검
```

## 범위

- **포함**: LLM 서비스 계층의 부하 측정과 설정·구조 개선
- **제외**: 모델 파인튜닝·양자화, RAG, 응답 품질 평가 (실무에서 AI팀이 담당하는 영역)
