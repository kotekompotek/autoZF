from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

Item = dict[str, Any]


def ref(value: str) -> str:
    """@P_01 -> P_01"""
    return value.removeprefix("@")


def _costs_nothing(item: Item) -> bool:
    paid = any(item.get(key) for key in ("buyCash", "buyCoins", "buyReal", "originalBuyReal"))
    return not paid and not item.get("disabled")


class Catalog:
    def __init__(self, items: list[Item]) -> None:
        self._items = {item["id"]: item for item in items}
        self.seeds = [item for item in self._items.values() if item.get("type") == "seed"]
        self.collections = [i for i in self._items.values() if i.get("type") == "collection"]
        self.crops = {ref(s["storageItem"]) for s in self.seeds if s.get("storageItem")}
        # бесплатные наборы для праздничных построек друзей: материал постройки -> набор
        self.free_packs = {
            ref(item["item"]): item["id"]
            for item in self._items.values()
            if item.get("type") == "bellBox" and item.get("item") and _costs_nothing(item)
        }

        # витрина магазина: чего в ней нет, сервер не продаёт, даже если у предмета есть цена
        shop = self._items.get("shop", {})
        self.on_sale = {
            ref(entry)
            for section in shop.values()
            if isinstance(section, list)
            for entry in section
            if isinstance(entry, str)
        }

    def sold(self, item_id: str) -> bool:
        """Продаётся ли предмет. Грядок на витрине нет, но покупаются они всегда."""
        return not self.on_sale or ref(item_id) in self.on_sale or self.type_of(item_id) == "ground"

    def all(self) -> list[Item]:
        return list(self._items.values())

    def get(self, item_id: str) -> Item:
        return self._items.get(ref(item_id), {})

    def type_of(self, item_id: str) -> str:
        return self.get(item_id).get("type", "")

    def price(self, item_id: str) -> int:
        return self.get(item_id).get("sellCoins") or 0


@dataclass
class State:
    coins: int
    cash: int
    xp: int
    level: int
    location: str
    storage: dict[str, int]
    gifts: list[dict[str, Any]]
    objects: list[dict[str, Any]]
    now: int
    opened_areas: list[str] = field(default_factory=list)
    missions: list[dict[str, Any]] = field(default_factory=list)
    gifted: list[dict[str, Any]] = field(default_factory=list)  # что и кому уже дарили в гостях
    collection: dict[str, int] = field(default_factory=dict)
    bury_slots: list[dict[str, Any]] = field(default_factory=list)
    brains: int = 0  # постоянные мозги для работников: свои и от закопанных соседей
    brains_temporary: int = 0  # купленные на время, скоро кончатся
    free_gift_users: list[dict[str, Any]] = field(default_factory=list)  # кому уже дарили
    wishlist: list[str | None] = field(default_factory=list)  # список желаний, 4 слота
    fertilized: list[str] = field(default_factory=list)  # чьи плодовые деревья сегодня удобряли
    daily_from: int | None = None  # с какого момента (по часам клиента) доступен ежедневный бонус

    @classmethod
    def parse(cls, message: dict[str, Any], now: int) -> State:
        state, event = message["state"], message["params"]["event"]
        return cls(
            coins=state["gameMoney"],
            cash=state["cashMoney"],
            xp=state["experience"],
            level=state["level"],
            location=event["location"]["id"],
            storage={ref(s["item"]): s["count"] for s in state["storageItems"]},
            gifts=state.get("gifts", []),
            objects=event["gameObjects"],
            now=now,
            opened_areas=event["location"].get("openedAreas", []),
            missions=state.get("allMissions", []),
            gifted=[*state.get("remoteNewYear", []), *state.get("remoteTrickTreating", [])],
            collection=state.get("collectionItems", {}),
            bury_slots=state.get("burySlots", []),
            free_gift_users=state.get("freeGiftUsers", []),
            fertilized=[e.get("user", "") for e in state.get("remoteFertilizeFruitTree", [])],
            wishlist=[ref(w) if w else None for w in state.get("wishlist", [])],
            brains=state.get("brainsCount", 0)
            + sum(bool(slot.get("user")) for slot in state.get("burySlots", [])),
            brains_temporary=sum(
                b.get("count", 1) for b in state.get("buyedBrains", []) if b["endTime"] > now
            ),
            daily_from=(state.get("dailyBonus") or {}).get("playFrom"),
        )
