# Tests

전체를 띄워야 하는 테스트입니다. 코드 하나만 보는 단위·통합 테스트는 그 코드 옆([back-end](../back-end/README.md#테스트))에 있습니다.

| 폴더 | 도구 | 확인하는 것 | 결과 |
|---|---|---|---|
| [`e2e/`](#e2e-playwright) | Playwright | 화면부터 모델까지 **맞게 동작하는지** | 통과 / 실패 |
| [`load/`](load/README.md) | k6 | 사용자가 몰려도 **버티는지** | 수치 (성공 건수, p95 등) |
| [`smoke/`](#단일-요청-점검-smoke) | Python | 부하를 걸기 전에 요청 한 건이 얼마나 걸리는지 | 구간별 시간 |

E2E와 부하 테스트는 거치는 범위는 같지만 목적이 다릅니다. 부하는 k6만 만듭니다. 브라우저 하나가 메모리를 수백 MB씩 써서, 브라우저로 부하를 만들면 모델과 자원을 나눠 쓰게 되어 결과가 왜곡되기 때문입니다.

## 구조

```
tests/
├─ compose.yaml               # smoke, k6, playwright 실행 환경
├─ e2e/
│  ├─ chat.spec.js            # 테스트 2개: 질문하기, 새로고침
│  └─ playwright.config.js    # 주소, 타임아웃
├─ load/
│  ├─ chat.js                 # k6 진입점
│  ├─ lib/                    # 시나리오, 사용자 행동, 요청, 지표
│  ├─ prompts.json            # 질문 목록
│  ├─ run.sh                  # k6 실행과 결과 저장
│  ├─ export-dashboard.js     # 테스트 구간의 대시보드 데이터 저장
│  └─ results/                # 결과 파일 (git 제외)
└─ smoke/smoke.py             # 단일 요청 점검
```

모두 Docker Compose로 실행합니다. 명령은 레포 루트에서 실행하며, LLM 서비스가 준비될 때까지 기다린 뒤 시작합니다.

## E2E (Playwright)

```bash
docker compose run --rm playwright
```

실제 브라우저로 키를 입력하고 질문을 타이핑합니다(`e2e/chat.spec.js`). 화면에서 보내는 요청도 결국 같은 게이트웨이로 가므로, k6로 확인한 과부하·중복 요청·독점은 반복하지 않고 **화면이 있어야만 알 수 있는 것**만 봅니다.

| 테스트 | 확인하는 것 | k6로 안 되는 이유 |
|---|---|---|
| 질문하기 | 답변이 생성되는 대로 화면에 나오는지. 첫 글자가 보일 때까지의 시간도 출력 | 응답을 끝까지 받은 뒤 처리해 첫 글자 시점을 모름 |
| 새로고침 | 답변 도중 새로고침해도 하던 답변이 이어지는지 (답변 ID가 같은지) | 화면도 새로고침도 없음 |

새로고침 테스트는 백엔드가 있어야 통과합니다. `CHAT_UPSTREAM=hermes`로 백엔드를 빼면 답변 ID가 달라져 실패합니다.

## 단일 요청 점검 (`smoke`)

부하를 걸기 전에 요청 한 건이 제대로, 얼마나 걸려서 처리되는지 확인합니다. 같은 질문을 Ollama에 직접, Hermes를 거쳐, 게이트웨이를 거쳐 보내 구간별 시간을 비교합니다. k6와 같은 경로(컨테이너 네트워크 안의 HTTP API)를 쓰므로, Hermes CLI로 직접 질문하는 것과 달리 실제 아키텍처의 동작을 그대로 봅니다.

```bash
docker compose run --rm smoke                          # Ollama 직접 + Hermes 경유 + Gateway 경유
docker compose run --rm smoke gateway                  # Gateway만
docker compose run --rm -e PROMPT="도커가 뭐야?" smoke    # 질문 바꾸기
```

```
Ollama 상태(요청 전): qwen3:4b-... | 메모리 7.0GB | CPU | context 65536
[ollama] TTFB   0.21s | TTFT   0.21s | total   0.71s | prompt_tokens 44  | ...
[hermes] TTFB   0.00s | TTFT   0.43s | total   1.00s | prompt_tokens 702 | ...
[gateway] TTFB   0.03s | TTFT   0.44s | total   1.01s | prompt_tokens 702 | ...
```

| 항목 | 보는 것 |
|---|---|
| Ollama 상태 | 모델이 메모리에 있는지, CPU/GPU 중 어디서 도는지, 실제 컨텍스트 크기 |
| TTFT 차이 | Hermes가 더하는 지연 (첫 요청은 Hermes 자체 준비로 몇 초 더 걸림) |
| `prompt_tokens` 차이 | Hermes가 붙이는 시스템 프롬프트·도구 정의의 크기 |

Hermes CLI(`hermes` 명령)는 `platform_toolsets.cli` 설정을 따르므로, API 요청용으로 도구를 뺀 설정(`api_server: []`)이 적용되지 않습니다. CLI가 훨씬 느린 이유입니다.
