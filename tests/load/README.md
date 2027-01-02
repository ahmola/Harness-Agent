# Load Test

k6로 가상 사용자를 늘려 가며 게이트웨이에 질문을 보내고, 결과를 Prometheus에 기록합니다.

## 실행

```bash
docker compose run --rm k6 run /scripts/chat.js                         # 기본: basic 시나리오, Gateway 경유
docker compose run --rm -e SCENARIO=control k6 run /scripts/chat.js     # 일반 사용자만 (아래 둘과 비교할 대조군)
docker compose run --rm -e SCENARIO=resubmit k6 run /scripts/chat.js    # 같은 세션으로 다시 보내는 사용자
docker compose run --rm -e SCENARIO=hog k6 run /scripts/chat.js         # 요청을 몰아 보내는 사용자
docker compose run --rm -e TARGET=hermes k6 run /scripts/chat.js        # Hermes 직접 (게이트웨이 비용 비교)
docker compose run --rm -e TARGET=ollama k6 run /scripts/chat.js        # Ollama 직접 (기준선)
```

시나리오와 대상은 `.env`의 `LOADTEST_SCENARIO`, `LOADTEST_TARGET`으로 정하고, 한 번만 바꿀 때는 `-e`로 덮어씁니다.

## 파일 구성

| 파일 | 역할 |
|---|---|
| `chat.js` | 진입점. k6 옵션과 시작 전 준비(연결 확인, 타임아웃 계산) |
| `lib/scenarios.js` | 시나리오 정의: 어떤 사용자가 몇 명, 언제 들어오는지 |
| `lib/users.js` | 사용자 유형별 행동: 일반, 다시 보내기, 몰아 보내기 |
| `lib/baseline.js` | 기준 응답 시간 측정 |
| `lib/config.js` | 환경 변수(`.env`)와 요청 대상(gateway / hermes / ollama)을 한곳에서 읽음 |
| `lib/client.js` | 채팅 요청 본문·헤더(세션 ID, 사용자 ID) 만들기, 요청 보내기, 연결 확인 |
| `lib/prompts.js` | 질문 순서 (`prompts.json`을 읽어 시나리오별로 겹치지 않게 고름) |
| `lib/metrics.js` | 지표 정의, 응답 1건을 성공 / 실패 / 타임아웃 / 거절로 분류 |
| `prompts.json` | 질문 목록 |
| `run.sh` | k6를 실행하고 결과 파일·대시보드 데이터를 저장 (compose의 시작 명령) |
| `export-dashboard.js` | 테스트 구간의 대시보드 데이터를 Prometheus에서 꺼내 저장 |

## 시나리오

일반 백엔드와 다른 LLM 하네스의 과부하 상황을 재현합니다. 요청 하나가 수십 초씩 걸리고, 모델 하나를 모두가 나눠 쓰며, 세션이 있습니다.

| 시나리오 | 사용자 | 재현하는 문제 |
|---|---|---|
| `basic` | 1명 → 5명 → 10명으로 늘림 (6분) | 동시 처리 수를 넘는 요청이 대기열에 쌓여 응답 시간이 늘어나는 지점 |
| `control` | 일반 사용자 `LOADTEST_USERS`명 | 없음. **대조군**: `resubmit`·`hog`에서 일반 사용자가 얼마나 나빠졌는지 비교할 기준 |
| `resubmit` | 일반 사용자 `LOADTEST_USERS`명 + 다시 보내는 사용자 1명 | 답변을 기다리던 중 **같은 세션으로 다시 보냄**(중복 클릭, 다른 탭). Hermes는 같은 세션의 요청을 차례로 처리하므로, 두 번째 요청은 첫 번째가 끝난 뒤 답을 한 번 더 생성함 |
| `hog` | 일반 사용자 `LOADTEST_USERS`명 + 몰아 보내는 사용자 1명 | 한 사용자가 **서로 다른 대화 여러 개를 동시에** 보냄(여러 탭, 스크립트). 일반 사용자가 그만큼 밀림. 탭마다 따로 대화를 이어 가고 사용자 ID는 모두 같음 |

`resubmit`·`hog`는 요청마다 사용자 유형(`user_type`: `normal`, `resubmit`, `resubmit_dup`, `hog`)을 태그로 붙여, **일반 사용자가 다른 사용자 때문에 얼마나 나빠지는지**를 요약과 대시보드에서 나눠 봅니다.

두 시나리오는 **문제 사용자가 먼저 시작하고 일반 사용자는 5초 뒤에** 들어옵니다. 같이 시작하면 누가 먼저 자리를 잡는지가 실행마다 달라져 피해가 드러나는지도 운에 맡겨지므로, 먼저 온 쪽이 유리한 최악의 경우를 매번 똑같이 재현합니다. `resubmit`은 첫 요청이 이미 거절됐으면 다시 보내지 않습니다(중복이 아니라 단순 재시도가 되므로).

| 설정 (`.env`) | 기본값 | 의미 |
|---|---|---|
| `LOADTEST_USERS` | 2 | `control`·`resubmit`·`hog`의 일반 사용자 수. 일반 사용자만으로는 과부하가 되지 않게 `OLLAMA_NUM_PARALLEL × LOADTEST_TIMEOUT_FACTOR`보다 작게 둠 (3명이면 3 × 기준 시간 = 타임아웃이라 이미 경계) |
| `LOADTEST_DURATION` | 5m | `control`·`resubmit`·`hog`의 실행 시간 |
| `LOADTEST_HOG_PARALLEL` | 4 | `hog` 사용자 1명이 연 탭 수 (= 동시에 보내는 요청 수) |

모든 요청에 사용자 식별 헤더(`X-User-Id`)를 붙입니다. 백엔드가 이 값으로 사용자별 생성 수를 제한하고, 다시 보낸 요청인지 구분합니다.

공통 사항:

- 질문은 `prompts.json`: 고유 질문 50개 + 반복 질문 3개, **모두 30자이고 형식("○○를 쓸 때 주의할 점 3가지를 알려줘")이 같음**
  - 입력 길이뿐 아니라 답의 범위도 비슷하게 맞춰, 출력을 자르지 않고도 실험 간 비교가 안정되게 함
  - 질문은 **시나리오 전체 순번**으로 고름 → 사용자마다 다른 질문을 받음. `resubmit`·`hog` 사용자는 목록 중간부터 골라 일반 사용자와 겹치지 않게 함
  - 반복 질문은 3번씩 연달아 보냄(`basic`의 3·4·5번째, 21~23번째, 39~41번째 요청). Langfuse에서 두 번째부터 `새입력토큰`이 1 안팎이면 질문까지 통째로 캐시가 작동한 것
- 스트리밍 요청. 응답 길이는 고정하지 않음(`max_tokens` 없음): 실제 서비스처럼 모델이 원래 길이대로 답하게 하고, 실험 비교는 길이에 덜 흔들리는 출력 토큰 처리량으로 함
- 사용자 수를 줄이거나 테스트를 끝낼 때 **대기열에 있던 요청이 끝날 때까지 기다림**(`gracefulRampDown`, `gracefulStop` 10분). 기본값(30초)이면 대기 중이던 요청이 `interrupted`로 버려지고 성공률에서도 빠져, 결과가 실제보다 좋아 보입니다.

## 타임아웃과 굿풋: 하드웨어가 바뀌어도 같은 의미로

이 프로젝트의 목적은 절대 속도가 아니라 **같은 환경에서 부하 조절 전후를 비교하는 것**입니다. 그래서 클라이언트 타임아웃도 상대값으로 둡니다.

```
타임아웃 = 기준 응답 시간 × LOADTEST_TIMEOUT_FACTOR (기본 3)
기준 응답 시간 = 대기열이 없을 때 요청 1건에 걸리는 시간
```

- **기준 응답 시간:** `LOADTEST_BASELINE_SECONDS`가 비어 있으면 시작 전에 사용자 1명으로 요청 3건을 차례로 보내 중간값을 씁니다(`prompts.json`의 `baseline` 질문). 모델을 미리 띄우는 역할도 해서, 본 테스트 첫 요청에 모델 로딩 시간이 섞이지 않습니다.
- **배수 3의 의미:** 동시 처리가 1건이면 "앞에 1건이 처리 중 + 답변 길이 편차"까지가 정상 범위이고, 그보다 밀리면 과부하로 봅니다.
- **실험끼리 비교할 때:** 기준값은 답변 길이에 따라 실행마다 조금씩 달라집니다. 처음 측정된 값(결과 파일 로그의 `기준 응답 시간`)을 `LOADTEST_BASELINE_SECONDS`에 고정해 모든 실험이 같은 타임아웃을 쓰게 합니다.
- **환경이 바뀌면:** `OLLAMA_NUM_PARALLEL`(동시 처리 수)을 맞추고 `LOADTEST_BASELINE_SECONDS`를 비워 다시 측정합니다.

타임아웃이 되면 k6가 연결을 끊습니다. 실제 사용자가 기다리다 떠나는 것과 같습니다. **타임아웃 안에 끝난 성공 요청이 굿풋**입니다. 동시 처리 수가 정한 처리량은 부하 조절로 늘지 않지만, 굿풋은 늘어날 수 있습니다.

## 전후 비교

`.env`의 두 값으로 세 상태를 만들어, 같은 환경에서 비교합니다.

| 상태 | `CHAT_UPSTREAM` | `GATEWAY_MAX_CONCURRENT` | 볼 시나리오 |
|---|---|---|---|
| 1. 개선 전 | `hermes` | `0` | `basic` |
| 2. 게이트웨이만 | `hermes` | `auto` | `basic`(1과 비교), `resubmit`, `hog` |
| 3. 백엔드 추가 | `backend` | `auto` | `basic`(1과 비교), `resubmit`, `hog`(2와 비교) |

1. 첫 결과 파일의 `기준 응답 시간`을 `.env`의 `LOADTEST_BASELINE_SECONDS`에 고정합니다(모두 같은 타임아웃을 쓰도록).
2. `.env`의 두 값을 바꾸고 `docker compose up -d gateway`로 반영합니다. 어느 상태인지는 `docker compose logs gateway` 첫 두 줄에서 확인합니다.
3. 상태마다 같은 시나리오를 실행합니다. 상태는 결과 파일 이름에 남습니다.

실제 모델로 측정한 결과는 [docs/results.md](../../docs/results.md)에 있습니다.

## 부하를 늘리며 흐름 보기

사업이 커져 사용자가 늘어나는 상황을 봅니다. `basic`도 사용자를 늘리지만 결과가 하나로 합쳐지므로, 여기서는 **인원을 고정해 한 단계씩** 따로 잽니다.

"몇 명까지 버티는가"는 하드웨어마다 다릅니다. 그래서 사용자 수를 **모델의 처리 능력 대비 배수**로 읽습니다.

```
부하 배수 = 동시에 질문하는 사용자 수 ÷ OLLAMA_NUM_PARALLEL
```

동시 처리 수가 1이면 사용자 5명은 5배입니다. 타임아웃이 기준 응답 시간의 3배이므로, 3배 안팎부터 무너지기 시작할 것으로 예상했습니다. 실제로 2배는 버티고 5배에서 무너졌습니다([측정 결과](../../docs/results.md#부하를-늘릴-때의-흐름-control-사용자-2--20명)).

```bash
docker compose run --rm -e SCENARIO=control -e LOADTEST_USERS=2 k6 run /scripts/chat.js
docker compose run --rm -e SCENARIO=control -e LOADTEST_USERS=5 k6 run /scripts/chat.js
docker compose run --rm -e SCENARIO=control -e LOADTEST_USERS=10 k6 run /scripts/chat.js
docker compose run --rm -e SCENARIO=control -e LOADTEST_USERS=20 k6 run /scripts/chat.js
```

[전후 비교](#전후-비교)의 1번(개선 전)과 3번(백엔드 추가) 상태에서 각각 실행합니다. 한 번에 5분 이상이라 모두 40분 넘게 걸립니다. 모든 사용자가 동시에 시작하므로 질문이 한꺼번에 몰리는 순간도 함께 재현됩니다.

숫자 하나가 아니라 부하가 늘 때의 방향을 봅니다.

| 볼 것 | 개선 전에 예상하는 흐름 | 개선 후에 기대하는 흐름 |
|---|---|---|
| 성공 건수 | 늘다가 한계를 넘으면 떨어짐 | 한계를 넘어도 유지됨 |
| 타임아웃 | 한계를 넘은 뒤 계속 늘어남 | 거의 없음 |
| 거절 | 없음 (Hermes의 기본 상한인 10건을 넘으면 생김) | 부하와 함께 늘어남. **하드웨어를 늘려야 할 시점을 판단하는 근거** |

## 측정 지표

시작 전 인증 확인·기준 측정 요청은 빼고 **채팅 요청만** 집계합니다. 요청 1건은 **성공 / 실패 / 타임아웃 / 거절** 중 하나로 끝납니다. 요청 1건의 TTFT·생성 속도는 k6로 정확히 잴 수 없으므로(응답을 끝까지 받은 뒤 처리) [`smoke` 점검](../README.md#단일-요청-점검-smoke)에서 봅니다.

| 지표 | 의미 |
|---|---|
| `llm_success` | 성공 = **굿풋**. 타임아웃 안에 정상 응답을 끝까지 받은 요청 |
| `llm_timeouts` | 타임아웃: 사용자가 기다리다 포기 (k6가 연결을 끊음) |
| `llm_rejected` | 처리하지 않고 바로 거절된 요청: 503(전체 제한), 429(백엔드의 사용자별 제한), 409(같은 세션 처리 중). 고장이 아니라 과부하 방지이므로 실패와 따로 셈. 거절되면 4~6초 뒤(`Retry-After: 5` 안팎), 답을 받으면 5~10초 뒤(답을 읽는 시간) 다음 질문을 보냄 |
| `llm_errors` | 실패 (HTTP 오류 + 스트림 안의 실패) |
| `llm_requests` | 응답을 끝까지 받은 요청 (성공 + 실패). 초당 값 = 처리량 |
| `llm_duration` | 요청 → 응답 완료 (대기열 대기 포함). 성공한 요청만 |
| `llm_completion_tokens` | 출력 토큰 수 (응답의 `usage`). 초당 값 = 시스템 전체 토큰 처리량 |
| `llm_prompt_tokens` | 입력 토큰 수. Hermes 경유면 시스템 프롬프트가 더해져 커짐 |
| `llm_ttfb` | 첫 바이트까지 시간. **`TARGET=ollama`일 때만** 기록 (Hermes는 빈 첫 청크를 즉시 보내 의미 없음) |

모든 지표에 `user_type` 태그가 붙습니다. 요약에는 시나리오의 사용자 유형별 성공·타임아웃·거절·응답 시간이 따로 나옵니다(`THRESHOLDS` 아래, 항상 통과하는 기준으로 표시만 함). `checks`(응답을 받은 요청 중 본문 검사 통과율 95% 이상)는 타임아웃·거절을 포함하지 않습니다. 부하 실험에서 의도한 결과이기 때문입니다.

## 결과 파일

k6 실행 결과는 화면에 출력되면서 `tests/load/results/`에 텍스트로 저장됩니다(git 제외).

```
tests/load/results/20261230-010956_gateway_basic_np1_max0_hermes.txt    # k6 요약. <UTC 시각>_<대상>_<시나리오>_np<OLLAMA_NUM_PARALLEL>_max<GATEWAY_MAX_CONCURRENT>_<CHAT_UPSTREAM>.txt
                                                                         # basic이 아니면 시나리오 뒤에 일반 사용자 수가 붙음 (예: control-u5)
tests/load/results/20261230-010956_gateway_basic_np1_max0_hermes.json   # 테스트 구간의 Grafana 대시보드 데이터
```

파일 맨 위에 대상, 모델, 시나리오, 타임아웃 배수, 실험 변수(`.env` 기준)를 기록하고, 측정한 기준 응답 시간과 타임아웃은 그 아래 로그에 남겨서 실험끼리 비교할 수 있습니다. 매초 찍히는 진행 표시는 마지막 것만 남깁니다. 결과 폴더에 쓸 수 없으면 테스트는 그대로 돌고 화면에만 출력합니다. 이때는 `.env`의 `HERMES_UID`/`HERMES_GID`가 `id -u`/`id -g`와 같은지 확인합니다.

### 대시보드 데이터 (`.json`)

테스트가 끝나면 `export-dashboard.js`가 Grafana 대시보드의 패널 쿼리를 그대로 Prometheus에 다시 보내, **테스트 시작부터 끝까지의 시계열**을 5초 간격으로 받아 저장합니다. Prometheus·Grafana의 데이터는 건드리지 않고 복사만 합니다.

- 대시보드 JSON에서 쿼리를 읽으므로, 패널을 추가하거나 고쳐도 이 스크립트는 고칠 필요가 없습니다.
- Prometheus는 기본으로 15일이 지난 데이터를 지우고, 볼륨을 지우면(`down -v`) 바로 사라집니다. 이 파일은 레포 폴더에 남아 그 뒤에도 숫자를 비교할 수 있습니다. Grafana 화면으로 다시 보려면 Prometheus에 원본이 남아 있어야 합니다.
- 요청이 없던 구간의 비율(`0 ÷ 0`)처럼 계산할 수 없는 값은 `null`로 저장합니다.
- 저장에 실패했거나 지난 구간을 다시 받고 싶으면, 테스트를 다시 돌리지 않고 이 스크립트만 실행합니다. `START`·`END`는 Unix 초(UTC)입니다.

  ```bash
  docker compose run --rm --no-deps --entrypoint k6 -e K6_OUT= -e START=1798650000 -e END=1798650400 -e OUT=/results/again.json k6 run --quiet /scripts/export-dashboard.js
  ```
- 모니터링(`--profile monitoring`)이 꺼져 있으면 경고만 하고 넘어갑니다. 테스트 결과에는 영향이 없습니다.

```json
{
  "range": { "start": "...", "end": "...", "step_seconds": 5 },
  "panels": [
    { "title": "컨테이너 CPU", "unit": "percentunit",
      "queries": [ { "expr": "...", "series": [ { "name": "ollama", "labels": {...}, "values": [["2026-12-30T01:10:00.000Z", 0.93], ...] } ] } ] }
  ]
}
```

## 주의: Hermes는 실패해도 HTTP 200을 반환함

스트리밍 응답은 시작할 때 이미 200을 보냈기 때문에, Hermes는 모델 호출 실패를 마지막 청크의 `finish_reason: "error"`로만 알립니다. 상태 코드만 검사하면 전부 실패한 테스트가 실패율 0%로 보입니다. 그래서 스크립트는 본문까지 검사합니다(`no stream error` check).

## 시작 전 확인 (k6 `setup`)

부하를 걸기 전에 대상의 `/v1/models`를 한 번 호출합니다. 401이나 연결 실패면 요청 1건만 보내고 원인과 함께 바로 중단합니다. 통과하면 기준 응답 시간을 측정하고 타임아웃을 정합니다(위 "타임아웃과 굿풋" 참고). 이 준비 단계는 모델 로딩까지 포함해 수 분 걸릴 수 있어, k6 기본 제한(60초) 대신 15분을 줍니다(`setupTimeout`). Hermes의 401은 대부분 Hermes 데이터 폴더의 `.env`(`/opt/data/.env`)에 남은 예전 `API_SERVER_KEY` 때문입니다([트러블슈팅](../../docs/troubleshooting.md#hermes-데이터-폴더의-env가-compose-환경-변수를-덮어씀)).
