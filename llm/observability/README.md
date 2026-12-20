# LLM Observability

Stack: Langfuse (self-host)

Grafana가 "시스템 전체가 얼마나 바쁜가"를 보여준다면, Langfuse는 **요청 하나가 어느 단계에서 시간을 썼는지**를 보여줍니다. 부하 테스트에서 느려진 요청을 골라 LLM 호출, 도구 호출, 대기 중 어디가 병목인지 확인하는 데 사용합니다.

구성: web, worker, Postgres, ClickHouse, Redis, MinIO (Langfuse 공식 구성을 단순화)
