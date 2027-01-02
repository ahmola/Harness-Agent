#!/bin/sh
# Ollama 컨테이너 시작 스크립트 (compose.yaml의 ollama entrypoint)
#   1) 서버를 띄우고 응답할 때까지 기다림
#   2) Modelfile의 FROM 모델이 없으면 받음 (이미 있으면 건너뜀)
#   3) Modelfile로 서비스용 모델 harness-chat을 등록 (가중치는 공유, 설정만 다시 써서 1~2초)
#   4) 서버를 계속 유지
# 시작할 때마다 다시 등록하므로 Modelfile을 고친 뒤 컨테이너를 다시 시작하면 바로 반영됩니다.
# 다운로드나 등록이 실패하면 컨테이너가 종료되어 원인이 docker compose logs ollama에 남습니다.
set -e

MODELFILE=/serving/Modelfile

ollama serve &
server=$!

until ollama list > /dev/null 2>&1; do sleep 1; done

base=$(awk '/^FROM/ {print $2; exit}' "$MODELFILE")
ollama show "$base" > /dev/null 2>&1 || ollama pull "$base"
ollama create harness-chat -f "$MODELFILE"

wait "$server"
