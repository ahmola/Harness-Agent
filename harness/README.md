# Harness

Stack: Hermes Agent `v1.0.8` · [Ollama](https://ollama.com/)

질문을 받아 모델을 부르고 답변을 돌려주는 LLM 하네스입니다. 둘 다 공식 이미지를 그대로 쓰므로 이 폴더에는 **코드가 아니라 설정**만 있습니다.

```
백엔드 → Hermes Agent (orchestration) → Ollama (serving)
```

| 구성요소 | 역할 |
|---|---|
| Hermes Agent | 대화(세션)를 관리하고, 시스템 프롬프트를 붙여 모델을 호출. OpenAI 호환 API 제공 |
| Ollama | 모델을 메모리에 올려 실행. 요청을 정해진 수만큼만 동시에 처리하고 나머지는 줄을 세움 |

백엔드 개발로 치면 Hermes는 애플리케이션 서버, Ollama는 처리량이 정해진 데이터베이스에 가깝습니다. 부하가 몰리면 Ollama 앞에 줄이 생기고, 그 줄을 관리하는 것이 [백엔드](../back-end/README.md)와 [게이트웨이](../gateway/README.md)입니다.

## 구조

```
harness/
├─ orchestration/
│  └─ hermes-config.yaml   # Hermes 설정. 컨테이너의 /opt/data/config.yaml로 연결
└─ serving/
   ├─ Modelfile            # 서비스용 모델 harness-chat 정의
   └─ start.sh             # Ollama 시작 → 모델 받기 → harness-chat 등록
```

컨테이너 구성(포트, 볼륨, 헬스체크)은 루트 [`compose.yaml`](../compose.yaml)의 `hermes`, `ollama` 서비스에 있습니다.

## Hermes 설정 (`orchestration/hermes-config.yaml`)

| 항목 | 값 | 이유 |
|---|---|---|
| `model` | `harness-chat`, `http://ollama:11434/v1` | Ollama를 OpenAI 호환 API로 호출 |
| `model.ollama_num_ctx` | `.env`의 `OLLAMA_CONTEXT_LENGTH` | 없으면 Hermes가 모델 최대값으로 알고 있어, 긴 대화가 Ollama에서 잘림 |
| `agent.max_turns` | 20 | 한 질문에서 모델을 반복해 부르는 횟수의 상한 |
| `auxiliary.title_generation` | 끔 | 대화 제목을 만들려고 모델을 한 번 더 부름. 본 요청과 자리를 다툼 |
| `platform_toolsets.api_server` | 비움 | 쓰지 않는 도구 19개의 정의가 매 요청에 실림 (약 44KB → 2.8KB) |
| `plugins.enabled` | `langfuse` | 설치했을 때만 동작 ([설치 방법](../observability/langfuse/README.md)) |
| `_config_version` | 60 | 이미지 버전과 맞춰, Hermes가 시작할 때 파일을 고쳐 쓰지 않게 함 |

## 모델 (`serving/`)

모델은 `Modelfile`에서 정의합니다. 원본 모델(`FROM`)에 폭주 방지용 응답 길이 상한을 넣은 서비스용 모델 `harness-chat`을 Hermes와 부하 도구가 함께 씁니다. Ollama 컨테이너가 시작할 때 `start.sh`가 이 파일로 `harness-chat`을 등록합니다. 모델을 바꾸려면 이 파일의 `FROM`만 바꾸고 `docker compose restart ollama`를 실행합니다.

`Modelfile`은 두 가지만 정합니다.

| 항목 | 값 | 이유 |
|---|---|---|
| `FROM` | `qwen3:4b-instruct-2507-q4_K_M` | 원본 모델 |
| `PARAMETER num_predict` | 2048 | 모델이 같은 말을 끝없이 반복할 때를 막는 응답 길이 상한. 평소 답변은 걸리지 않음 |

### 이 모델을 고른 이유

GPU 없이 CPU만으로 돌아가는 `qwen3:4b` 2507 instruct(약 2.5GB)를 씁니다. 1B급보다 한국어 답변이 쓸 만해 4B를 골랐습니다. 생각 모드(`<think>`)가 없는 instruct 버전이라 TTFT가 생각 길이에 따라 흔들리지 않습니다. Hermes가 64k 컨텍스트를 요구해서 컨텍스트는 줄일 수 없고, 대신 KV 캐시 정밀도를 `OLLAMA_KV_CACHE_TYPE=q4_0`으로 낮춰 약 2.4GB로 줄였습니다(f16 약 9.4GB, q8_0 약 4.7GB). 아주 긴 대화에서는 정확도가 조금 떨어질 수 있지만, 이 테스트의 입력은 약 700토큰이라 영향이 작습니다. Docker 메모리가 12GB 이상이면 `q8_0`으로 올려도 됩니다.

## 실험 변수 (`.env`)

| 변수 | 기본값 | 의미 |
|---|---|---|
| `OLLAMA_NUM_PARALLEL` | 1 | 모델이 동시에 처리하는 요청 수. 게이트웨이와 백엔드의 `auto` 제한도 이 값으로 계산 |
| `OLLAMA_MAX_QUEUE` | 512 | Ollama 대기열 상한 |
| `OLLAMA_KEEP_ALIVE` | 30m | 마지막 요청 뒤 모델을 메모리에 두는 시간 |
| `OLLAMA_CONTEXT_LENGTH` | 65536 | 컨텍스트 길이. Hermes가 64k 이상을 요구 |
| `OLLAMA_KV_CACHE_TYPE` | q4_0 | KV 캐시 정밀도. 낮출수록 메모리를 덜 씀 |

바꾼 뒤에는 `docker compose up -d`로 반영합니다.

## 알아둘 점

- **실패해도 HTTP 200을 줍니다.** 스트리밍은 시작할 때 이미 200을 보내므로, 실패는 본문의 `finish_reason: "error"`로만 알 수 있습니다.
- **같은 세션의 요청은 하나씩 처리합니다.** 요청마다 `X-Hermes-Session-Id`를 다르게 보내야 서로 기다리지 않습니다.
- **모델에게 이름을 물으면 Hermes라고 답합니다.** Hermes의 기본 시스템 프롬프트에 그렇게 적혀 있기 때문이며, 실제 모델은 `qwen3`입니다.

겪은 문제와 해결 과정은 [docs/troubleshooting.md](../docs/troubleshooting.md)에 있습니다.
