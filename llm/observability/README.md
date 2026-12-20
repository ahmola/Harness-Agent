# LLM Observability

Stack: Langfuse (self-host)

Grafana가 "시스템 전체가 얼마나 바쁜가"를 보여준다면, Langfuse는 **요청 하나가 어느 단계에서 시간을 썼는지**를 보여줍니다. 부하 테스트에서 느려진 요청을 골라 LLM 호출, 도구 호출, 대기 중 어디가 병목인지 확인하는 데 사용합니다.

구성: web, worker, Postgres, ClickHouse, Redis, MinIO (Langfuse 공식 구성을 단순화)

## 실행

루트 `compose.yaml`에는 포함하지 않습니다. 컨테이너 6개, 메모리 4GB 이상을 써서 Ollama와 같은 머신에서 함께 돌리면 부하 테스트 결과가 왜곡되기 때문입니다. 분석이 필요할 때만 같은 프로젝트 이름으로 실행해 Hermes와 같은 네트워크에 붙입니다.

```bash
docker compose -p harness-agent -f llm/observability/compose.yaml --env-file .env up -d
docker compose exec hermes hermes plugins install langfuse
docker compose restart hermes
```
