"""Решения бота. Чистые функции: состояние на входе, список действий на выходе."""

from __future__ import annotations

from math import hypot
from typing import Any

from .config import Config
from .state import Catalog, Item, State, ref

Event = dict[str, Any]

WORKERS = {"woodGrave": "woodTree", "stoneGrave": "stone"}


def item_event(action: str, **fields: Any) -> Event:
    return {"type": "item", "action": action, **fields}


def plant_ready(obj: dict[str, Any], now: int) -> bool:
    finish = obj.get("jobFinishTime")
    return finish is not None and finish <= now


def profit_per_hour(seed: Item, catalog: Catalog) -> float:
    income = catalog.price(seed.get("storageItem", ""))
    return (income - seed["buyCoins"]) * 3600 / seed["harvestTime"]


def choose_seed(state: State, catalog: Catalog, config: Config, budget: int) -> Item | None:
    """Самая выгодная культура, доступная по уровню, локации и монетам."""

    def allowed(seed: Item) -> bool:
        places = seed.get("locations")
        return (
            not seed.get("buyCash")  # зомбаксы бот не тратит никогда
            and not seed.get("buyReal")
            and 0 < seed.get("buyCoins", 0) <= budget
            and seed.get("level", 0) <= state.level
            and seed.get("harvestTime", 0) > 0
            and (not places or state.location in places)
        )

    options = [seed for seed in catalog.seeds if allowed(seed)]
    if config.crop:
        return next((seed for seed in options if seed["id"] == config.crop), None)
    options = [seed for seed in options if profit_per_hour(seed, catalog) > 0]
    return max(options, key=lambda seed: profit_per_hour(seed, catalog), default=None)


def plan_gifts(state: State, config: Config) -> list[Event]:
    if not config.accept_gifts:
        return []
    return [
        {"type": "gift", "action": "applyGift", "gift": {"id": gift["id"]}} for gift in state.gifts
    ]


def plan_sales(
    storage: dict[str, int], catalog: Catalog, config: Config
) -> tuple[list[Event], int]:
    """Продать урожай (и материалы, если разрешено). Возвращает действия и выручку."""
    events, income = [], 0
    for item_id, count in storage.items():
        is_crop = config.sell_crops and item_id in catalog.crops
        is_material = config.sell_materials and catalog.type_of(item_id) == "storageMaterial"
        extra = count - config.keep.get(item_id, 0)
        price = catalog.price(item_id)
        if (is_crop or is_material) and extra > 0 and price > 0:
            events.append(item_event("sell", itemId=item_id, count=extra))
            income += extra * price
    return events, income


def plan_field(state: State, catalog: Catalog, config: Config) -> list[Event]:
    """Собрать урожай, вскопать, продать, посадить."""
    events: list[Event] = []
    storage = dict(state.storage)
    free: list[dict[str, Any]] = []
    for obj in state.objects:
        kind = catalog.type_of(obj["item"])
        if kind == "seed" and plant_ready(obj, state.now):
            events.append(item_event("pick", objId=obj["id"]))
            crop = catalog.get(obj["item"]).get("storageItem")
            if crop:
                storage[ref(crop)] = storage.get(ref(crop), 0) + 1
            kind = "slag"
        if kind == "slag":
            events.append(item_event("dig", objId=obj["id"]))
            kind = "ground"
        if kind == "ground":
            free.append(obj)

    sales, income = plan_sales(storage, catalog, config)
    events += sales
    budget = state.coins + income - config.coin_reserve
    for obj in free:
        seed = choose_seed(state, catalog, config, budget)
        if seed is None:
            break
        budget -= seed["buyCoins"]
        events.append(item_event("buy", itemId=seed["id"], objId=obj["id"], x=obj["x"], y=obj["y"]))
    return events


def plan_workers(state: State, catalog: Catalog) -> list[Event]:
    """Забрать добытое и отправить свободных работников к ближайшей цели."""
    events: list[Event] = []
    busy = {obj["target"]["id"] for obj in state.objects if (obj.get("target") or {}).get("id")}
    for grave in state.objects:
        target_type = WORKERS.get(catalog.type_of(grave["item"]))
        if target_type is None:
            continue
        for material in grave.get("materials", []):
            events.append(item_event("pick", objId=grave["id"], itemId=ref(material)))
        if grave.get("jobEndTime", 0) > state.now:
            continue
        own = (grave.get("target") or {}).get("id")
        targets = [
            obj
            for obj in state.objects
            if catalog.type_of(obj["item"]) == target_type
            and obj.get("materialCount", 0) > 0
            and (obj["id"] == own or obj["id"] not in busy)
        ]
        if targets:
            target = min(
                targets,
                key=lambda obj: (
                    obj["id"] != own,
                    hypot(obj["x"] - grave["x"], obj["y"] - grave["y"]),
                ),
            )
            busy.add(target["id"])
            events.append(item_event("gain", objId=grave["id"], extraId=target["id"]))
    return events


DIG_TYPES = ("woodTree", "stone", "decoration")


def is_free(item: Item) -> bool:
    return bool(item) and not any(
        item.get(key) for key in ("buyCash", "buyCoins", "buyReal", "originalBuyReal")
    )


def plan_visit(farm: dict[str, Any], catalog: Catalog, config: Config, digs: int) -> list[Event]:
    """Что сделать в гостях: открыть сундуки, выкопать клады, положить бесплатный пряник."""
    objects = farm.get("gameObjects", [])
    events: list[Event] = []
    if config.open_boxes:
        events += [
            item_event("pick", objId=obj["id"])
            for obj in objects
            if catalog.type_of(obj["item"]) == "pickupBox"
        ]
    if digs > 0 and farm.get("haveTreasure") and not farm.get("isAway"):
        spots = [obj for obj in objects if catalog.type_of(obj["item"]) in DIG_TYPES]
        events += [
            item_event("remoteDig", objId=obj["id"], x=obj["x"], y=obj["y"]) for obj in spots[:digs]
        ]
    if config.new_year_gifts:
        for obj in objects:
            tree = catalog.get(obj["item"])
            if tree.get("type") != "newYearTree":
                continue
            gift = next((g for g in tree.get("gifts", []) if is_free(catalog.get(g))), None)
            if gift:
                events.append(item_event("remoteNewYear", objId=obj["id"], itemId=ref(gift)))
    return events


def plan(state: State, catalog: Catalog, config: Config) -> list[Event]:
    return (
        plan_gifts(state, config)
        + plan_field(state, catalog, config)
        + plan_workers(state, catalog)
    )


def next_wakeup(state: State, config: Config) -> float:
    """Через сколько секунд появится новая работа."""
    times = [
        value
        for obj in state.objects
        for value in (obj.get("jobFinishTime"), obj.get("jobEndTime"))
        if value is not None and value > state.now
    ]
    delay = (min(times) - state.now) / 1000 + 5 if times else config.max_sleep
    return min(max(delay, config.min_sleep), config.max_sleep)
