# 실행 안내

처음 실행은 [루트 README](../README.md#빠른-시작)의 명령이면 됩니다. 여기에는 메모리에 맞는 구성을 고르고 도구를 바꿔 띄우는 방법을 적습니다.

## 준비

요구사항: Docker, Docker Compose, Docker 메모리 8GB 이상(10GB 권장), GPU 불필요

Windows(WSL2)의 Docker Desktop은 기본으로 PC 메모리의 일부만 씁니다. 늘리려면 `C:\Users\<사용자>\.wslconfig`에 아래를 적고, `wsl --shutdown` 후 Docker Desktop을 다시 켭니다.

```ini
[wsl2]
memory=12GB
```

## 구성 고르기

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

## 메모리

KV 캐시는 동시 처리 수(`OLLAMA_NUM_PARALLEL`)만큼 따로 잡히고, Docker VM 자체도 0.5~1GB를 씁니다. 아래는 계산값입니다.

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

## 종료와 시작 순서

`docker compose down`만 하면 LLM 서비스만 내려가고 모니터링·Langfuse는 남습니다. `docker compose --profile langfuse down`은 Langfuse와 함께 LLM 서비스까지 내리므로, 하나만 끌 때는 위처럼 서비스 이름으로 `stop`합니다.

시작 순서는 healthcheck로 보장됩니다: Ollama(서버 실행, 모델 다운로드, `harness-chat` 등록) → Hermes(API 응답) → Backend → Gateway → 테스트 도구. 첫 실행의 `up -d`는 다운로드가 끝날 때까지 기다리며, 진행 상황은 `docker compose logs -f ollama`로 확인합니다.

## 테스트

```bash
docker compose run --rm smoke                                        # 먼저 요청 한 건 점검 (Ollama 직접 / Hermes / Gateway)
docker compose run --rm k6 run /scripts/chat.js                    # Gateway 경유 (결과: tests/load/results/*.txt, 대시보드 데이터 *.json)
docker compose run --rm -e SCENARIO=resubmit k6 run /scripts/chat.js   # 과부하 시나리오: control | resubmit | hog
docker compose run --rm -e TARGET=hermes k6 run /scripts/chat.js   # Hermes 직접 (게이트웨이 비용 비교)
docker compose run --rm -e TARGET=ollama k6 run /scripts/chat.js   # Ollama 직접 (기준선)
docker compose run --rm playwright                                 # E2E 테스트 (질문하기, 새로고침)
```

## 주소

| 서비스 | 주소 |
|---|---|
| 채팅 화면 | http://localhost:8080 (첫 화면에서 `.env`의 `GATEWAY_API_KEY` 입력) |
| Grafana | http://localhost:3001 (대시보드: "LLM 서비스 부하 테스트") |
| Prometheus | http://localhost:9090 |
| Gateway API | http://localhost:8080/v1 (키: `.env`의 `GATEWAY_API_KEY`) |
| Hermes API | http://localhost:8642/v1 |
| Ollama | http://localhost:11434 |

Langfuse (원인 분석할 때만, 처음 한 번 플러그인 설치 필요): [observability/langfuse/README.md](../observability/langfuse/README.md)
