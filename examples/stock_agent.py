"""Ask an OpenAI model to check local stock and explain the result."""

import argparse
import json

from openai import OpenAI

from alibi_forensics import agent, tool

STOCK_TOOL = {
    "type": "function",
    "name": "stock_for",
    "description": "Look up the available quantity for one product SKU.",
    "strict": True,
    "parameters": {
        "type": "object",
        "properties": {"sku": {"type": "string", "enum": ["BAG-42", "CAP-14"]}},
        "required": ["sku"],
        "additionalProperties": False,
    },
}


@tool
def stock_for(sku: str) -> int:
    return {"BAG-42": 8, "CAP-14": 0}[sku]


@agent
def answer(client: OpenAI, model: str, question: str) -> str:
    conversation = [{"role": "user", "content": question}]
    first = client.responses.create(
        model=model,
        input=conversation,
        tools=[STOCK_TOOL],
        tool_choice="required",
        parallel_tool_calls=False,
        store=False,
    )
    call = next((item for item in first.output if item.type == "function_call"), None)
    if not call or call.name != "stock_for":
        raise RuntimeError("The model did not request a stock lookup")
    units = stock_for(json.loads(call.arguments)["sku"])
    conversation.extend(first.output)
    conversation.append(
        {"type": "function_call_output", "call_id": call.call_id, "output": str(units)}
    )
    final = client.responses.create(
        model=model, input=conversation, tools=[STOCK_TOOL], tool_choice="none", store=False
    )
    return final.output_text


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="Responses model supporting function calls")
    args = parser.parse_args()
    print(answer(OpenAI(), args.model, "Can I order six units of BAG-42?"))
