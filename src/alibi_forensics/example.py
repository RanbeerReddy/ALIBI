"""A small, real asyncio workflow. It makes no network requests."""

import asyncio
import sys

from alibi_forensics import agent, event, tool


@tool
async def lookup(source):
    await asyncio.sleep(0.8 if source == "catalog" else 1.4)
    if source == "warehouse" and "--fixed" not in sys.argv:
        raise TimeoutError("Warehouse did not respond before the deadline")
    return {"product": "Canvas bag", "in_stock": True}


@agent
async def researcher(source):
    return await lookup(source)


@agent
async def plan_order():
    event("Checking two inventory sources")
    results = await asyncio.gather(
        researcher("catalog"), researcher("warehouse"), return_exceptions=True
    )
    if any(isinstance(item, Exception) for item in results):
        event("Falling back to cached inventory")
        await asyncio.sleep(0.7)
        return "Review inventory manually"
    return "Ready to ship"


if __name__ == "__main__":
    print(asyncio.run(plan_order()))
