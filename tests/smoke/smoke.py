"""단일 요청 점검: 같은 질문을 Ollama 직접 / Hermes 경유 / Gateway 경유로 보내 구간별 시간을 비교

부하 테스트 전에 "한 건이 제대로, 얼마나 걸려서 처리되는지"를 확인하는 용도.
  TTFB  : 첫 바이트 (Hermes는 빈 첫 청크를 바로 보내므로 TTFT와 다름)
  TTFT  : 첫 내용 청크 (사용자가 첫 글자를 보는 시점)
  total : 응답 완료
  prompt_tokens : 모델이 실제로 읽은 입력 크기 (Hermes가 붙이는 시스템 프롬프트·도구 정의 포함)
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field

MODEL = os.environ.get("MODEL", "")
PROMPT = os.environ.get("PROMPT", "안녕")
TIMEOUT = float(os.environ.get("TIMEOUT", "600"))

# 이름: (주소, 모델, 키). 키가 없으면 인증하지 않음
TARGETS = {
    "ollama": ("http://ollama:11434", MODEL, None),
    "hermes": ("http://hermes:8642", "hermes-agent", os.environ.get("HERMES_API_KEY", "")),
    "gateway": ("http://gateway:8080", "hermes-agent", os.environ.get("GATEWAY_API_KEY", "")),
}


@dataclass
class Result:
    """요청 1건의 결과. 시간은 요청을 보낸 뒤 지난 초"""
    ttfb: float | None = None
    ttft: float | None = None
    total: float = 0
    chunks: list[str] = field(default_factory=list)
    usage: dict = field(default_factory=dict)
    error: str | None = None


def chat_request(name):
    url, model, key = TARGETS[name]
    body = {
        "model": model,
        "stream": True,
        "stream_options": {"include_usage": True},
        "messages": [{"role": "user", "content": PROMPT}],
    }
    headers = {"Content-Type": "application/json"}
    if key is not None:
        headers["Authorization"] = f"Bearer {key}"
        # Hermes는 같은 질문을 같은 세션으로 묶음 → 매번 새 대화로 보내야
        # 이전 실행의 대화가 쌓이거나 잠긴 세션(unknown_execution)에 걸리지 않음
        headers["X-Hermes-Session-Id"] = f"smoke-{uuid.uuid4().hex[:16]}"
    return urllib.request.Request(f"{url}/v1/chat/completions", json.dumps(body).encode(), headers)


def read_stream(response, result, elapsed):
    """SSE 응답을 도착하는 대로 읽어 result에 채움"""
    for raw in response:
        if result.ttfb is None:
            result.ttfb = elapsed()
        line = raw.decode("utf-8", "replace").strip()
        if not line.startswith("data:") or line == "data: [DONE]":
            continue
        event = json.loads(line[5:])
        result.usage = event.get("usage") or result.usage
        for choice in event.get("choices", []):
            if choice.get("finish_reason") == "error":
                result.error = "스트림 안에서 실패 (finish_reason: error) — HTTP는 200"
            content = (choice.get("delta") or {}).get("content")
            if content:
                result.chunks.append(content)
                if result.ttft is None:
                    result.ttft = elapsed()


def ask(name):
    result = Result()
    request = chat_request(name)
    started = time.monotonic()

    def elapsed():
        return time.monotonic() - started

    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            read_stream(response, result, elapsed)
    except urllib.error.HTTPError as e:
        result.error = f"HTTP {e.code}: {e.read()[:200].decode('utf-8', 'replace')}"
    except Exception as e:
        result.error = f"{type(e).__name__}: {e}"
    result.total = elapsed()
    return result


def seconds(value):
    return "     -" if value is None else f"{value:6.2f}s"


def report(name, result):
    generating = result.total - result.ttft if result.ttft else 0
    speed = len(result.chunks) / generating if generating > 0 else 0
    print(f"[{name:7}] TTFB {seconds(result.ttfb)} | TTFT {seconds(result.ttft)} | total {seconds(result.total)} | "
          f"prompt_tokens {result.usage.get('prompt_tokens', '-')} | "
          f"completion_tokens {result.usage.get('completion_tokens', '-')} | {speed:.1f} chunks/s")
    if result.error:
        print(f"         오류: {result.error}")
    elif result.chunks:
        answer = "".join(result.chunks).replace("\n", " ")
        print(f"         응답: {answer[:80]}{'…' if len(answer) > 80 else ''}")


def describe_model(model):
    size, vram = model.get("size", 0), model.get("size_vram", 0)
    if vram >= size * 0.99:
        where = "GPU"
    elif vram == 0:
        where = "CPU"
    else:
        where = f"CPU/GPU 혼합 {vram * 100 // size}% GPU"
    return f"{model.get('name')} | 메모리 {size / 1e9:.1f}GB | {where} | context {model.get('context_length', '?')}"


def ollama_status():
    try:
        with urllib.request.urlopen("http://ollama:11434/api/ps", timeout=5) as response:
            models = json.load(response).get("models", [])
    except Exception as e:
        return f"확인 실패: {e}"
    return "; ".join(map(describe_model, models)) or "메모리에 올라간 모델 없음 (첫 요청 때 적재 → 첫 요청이 느림)"


def main():
    print(f"질문: {PROMPT!r} | 모델: {MODEL}")
    print(f"Ollama 상태(요청 전): {ollama_status()}")
    succeeded = True
    for name in sys.argv[1:] or TARGETS:
        result = ask(name)
        report(name, result)
        succeeded = succeeded and result.error is None
    print(f"Ollama 상태(요청 후): {ollama_status()}")
    return 0 if succeeded else 1


if __name__ == "__main__":
    sys.exit(main())
