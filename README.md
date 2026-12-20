# Harness-Agent

**로컬 LLM 인프라를 기존 시스템에 연결하는 Harness 계층**

모델과 벡터 데이터를 만드는 일(AI팀 영역)과 그것을 쓰는 서비스(기존 시스템) 사이에서, LLM이 서비스 안에서 **도구를 쓰고, 통제되고, 측정되도록** 연결하는 미들웨어 계층을 설계·구현한 개인 프로젝트입니다.

## 배경

실무에서 AI팀이 구축한 로컬 LLM 인프라(파인튜닝 모델 → Hugging Face → GGUF → Ollama, Vector DB 연동)를 기존 서비스에 연동하기 위해 Harness 계층(Hermes Agent, MCP Server, Langfuse)을 설계해 PoC를 진행했습니다. PoC는 동작 확인에서 끝났고, 다음 한계가 남았습니다.

- 에이전트를 컨테이너 CLI에서만 사용할 수 있었습니다.
- 품질 확인을 필드 테스트에 의존해, 한 번 확인하는 데 시간이 오래 걸렸습니다.
- 변경 후 품질이 좋아졌는지 수치로 말할 근거가 없었습니다.

이 프로젝트는 같은 구조를 재현하고, 위 한계를 보완해 완성도를 높이는 것을 목표로 합니다.

## 아키텍처

```mermaid
flowchart LR
    subgraph EX[기존 시스템]
        U[웹 채팅 GUI<br/>React]
    end
    subgraph HN[Harness · 이 프로젝트의 범위]
        A[API Server<br/>FastAPI]
        H[LLM Orchestration<br/>Hermes Agent]
        M[MCP Server]
        L[LLM Observability<br/>Langfuse]
    end
    subgraph IN[로컬 LLM 인프라 · AI팀 영역]
        O[Ollama<br/>채팅 · 임베딩 모델]
        C[(Vector DB<br/>Chroma)]
    end
    S[(공공데이터<br/>SQLite)]

    U --> A --> H --> O
    H --> M
    M -- query_data --> S
    M -- search_docs --> C
    H -. trace .-> L
```

| 계층 | 구성요소 | 역할 |
|---|---|---|
| **기존 시스템** | 웹 채팅 GUI (React) | Harness를 사용하는 쪽. 스트리밍 채팅 화면 |
| **Harness** | API Server (FastAPI) | Hermes API 키 보관, 스트리밍(SSE) 중계, 응답 검증(Verifier) |
| | Hermes Agent | 에이전트 루프, 도구 호출, 세션 관리. OpenAI 호환 API로 노출 |
| | MCP Server | 기존 데이터와 문서를 도구로 제공. `query_data`, `search_docs` (읽기 전용) |
| | Langfuse | 턴·LLM 호출·도구 호출 단위 trace |
| **로컬 LLM 인프라** | Ollama | 채팅 모델(`qwen3:8b`), 임베딩 모델(`bge-m3`) 서빙 |
| | Chroma | 문서 검색용 Vector DB |

> 로컬 LLM 인프라는 실무에서 AI팀이 담당하는 영역이라, 공개 모델과 간단한 적재 스크립트로 대체했습니다. 이 프로젝트의 범위는 그 인프라를 서비스에 연결하는 **Harness 계층**입니다.

## 설계 판단

| 항목 | 선택 | 이유 |
|---|---|---|
| 오케스트레이션 | Hermes Agent | 에이전트 루프·도구 호출·세션이 갖춰져 있어 빠르게 연동 가능. LangChain 계열보다 세밀한 제어는 어렵지만 연동 중심인 범위에 적합 |
| GUI 연결 | 브라우저 → FastAPI → Hermes | API 키를 브라우저에 노출하지 않고, 응답 검증을 넣을 자리를 확보 |
| 도구 연동 | MCP, 읽기 전용 도구 | 에이전트가 할 수 있는 일을 도구 단위로 제한해 통제 |
| 문서 검색 | MCP 도구로 분리, 임베딩 모델 명시(`bge-m3`) | Vector DB 기본 임베딩은 영어용이라 한국어 문서에 부적합. 적재와 검색에 같은 모델을 쓰도록 고정 |
| 관측 | Langfuse self-host | 로컬 LLM 환경이므로 trace도 외부로 내보내지 않음 |
| 품질 검증 | Eval 세트를 CI에서 실행 | 필드 테스트 없이 변경마다 품질 변화를 빠르게 확인 |
| 실행 통제 | Hermes `agent.max_turns`, 승인 API | 무한 반복 방지, 위험한 실행은 사람 승인 |

## 빠른 시작

요구사항: Docker, Docker Compose, (권장) NVIDIA GPU

| 파일 | 내용 |
|---|---|
| `compose.yaml` | 로컬 LLM 인프라(Ollama, Chroma)와 Harness(Hermes) |
| `compose.langfuse.yaml` | Langfuse와 저장소. `compose.yaml`에서 include |
| `.env` | 비밀번호·키·모델 이름 (`.env.example` 복사) |

```bash
cp .env.example .env   # CHANGEME 값 수정
docker compose up -d   # 첫 실행 시 ollama-init이 채팅·임베딩 모델을 받음
```

Hermes가 Ollama를 쓰도록 `runtime/hermes/config.yaml`에 추가한 뒤 재시작:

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

- [x] 인프라 구성 (Ollama, Chroma, Hermes, Langfuse)
- [ ] **1주차: 연동** — 시드 데이터 적재, MCP 도구 2개(`query_data`, `search_docs`), FastAPI 중계, React 채팅 GUI
- [ ] **2주차: 측정** — Eval 세트(질문 20개)를 pytest로 작성, CI 연동, 기준 점수 기록
- [ ] **3주차: 개선** — Verifier(출력 형식 검사·재시도), 재측정, 문서 정리

## 결과

| 항목 | Before | After |
|---|---|---|
| 사용 방식 | 컨테이너 CLI | 웹 채팅 GUI |
| 품질 확인 | 필드 테스트 | Eval 자동 실행 (TBD) |
| Eval 정답률 | TBD | TBD |

## 범위에서 제외한 것

- **AI팀 영역**: 파인튜닝, 임베딩 모델 선정·튜닝, 청킹 전략
- **현재 규모에 불필요한 것**: 다중 모델 라우팅, 하이브리드 검색, 인증·다중 사용자
- **가드레일 전용 도구**: 로컬 단일 사용자 환경이고 도구가 모두 읽기 전용이라 권한 최소화로 대신함. 쓰기 도구나 다중 사용자를 지원하게 되면 입출력 검사를 추가할 계획
