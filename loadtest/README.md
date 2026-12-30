# Load Test

| 도구 | 역할 | 결과 전달 |
|---|---|---|
| k6 | 서버 부하. 가상 사용자 다수 | Prometheus remote write |
| Playwright | 실제 브라우저로 채팅 화면 사용. 사용자 체감 지연 | Pushgateway → Prometheus |

부하는 k6가 만들고, 브라우저는 소수만 띄워 체감 속도만 측정합니다. 브라우저 하나가 메모리를 수백 MB씩 써서, 브라우저로 부하를 만들면 측정 대상과 자원을 나눠 쓰게 되어 결과가 왜곡되기 때문입니다.

## 실행: k6

```bash
docker compose run --rm k6 run /scripts/chat.js                    # Gateway 경유 (기본, 실제 서비스 경로)
docker compose run --rm -e TARGET=hermes k6 run /scripts/chat.js   # Hermes 직접 (게이트웨이 비용 비교)
docker compose run --rm -e TARGET=ollama k6 run /scripts/chat.js   # Ollama 직접 (기준선)
```

## 시나리오: `k6/chat.js`

- 동시 사용자 1 → 5 → 10명으로 단계적으로 증가
- 질문은 `k6/prompts.json`: 고유 질문 50개 + 반복 질문 3개, **모두 30자이고 형식("○○를 쓸 때 주의할 점 3가지를 알려줘")이 같음**
  - 입력 길이뿐 아니라 답의 범위도 비슷하게 맞춰, 출력을 자르지 않고도 실험 간 비교가 안정되게 함
  - 질문은 **테스트 전체 순번**으로 고름 → 사용자마다 다른 질문을 받고, 한 번 실행(약 20~30건) 안에서 고유 질문은 반복되지 않음
  - 반복 질문은 3번씩 연달아 보냄(3·4·5번째, 21~23번째, 39~41번째 요청). Langfuse에서 두 번째부터 `새입력토큰`이 1 안팎이면 질문까지 통째로 캐시가 작동한 것
  - 고유 질문은 시스템 프롬프트만 캐시되므로 `새입력토큰` ≈ 질문 길이(수십 토큰)
- 스트리밍 요청. 응답 길이는 고정하지 않음(`max_tokens` 없음): 실제 서비스처럼 모델이 원래 길이대로 답하게 하고, 실험 비교는 길이에 덜 흔들리는 출력 토큰 처리량으로 함
- 사용자 수를 줄이거나 테스트를 끝낼 때 **대기열에 있던 요청이 끝날 때까지 기다림**(`gracefulRampDown`, `gracefulStop` 10분). 기본값(30초)이면 대기 중이던 요청이 `interrupted`로 버려지고 성공률에서도 빠져, 결과가 실제보다 좋아 보입니다.
- 요청 타임아웃 600초 (대기열이 길어도 끊기지 않도록)

## 측정 지표

시작 전 인증 확인 요청은 빼고 **채팅 요청만** 집계합니다. 요청 1건의 TTFT·생성 속도는 k6로 정확히 잴 수 없으므로(응답을 끝까지 받은 뒤 처리) `smoke` 점검에서 봅니다. k6는 동시 사용자에 따른 응답 시간과 시스템 전체 처리량을 봅니다.

| 지표 | 의미 |
|---|---|
| `llm_duration` | 요청 → 응답 완료 (대기열 대기 포함) |
| `llm_requests` | 완료된 채팅 요청 수. 초당 값 = 처리량 |
| `llm_completion_tokens` | 출력 토큰 수 (응답의 `usage`). 초당 값 = 시스템 전체 토큰 처리량 |
| `llm_prompt_tokens` | 입력 토큰 수. Hermes 경유면 시스템 프롬프트가 더해져 커짐 |
| `llm_ttfb` | 첫 바이트까지 시간. **`TARGET=ollama`일 때만** 기록 (Hermes는 빈 첫 청크를 즉시 보내 의미 없음). 부하 중 TTFT는 k6를 돌리는 동안 smoke를 함께 실행해 표본으로 봄 |
| `llm_errors` | 실패 (HTTP 오류 + 스트림 안의 실패) |
| `llm_rejected` | 게이트웨이의 동시 요청 제한으로 거절(503)된 요청. 실패와 처리 건수에서 빼고 따로 셈. 거절되면 5초 뒤 다시 보냄 |

## 결과 파일

k6 실행 결과는 화면에 출력되면서 `loadtest/results/`에 텍스트로 저장됩니다(git 제외).

```
loadtest/results/20261230-010956_gateway_np1.txt    # k6 요약. <UTC 시각>_<대상>_np<OLLAMA_NUM_PARALLEL>.txt
loadtest/results/20261230-010956_gateway_np1.json   # 테스트 구간의 Grafana 대시보드 데이터
```

파일 맨 위에 대상, 모델, 실험 변수(`.env` 기준)를 기록해서 실험끼리 비교할 수 있습니다. 매초 찍히는 진행 표시는 마지막 한 줄(`N complete and M interrupted`)만 남깁니다. 결과 폴더에 쓸 수 없으면 테스트는 그대로 돌고 화면에만 출력합니다. 이때는 `.env`의 `HERMES_UID`/`HERMES_GID`가 `id -u`/`id -g`와 같은지 확인합니다.

### 대시보드 데이터 (`.json`)

테스트가 끝나면 `k6/export-dashboard.js`가 Grafana 대시보드의 패널 쿼리를 그대로 Prometheus에 다시 보내, **테스트 시작부터 끝까지의 시계열**을 5초 간격으로 받아 저장합니다. Prometheus·Grafana의 데이터는 건드리지 않고 복사만 합니다.

- 대시보드 JSON에서 쿼리를 읽으므로, 패널을 추가하거나 고쳐도 이 스크립트는 고칠 필요가 없습니다.
- Prometheus는 기본으로 15일이 지난 데이터를 지우고, 볼륨을 지우면(`down -v`) 바로 사라집니다. 이 파일은 레포 폴더에 남아 그 뒤에도 숫자를 비교할 수 있습니다. Grafana 화면으로 다시 보려면 Prometheus에 원본이 남아 있어야 합니다.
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

부하를 걸기 전에 요청 한 건이 제대로, 얼마나 걸려서 처리되는지 확인합니다. 같은 질문을 Ollama에 직접, Hermes를 거쳐, 게이트웨이를 거쳐 보내 구간별 시간을 비교합니다. k6와 같은 경로(컨테이너 네트워크 안의 HTTP API)를 쓰므로, Hermes CLI로 직접 질문하는 것과 달리 실제 아키텍처의 동작을 그대로 봅니다.

```bash
docker compose run --rm smoke                          # Ollama 직접 + Hermes 경유 + Gateway 경유
docker compose run --rm smoke gateway                  # Gateway만
docker compose run --rm -e PROMPT="도커가 뭐야?" smoke    # 질문 바꾸기
```

```
Ollama 상태(요청 전): qwen3:4b-... | 메모리 7.0GB | CPU | context 65536
[ollama] TTFB   0.21s | TTFT   0.21s | total   0.71s | prompt_tokens 44  | ...
[hermes] TTFB   0.00s | TTFT   0.43s | total   1.00s | prompt_tokens 702 | ...
[gateway] TTFB   0.03s | TTFT   0.44s | total   1.01s | prompt_tokens 702 | ...
```

| 항목 | 보는 것 |
|---|---|
| Ollama 상태 | 모델이 메모리에 있는지, CPU/GPU 중 어디서 도는지, 실제 컨텍스트 크기 |
| TTFT 차이 | Hermes가 더하는 지연 (첫 요청은 Hermes 자체 준비로 몇 초 더 걸림) |
| `prompt_tokens` 차이 | Hermes가 붙이는 시스템 프롬프트·도구 정의의 크기 |

Hermes CLI(`hermes` 명령)는 `platform_toolsets.cli` 설정을 따르므로, API 요청용으로 도구를 뺀 설정(`api_server: []`)이 적용되지 않습니다. CLI가 훨씬 느린 이유입니다.
