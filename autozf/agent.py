"""Интерфейс для ИИ-агента: JSON-строка на входе, JSON-строка на выходе.

Агент видит краткое состояние и предложенный планом список действий, а
отправить может только действия из белого списка, без трат зомбаксов.
"""

from __future__ import annotations

import json
from dataclasses import asdict
from typing import Any, TextIO

from .bot import Bot
from .planner import FREE_GIFTS, is_free

ALLOWED = {
    ("item", "pick"),
    ("item", "dig"),
    ("item", "buy"),
    ("item", "sell"),
    ("item", "gain"),
    ("item", "collect"),
    ("item", "remoteDig"),
    ("item", "remoteNewYear"),
    ("item", "remoteTrickTreating"),
    ("gameState", "gameState"),
    ("pickup", "pick"),
    ("gift", "applyGift"),
    ("gifts", "sendFreeGifts"),
    ("wishlist", "add"),
    ("item", "upgrade"),
    ("item", "cook"),
    ("item", "start"),
    ("item", "craft"),
    ("item", "remoteFertilizeFruitTree"),
}


def check(event: dict[str, Any], bot: Bot) -> None:
    key = (event.get("type"), event.get("action"))
    if key not in ALLOWED:
        raise ValueError(f"действие {key} не разрешено")
    gift = event.get("action") in ("remoteNewYear", "remoteTrickTreating")
    if gift and not is_free(bot.catalog.get(str(event.get("itemId", "")))):
        raise ValueError("дарить можно только бесплатные наборы")
    if key == ("gifts", "sendFreeGifts"):
        free = {
            str(e.get("item", "")).lstrip("@")
            for e in bot.catalog.get(FREE_GIFTS).get("freeGifts", [])
        }
        if event.get("itemId") not in free:
            raise ValueError("дарить друзьям можно только бесплатные подарки")
    if key == ("item", "sell") and "objId" in event:
        raise ValueError("объекты с поля продаёт только сам бот по своим правилам")
    if key == ("item", "buy"):
        item = bot.catalog.get(str(event.get("itemId", "")))
        if not item.get("buyCoins") or item.get("buyCash") or item.get("buyReal"):
            raise ValueError("покупать можно только за монеты")


def handle(request: dict[str, Any], bot: Bot) -> Any:
    command = request.get("cmd")
    if command == "state":
        state = bot.read()
        view = asdict(state)
        useful = {"seed", "slag", "ground", "woodGrave", "stoneGrave"}
        view["objects"] = [o for o in state.objects if bot.catalog.type_of(o["item"]) in useful]
        return {"state": view, "suggested": bot.plan(state)}
    if command == "item":
        return bot.catalog.get(str(request["id"]))
    if command == "act":
        events = request["events"]
        for event in events:
            check(event, bot)
        return bot.client.send(events)
    if command == "auto":
        return {"coins": bot.cycle().coins}
    raise ValueError("команды: state, item, act, auto")


def serve(bot: Bot, source: TextIO, sink: TextIO) -> None:
    for line in source:
        if not line.strip():
            continue
        try:
            reply = {"ok": True, "result": handle(json.loads(line), bot)}
        except Exception as exc:  # noqa: BLE001 - ошибку должен увидеть агент
            reply = {"ok": False, "error": str(exc)}
        print(json.dumps(reply, ensure_ascii=False), file=sink, flush=True)
