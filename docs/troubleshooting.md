# 트러블슈팅

하네스를 만들고 측정하면서 겪은 문제와 원인, 해결입니다.

## 측정이 틀리게 나오던 문제

### Hermes는 실패해도 HTTP 200을 반환함

스트리밍 응답은 시작할 때 이미 200을 보내기 때문에, Hermes는 모델 호출 실패를 마지막 청크의 `finish_reason: "error"`로만 알립니다. 처음에는 상태 코드만 검사해서, 모델이 없어 전부 실패한 테스트가 실패율 0%로 집계됐습니다. k6 스크립트에 본문 검사를 추가하고, 합격 기준을 상태 코드가 아닌 검사 성공률로 바꿨습니다.

### 첫 바이트 시간이 첫 토큰 시간과 다름

Hermes는 LLM이 답을 시작하기 전에 빈 첫 청크를 바로 보냅니다. k6는 응답을 끝까지 받은 뒤 처리해서 청크별 도착 시간을 알 수 없으므로, k6에서는 첫 바이트 시간(TTFB)만 기록하고 정확한 TTFT는 첫 내용 청크 기준으로 smoke(요청 1건)와 Playwright(화면)에서 측정합니다. 게이트웨이(Caddy)의 응답 시간 지표도 첫 바이트 기준이라 같은 이유로 TTFT로 쓰지 않습니다. 그래서 부하 중의 서버 측 TTFT 분포는 아직 재지 못하고, k6를 돌리는 동안 smoke를 함께 실행해 표본으로 봅니다.

### 모델 다운로드 전에 테스트가 시작됨

Hermes가 Ollama 컨테이너 시작만 기다려서, 모델을 받는 중에 실행한 부하 테스트가 전부 실패로 집계됐습니다. healthcheck로 Ollama(모델이 디스크에 있음) → Hermes(API 응답) → k6·Playwright 순서가 보장되게 했습니다.

### 같은 질문을 보낸 사용자들이 Hermes에서 한 줄로 처리됨

Hermes는 별도 지정이 없으면 시스템 프롬프트와 첫 질문으로 세션 ID를 만들고(`api-<해시>`), 같은 세션의 요청은 한 번에 하나씩 처리합니다. k6는 사용자들이 같은 질문 목록을 돌려 보내서, 같은 질문을 보낸 사용자끼리 같은 세션에 묶여 줄을 섰습니다. 가짜 Ollama로 같은 질문 3개를 동시에 보내자 3.7초/7.3초/10.9초로 하나씩 끝났고, 다른 질문 3개는 모두 3.9초에 끝났습니다. 실제 서비스에서는 사용자마다 대화가 다르므로, 이 대기는 테스트 도구가 만든 왜곡입니다. 또 Hermes가 강제 종료되면 처리 중이던 세션이 잠기는데(`unknown_execution`), 매번 `"안녕"`을 보내는 smoke가 그 세션에 계속 걸렸습니다. k6와 smoke가 요청마다 고유한 `X-Hermes-Session-Id`를 보내게 해서 요청마다 새 대화가 되게 했습니다. 이 수정 전의 k6 결과에는 이 대기가 섞여 있을 수 있습니다.

### Hermes의 보조 LLM 호출(세션 제목 생성)이 본 요청과 자리를 다툼

Hermes는 첫 응답 뒤 세션 제목을 만들려고 같은 Ollama에 요청을 한 번 더 보냅니다. `OLLAMA_NUM_PARALLEL=1`이면 본 요청이 자리를 차지하는 동안 이 요청이 대기하다 30초 타임아웃으로 실패했습니다. 부하 테스트에서는 요청마다 새 세션이라 LLM 호출이 두 배가 되어 측정이 왜곡되므로, `hermes-config.yaml`에서 `auxiliary.title_generation.enabled: false`로 껐습니다.

### 입력 토큰이 1~34로 기록됨 (프롬프트 캐시)

시스템 프롬프트가 약 3,000자인데 입력 토큰이 1~34로 기록됐습니다. Ollama는 직전 요청과 앞부분이 같으면 그 부분의 KV 캐시를 재사용하고, 새로 계산한 토큰 수만 보고합니다. 첫 요청만 731토큰이었습니다. 그래서 이 값은 "모델이 읽은 입력 크기"가 아니라 "새로 계산한 입력 크기"이고, 시스템 프롬프트를 줄여도 지금은 효과가 작습니다. 또 당시 k6 질문은 3개뿐이고 모든 사용자가 같은 순서로 보내서, 질문까지 통째로 캐시된 요청(1토큰)이 많았습니다. 실제 서비스보다 캐시가 잘 맞는 조건이라, 질문을 고유 질문 50개 + 확인용 반복 질문 3개로 바꾸고 테스트 전체 순번으로 고르게 했습니다(`tests/load/prompts.json`).

### 부하 중 응답 시간의 대부분이 Ollama 앞의 대기였음

Langfuse로 요청별 시간을 보니, 혼자 보낸 요청은 8초인데 사용자 10명일 때는 45초에서 259초까지 계속 늘었습니다. 출력 길이(65~425토큰)는 비슷했으므로, 늘어난 시간은 계산이 아니라 `OLLAMA_NUM_PARALLEL=1`에서 앞 요청이 끝나기를 기다린 시간입니다. Hermes는 Ollama 응답을 기다리는 시간을 모델 호출 시간(`LLM call`)으로 기록해서, 대기와 계산이 한 숫자에 섞여 보입니다. 동시 처리 수를 2로 올려 다시 측정했지만, 출력 토큰 처리량은 약 7.5 → 7.7토큰/초(+2%)로 거의 같았고 메모리만 약 2.4GB 늘었습니다. CPU에서는 동시에 처리해도 코어를 나눠 쓸 뿐이라 병목은 대기열이 아니라 모델 연산 자체였습니다. 그래서 기본값은 1로 되돌렸습니다. GPU는 여러 요청을 묶어 계산해도 속도가 크게 떨어지지 않아 결과가 다를 수 있으므로, GPU 환경에서는 다시 측정할 대상입니다.

## 설정이 생각과 다르게 적용되던 문제

### API 키가 짧으면 Hermes API 서버가 조용히 뜨지 않음

`API_SERVER_KEY`가 16자 미만이면 컨테이너는 정상으로 보이지만 API 서버가 시작되지 않습니다. 로그 경고로 원인을 확인하고 `.env.example`에 조건을 명시했습니다.

### `.env`를 바꿔도 실행 중인 컨테이너에는 반영되지 않음

API 키를 바꾼 뒤 k6 요청이 모두 401로 거절됐습니다. k6는 매번 새로 만들어져 새 키를 읽지만, Hermes는 처음 만들어질 때의 키를 그대로 갖고 있었습니다. `docker compose up -d --force-recreate hermes`로 컨테이너를 다시 만들어 해결했습니다.

### Hermes 데이터 폴더의 `.env`가 compose 환경 변수를 덮어씀

키 해시가 Hermes 컨테이너와 k6에서 같은데도 k6 요청 24만 건이 모두 401로 거절됐습니다. Hermes는 시작할 때 데이터 폴더의 `.env`(`/opt/data/.env`)를 **환경 변수보다 우선해서** 읽습니다. 컨테이너 안에서 Hermes CLI를 직접 쓰는 동안 이 파일에 예전 키가 저장됐고, `printenv`로는 compose가 넣은 새 키만 보여서 원인이 가려졌습니다. 그 줄을 지우고 Hermes를 재시작해 해결했습니다. 또 인증이 실패한 채로 돌리면 401이 수 ms 만에 돌아와 초당 수백 건을 보내므로, k6 시작 전에 인증을 한 번 확인하고 실패하면 바로 중단하게 했습니다.

```bash
docker compose exec hermes grep -n "^API_SERVER" /opt/data/.env                  # 있으면 해당 줄 삭제
docker compose exec hermes sed -i "/^API_SERVER_KEY=/d" /opt/data/.env
docker compose restart hermes
```

### Hermes가 시작할 때 설정 파일을 고쳐 씀

마운트한 `config.yaml`을 Hermes가 스키마 마이그레이션하며 수정해 git 변경이 생겼습니다. 이미지 버전을 고정하고 스키마 버전을 맞춰 해결했습니다.

### 하위 폴더의 compose 파일이 `.env`를 읽지 못함

Langfuse를 `-f observability/langfuse/compose.yaml`로 띄우자 Postgres(`superuser password is not specified`), MinIO(`Missing credential`), Redis(`wrong number of arguments`)가 함께 실패했습니다. Compose는 `.env`를 실행 위치가 아니라 지정한 compose 파일의 폴더에서 찾아서, 루트의 `.env`를 읽지 못하고 비밀번호가 모두 빈 값이 됐습니다. 도메인별 파일은 그대로 두고, 루트 `compose.yaml`이 include로 모아 profile로 골라 띄우게 바꿨습니다. 명령이 항상 루트에서 실행되니 `--env-file` 없이도 `.env`를 읽습니다. 그래도 `observability/langfuse` 폴더 안에서 실행하면 그 폴더의 파일만 읽혀 같은 오류가 납니다. 이때는 컨테이너를 만들기 전에 "레포 루트에서 실행하세요"라는 메시지로 바로 멈추게 했습니다(`${POSTGRES_PASSWORD:?...}`).

### 모델의 최대 컨텍스트가 Hermes 최소 요구(64k)보다 작음

처음 고른 `qwen3:8b`는 최대 컨텍스트가 40,960 토큰이라, `OLLAMA_CONTEXT_LENGTH=65536`으로 설정해도 Ollama가 모델 최대값으로 낮춰 띄웠습니다. Hermes는 시작 시 64k 미만을 거부하고, 대화 화면에는 "conversation has grown too long"으로만 표시돼 원인을 찾기 어려웠습니다. 설정값이 아니라 모델이 실제로 제공하는 값을 확인해야 했고, 최대 컨텍스트 128k인 `llama3.1:8b`로 바꿨습니다(이후 GPU 없는 환경을 위해 최대 컨텍스트 256k인 `qwen3:4b` 2507 instruct로 다시 변경).

### Hermes가 실제 컨텍스트 크기를 모름

Hermes가 Ollama에 보내는 요청을 확인해 보니, 컨텍스트 크기를 지정하지 않고 모델 최대값(256k)을 기준으로 동작하는 것을 확인했습니다. Ollama는 `.env`의 64k로 동작하므로, 대화가 길어지면 Hermes가 요약하기 전에 Ollama에서 입력이 잘립니다. Hermes 설정에 `ollama_num_ctx: ${OLLAMA_CONTEXT_LENGTH}`를 넣어 두 값을 맞췄습니다. 이제 요청마다 `num_ctx: 65536`을 함께 보냅니다.

### Hermes가 클라이언트의 `max_tokens`를 무시함

k6는 `max_tokens: 256`을 보냈는데 411·425토큰짜리 응답이 나왔습니다. Hermes가 Ollama로 보내는 요청을 캡처해 보니 `options.num_ctx`만 있고 출력 상한은 없었습니다. 클라이언트가 길이를 제한해도 중간 계층이 지키지 않는 연동 문제이고, 모델이 같은 말을 끝없이 반복해도 막을 방법이 없다는 뜻입니다.
처음에는 상한을 256으로 걸어 응답 시간을 줄이려 했지만, 이는 시스템을 빠르게 한 것이 아니라 일을 덜 시켜 답을 자른 것이라 개선으로 보지 않기로 했습니다. 실제 서비스의 출력 상한은 평소에는 걸리지 않는 보호장치입니다. 그래서 `harness/serving/Modelfile`에 원본 모델과 넉넉한 상한(`num_predict` 2048)을 넣은 서비스용 모델(`harness-chat`)을 정의해 폭주만 막고, 부하 도구는 `max_tokens`를 보내지 않아 모델이 원래 길이대로 답하게 했습니다.

### Hermes Langfuse 플러그인이 켜지지 않음

`hermes plugins enable`이 설정 파일을 고쳐 쓰려다 `Device or resource busy`로 실패합니다. 설정 파일을 파일 단위로 마운트해서 바꿔치기할 수 없기 때문입니다. 설정 파일에 `plugins.enabled`로 미리 켜 두고, 설치는 `--yes-deps`로 의존성까지 한 번에 받게 했습니다.

### 브라우저에서만 403이 돌아옴

채팅 화면을 백엔드 없이(`CHAT_UPSTREAM=hermes`) 써 보니 k6와 curl은 되는데 브라우저 요청만 403으로 거절됐습니다. 브라우저는 POST 요청에 `Origin` 헤더를 붙이고, Hermes는 허용하지 않은 `Origin`이 있는 요청을 막기 때문입니다. 키는 게이트웨이가 이미 확인하므로, 게이트웨이가 Hermes로 보낼 때 이 헤더를 빼게 했습니다.

## 실행 환경과 자원 문제

### GPU 없는 환경에서 Hermes가 한참 동안 응답하지 않음

CPU로 돌리자 Ollama는 CPU를 계속 쓰는데 Hermes는 아무것도 출력하지 않았습니다. 가짜 Ollama로 Hermes의 요청을 받아 보니, "안녕" 한 마디에도 도구 19개의 정의를 실어 **약 44KB(약 1만 2천 토큰)**를 보내고 있었습니다. 모델이 첫 글자를 내기 전에 이걸 전부 읽어야 해서 CPU에서는 몇 분이 걸렸습니다. 부하 테스트에는 도구가 필요 없으므로 API 요청의 도구를 비워(`platform_toolsets.api_server: []`) **약 2.8KB로 줄였고**, 모델도 CPU에서 돌아가는 4B급(`qwen3:4b` 2507 instruct)으로 바꿨습니다.

### Hermes CLI로 질문하면 5분 넘게 응답이 없음

API 경로의 도구 정의를 뺀 뒤에도 Hermes CLI에서는 여전히 느렸습니다. CLI는 별도 설정(`platform_toolsets.cli`)을 따라 도구 전체를 붙이기 때문입니다. CLI는 실제 서비스 경로가 아니므로, k6와 같은 HTTP 경로로 요청 한 건을 보내 구간별 시간(TTFB, TTFT, 입력 토큰)을 비교하는 점검 도구(`smoke`)를 만들었습니다. 이 도구로 Hermes의 첫 요청에만 자체 준비 시간이 몇 초 붙고, 이후에는 Hermes가 더하는 지연이 거의 없다는 것도 확인했습니다.

### Docker 메모리 8GB에서 컨테이너가 차례로 강제 종료됨

Ollama(KV 캐시 `q8_0`)·Langfuse·모니터링을 함께 띄우고 k6를 돌리자 Postgres(`database system was not properly shut down`), Redis(worker의 `Socket timeout`), Ollama(`llama-server process has terminated: signal: killed`), Hermes(`exited UNCLEANLY`)가 차례로 메모리 부족으로 죽었습니다. Hermes 로그의 `mem_total_kib: 8127900`으로 Docker 메모리가 8GB인 것을 확인했고, 계산해 보니 `q8_0`일 때 Ollama 하나만 약 7.7GB였습니다. KV 캐시를 `q4_0`으로 낮추고(Ollama 약 5.4GB), ClickHouse에 1.5GB 상한을 걸고, 모니터링과 Langfuse를 번갈아 띄우게 바꿨습니다.

### Hermes 상태 DB(SQLite)가 호스트 폴더에 있으면 동시 쓰기가 느려짐

처음에는 Hermes 데이터 폴더를 호스트 폴더(`./runtime/hermes`)에 연결했습니다. Docker Desktop은 호스트 폴더를 VM 경계 너머로 공유하기 때문에, Hermes가 DB 손상을 막으려고 SQLite WAL 대신 `journal_mode=DELETE`로 바꿨습니다. 이 모드는 쓰기를 하나씩 처리해서, 요청마다 세션을 기록하는 부하 테스트에서 병목이 될 수 있습니다. Docker named volume(`hermes_data`)으로 옮겨 WAL을 유지했습니다.

### Windows에서 받은 셸 스크립트가 컨테이너 안에서 실행되지 않음

k6 실행 스크립트가 `set: illegal option -o pipefail`, `^M: not found`로 실패했습니다. Windows Git의 기본 설정(`core.autocrlf=true`)이 체크아웃할 때 줄 끝을 CRLF로 바꿔, 리눅스 컨테이너의 셸이 `\r`을 명령의 일부로 읽은 것입니다. `.gitattributes`로 모든 텍스트 파일을 LF로 체크아웃하게 고정했습니다. 다만 이미 받아 둔 파일은 pull만으로는 바뀌지 않아 같은 오류가 계속됐습니다. 그래서 k6 컨테이너가 실행 직전에 `\r`을 지우고 스크립트를 돌리게 해서, 파일 상태와 운영체제에 관계없이 동작하게 했습니다.

### 컨테이너 CPU·메모리가 수집되지 않음 (cAdvisor)

cAdvisor가 `failed to identify the read-write layer ID` 오류를 반복하며 컨테이너를 수집에서 뺐습니다. 최근 Docker 엔진은 이미지를 containerd 저장소에 두는 것이 기본값인데, cAdvisor v0.52는 예전 저장 경로(`image/overlay2`)만 읽기 때문입니다. 엔진 설정을 바꾸지 않고 cAdvisor를 v0.55로 올리고, 설치 방식마다 다른 containerd 소켓 위치를 찾아 넘겨 해결했습니다. 처음에는 패널이 비는 원인을 "중첩 컨테이너 환경이라서"로 잘못 판단했는데, 같은 저장 방식을 쓰는 환경에서 오류를 재현해 진짜 원인을 확인했습니다.

### Langfuse가 뜨지 않음 (ClickHouse unhealthy)

최신 ClickHouse 이미지에서 셸과 `wget`이 빠져, `wget`으로 검사하던 헬스체크가 항상 실패했습니다. `clickhouse client`로 직접 확인하게 바꿨습니다.

## 구조를 바꾼 판단

### LLM 게이트웨이를 붙였다가 API 게이트웨이로 바꿈

처음에는 Hermes 앞에 오픈소스 LLM 게이트웨이(LiteLLM)를 붙였습니다. 띄워서 확인해 보니 LiteLLM의 TTFT 지표가 Hermes의 빈 첫 조각을 첫 토큰으로 세서 3.5초짜리 요청을 0.07초로 기록했고, 동시 실행 제한에 걸린 요청도 LiteLLM 자체 재시도 때문에 4~5초 뒤에야 거절됐습니다. 둘 다 보완할 수는 있었지만, 이 문제들을 계기로 위치와 역할을 다시 따져 봤습니다. LLM 게이트웨이는 원래 에이전트 **뒤**, 모델 앞에서 모델 교체·모델 호출 관리를 맡는 계층입니다. 그런데 모델 호출 분석은 Langfuse가, 모델 교체와 장애 시 전환은 Hermes가 이미 하고 있었습니다. 결국 이 자리에 필요한 일은 키 확인, 스트리밍 중계, 동시 요청 제한, 지표라는 **API 게이트웨이**의 역할이었습니다. 그래서 LiteLLM을 빼고 Caddy로 바꿨습니다. Caddy는 설정 몇 줄로 위 기능을 모두 제공하고(Prometheus 지표 내장, 추가 플러그인 없음), 메모리는 약 10MB로 LiteLLM(0.6~0.8GB)보다 훨씬 적습니다. 거치는 비용은 요청당 0.01초 미만이었습니다.
