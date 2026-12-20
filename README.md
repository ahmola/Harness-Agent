# Harness-Agent

**로컬 LLM 에이전트를 측정·검증할 수 있는 서비스로 만드는 Harness 아키텍처**

모델과 벡터 데이터는 주어진 것으로 두고, 그 바깥에서 에이전트가 **행동하고, 결과를 검증받고, 측정되도록** 감싸는 계층(Harness)을 설계·구현한 개인 프로젝트입니다.

## 배경

로컬 LLM 인프라(파인튜닝 모델, Ollama, 벡터 데이터)를 서비스에 연동하는 PoC에서 Harness 계층(Hermes Agent, MCP, Langfuse)을 설계했습니다. PoC는 동작을 확인하는 데서 끝났고, 다음 한계가 남았습니다.

- 에이전트를 컨테이너 CLI에서만 쓸 수 있었습니다.
- 품질 확인을 필드 테스트에 의존해, 한 번 확인하는 데 시간이 오래 걸렸습니다.
- 프롬프트나 모델을 바꿨을 때 좋아졌는지 수치로 말할 근거가 없었습니다.

## 목표

| 목표 | 방법 |
|---|---|
| 웹 서비스화 | React 채팅 GUI → FastAPI → Hermes API Server |
| 빠른 품질 검증 | Eval 세트를 CI에서 자동 실행 (필드 테스트 → 수 분) |
| 품질 개선 | Verifier(출력·도구 결과 검사)와 재시도 |
| 모델 교체 대응 | 모델별 Eval 비교 리포트 → 모델 담당(AI팀)에 근거 있는 피드백 |

## 아키텍처

```mermaid
flowchart LR
    U[웹 GUI<br/>React] --> A[API Server<br/>FastAPI]
    A --> H[LLM Orchestration<br/>Hermes Agent]
    H --> O[LLM Runtime<br/>Ollama]
    H --> M[MCP Server]
    M --> D[(데이터 조회 도구)]
    M --> C[(Vector DB<br/>Chroma)]
    H -. trace .-> L[LLM Observability<br/>Langfuse]
    E[Eval Runner<br/>pytest · CI] --> A
    E -. score .-> L
```

| 구성요소 | 역할 |
|---|---|
| **웹 GUI** (React) | 스트리밍 채팅, 도구 실행 상태 표시, 실행 승인 버튼 |
| **API Server** (FastAPI) | Hermes API 키 보관, SSE 중계, Verifier·재시도 |
| **Hermes Agent** | 에이전트 루프, 도구 호출, 세션 관리. OpenAI 호환 API로 노출 |
| **Ollama** | 로컬 모델 서빙 |
| **MCP Server** | 데이터 조회 도구, 문서 검색 도구(Chroma). 읽기 전용 |
| **Langfuse** | 턴·LLM 호출·도구 호출 단위 trace, Eval 점수 기록 |
| **Eval Runner** | 질문 세트 실행·채점. 프롬프트·모델 변경 시 회귀 확인 |

### 역할 경계

| 모델·데이터 계층 (주어진 것으로 가정) | Harness 계층 (이 프로젝트의 범위) |
|---|---|
| 모델 (Hugging Face → Ollama) | 오케스트레이션, 도구 연동(MCP), 관측 |
| 임베딩 모델, 초기 벡터 데이터 | 검색 도구 연동, 임베딩 버전 확인 |
| 모델 품질 | Eval·Verifier로 서비스 품질 측정과 개선 |

### 통제 장치

| 항목 | 방법 |
|---|---|
| 도구 권한 | MCP 도구는 읽기 전용 |
| 실행 예산 | Hermes `agent.max_turns` |
| 사람 승인 | Hermes 승인 API(`/v1/runs/{id}/approval`) → GUI 버튼 |

## 빠른 시작

요구사항: Docker, Docker Compose, (권장) NVIDIA GPU

| 파일 | 내용 |
|---|---|
| `compose.yaml` | Harness 핵심 서비스 (Ollama, Hermes Agent, Chroma) |
| `compose.langfuse.yaml` | Langfuse와 저장소. `compose.yaml`에서 include |
| `.env` | 비밀번호·키·조정값 (`.env.example` 복사) |

```bash
cp .env.example .env   # CHANGEME 값 수정
docker compose up -d
```

모델 받기:

```bash
docker compose exec ollama ollama pull qwen3:8b
```

Hermes가 Ollama를 쓰도록 `data/hermes/config.yaml`에 추가한 뒤 재시작:

```yaml
model:
  default: "qwen3:8b"
  provider: "custom"
  base_url: "http://ollama:11434/v1"
```

Langfuse 플러그인 설치:

```bash
docker compose exec hermes hermes plugins install langfuse
docker compose restart hermes
```

동작 확인:

```bash
curl http://localhost:8642/v1/chat/completions \
  -H "Authorization: Bearer $HERMES_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "hermes-agent", "messages": [{"role": "user", "content": "안녕"}]}'
```

| 서비스 | 주소 |
|---|---|
| Hermes API | http://localhost:8642/v1 |
| Langfuse | http://localhost:3000 |
| Ollama | http://localhost:11434 |
| Chroma | http://localhost:8000 |

## 로드맵

- [ ] **1주차: 서비스화** — Hermes + Ollama + MCP 도구, Chroma 검색 도구, FastAPI 중계, React 채팅 GUI
- [ ] **2주차: 품질 측정** — Eval 세트(도구 호출·검색·답변), CI 연동, 기준 점수 측정
- [ ] **3주차: 품질 개선과 모델 비교** — Verifier·재시도, 모델 2종 비교 리포트

## 결과

| 항목 | Before | After |
|---|---|---|
| 품질 확인 주기 | 필드 테스트 | TBD |
| Eval 정답률 | TBD | TBD |

## 범위에서 제외한 것

RAG 튜닝(청킹·임베딩·reranker), 파인튜닝, 다중 모델 라우팅, 가드레일 전용 도구, 인증·다중 사용자.
로컬 단일 사용자 환경이고 도구가 모두 읽기 전용이라, 가드레일은 권한 최소화로 대신했습니다. 다중 사용자나 쓰기 도구를 지원하게 되면 입출력 검사를 추가할 계획입니다.
