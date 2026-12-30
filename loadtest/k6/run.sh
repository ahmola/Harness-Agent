#!/bin/sh
# k6 실행 후 결과를 loadtest/results/ 에 텍스트로 저장 (화면에도 그대로 출력)
#   파일 이름: <UTC 시각>_<대상>_np<OLLAMA_NUM_PARALLEL>.txt
#   매초 찍히는 진행 표시 줄은 파일에는 마지막 한 줄만 남김
set -o pipefail
mkdir -p /results
FILE="/results/$(date -u +%Y%m%d-%H%M%S)_${TARGET:-hermes}_np${OLLAMA_NUM_PARALLEL:-x}.txt"

# 결과 폴더에 쓸 수 없으면 테스트는 그대로 돌리고 화면에만 출력
if ! touch "$FILE" 2>/dev/null; then
  echo "경고: loadtest/results 에 쓸 수 없어 결과를 화면에만 출력합니다." \
       ".env의 HERMES_UID/HERMES_GID가 호스트의 id -u / id -g 와 같은지 확인하세요." >&2
  exec k6 "$@"
fi

{
  echo "# 실행 시각(UTC): $(date -u '+%Y-%m-%d %H:%M:%S')"
  echo "# 명령: k6 $*"
  echo "# 대상: ${TARGET:-hermes} | 모델: ${MODEL}"
  echo "# 실험 변수(.env 기준): OLLAMA_NUM_PARALLEL=${OLLAMA_NUM_PARALLEL} OLLAMA_CONTEXT_LENGTH=${OLLAMA_CONTEXT_LENGTH}" \
       "OLLAMA_KV_CACHE_TYPE=${OLLAMA_KV_CACHE_TYPE} OLLAMA_KEEP_ALIVE=${OLLAMA_KEEP_ALIVE} GATEWAY_MAX_CONCURRENT=${GATEWAY_MAX_CONCURRENT}"
  echo
} > "$FILE"

k6 "$@" 2>&1 | tee /dev/stderr \
  | awk '
      /^running \(/          { run = $0; next }                  # 진행 표시: 마지막 줄만 남김
      /^chat +[^ ]* *\[/      { bar = $0; next }
      /^[[:space:]]*$/        { if (++blank > 2) next; print; next }  # 빈 줄은 최대 2줄
                              { blank = 0; print }
      END                     { if (run) print run; if (bar) print bar }
    ' >> "$FILE"
status=$?

echo "결과 저장: loadtest/results/$(basename "$FILE")" >&2
exit $status
