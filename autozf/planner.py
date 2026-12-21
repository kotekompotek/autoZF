"""Решения бота. Чистые функции: состояние на входе, список действий на выходе."""

from __future__ import annotations

from math import hypot
from typing import Any

from .config import Config
from .layout import Layout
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


def quest_needs(state: State, catalog: Catalog) -> dict[str, int]:
    """Сколько каких семян осталось купить по открытым заданиям (достижения не в счёт)."""
    needs: dict[str, int] = {}
    for mission in state.missions:
        if mission.get("type") != "gameMission" or mission.get("finished"):
            continue
        if mission.get("disabled"):
            continue
        progress = mission.get("tasks", {})
        for task in catalog.get(mission["item"]).get("tasks", []):
            done = progress.get(task["id"], {})
            left = task.get("count", 0) - done.get("count", 0)
            if task.get("type") != "buy" or done.get("finished") or left <= 0:
                continue
            for item in task.get("item", []):
                if catalog.type_of(item) == "seed":
                    needs[ref(item)] = max(needs.get(ref(item), 0), left)
    return needs


def choose_seed(
    state: State,
    catalog: Catalog,
    config: Config,
    budget: int,
    needs: dict[str, int] | None = None,
) -> Item | None:
    """Культура для посадки: заданная в настройках, нужная по заданию или самая выгодная."""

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

    def profit(seed: Item) -> float:
        return profit_per_hour(seed, catalog)

    options = [seed for seed in catalog.seeds if allowed(seed)]
    if config.crop:
        return next((seed for seed in options if seed["id"] == config.crop), None)
    wanted = [seed for seed in options if (needs or {}).get(seed["id"], 0) > 0]
    if wanted:
        return max(wanted, key=profit)
    return max((seed for seed in options if profit(seed) > 0), key=profit, default=None)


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


PLOT_TYPES = ("seed", "slag", "ground")


def plan_field(
    state: State, catalog: Catalog, config: Config, layout: Layout | None = None
) -> list[Event]:
    """Собрать урожай, вскопать, продать, посадить, докупить грядки."""
    events: list[Event] = []
    storage = dict(state.storage)
    free: list[dict[str, Any]] = []
    plots = [obj for obj in state.objects if catalog.type_of(obj["item"]) in PLOT_TYPES]
    for obj in plots:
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
    needs = quest_needs(state, catalog) if config.quest_crops else {}

    def plant(obj: dict[str, Any], extra_cost: int = 0) -> bool:
        nonlocal budget
        seed = choose_seed(state, catalog, config, budget - extra_cost, needs)
        if seed is None:
            return False
        budget -= seed["buyCoins"] + extra_cost
        needs[seed["id"]] = needs.get(seed["id"], 0) - 1
        if extra_cost:  # сначала сама грядка
            events.append(item_event("buy", objId=obj["id"], itemId=GROUND, x=obj["x"], y=obj["y"]))
        events.append(item_event("buy", itemId=seed["id"], objId=obj["id"], x=obj["x"], y=obj["y"]))
        return True

    for obj in free:
        if not plant(obj):
            return events
    for obj in new_plots(state, catalog, config, layout, plots):
        if not plant(obj, extra_cost=catalog.get(GROUND)["buyCoins"]):
            break
    return events


GROUND = "GROUND"


def new_plots(
    state: State,
    catalog: Catalog,
    config: Config,
    layout: Layout | None,
    plots: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Места под новые грядки: рядом с имеющимися, на той же сетке, без наложений."""
    ground = catalog.get(GROUND)
    count = config.max_plots - len(plots)
    if layout is None or not config.expand or not plots or count <= 0:
        return []
    if state.location != "main" or ground.get("buyCash") or not ground.get("buyCoins"):
        return []
    size = layout.size(GROUND)
    if size is None or size[2] != size[3]:
        return []
    anchor = (plots[0]["x"], plots[0]["y"])
    spots = layout.free_spots(state, GROUND, anchor, step=size[2])[:count]
    first = max(obj["id"] for obj in state.objects) + 1
    return [{"id": first + i, "x": x, "y": y} for i, (x, y) in enumerate(spots)]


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
    paid = any(item.get(key) for key in ("buyCash", "buyCoins", "buyReal", "originalBuyReal"))
    return bool(item) and not paid and not item.get("disabled")


def plan_visit(
    farm: dict[str, Any],
    catalog: Catalog,
    config: Config,
    digs: int,
    me: str = "",
    done: frozenset[str] = frozenset(),
) -> list[Event]:
    """Что сделать в гостях: сундуки, клады, бесплатные подарки под ёлки и в праздничные постройки.

    done: номера ёлок и наборы, которые этому игроку уже дарили (из своего состояния).
    """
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
    used = set(done)
    for obj in objects:
        item = catalog.get(obj["item"])
        guests = [guest.get("id") for guest in obj.get("users", [])]
        if item.get("type") == "newYearTree" and config.new_year_gifts:
            gift = next((g for g in item.get("gifts", []) if is_free(catalog.get(g))), None)
            full = len(guests) >= item.get("placesCount", len(guests) + 1)
            if gift and not full and me not in guests and str(obj["id"]) not in used:
                events.append(item_event("remoteNewYear", objId=obj["id"], itemId=ref(gift)))
        elif item.get("type") == "halloweenTower" and config.knock_towers:
            pack = catalog.free_packs.get(ref(item.get("material", "")))
            if pack and pack not in used:  # один бесплатный набор каждого вида на игрока
                used.add(pack)
                events.append(item_event("remoteTrickTreating", objId=obj["id"], itemId=pack))
    return events


def plan(
    state: State, catalog: Catalog, config: Config, layout: Layout | None = None
) -> list[Event]:
    return (
        plan_gifts(state, config)
        + plan_field(state, catalog, config, layout)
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
