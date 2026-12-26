# Web GUI

데모용 채팅 화면이자, Playwright로 **사용자 체감 지연**을 측정하는 대상입니다.

## 측정 규약

Playwright 테스트(`loadtest/playwright`)가 아래 요소와 Performance mark를 사용합니다. 화면을 구현할 때 반드시 지켜야 합니다.

**요소**

| `data-testid` | 요소 |
|---|---|
| `chat-input` | 질문 입력창 |
| `chat-send` | 전송 버튼 |

**Performance mark** (질문 하나마다 순서대로 기록)

| mark | 기록 시점 |
|---|---|
| `chat:send` | 전송 버튼을 누른 직후 |
| `chat:first-token` | 답변의 첫 글자가 **화면에 그려진** 직후 |
| `chat:done` | 답변이 모두 그려진 직후 |
| `chat:error` | 오류가 났을 때 (스트림 안의 `finish_reason: "error"` 포함) |

```js
performance.mark('chat:send');
// ... 첫 내용 청크를 화면에 반영한 뒤
performance.mark('chat:first-token');
// ... 스트림 종료 후
performance.mark('chat:done');
```

`chat:first-token`은 서버가 첫 청크를 보낸 시점이 아니라 **사용자 화면에 글자가 보인 시점**입니다. 서버 지표(API Server의 TTFT)와 이 값의 차이가 네트워크·렌더링에서 생기는 지연입니다.
