#!/bin/sh
# k6 실행 후 결과를 loadtest/results/ 에 텍스트로 저장 (화면에도 그대로 출력)
#   파일 이름: <UTC 시각>_<대상>_<시나리오>_np<OLLAMA_NUM_PARALLEL>.txt
#   매초 찍히는 진행 표시 줄은 파일에는 마지막 한 줄만 남김
#   테스트가 끝나면 같은 이름의 .json에 테스트 구간의 Grafana 대시보드 데이터를 저장 (export-dashboard.js)
set -o pipefail
mkdir -p /results
FILE="/results/$(date -u +%Y%m%d-%H%M%S)_${TARGET:-hermes}_${SCENARIO:-basic}_np${OLLAMA_NUM_PARALLEL:-x}.txt"

# 결과 폴더에 쓸 수 없으면 테스트는 그대로 돌리고 화면에만 출력
if ! touch "$FILE" 2>/dev/null; then
  echo "경고: loadtest/results 에 쓸 수 없어 결과를 화면에만 출력합니다." \
       ".env의 HERMES_UID/HERMES_GID가 호스트의 id -u / id -g 와 같은지 확인하세요." >&2
  exec k6 "$@"
fi

{
  echo "# 실행 시각(UTC): $(date -u '+%Y-%m-%d %H:%M:%S')"
  echo "# 명령: k6 $*"
  echo "# 대상: ${TARGET:-hermes} | 모델: ${MODEL} | 시나리오: ${SCENARIO:-basic}"
  echo "# 타임아웃: 기준 응답 시간 × ${LOADTEST_TIMEOUT_FACTOR} (기준값: ${LOADTEST_BASELINE_SECONDS:-시작 전 측정, 아래 로그 참고})"
  echo "# 실험 변수(.env 기준): OLLAMA_NUM_PARALLEL=${OLLAMA_NUM_PARALLEL} OLLAMA_CONTEXT_LENGTH=${OLLAMA_CONTEXT_LENGTH}" \
       "OLLAMA_KV_CACHE_TYPE=${OLLAMA_KV_CACHE_TYPE} OLLAMA_KEEP_ALIVE=${OLLAMA_KEEP_ALIVE} GATEWAY_MAX_CONCURRENT=${GATEWAY_MAX_CONCURRENT}"
  echo
} > "$FILE"

START=$(date +%s)
k6 "$@" 2>&1 | tee /dev/stderr \
  | awk '
      /^running \(/          { run = $0; next }                  # 진행 표시: 마지막 줄만 남김
      /^chat +[^ ]* *\[/      { bar = $0; next }
      /^[[:space:]]*$/        { if (++blank > 2) next; print; next }  # 빈 줄은 최대 2줄
                              { blank = 0; print }
      END                     { if (run) print run; if (bar) print bar }
    ' >> "$FILE"
status=$?
END=$(date +%s)

echo "결과 저장: loadtest/results/$(basename "$FILE")" >&2

# 대시보드 데이터 저장
#   마지막 수집(5초 간격)과 k6 결과 전송이 Prometheus에 들어올 때까지 잠시 기다림
#   K6_OUT을 빼고 실행: 이 저장 작업의 지표가 Prometheus로 들어가 대시보드에 섞이지 않도록
#   Prometheus가 꺼져 있으면(모니터링 미실행) 경고만 하고 테스트 결과에는 영향 없음
sleep 10
JSON="${FILE%.txt}.json"
env -u K6_OUT START="$START" END="$END" OUT="$JSON" \
  k6 run --quiet --no-usage-report /scripts/export-dashboard.js >&2 \
  && [ -f "$JSON" ] && echo "대시보드 데이터: loadtest/results/$(basename "$JSON")" >&2

exit $status
