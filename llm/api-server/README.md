# API Server

Stack: FastAPI (Python)

클라이언트(k6, 웹 화면)와 Hermes 사이의 진입점입니다.

| 역할 | 내용 |
|---|---|
| 요청 중계 | Hermes API 키를 서버에만 두고, 스트리밍(SSE) 응답을 그대로 전달 |
| 지표 노출 | `/metrics`: TTFT(첫 내용 청크 기준), 전체 응답 시간, 동시 요청 수, 실패 수 |
| 실패 판별 | Hermes의 스트림 내 실패(`finish_reason: "error"`)를 실패로 집계 |
| 성능 개선 실험 | 동시 실행 제한(세마포어), 응답 캐시 |
