"""Parallel LangGraph inventory checks with an optional, reproducible timeout."""

import argparse
import asyncio
from typing import TypedDict

from langchain_core.tools import tool
from langgraph.graph import END, START, StateGraph


class Order(TypedDict, total=False):
    sku: str
    healthy: bool
    east: int
    west: int | None
    decision: str


@tool
async def check_stock(sku: str, warehouse: str, healthy: bool) -> int:
    """Look up a product at a local test warehouse."""
    await asyncio.sleep(0.9 if warehouse == "east" else 1.8)
    if warehouse == "west" and not healthy:
        raise TimeoutError("West warehouse did not confirm stock")
    return {"BAG-42": {"east": 3, "west": 5}}[sku][warehouse]


async def lookup(order: Order, warehouse: str) -> int:
    return await check_stock.ainvoke(
        {"sku": order["sku"], "warehouse": warehouse, "healthy": order["healthy"]}
    )


async def east_warehouse(order: Order) -> Order:
    return {"east": await lookup(order, "east")}


async def west_warehouse(order: Order) -> Order:
    try:
        return {"west": await lookup(order, "west")}
    except TimeoutError:
        return {"west": None}


async def route_order(order: Order) -> Order:
    await asyncio.sleep(0.5)
    if order["west"] is None:
        return {"decision": "Manual review"}
    return {"decision": f"{order['east'] + order['west']} units available"}


async def main(healthy: bool) -> None:
    graph = StateGraph(Order)
    graph.add_node(east_warehouse)
    graph.add_node(west_warehouse)
    graph.add_node(route_order)
    graph.add_edge(START, "east_warehouse")
    graph.add_edge(START, "west_warehouse")
    graph.add_edge(["east_warehouse", "west_warehouse"], "route_order")
    graph.add_edge("route_order", END)
    result = await graph.compile().ainvoke(
        {"sku": "BAG-42", "healthy": healthy}, config={"run_name": "Fulfillment"}
    )
    print(result["decision"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--healthy", action="store_true", help="Let both warehouses respond")
    asyncio.run(main(parser.parse_args().healthy))
