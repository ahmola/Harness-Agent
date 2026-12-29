"""첫 내용 조각까지 시간(TTFT)을 재는 LiteLLM 콜백

LiteLLM 기본 지표(litellm_llm_api_time_to_first_token_metric)는 Hermes가 바로 보내는
빈 첫 조각(role만 있고 내용 없음)을 첫 토큰으로 셈 → 실제로는 3초 걸려도 0.1초대로 기록됨.
여기서는 내용(delta.content)이 있는 첫 조각이 지나가는 시점을 잼.
"""
import time

from litellm.integrations.custom_logger import CustomLogger
from prometheus_client import Histogram

# CPU 환경에서는 대기열 때문에 수 분까지 늘어나므로 위쪽 구간을 넓게 둠
TTFT = Histogram(
    "gateway_ttft_seconds",
    "게이트웨이가 요청을 받은 뒤 첫 내용 조각을 보내기까지 걸린 시간",
    buckets=(0.5, 1, 2, 3, 5, 10, 20, 30, 60, 120, 300, 600),
)

_START_KEY = "_gateway_received_at"


def _has_content(chunk) -> bool:
    for choice in getattr(chunk, "choices", None) or []:
        delta = getattr(choice, "delta", None)
        if delta is not None and getattr(delta, "content", None):
            return True
    return False


class HermesTTFT(CustomLogger):
    async def async_pre_call_hook(self, user_api_key_dict, cache, data, call_type):
        data[_START_KEY] = time.monotonic()                 # 요청을 받은 시점 (Hermes로 보내기 전)
        return data

    async def async_post_call_streaming_iterator_hook(self, user_api_key_dict, response, request_data):
        start = request_data.get(_START_KEY)
        ttft = None
        async for chunk in response:
            if start is not None and ttft is None and _has_content(chunk):
                ttft = time.monotonic() - start
            yield chunk
        # 끝까지 정상으로 받은 응답만 기록
        #   Hermes는 실패해도 오류 안내문을 내용으로 보낸 뒤 실패를 알림 → 그 안내문을 첫 토큰으로 세지 않도록
        #   (실패하면 LiteLLM이 이 반복 중에 예외를 내므로 여기까지 오지 않음)
        if ttft is not None:
            TTFT.observe(ttft)


handler = HermesTTFT()
