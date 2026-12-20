# System Observability

Stack: Prometheus, Grafana, cAdvisor (+ GPU 사용 시 DCGM exporter)

| 구성요소 | 역할 | 주소 |
|---|---|---|
| Prometheus | 지표 저장. k6 결과를 remote write로 받음 | http://localhost:9090 |
| Grafana | 대시보드. Prometheus 데이터소스 자동 등록 | http://localhost:3001 |
| cAdvisor | 컨테이너별 CPU·메모리 | (내부) |

## 수집 대상

| 대상 | 지표 |
|---|---|
| k6 | 요청 수, 실패율, 응답 시간, TTFT |
| api-server | 서버 측 응답 시간, 동시 요청 수 (구현 예정) |
| cAdvisor | Ollama·Hermes 컨테이너 CPU·메모리 |
| DCGM exporter | GPU 사용률·메모리 (선택) |

k6 결과 대시보드는 Grafana에서 공식 k6 Prometheus 대시보드(ID `19665`)를 import해서 사용합니다.
