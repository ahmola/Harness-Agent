# Observability

부하를 걸었을 때 안에서 무슨 일이 일어나는지 보는 도구입니다. 질문이 달라서 둘로 나눴습니다.

| | [monitoring/](monitoring/README.md) | [langfuse/](langfuse/README.md) |
|---|---|---|
| 도구 | Prometheus, Grafana, cAdvisor | Langfuse |
| 질문 | 부하를 걸면 시스템이 **얼마나** 느려지나 | 그 요청은 **왜** 느렸나 |
| 데이터 | 많은 요청을 합친 숫자와 추이 | 요청 하나의 단계와 내용 |
| 보는 범위 | Hermes 밖 (k6가 본 응답, 게이트웨이·백엔드의 처리 결과, 컨테이너 자원) | Hermes 안 (모델 호출, 실제 프롬프트) |
| 언제 켜나 | 부하를 측정할 때 | 원인을 분석할 때만. 메모리 약 2.5GB를 써서 측정을 왜곡함 |

일반 백엔드의 Prometheus와 분산 추적(Jaeger 등)의 관계와 같습니다. 요청마다 내용을 남기면 지표 저장소가 감당할 수 없어서 따로 둡니다.

## 구조

```
observability/
├─ monitoring/
│  ├─ compose.yaml                  # profile: monitoring
│  ├─ prometheus/prometheus.yml     # 어디서 지표를 가져올지
│  └─ grafana/
│     ├─ provisioning/              # 시작할 때 데이터소스와 대시보드를 자동 등록
│     └─ dashboards/                # 대시보드 JSON
└─ langfuse/
   └─ compose.yaml                  # profile: langfuse
```

폴더 이름은 Docker Compose의 profile 이름과 같습니다. 레포 루트에서 골라 띄웁니다.

```bash
docker compose --profile monitoring up -d
docker compose --profile langfuse up -d
```

## 사용하는 순서

1. `monitoring`을 켜고 k6로 측정해, Grafana에서 이상한 구간을 찾습니다.
2. `langfuse`로 바꿔 켜고 같은 상황을 짧게 재현해 원인을 좁힙니다.
3. 고친 뒤 다시 `monitoring`만 켜고 측정합니다.

부하 중 늘어난 시간이 모델 계산이 아니라 **대기**였다는 것도 이 순서로 찾았습니다.
