# Monitoring (시스템 지표)

Stack: Prometheus, Grafana, cAdvisor (+ GPU 사용 시 DCGM exporter)

| 구성요소 | 역할 | 주소 |
|---|---|---|
| Prometheus | 지표 저장. k6 결과를 remote write로 받음 | http://localhost:9090 |
| Grafana | 대시보드. 데이터소스와 대시보드 자동 등록 | http://localhost:3001 |
| cAdvisor | 컨테이너별 CPU·메모리 | (내부) |

## 구조

```
monitoring/
├─ compose.yaml                                 # Prometheus, Grafana, cAdvisor
├─ prometheus/prometheus.yml                    # 수집 대상과 간격(5초)
└─ grafana/
   ├─ provisioning/
   │  ├─ datasources/prometheus.yaml            # 데이터소스 자동 등록
   │  └─ dashboards/dashboards.yaml             # 대시보드 폴더 자동 등록
   └─ dashboards/llm-load-test.json             # 대시보드
```

## 실행

루트 `compose.yaml`이 이 파일을 include로 불러오고, profile `monitoring`을 지정했을 때만 띄웁니다. LLM 서비스와 같은 네트워크(`harness-agent`)에 붙어 Ollama·Hermes 컨테이너를 수집하고, k6 결과를 받습니다. 레포 루트에서:

```bash
docker compose --profile monitoring up -d
```

이 폴더의 파일을 `-f`로 직접 지정하면 루트의 `.env`를 읽지 못하니 쓰지 않습니다.

k6보다 먼저 띄워야 결과가 Grafana에 남습니다. 꺼져 있으면 k6는 테스트를 계속하지만 Prometheus 전송 오류를 출력합니다.

## 수집 대상

| 대상 | 지표 |
|---|---|
| k6 | 요청 수, 오류 수, 응답 시간, 입력·출력 토큰 |
| gateway | Caddy 지표 포트(9180): 응답 코드별 요청 수(503 = 전체 제한, 429 = 사용자별 제한), 처리 중 요청 수 |
| backend | `/actuator/prometheus`: 채팅 요청 처리 결과(새로 생성·이어 붙임·거절), 생성 중인 답변 수, JVM |
| cAdvisor | Ollama·Hermes 컨테이너 CPU·메모리 |
| DCGM exporter | GPU 사용률·메모리 (선택) |

## 대시보드: LLM 서비스 부하 테스트

`grafana/dashboards/llm-load-test.json`이 Grafana 시작 시 자동 등록됩니다. 모든 지표가 Prometheus에 모이므로 한 화면에서 비교합니다.

부하 테스트의 핵심 수치만 남겼습니다. 요청 하나의 내부(단계별 시간, 프롬프트)는 Grafana가 아니라 Langfuse에서 봅니다.

| 영역 | 패널 | 출처 |
|---|---|---|
| 핵심 지표 | 동시 사용자, 처리량(건/분), 오류율, 평균·p95 응답 시간, 요청당 토큰(입력·출력) | k6 |
| 추이 | 응답 시간 평균/p95, 출력 토큰 처리량 (`target`별: gateway / hermes / ollama) | k6 |
| 요청 결과와 사용자 유형 | 결과별 요청 수(성공=굿풋, 타임아웃, 거절, 실패), 사용자 유형별 p95 응답 시간과 타임아웃 비율 | k6 |
| 게이트웨이 (Caddy) | 응답 코드별 요청 수(분당), 처리 중 요청 수, 거절률 | 게이트웨이 |
| 백엔드 (답변 생성) | 채팅 요청 처리 결과(분당), 생성 중인 답변 수. `CHAT_UPSTREAM=hermes`면 비어 있음 | 백엔드 |
| 자원 사용 | Ollama·Hermes·Backend·Gateway 컨테이너 CPU·메모리 | cAdvisor |

뺀 것: GPU(GPU 없이 동작), 첫 바이트까지 시간(Hermes가 빈 청크를 먼저 보내 의미 없음)

화면에서 수정할 수 있지만 재시작하면 파일 내용으로 돌아갑니다. 바꾼 내용을 남기려면 Grafana에서 JSON을 내보내 파일에 덮어씁니다.
