# System Observability

Stack: Prometheus, Grafana, cAdvisor, Pushgateway (+ GPU 사용 시 DCGM exporter)

| 구성요소 | 역할 | 주소 |
|---|---|---|
| Prometheus | 지표 저장. k6 결과를 remote write로 받음 | http://localhost:9090 |
| Grafana | 대시보드. 데이터소스와 대시보드 자동 등록 | http://localhost:3001 |
| Pushgateway | Playwright 결과를 받아 Prometheus에 전달 | http://localhost:9091 |
| cAdvisor | 컨테이너별 CPU·메모리 | (내부) |

## 수집 대상

| 대상 | 지표 |
|---|---|
| k6 | 요청 수, 실패율, 응답 시간, TTFB, 생성 속도 |
| Playwright | 체감 TTFT, 체감 완료 시간 |
| api-server | 서버 측 응답 시간, 동시 요청 수 (구현 예정) |
| cAdvisor | Ollama·Hermes 컨테이너 CPU·메모리 |
| DCGM exporter | GPU 사용률·메모리 (선택) |

## 대시보드: LLM 서비스 부하 테스트

`grafana/dashboards/llm-load-test.json`이 Grafana 시작 시 자동 등록됩니다. 모든 지표가 Prometheus에 모이므로 한 화면에서 비교합니다.

| 영역 | 패널 | 출처 |
|---|---|---|
| 부하 개요 | 동시 사용자, 처리량, 성공률(요청 기준), LLM 오류 | k6 |
| 서버 응답 시간 | 응답 시간 p50/p95, TTFB p95, 생성 속도 (`target`별: hermes / ollama) | k6 |
| 사용자 체감 지연 | 체감 TTFT, 체감 완료 시간 (`scenario`별: baseline / 부하 중) | Playwright |
| API Server | TTFT p50/p95, 처리 중 요청 수, 토큰 처리량 | API Server (구현 후 표시) |
| 자원 사용 | 컨테이너 CPU·메모리, GPU 사용률·메모리 | cAdvisor, DCGM exporter |

화면에서 수정할 수 있지만 재시작하면 파일 내용으로 돌아갑니다. 바꾼 내용을 남기려면 Grafana에서 JSON을 내보내 파일에 덮어씁니다.
