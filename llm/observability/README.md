# LLM Observability

Stack: Langfuse (self-host)

Grafana가 "부하를 걸면 시스템이 **얼마나** 느려지나"를 보여준다면, Langfuse는 "그 요청이 **왜** 느렸나"를 보여줍니다. Hermes 플러그인이 요청마다 단계별 기록(trace)을 남기므로, Hermes 밖에 있는 k6·Prometheus로는 볼 수 없는 Hermes 내부를 봅니다.

구성: web, worker, Postgres, ClickHouse, Redis, MinIO (Langfuse 공식 구성을 단순화)

## 실행

루트 `compose.yaml`이 이 파일을 include로 불러오고, profile `langfuse`를 지정했을 때만 띄웁니다. 컨테이너 6개, 메모리 약 2.5GB(ClickHouse는 1.5GB로 상한)를 써서 Ollama와 같은 머신에서 함께 돌리면 부하 측정이 왜곡되기 때문에, **본 측정은 Langfuse 없이 하고 원인을 볼 때만 켭니다.** Docker 메모리가 8GB면 모니터링과 함께 띄울 여유가 없으니, 모니터링을 끄고 켭니다(루트 README의 메모리 표 참고). LLM 서비스와 같은 네트워크(`harness-agent`)에 붙어 Hermes가 `langfuse-web`으로 바로 보냅니다.

레포 루트에서:

```bash
docker compose stop prometheus grafana pushgateway cadvisor   # Docker 메모리 8GB면 모니터링을 먼저 끔
docker compose --profile langfuse up -d                       # http://localhost:3000
```

Langfuse를 켠 상태에서는 부하를 약하게 겁니다(`--vus 1`). 원인 분석에는 요청 몇 건이면 충분하고, 8GB에서는 여유가 거의 없습니다.

이 폴더의 파일을 `-f`로 직접 지정하면 루트의 `.env`를 읽지 못해 Postgres·Redis·MinIO가 비밀번호 없이 시작하다 실패합니다.

로그인: `.env`의 `LANGFUSE_ADMIN_EMAIL` / `LANGFUSE_ADMIN_PASSWORD` (기본 admin@example.com / langfuse-local)

### Hermes 플러그인 설치 (처음 한 번)

```bash
docker compose exec hermes hermes plugins install langfuse --force --yes-deps
docker compose restart hermes
```

- `--yes-deps`: 플러그인이 쓰는 Langfuse SDK까지 설치합니다. 없으면 설치가 거절되거나 SDK 없이 설치돼 기록이 남지 않습니다.
- `--force`: Hermes가 시작할 때 플러그인을 미리 내려받아 두는 경우가 있어, 그 위에 덮어씁니다.
- 활성화는 `llm/orchestration/hermes-config.yaml`의 `plugins.enabled`에 미리 적어 두었습니다. `hermes plugins enable`은 마운트된 설정 파일을 고쳐 쓰지 못해 실패합니다.
- 설치는 Hermes 볼륨(`hermes_data`)에 남아 컨테이너를 다시 만들어도 유지됩니다.

확인: Hermes에 요청을 한 번 보낸 뒤 Langfuse → Tracing에 `Hermes turn`이 보이면 됩니다.

Langfuse를 끈 상태에서 Hermes를 쓰면 `Failed to export spans` 로그가 찍힙니다. 기록 전송이 응답과 별도로 처리돼 응답 시간에는 영향이 없습니다.

## 보는 지표

| 지표 | 보는 곳 | 판단 |
|---|---|---|
| **요청 내부 단계별 시간** | trace의 `Hermes turn`(요청 전체)과 그 아래 `LLM call`(모델 호출) | 두 시간의 차이가 Hermes 자체 처리 시간. 차이가 크면 Hermes 쪽(설정, 보조 호출), 작으면 모델·대기열 쪽 |
| **입력 토큰 구성** | `LLM call`의 Input(실제로 모델에 보낸 메시지)과 입력 토큰 수 | 사용자 질문 대비 시스템 프롬프트·도구 정의가 얼마나 차지하는지 |
| **느린 요청** | Grafana에서 p95가 튄 시간대를 확인 → Langfuse Tracing에서 그 시간대를 고르고 Latency 순으로 정렬 | 느린 요청만의 공통점: 출력이 긴가, LLM 호출이 여러 번인가, 앞 단계에서 기다렸나 |

## 분석 절차

1. Langfuse 없이 k6로 측정하고 Grafana에서 이상한 구간(p95 급증, 처리량 정체)을 찾습니다.
2. Langfuse를 켜고 같은 조건으로 짧게 다시 돌립니다.
3. 위 세 지표로 원인을 좁힙니다.
4. 설정을 바꾸고 Langfuse를 끈 상태에서 k6로 다시 측정해 개선을 확인합니다.

### 이 프로젝트에서 찾은 것

아래 두 번째·세 번째는 Langfuse를 붙이기 전에 로그와 요청 캡처로 찾았습니다. Langfuse에서는 같은 문제를 trace 화면에서 바로 확인할 수 있습니다.

| 발견 | 근거 | 개선 |
|---|---|---|
| 짧은 질문(14자)에 입력 약 700토큰 | `LLM call` Input의 대부분이 Hermes 시스템 프롬프트(약 2,600자) | 시스템 프롬프트를 줄이면 첫 토큰까지 시간이 줄어들 여지 |
| 도구 정의가 매 요청에 실림 | 기본 설정에서 입력 약 44KB(도구 19개) | `platform_toolsets.api_server: []`로 약 2.8KB |
| 한 요청에 LLM 호출이 두 번 | 세션 제목 생성 호출이 본 요청과 같은 Ollama를 사용 | `auxiliary.title_generation.enabled: false` |

## 종료

Langfuse만 끕니다 (LLM 서비스·모니터링은 그대로, 데이터 유지):

```bash
docker compose stop langfuse-web langfuse-worker postgres clickhouse redis minio
```

`docker compose --profile langfuse down`은 LLM 서비스까지 함께 내리니 주의합니다.
