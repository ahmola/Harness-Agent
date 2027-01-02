#!/bin/sh
# k6를 실행하고 결과를 tests/load/results/ 에 저장 (화면에도 그대로 출력)
#   <UTC 시각>_<대상>_<시나리오>[-u<일반 사용자 수>]_np<OLLAMA_NUM_PARALLEL>_max<GATEWAY_MAX_CONCURRENT>_<CHAT_UPSTREAM>.txt  : k6 요약 (진행 표시는 시나리오별 마지막 줄만)
#   같은 이름의 .json                                         : 테스트 구간의 Grafana 대시보드 데이터
set -o pipefail

# basic은 사용자 수가 정해져 있어 적지 않음
case "${SCENARIO:-basic}" in basic) USERS="" ;; *) USERS="-u${LOADTEST_USERS:-2}" ;; esac
NAME="$(date -u +%Y%m%d-%H%M%S)_${TARGET:-gateway}_${SCENARIO:-basic}${USERS}_np${OLLAMA_NUM_PARALLEL:-x}_max${GATEWAY_MAX_CONCURRENT:-x}_${CHAT_UPSTREAM:-x}"
TXT="/results/${NAME}.txt"
JSON="/results/${NAME}.json"

# 실험 조건을 파일 맨 위에 기록 → 결과끼리 비교할 때 근거
write_header() {
  echo "# 실행 시각(UTC): $(date -u '+%Y-%m-%d %H:%M:%S')"
  echo "# 명령: k6 $*"
  echo "# 대상: ${TARGET:-gateway} | 모델: ${MODEL} | 시나리오: ${SCENARIO:-basic}"
  echo "# 타임아웃: 기준 응답 시간 × ${LOADTEST_TIMEOUT_FACTOR}" \
       "(기준값: ${LOADTEST_BASELINE_SECONDS:-시작 전 측정, 아래 로그 참고})"
  echo "# 실험 변수(.env 기준): OLLAMA_NUM_PARALLEL=${OLLAMA_NUM_PARALLEL} OLLAMA_CONTEXT_LENGTH=${OLLAMA_CONTEXT_LENGTH}" \
       "OLLAMA_KV_CACHE_TYPE=${OLLAMA_KV_CACHE_TYPE} OLLAMA_KEEP_ALIVE=${OLLAMA_KEEP_ALIVE}" \
       "GATEWAY_MAX_CONCURRENT=${GATEWAY_MAX_CONCURRENT}" "CHAT_UPSTREAM=${CHAT_UPSTREAM}" \
       "MAX_GENERATIONS=${MAX_GENERATIONS}" "MAX_GENERATIONS_PER_USER=${MAX_GENERATIONS_PER_USER}" "RECONNECT_GRACE=${RECONNECT_GRACE}"
  echo
}

# 매초 찍히는 진행 표시를 걸러냄
#   "running (...)" 줄과 시나리오별 진행 막대("<시나리오> [ 42% ] ...")는 마지막 것만 끝에 남김
#   이름 뒤의 상태 기호는 ✓ ✗ ↓(새 요청을 멈추고 남은 요청을 기다리는 중) 등 무엇이든 허용
#   준비 단계 막대("Run [ 100% ] setup()")는 버림. 빈 줄은 연속 2줄까지
drop_progress() {
  awk '
    /^running \(/                           { running = $0; next }
    /^[A-Za-z][A-Za-z0-9_-]* +([^ ]+ +)?\[ *[0-9]+% \]/ { if (!($1 in bar)) order[++n] = $1; bar[$1] = $0; next }
    /^[[:space:]]*$/                        { if (++blank > 2) next; print; next }
                                            { blank = 0; print }
    END {
      if (running) print running
      for (i = 1; i <= n; i++) if (order[i] != "Run") print bar[order[i]]
    }
  '
}

# 테스트 구간의 대시보드 데이터를 저장 (export-dashboard.js)
#   마지막 수집(5초 간격)과 k6 결과 전송이 Prometheus에 들어올 때까지 잠시 기다림
#   K6_OUT을 빼고 실행: 이 저장 작업의 지표가 Prometheus로 들어가 대시보드에 섞이지 않도록
#   Prometheus가 꺼져 있으면(모니터링 미실행) 경고만 하고 테스트 결과에는 영향 없음
export_dashboard() {
  sleep 10
  env -u K6_OUT START="$1" END="$2" OUT="$JSON" \
    k6 run --quiet --no-usage-report /scripts/export-dashboard.js >&2 \
    && [ -f "$JSON" ] && echo "대시보드 데이터: tests/load/results/${NAME}.json" >&2
}

mkdir -p /results

# 결과 폴더에 쓸 수 없으면 테스트는 그대로 돌리고 화면에만 출력
if ! write_header "$@" > "$TXT" 2>/dev/null; then
  echo "경고: tests/load/results 에 쓸 수 없어 결과를 화면에만 출력합니다." \
       ".env의 HERMES_UID/HERMES_GID가 호스트의 id -u / id -g 와 같은지 확인하세요." >&2
  exec k6 "$@"
fi

start=$(date +%s)
k6 "$@" 2>&1 | tee /dev/stderr | drop_progress >> "$TXT"
status=$?
end=$(date +%s)
echo "결과 저장: tests/load/results/${NAME}.txt" >&2

export_dashboard "$start" "$end"
exit $status
