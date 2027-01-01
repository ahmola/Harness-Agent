#!/bin/sh
# 게이트웨이 컨테이너 시작 스크립트 (compose.yaml의 gateway entrypoint)
#   .env의 CHAT_UPSTREAM과 GATEWAY_MAX_CONCURRENT를 Caddyfile이 쓰는 값으로 바꾼 뒤 Caddy를 실행
set -e

# GATEWAY_MAX_CONCURRENT=auto일 때의 값
#   backend: 백엔드가 생성 수로 제한하므로 0 (여기서도 세면 이어 붙이려는 연결까지 거절됨)
#   hermes : 모델의 동시 처리 수 × 2 (처리 중 1건 + 바로 다음 대기 1건)
case "$CHAT_UPSTREAM" in
  backend) export CHAT_ADDRESS=backend:8080; auto=0 ;;
  hermes)  export CHAT_ADDRESS=hermes:8642;  auto=$((OLLAMA_NUM_PARALLEL * 2)) ;;
  *) echo "CHAT_UPSTREAM은 backend 또는 hermes: $CHAT_UPSTREAM" >&2; exit 1 ;;
esac
if [ "$GATEWAY_MAX_CONCURRENT" = auto ]; then
  export GATEWAY_MAX_CONCURRENT=$auto
fi

echo "채팅 요청을 보낼 곳: $CHAT_ADDRESS"
echo "채팅 동시 요청 제한: $GATEWAY_MAX_CONCURRENT (0 = 없음)"
exec caddy run --config /gateway/Caddyfile --adapter caddyfile
