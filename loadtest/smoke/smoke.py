"""단일 요청 점검: 같은 질문을 Ollama 직접 / Hermes 경유 / Gateway 경유로 보내 구간별 시간을 비교

부하 테스트 전에 "한 건이 제대로, 얼마나 걸려서 처리되는지"를 확인하는 용도.
  TTFB  : 첫 바이트 (Hermes는 빈 첫 청크를 바로 보내므로 TTFT와 다름)
  TTFT  : 첫 내용 청크 (사용자가 첫 글자를 보는 시점)
  total : 응답 완료
  prompt_tokens : 모델이 실제로 읽은 입력 크기 (Hermes가 붙이는 시스템 프롬프트·도구 정의 포함)
"""
import uuid
import json, os, sys, time, urllib.request

MODEL = os.environ.get("MODEL", "")
KEY = os.environ.get("HERMES_API_KEY", "")
GATEWAY_KEY = os.environ.get("GATEWAY_API_KEY", "")
PROMPT = os.environ.get("PROMPT", "안녕")
TIMEOUT = float(os.environ.get("TIMEOUT", "600"))
TARGETS = {
    "ollama": ("http://ollama:11434/v1/chat/completions", MODEL, {}),
    "hermes": ("http://hermes:8642/v1/chat/completions", "hermes-agent", {"Authorization": f"Bearer {KEY}"}),
    "gateway": ("http://gateway:4000/v1/chat/completions", "harness-chat", {"Authorization": f"Bearer {GATEWAY_KEY}"}),
}


def ollama_status():
    try:
        with urllib.request.urlopen("http://ollama:11434/api/ps", timeout=5) as r:
            models = json.load(r).get("models", [])
    except Exception as e:
        return f"확인 실패: {e}"
    if not models:
        return "메모리에 올라간 모델 없음 (첫 요청 때 적재 → 첫 요청이 느림)"
    out = []
    for m in models:
        size, vram = m.get("size", 0), m.get("size_vram", 0)
        where = "GPU" if vram >= size * 0.99 else ("CPU" if vram == 0 else f"CPU/GPU 혼합 {vram * 100 // max(size, 1)}% GPU")
        out.append(f"{m.get('name')} | 메모리 {size / 1e9:.1f}GB | {where} | context {m.get('context_length', '?')}")
    return "; ".join(out)


def run(name):
    url, model, headers = TARGETS[name]
    body = json.dumps({"model": model, "stream": True,
                       "stream_options": {"include_usage": True},
                       "messages": [{"role": "user", "content": PROMPT}]}).encode()
    hdrs = {"Content-Type": "application/json", **headers}
    if name in ("hermes", "gateway"):     # 게이트웨이는 x- 헤더를 Hermes로 그대로 전달
        # Hermes는 같은 질문을 같은 세션으로 묶음 → 매번 새 대화로 보내야
        # 이전 실행의 대화가 쌓이거나 잠긴 세션(unknown_execution)에 걸리지 않음
        hdrs["X-Hermes-Session-Id"] = f"smoke-{uuid.uuid4().hex[:16]}"
    req = urllib.request.Request(url, body, hdrs)
    t0 = time.monotonic()
    ttfb = ttft = None
    chunks, usage, text, error = 0, {}, [], None
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            for raw in r:
                if ttfb is None:
                    ttfb = time.monotonic() - t0
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:") or line == "data: [DONE]":
                    continue
                d = json.loads(line[5:])
                if "error" in d:                # 게이트웨이 경유: LiteLLM이 스트림 안의 실패를 error 이벤트로 바꿔 보냄
                    error = f"스트림 안에서 실패 — HTTP는 200: {str(d['error'].get('message', d['error']))[:200]}"
                    continue
                usage = d.get("usage") or usage
                for c in d.get("choices", []):
                    if c.get("finish_reason") == "error":
                        error = "스트림 안에서 실패 (finish_reason: error) — HTTP는 200"
                    content = (c.get("delta") or {}).get("content")
                    if content:
                        chunks += 1
                        text.append(content)
                        if ttft is None:
                            ttft = time.monotonic() - t0
    except urllib.error.HTTPError as e:
        error = f"HTTP {e.code}: {e.read()[:200].decode('utf-8', 'replace')}"
    except Exception as e:
        error = f"{type(e).__name__}: {e}"
    total = time.monotonic() - t0
    fmt = lambda v: f"{v:6.2f}s" if v is not None else "     -"
    gen = (total - ttft) if ttft else 0
    print(f"[{name:7}] TTFB {fmt(ttfb)} | TTFT {fmt(ttft)} | total {fmt(total)} | "
          f"prompt_tokens {usage.get('prompt_tokens', '-')} | completion_tokens {usage.get('completion_tokens', '-')} | "
          f"{(chunks / gen) if gen > 0 else 0:.1f} chunks/s")
    if error:
        print(f"         오류: {error}")
    elif text:
        preview = "".join(text).replace("\n", " ")
        print(f"         응답: {preview[:80]}{'…' if len(preview) > 80 else ''}")
    return error is None


if __name__ == "__main__":
    print(f"질문: {PROMPT!r} | 모델: {MODEL}")
    print(f"Ollama 상태(요청 전): {ollama_status()}")
    targets = sys.argv[1:] or ["ollama", "hermes", "gateway"]
    results = [run(t) for t in targets]
    print(f"Ollama 상태(요청 후): {ollama_status()}")
    sys.exit(0 if all(results) else 1)
