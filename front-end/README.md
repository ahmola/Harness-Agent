# Web

Stack: Vue 3 · Vite · [Caddy](https://caddyserver.com/) (빌드된 파일 제공)

API 키를 한 번 입력하면 질문하고 답변을 받을 수 있는 채팅 화면입니다. 기능은 여기까지만 두었습니다.

## 구조

```
브라우저 → 게이트웨이 ─┬─ /v1/*  → 백엔드 → Hermes → Ollama
                       └─ 그 외   → web (이 화면)
```

- **화면과 게이트웨이를 나눈 이유:** 게이트웨이는 키 확인과 중계만 맡습니다. 화면을 고쳐 다시 배포해도 게이트웨이를 재시작하지 않으므로 진행 중인 답변이 끊기지 않습니다.
- **주소는 하나인 이유:** 화면과 API의 주소가 같아 CORS 설정이 필요 없습니다.

```
front-end/
├─ src/                        # 역할별로 나눔
│  ├─ main.js                  # 시작점
│  ├─ App.vue                  # 키가 있으면 대화 화면, 없으면 키 입력 화면
│  ├─ views/                   # 화면 하나 전체
│  │  ├─ ApiKeyView.vue        #   키 입력. /v1/models를 호출해 맞는 키인지 확인
│  │  └─ ChatView.vue          #   대화. 아래 조각과 로직을 연결
│  ├─ components/              # 화면을 이루는 조각
│  │  ├─ ChatMessages.vue      #   질문과 답변, 자동 스크롤
│  │  └─ ChatInput.vue         #   입력칸과 보내기 버튼
│  ├─ composables/useChat.js   # 화면과 분리한 대화 로직. 보내기, 받기, 새로고침 후 이어 받기
│  ├─ api/chat.js              # API 호출과 스트리밍 읽기
│  ├─ utils/storage.js         # 브라우저에 저장하는 값
│  └─ assets/style.css         # 디자인
├─ vite.config.js              # 개발 서버. /v1 요청을 게이트웨이로 넘김
├─ eslint.config.js            # 정적 검사 규칙
├─ Dockerfile                  # 화면을 빌드해 웹서버에 담음
└─ Caddyfile                   # 웹서버 설정. 파일 제공, 캐시, 보안 헤더
```

## 스트리밍

별도 프로토콜 없이 `fetch`로 받은 응답 본문을 도착하는 대로 읽어 화면에 더합니다. 본문은 OpenAI API와 같은 SSE 형식입니다.

- `EventSource`는 GET만 되고 헤더를 넣을 수 없어 쓰지 않았습니다.
- 답변은 서버에서 브라우저로만 흐르므로 WebSocket은 필요 없습니다.

## 새로고침해도 답변이 이어지는 방법

1. 질문을 보내기 전에 대화를 브라우저에 저장합니다.
2. 새로고침한 뒤 마지막 메시지가 질문이면, 답변을 받던 중이었다고 보고 **똑같은 요청**을 다시 보냅니다.
3. 백엔드는 같은 사용자·대화·본문이면 새로 생성하지 않고 진행 중인 답변을 처음부터 보여줍니다([이어 붙이기](../back-end/README.md#이어-붙이기)).

연결이 끊긴 뒤 `RECONNECT_GRACE`(기본 10초) 안에 돌아와야 합니다. 더 늦으면 새로 생성합니다.

## 브라우저에 저장하는 값

| 값 | 위치 | 이유 |
|---|---|---|
| API 키, 사용자 ID | `localStorage` | 한 번만 입력하면 되고, 탭을 여러 개 열어도 한 사용자로 셈 |
| 대화 | `sessionStorage` | 탭마다 따로. 새로고침해도 남고 탭을 닫으면 사라짐 |

새 대화는 새 탭에서 시작합니다. 키는 같은 주소에서 실행되는 스크립트가 읽을 수 있으므로, `Content-Security-Policy`로 다른 곳의 스크립트를 막습니다.

## 거절과 오류

질문을 입력창에 되돌려 놓고 이유를 알려줍니다.

| 상황 | 안내 |
|---|---|
| 429 (이전 답변이 진행 중) | 이전 답변이 아직 끝나지 않았습니다. |
| 503 (전체 생성 수 초과) | 지금 사용자가 많습니다. |
| 답변이 중간에 끊김, 그 밖의 오류 | 답변을 받지 못했습니다. |
| 401 (키가 바뀜) | 키 입력 화면으로 돌아감 |

## 실행

`docker compose up -d`로 전체를 띄우면 http://localhost:8080 에서 열립니다. 키는 `.env`의 `GATEWAY_API_KEY`입니다.

화면을 고칠 때는 게이트웨이를 띄워 둔 채 개발 서버를 씁니다(Node 22.12 이상).

```bash
npm install
npm run dev
```

## 정적 검사

| 도구 | 확인하는 것 | 실행 |
|---|---|---|
| Prettier | 코드 형식 | `npm run format:check`, 자동 수정은 `npm run format` |
| ESLint | 버그 가능성 (안 쓰는 변수, 없는 변수, Vue 문법 실수). 경고도 실패로 봄 | `npm run lint` |

`front-end`를 고친 PR과 main 푸시에서 GitHub Actions(`.github/workflows/CI-front-end.yaml`)가 형식 → 버그 검사 순서로 실행하고, 마지막에 Docker 이미지가 빌드되는지 확인합니다.

E2E 테스트는 [tests/README.md](../tests/README.md#e2e-playwright)에 있습니다.
