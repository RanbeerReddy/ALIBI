"""Two local Responses API replies for the real SDK and the example's stock tool."""

import json

import httpx
from openai import OpenAI
from stock_agent import answer


def respond(request):
    assert request.url.path == "/v1/responses"
    payload = json.loads(request.content)
    if payload["tool_choice"] == "required":
        assert payload["tools"][0]["name"] == "stock_for"
        item = {
            "type": "function_call",
            "name": "stock_for",
            "arguments": json.dumps({"sku": "BAG-42"}),
            "call_id": "call_1",
        }
    else:
        assert payload["input"][-1] == {
            "type": "function_call_output",
            "call_id": "call_1",
            "output": "8",
        }
        item = {
            "type": "message",
            "role": "assistant",
            "content": [{"type": "output_text", "text": "Eight in stock.", "annotations": []}],
        }
    return httpx.Response(
        200,
        json={
            "id": "resp_test",
            "object": "response",
            "model": "offline",
            "output": [item],
            "usage": {"input_tokens": 20, "output_tokens": 5, "total_tokens": 25},
        },
    )


if __name__ == "__main__":
    with OpenAI(
        api_key="never-store-this",
        base_url="https://example.invalid/v1",
        http_client=httpx.Client(transport=httpx.MockTransport(respond)),
    ) as client:
        print(answer(client, "offline", "Can I order six units of BAG-42?"))
