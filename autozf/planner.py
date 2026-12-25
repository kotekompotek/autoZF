"""Решения бота. Чистые функции: состояние на входе, список действий на выходе."""

from __future__ import annotations

import json
import time
from collections.abc import Iterable
from dataclasses import dataclass, replace
from importlib import resources
from math import hypot
from typing import Any

from .config import Config
from .layout import Layout
from .needs import Needs
from .state import Catalog, Item, State, ref

Event = dict[str, Any]

WORKERS = {"woodGrave": "woodTree", "stoneGrave": "stone"}
# Вскапывание грядки после сбора даёт 1 опыт, даже когда у культуры xp = 0: 59 клеверов дали +59,
# 16 дали +16; так же пишут форумы оригинальной игры. Опыт культуры (xp) начисляется при сборе.
# Подробнее: docs/experience.md.
HARVEST_XP = 1


def item_event(action: str, **fields: Any) -> Event:
    return {"type": "item", "action": action, **fields}


def plant_ready(obj: dict[str, Any], now: int) -> bool:
    finish = obj.get("jobFinishTime")
    return finish is not None and finish <= now


def profit_per_hour(seed: Item, catalog: Catalog) -> float:
    income = catalog.price(seed.get("storageItem", ""))
    return (income - seed["buyCoins"]) * 3600 / seed["harvestTime"]


@dataclass
class QuestTask:
    """Что нужно купить или посадить по заданию: подходит любой из предметов, осталось left."""

    items: set[str]
    left: int


def quest_tasks(
    state: State, catalog: Catalog, stuck: frozenset[str] = frozenset()
) -> list[QuestTask]:
    """Что осталось купить или посадить по открытым заданиям (достижения не в счёт).

    Под задания из stuck (см. stuck_missions) ничего не сажаем.
    """
    tasks = []
    for mission in state.missions:
        if ref(mission["item"]) in stuck:
            continue
        if mission.get("type") != "gameMission" or mission.get("finished"):
            continue
        if mission.get("disabled"):
            continue
        progress = mission.get("tasks", {})
        for task in catalog.get(mission["item"]).get("tasks", []):
            done = progress.get(task["id"], {})
            left = task.get("count", 0) - done.get("count", 0)
            wanted_items = {ref(item) for item in task.get("item", [])}
            if done.get("finished") or left <= 0:
                continue
            if task.get("type") == "buy":
                tasks.append(QuestTask(wanted_items, left))
            elif task.get("type") == "pick":  # «собери урожай»: сажаем то, что его даёт
                seeds = {
                    seed["id"]
                    for seed in catalog.seeds
                    if ref(seed.get("storageItem", "")) in wanted_items
                }
                growing = sum(ref(obj["item"]) in seeds for obj in state.objects)
                if seeds and left > growing:
                    tasks.append(QuestTask(seeds, left - growing))
    return tasks


def stuck_missions(state: State, catalog: Catalog, needs: Needs) -> set[str]:
    """Открытые задания, которые сейчас не закрыть: продукт для блюда ещё не посадить.

    Сажать под них долгую культуру незачем: награды не будет, а опыта с грядки меньше.
    Готовое на складе в счёт: если продуктов хватает, задание не безнадёжно.
    """
    stuck = set()
    for mission, progress in needs.active(state):
        for task in mission["tasks"]:
            done = progress.get(task["id"], {})
            if task.get("type") != "cook" or done.get("finished") or not task.get("item"):
                continue
            left = task.get("count", 0) - done.get("count", 0)
            for part in needs.recipe_for.get(ref(task["item"][0]), {}).get("ingridients", []):
                crop = ref(part["item"])
                seeds = [s for s in catalog.seeds if ref(s.get("storageItem", "")) == crop]
                short = state.storage.get(crop, 0) < part.get("count", 1) * left
                # смотрим только на уровень: нехватка монет временная
                if short and seeds and all(s.get("level", 0) > state.level for s in seeds):
                    stuck.add(mission["id"])
    return stuck


def recipe_tasks(state: State, catalog: Catalog, needs: Needs) -> list[QuestTask]:
    """Что посадить для блюд, которые просят сварить открытые задания.

    Если хоть один недостающий продукт сейчас не посадить (не тот уровень), блюдо
    пропускается целиком: остальные продукты только зря заняли бы грядки.
    """
    tasks: list[QuestTask] = []
    for mission, progress in needs.active(state):
        for task in mission["tasks"]:
            done = progress.get(task["id"], {})
            left = task.get("count", 0) - done.get("count", 0)
            if task.get("type") != "cook" or done.get("finished") or not task.get("item"):
                continue
            recipe = needs.recipe_for.get(ref(task["item"][0]), {})
            found: list[QuestTask] = []
            for part in recipe.get("ingridients", []):
                crop = ref(part["item"])
                seeds = {s["id"] for s in catalog.seeds if ref(s.get("storageItem", "")) == crop}
                growing = sum(ref(obj["item"]) in seeds for obj in state.objects)
                lack = part.get("count", 1) * left - state.storage.get(crop, 0) - growing
                if lack <= 0:
                    continue
                if not any(coin_priced(catalog.get(s), state, catalog) for s in seeds):
                    break
                found.append(QuestTask(seeds, lack))
            else:
                tasks += found
    return tasks


def wanted(tasks: list[QuestTask]) -> set[str]:
    return {item for task in tasks if task.left > 0 for item in task.items}


def bought(tasks: list[QuestTask], item_id: str) -> None:
    for task in tasks:
        if item_id in task.items:
            task.left -= 1


def achievement_bonus(state: State, catalog: Catalog) -> dict[str, float]:
    """Опыт из достижений на одну посадку семени: «посадить N» и «собрать N урожая».

    Награда достижения делится на число нужных действий, пока оно не выполнено. Так «Мак ×300
    за 600 опыта» добавляет маку 2 опыта за посадку, а «Тыквахелл ×100 за 350» тыкве 3,5.
    """
    bonus: dict[str, float] = {}
    for mission in state.missions:
        # в состоянии игры тип «achievement», в справочнике «achievementGameMission»
        if not mission.get("type", "").startswith("achievement") or mission.get("finished"):
            continue
        info = catalog.get(mission["item"])
        prizes = [p for block in info.get("achievementPrizes", []) for p in block.get("prizes", [])]
        xp = sum(p.get("count", 0) for p in prizes if ref(p.get("item", "")) == "XP")
        for task in info.get("tasks", []):
            done = mission.get("tasks", {}).get(task["id"], {})
            if done.get("finished") or not xp or done.get("count", 0) >= task.get("count", 0):
                continue
            items = {ref(item) for item in task.get("item", [])}
            by_crop = task.get("type") in ("pick", "sell")
            crops = [ref(catalog.get(o["item"]).get("storageItem", "")) for o in state.objects]
            sown = sum(crop in items for crop in crops) if by_crop else 0
            if done.get("count", 0) + sown >= task.get("count", 0):
                continue  # уже растёт достаточно
            for seed in catalog.seeds:
                if (task.get("type") == "buy" and seed["id"] in items) or (
                    by_crop and ref(seed.get("storageItem", "")) in items
                ):
                    bonus[seed["id"]] = bonus.get(seed["id"], 0) + xp / task["count"]
    return bonus


def choose_seed(
    state: State,
    catalog: Catalog,
    config: Config,
    budget: int,
    tasks: list[QuestTask] | None = None,
) -> Item | None:
    """Культура для посадки: заданная в настройках, нужная по заданию или лучшая по crop_goal."""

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

    bonus = achievement_bonus(state, catalog)

    def growth(seed: Item) -> tuple[float, float]:
        # опыт в час с грядки: xp культуры, HARVEST_XP за сам сбор и доля награды достижений;
        # при равном опыте то, что быстрее окупается, чтобы монеты не лежали в семенах
        gained = seed.get("xp", 0) + HARVEST_XP + bonus.get(seed["id"], 0)
        return gained * 3600 / seed["harvestTime"], profit(seed) / seed["buyCoins"]

    options = [seed for seed in catalog.seeds if allowed(seed)]
    if config.crop:
        return next((seed for seed in options if seed["id"] == config.crop), None)
    needed = wanted(tasks or [])
    for_quest = [seed for seed in options if seed["id"] in needed]
    if for_quest:
        # сначала задание, которому осталось меньше всего: короткие закрываются и открывают следующие

        def left(seed: Item) -> int:
            return min(t.left for t in tasks or [] if t.left > 0 and seed["id"] in t.items)

        return min(for_quest, key=lambda seed: (left(seed), -profit(seed)))
    paying = [seed for seed in options if profit(seed) > 0]
    return max(paying, key=growth if config.crop_goal == "xp" else profit, default=None)


def plan_gifts(state: State, config: Config) -> list[Event]:
    if not config.accept_gifts:
        return []
    return [
        {"type": "gift", "action": "applyGift", "gift": {"id": gift["id"]}} for gift in state.gifts
    ]


def plan_sales(
    storage: dict[str, int],
    catalog: Catalog,
    config: Config,
    reserve: dict[str, int] | None = None,
) -> tuple[list[Event], int]:
    """Продать урожай (и материалы, если разрешено). Возвращает действия и выручку.

    reserve: сколько чего нужно придержать для заданий.
    """
    events, income = [], 0
    reserve = reserve or {}
    for item_id, count in storage.items():
        is_crop = config.sell_crops and item_id in catalog.crops
        is_material = config.sell_materials and catalog.type_of(item_id) == "storageMaterial"
        extra = count - max(config.keep.get(item_id, 0), reserve.get(item_id, 0))
        price = catalog.price(item_id)
        if (is_crop or is_material) and extra > 0 and price > 0:
            events.append(item_event("sell", itemId=item_id, count=extra))
            income += extra * price
    return events, income


PLOT_TYPES = ("seed", "slag", "ground")
GROUND = "GROUND"


class Build:
    """Общий счёт одного цикла: монеты, номера новых объектов и уже занятые ими места."""

    def __init__(
        self,
        state: State,
        catalog: Catalog,
        config: Config,
        layout: Layout | None,
        needs: Needs | None = None,
    ):
        self.state, self.catalog, self.config, self.layout = state, catalog, config, layout
        self.needs = needs or Needs(catalog)
        self.budget = state.coins - config.coin_reserve
        stuck = frozenset(stuck_missions(state, catalog, self.needs))
        use_quests = config.quest_crops or config.quest_decor
        self.tasks = quest_tasks(state, catalog, stuck) if use_quests else []
        if config.quest_crops and config.cook:
            self.tasks += recipe_tasks(state, catalog, self.needs)
        self._next_id = max((obj["id"] for obj in state.objects), default=0) + 1
        self._placed: list[dict[str, Any]] = []

    def spots(
        self,
        item_id: str,
        anchor: tuple[int, int],
        step: int,
        held: list[dict[str, Any]] | None = None,
    ) -> list[tuple[int, int]]:
        if self.layout is None or self.state.location != "main":
            return []
        farm = replace(self.state, objects=[*self.state.objects, *self._placed, *(held or [])])
        return self.layout.free_spots(farm, item_id, anchor, step)

    def place(self, item_id: str, spot: tuple[int, int]) -> dict[str, Any]:
        """Купить предмет на свободное место. Возвращает новый объект и событие покупки."""
        obj = {"id": self._next_id, "item": f"@{item_id}", "x": spot[0], "y": spot[1]}
        self._next_id += 1
        self._placed.append(obj)
        self.budget -= self.catalog.get(item_id)["buyCoins"]
        return obj

    def buy_event(self, obj: dict[str, Any]) -> Event:
        return item_event("buy", objId=obj["id"], itemId=ref(obj["item"]), x=obj["x"], y=obj["y"])


def coin_priced(item: Item, state: State, catalog: Catalog) -> bool:
    """Можно купить за монеты прямо сейчас: на витрине, без зомбаксов, по уровню, не сезонное."""
    places = item.get("locations")
    return (
        catalog.sold(item.get("id", ""))
        and item.get("buyCoins", 0) > 0
        and not item.get("buyCash")
        and not item.get("buyReal")
        and item.get("level", 0) <= state.level
        and not item.get("startSellingDate")
        and not item.get("endSellingDate")
        and (not places or state.location in places)
    )


def held_places(build: Build, anchor: tuple[int, int]) -> list[dict[str, Any]]:
    """Места под постройки из настроек, которых ещё нет: грядки их не занимают."""
    owned = {ref(obj["item"]) for obj in build.state.objects}
    held: list[dict[str, Any]] = []
    for item_id in build.config.buildings if build.config.buy_buildings else []:
        spots = build.spots(item_id, anchor, 1, held) if item_id not in owned else []
        if spots:
            held.append({"id": 0, "item": f"@{item_id}", "x": spots[0][0], "y": spots[0][1]})
    return held


def plan_field(build: Build) -> list[Event]:
    """Собрать урожай, вскопать, продать, посадить, докупить грядки."""
    state, catalog, config = build.state, build.catalog, build.config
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

    reserve = build.needs.reserve(state) if config.quest_reserve else {}
    grown = {
        ref(s.get("storageItem", "")) for s in catalog.seeds if s.get("level", 0) <= state.level
    }
    # урожай, который сами ещё не вырастим (мухоморы, кактусы из коллекций), не продаём
    reserve |= {i: n for i, n in storage.items() if i in catalog.crops and i not in grown}
    sales, income = plan_sales(storage, catalog, config, reserve)
    events += sales
    build.budget += income
    tasks = build.tasks if config.quest_crops else []

    def seed_for(extra_cost: int = 0) -> Item | None:
        return choose_seed(state, catalog, config, build.budget - extra_cost, tasks)

    def plant(obj: dict[str, Any], seed: Item) -> None:
        build.budget -= seed["buyCoins"]
        bought(tasks, seed["id"])
        events.append(item_event("buy", itemId=seed["id"], objId=obj["id"], x=obj["x"], y=obj["y"]))

    for obj in free:
        seed = seed_for()
        if seed is None:
            return events
        plant(obj, seed)

    ground = catalog.get(GROUND)
    size = build.layout.size(GROUND) if build.layout else None
    count = config.max_plots - len(plots)
    if not config.expand or not plots or count <= 0 or not coin_priced(ground, state, catalog):
        return events
    if size is None or size[2] != size[3]:
        return events
    anchor = (plots[0]["x"], plots[0]["y"])  # новые грядки встают на сетку имеющихся
    held = held_places(build, anchor)
    for _ in range(count):
        # сначала сетка имеющихся грядок, потом любое свободное место
        free_spots = build.spots(GROUND, anchor, size[2], held) or build.spots(
            GROUND, anchor, 1, held
        )
        if not free_spots:
            break
        spot = free_spots[0]
        seed = seed_for(extra_cost=ground["buyCoins"])
        if seed is None:
            break
        obj = build.place(GROUND, spot)
        events.append(build.buy_event(obj))
        plant(obj, seed)
    return events


def plan_quest_decor(build: Build) -> list[Event]:
    """Купить украшения, которые просят задания. Ставит их подальше от грядок."""
    state, catalog = build.state, build.catalog
    events: list[Event] = []
    plots = [obj for obj in state.objects if catalog.type_of(obj["item"]) in PLOT_TYPES]
    if not build.config.quest_decor or not plots:
        return events
    anchor = (plots[0]["x"], plots[0]["y"])
    for task in build.tasks:
        options = [
            catalog.get(item)
            for item in sorted(task.items)
            if catalog.type_of(item) == "decoration"
            and coin_priced(catalog.get(item), state, catalog)
        ]
        if not options:
            continue
        item = min(options, key=lambda option: option["buyCoins"])
        while task.left > 0 and build.budget >= item["buyCoins"]:
            spots = build.spots(item["id"], anchor, step=1)
            if not spots:
                break
            events.append(build.buy_event(build.place(item["id"], spots[-1])))
            bought(build.tasks, item["id"])
    return events


def brain_cost(item: Item) -> int:
    """Сколько мозгов занимает работник: у поваров и пар это brainsCount, у остальных один."""
    kind = item.get("type", "")
    if "Grave" not in kind or item.get("haveBrains"):
        return 0
    return item.get("brainsCount") or (2 if kind.endswith("Double") else 1)


def plan_hire(build: Build) -> list[Event]:
    """Нанять одного работника за цикл, если есть свободный мозг, монеты и что добывать.

    Мозги, купленные на время, в счёт не идут: они кончатся, а работник останется.

    Берёт самого дешёвого дровосека или камнетёса за монеты: того, кого на ферме меньше.
    Ставит рядом с деревом или камнем, у которого ещё нет работника.
    """
    state, catalog = build.state, build.catalog
    if not build.config.hire_workers:
        return []
    used = sum(brain_cost(catalog.get(obj["item"])) for obj in state.objects)
    if state.brains - used < 1:
        return []
    taken = {obj["target"]["id"] for obj in state.objects if (obj.get("target") or {}).get("id")}
    options = []
    for worker_type, target_type in WORKERS.items():
        offers = [
            item
            for item in catalog.all()
            if item.get("type") == worker_type and coin_priced(item, state, catalog)
        ]
        team = [obj for obj in state.objects if catalog.type_of(obj["item"]) == worker_type]
        targets = [
            obj
            for obj in state.objects
            if catalog.type_of(obj["item"]) == target_type
            and obj.get("materialCount", 0) > 0
            and obj["id"] not in taken
        ]
        if offers and len(targets) > sum(not (obj.get("target") or {}).get("id") for obj in team):
            options.append((len(team), min(offers, key=lambda item: item["buyCoins"]), targets[0]))
    for _, item, target in sorted(options, key=lambda option: option[0]):
        if build.budget < item["buyCoins"]:
            continue
        spots = build.spots(item["id"], (target["x"], target["y"]), step=1)
        if spots:
            return [build.buy_event(build.place(item["id"], spots[0]))]
    return []


FREE_GIFTS = "FREE_GIFTS"
GIFT_BATCH = 20  # получателей в одном событии; клиент тоже шлёт пачками


def free_gift_item(state: State, catalog: Catalog, wanted: str) -> str | None:
    """Бесплатный подарок на сегодня: wanted, если он есть среди постоянных, иначе первый из них.

    Праздничные (с датами), ограниченные по числу и привязанные к заданию бот не выбирает.
    """
    options = [
        ref(entry["item"])
        for entry in catalog.get(FREE_GIFTS).get("freeGifts", [])
        if entry.get("level", 0) <= state.level
        and not any(entry.get(key) for key in ("startDate", "endDate", "limit", "mission"))
    ]
    if wanted in options:
        return wanted
    return options[0] if options else None


def plan_free_gifts(
    state: State,
    catalog: Catalog,
    config: Config,
    users: list[str],
    wishes: dict[str, list[str]] | None = None,
) -> list[Event]:
    """Подарить бесплатный подарок всем из users, кому сегодня ещё не дарили.

    wishes: списки желаний игроков. Если желаемое есть среди бесплатных, дарим его (ограниченное
    по числу, например шишки, в пределах limit), иначе обычный подарок. Со склада ничего не
    берётся. Одному игроку можно дарить раз в сутки (state.freeGiftUsers, blockedUntil).
    """
    if not config.free_gifts:
        return []
    usual = free_gift_item(state, catalog, config.free_gift)
    sent = [e for e in state.free_gift_users if e.get("blockedUntil", 0) > state.now]
    blocked = {entry.get("user") for entry in sent}
    todo = list(dict.fromkeys(user for user in users if user not in blocked))
    if usual is None or not todo:
        return []
    today = time.time() * 1000
    left: dict[str, float] = {}
    for entry in catalog.get(FREE_GIFTS).get("freeGifts", []):
        start, end = float(entry.get("startDate") or 0), float(entry.get("endDate") or 0)
        if entry.get("level", 0) > state.level or entry.get("mission"):
            continue
        if start <= today and (not end or today < end):
            used = sum(ref(e.get("item", "")) == ref(entry["item"]) for e in sent)
            left[ref(entry["item"])] = (entry.get("limit") or float("inf")) - used
    packs: dict[str, list[str]] = {}
    for user in todo:
        wanted = [item for item in (wishes or {}).get(user, []) if left.get(item, 0) > 0]
        gift = min(wanted, key=left.__getitem__, default=usual)  # редкое раздаём первым
        left[gift] = left.get(gift, 0) - 1
        packs.setdefault(gift, []).append(user)
    return [
        {
            "type": "gifts",
            "action": "sendFreeGifts",
            "itemId": gift,
            "userIds": group[start : start + GIFT_BATCH],
            "msg": config.gift_message,
        }
        for gift, group in packs.items()
        for start in range(0, len(group), GIFT_BATCH)
    ]


def plan_host(state: State, catalog: Catalog, me: str) -> tuple[list[Event], list[dict[str, Any]]]:
    """Принять подарки гостей в своих праздничных постройках.

    Возвращает действия и записи для книги гостей (user, count, cash): после приёма сервер
    убирает гостя из списка, поэтому записать его нужно до отправки. cash больше нуля значит,
    что гость потратил зомбаксы.
    """
    events, visits = [], []
    for obj in state.objects:
        kind = catalog.type_of(obj["item"])
        if kind not in ("halloweenTower", "newYearTree"):
            continue
        for guest in obj.get("users", []):
            if not guest.get("id") or guest["id"] == me:
                continue
            pack = catalog.get(guest.get("itemId", ""))
            count = guest.get("gift", {}).get("count") or pack.get("count") or 1
            visits.append({"user": guest["id"], "count": count, "cash": pack.get("buyCash", 0)})
            if kind == "halloweenTower":
                got = {"extraId": guest["id"], "itemId": guest.get("itemId")}
                events.append(item_event("trick", objId=obj["id"], **got))
            else:  # после приёма список сдвигается, поэтому всегда первый
                events.append(
                    {
                        "type": "newYearTree",
                        "action": "applyNewYearGift",
                        "objId": obj["id"],
                        "index": 0,
                    }
                )
        # уровень дворца стоит tts[уровень] пряников со склада
        item, level = catalog.get(obj["item"]), obj.get("level", 0)
        prices = item.get("tts", []) if kind == "halloweenTower" else []
        stock = state.storage.get(ref(item.get("material", "")), 0)
        if level < len(prices) and stock >= prices[level]:
            events.append(item_event("upgrade", objId=obj["id"]))
    return events, visits


def plan_upgrade(build: Build) -> list[Event]:
    """Улучшить одну постройку за цикл, если для следующего уровня всё есть.

    Материалы берутся со склада, монеты из общего бюджета цикла. Не тратит запас под задания
    (Needs.reserve) и не берёт ничего за зомбаксы.
    """
    state, catalog, config = build.state, build.catalog, build.config
    if not config.upgrade_buildings:
        return []
    keep = build.needs.reserve(state) if config.quest_reserve else {}
    for obj in state.objects:
        item = catalog.get(obj["item"])
        upgrades = item.get("upgrades") or []
        level = obj.get("level", 0)
        if level >= len(upgrades):  # постройки, а ещё пристани и мосты: они открывают острова
            continue
        need = {ref(m["item"]): m["count"] for m in upgrades[level].get("materials", [])}
        coins = need.pop("COINS", 0)
        if "CASH" in need or coins > build.budget:
            continue
        if all(state.storage.get(i, 0) - keep.get(i, 0) >= n for i, n in need.items()):
            build.budget -= coins
            return [item_event("upgrade", objId=obj["id"])]
    return []


def plan_buildings(build: Build) -> list[Event]:
    """Купить одну постройку за цикл: сначала то, что просит открытое задание, потом список
    из настроек (buildings).

    «Купить» засчитывается, только пока задание открыто, поэтому постройку, которую попросит
    купить ещё не открытое задание, бот заранее не берёт.
    """
    state, catalog, config = build.state, build.catalog, build.config
    if not config.buy_buildings:
        return []
    owned = {ref(obj["item"]) for obj in state.objects}
    quest, later = [], set()
    finished = {ref(m["item"]) for m in state.missions if m.get("finished")}
    active = {mission["id"]: progress for mission, progress in build.needs.active(state)}
    for mission_id, mission in build.needs.missions.items():
        for task in mission["tasks"]:
            names = [ref(i) for i in task.get("item", [])]
            if task.get("type") != "buy" or mission_id in finished:
                continue
            houses = [i for i in names if catalog.type_of(i) == "building"]
            if mission_id not in active:
                later.update(houses if len(names) <= 5 else [])
            elif not active[mission_id].get(task["id"], {}).get("finished"):
                quest += houses if len(names) <= 5 else []
    wish = [i for i in config.buildings if i not in owned and i not in later]
    plots = [obj for obj in state.objects if catalog.type_of(obj["item"]) in PLOT_TYPES]
    anchor = (plots[0]["x"], plots[0]["y"]) if plots else (0, 0)
    quest.sort(key=lambda i: catalog.get(i).get("buyCoins", 0))  # дешёвое задание закрываем раньше
    for item_id in [*quest, *wish]:
        item = catalog.get(item_id)
        if not coin_priced(item, state, catalog) or item["buyCoins"] > build.budget:
            continue
        spots = build.spots(item_id, anchor, step=1)
        if spots:
            return [build.buy_event(build.place(item_id, spots[0]))]
    return []


def plan_quest_gifts(
    state: State, catalog: Catalog, config: Config, needs: Needs, prefix: str
) -> list[Event]:
    """Подарить со склада то, что просят открытые задания «подари».

    Получатель — сосед-бот: заданию этого достаточно, а настоящих игроков бот не беспокоит.
    Зомбаксы и покупные подарки не тратятся: уходит только то, что уже лежит на складе.
    """
    if not config.quest_gifts or not config.neighbours:
        return []
    storage, events = dict(state.storage), []
    for mission, progress in needs.active(state):
        for task in mission["tasks"]:
            done = progress.get(task["id"], {})
            items = [ref(item) for item in task.get("item", [])]
            if task.get("type") != "sendGift" or done.get("finished") or len(items) != 1:
                continue
            left = task.get("count", 0) - done.get("count", 0)
            count = min(left, storage.get(items[0], 0))
            if count > 0:
                storage[items[0]] -= count
                gift = {"item": f"@{items[0]}", "count": 1, "msg": ""}
                gift["user"] = f"{prefix}.{config.neighbours[0]}"
                events += [{"type": "gift", "action": "sendGift", "gift": gift}] * count
    return events


def plan_wishlist(state: State, catalog: Catalog, config: Config) -> list[Event]:
    """Держать в списке желаний то, что сейчас полезнее всего получить от друзей.

    Сначала подарки, которые задания просят принять, потом материалы, которых не хватает
    на следующие улучшения. Берёт только постоянные бесплатные подарки: их друзья могут
    дарить каждый день. Отработавший бесплатный подарок заменяет, остальные занятые слоты
    не трогает: их мог поставить владелец.
    """
    if not config.wishlist or not state.wishlist:
        return []
    free = {
        ref(entry["item"])
        for entry in catalog.get(FREE_GIFTS).get("freeGifts", [])
        if not any(entry.get(key) for key in ("startDate", "endDate", "limit", "mission"))
    }
    wanted: list[str] = []
    for mission in state.missions:
        if mission.get("finished") or mission.get("disabled"):
            continue
        progress = mission.get("tasks", {})
        for task in catalog.get(mission["item"]).get("tasks", []):
            if task.get("type") == "applyGift" and not progress.get(task["id"], {}).get("finished"):
                wanted += [ref(item) for item in task.get("item", [])]
    lack = missing_parts(state, catalog)
    wanted += sorted(lack, key=lambda i: -lack[i])
    # один слот под редкую деталь, которой не хватает меньше всего: друг может подарить её
    # со своего склада (брёвна и камни добывают свои работники, их не просим)
    parts = {
        ref(part["item"])
        for obj in state.objects
        for upgrade in catalog.get(obj["item"]).get("upgrades") or []
        for part in upgrade.get("materials", [])
        if catalog.type_of(part["item"]) == "storage" and catalog.get(part["item"]).get("gift")
    } - free
    rare = sorted((i for i in lack if i in parts), key=lambda i: lack[i])[:1]
    best = [item for item in dict.fromkeys(wanted) if item in free]
    best = best[: len(state.wishlist) - len(rare)] + rare
    todo = [item for item in best if item not in state.wishlist]
    slots = [
        index
        for index, slot in enumerate(state.wishlist)
        if not slot or (slot in free | parts and slot not in best)
    ]
    slots.sort(key=lambda index: bool(state.wishlist[index]))  # сначала пустые
    return [
        {"type": "wishlist", "action": "add", "itemId": item, "index": index}
        for index, item in zip(slots, todo, strict=False)
    ]


def plan_collections(state: State, config: Config, needs: Needs) -> list[Event]:
    """Обменять коллекции: для открытого задания, остальные только с разрешения."""
    if not config.exchange_collections and not config.exchange_all_collections:
        return []
    return [
        item_event("collect", itemId=collection, count=count)
        for collection, count in needs.collection_plan(
            state, config.exchange_all_collections
        ).items()
    ]


def plan_bury(state: State, config: Config, prefix: str) -> list[Event]:
    """Закопать соседей-ботов в свободные слоты: каждый закопанный даёт мозг для работника.

    Настоящих игроков бот не закапывает.
    """
    if not config.bury_neighbours or not prefix:
        return []
    buried = {slot.get("user") for slot in state.bury_slots}
    free = [f"{prefix}.{name}" for name in config.neighbours if f"{prefix}.{name}" not in buried]
    events = []
    for index, slot in enumerate(state.bury_slots):
        if slot.get("enabled") and not slot.get("user") and free:
            events.append({"type": "bury", "action": "bury", "user": free.pop(0), "slot": index})
    return events


def plan_cleanup(state: State, catalog: Catalog, config: Config, needs: Needs) -> list[Event]:
    """Продать мусор с поля: дешёвые украшения. Удаление в игре и есть продажа, денег не стоит.

    Трогает только украшения с ценой продажи от 1 до junk_max_price монет. Не продаёт
    постройки, работников, грядки, всё из keep_objects и всё, что пригодится в заданиях:
    см. Needs.later. Задания «купить» не в счёт: им нужна покупка, а не предмет на поле.
    С keep_unbuyable не продаёт и то, что сейчас нельзя купить обратно за монеты: продажа
    возвращает десятую часть цены магазина, а часть украшений открывается на высоких уровнях.
    """
    if not config.sell_junk:
        return []
    protected = needs.later(state) | set(config.keep_objects)
    events = []
    for obj in state.objects:
        item = catalog.get(obj["item"])
        price = item.get("sellCoins") or 0
        if item.get("type") != "decoration" or item["id"] in protected:
            continue
        if config.keep_unbuyable and not coin_priced(item, state, catalog):
            continue  # обратно не купить: не продаётся за монеты или уровень ещё не тот
        if 0 < price <= config.junk_max_price:
            events.append(item_event("sell", objId=obj["id"]))
    return events


def plan_daily_bonus(state: State, config: Config) -> list[Event]:
    if not config.daily_bonus or state.daily_from is None or state.daily_from > state.now:
        return []
    return [{"type": "dailyBonus", "action": "play"}]


def plan_workers(state: State, catalog: Catalog) -> list[Event]:
    """Забрать добытое и отправить свободных работников за материалом.

    Время работы от расстояния не зависит, поэтому цель та, где осталось меньше всего:
    срубленное до основания дерево или камень засчитывается достижениям, оставляет сундук
    и освобождает место.
    """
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
                    obj["materialCount"],
                    obj["id"] != own,
                    hypot(obj["x"] - grave["x"], obj["y"] - grave["y"]),
                ),
            )
            busy.add(target["id"])
            events.append(item_event("gain", objId=grave["id"], extraId=target["id"]))
    return events


def plan_own_boxes(state: State, catalog: Catalog) -> list[Event]:
    """Открыть сундуки на своей ферме: они остаются от срубленных деревьев и камней."""
    return [
        item_event("pick", objId=obj["id"])
        for obj in state.objects
        if catalog.type_of(obj["item"]) == "pickupBox"
    ]


COOK_QUEUE = 2  # сколько блюд сервер держит в очереди сверх текущего


def missing_parts(state: State, catalog: Catalog) -> dict[str, int]:
    """Чего и сколько не хватает на следующие улучшения построек, пристаней и мостов."""
    need: dict[str, int] = {}
    for obj in state.objects:
        upgrades, level = catalog.get(obj["item"]).get("upgrades") or [], obj.get("level", 0)
        for part in upgrades[level].get("materials", []) if level < len(upgrades) else []:
            need[ref(part["item"])] = need.get(ref(part["item"]), 0) + part["count"]
    for money in ("COINS", "CASH"):
        need.pop(money, None)
    lack = {item: count - state.storage.get(item, 0) for item, count in need.items()}
    return {item: count for item, count in lack.items() if count > 0}


def part_chain(state: State, catalog: Catalog, needs: Needs) -> tuple[dict[str, int], set[str]]:
    """Как получить недостающие детали своими силами: (блюда, которые сварить; коллекции).

    Деталь может делаться в своей постройке из блюда, блюдо из редких продуктов, а продукты
    дают в обмен на коллекции. Пример: зелёная краска, текила, мухоморы и кактусы.
    """
    lack = missing_parts(state, catalog)
    dishes: dict[str, int] = {}
    queue = list(lack.items())
    seen = set(lack)
    while queue:
        item, count = queue.pop()
        recipe = needs.recipe_for.get(item)
        sources = [(p["item"], p.get("count", 1)) for p in recipe["ingridients"]] if recipe else []
        if recipe:
            dishes[item] = count
        for obj in state.objects:
            for craft in catalog.get(obj["item"]).get("crafts") or []:
                ready = obj.get("level", 0) >= craft.get("level", 0) and not craft.get("delayTime")
                if ready and ref(craft.get("result", "")) == item:
                    sources += [(m["item"], m["count"]) for m in craft.get("materials", [])]
        for part, each in sources:
            left = each * count - state.storage.get(ref(part), 0)
            if left > 0 and ref(part) not in seen and ref(part) not in ("COINS", "CASH"):
                seen.add(ref(part))
                queue.append((ref(part), left))
    chosen = {
        c["id"]
        for c in catalog.collections
        if any(ref(p.get("item", "")) in seen for p in c.get("prizes", []))
    }
    return dishes, chosen


def plan_cooks(state: State, catalog: Catalog, config: Config, needs: Needs) -> list[Event]:
    """Забрать готовые блюда и поставить в очередь нужные заданиям и деталям построек."""
    if not config.cook:
        return []
    events: list[Event] = []
    storage = dict(state.storage)
    graves = [obj for obj in state.objects if catalog.type_of(obj["item"]) == "cookGrave"]
    coming: dict[str, int] = {}  # блюда, которые уже варятся или ждут очереди
    for grave in graves:
        for recipe in [grave.get("currentRecipe"), *grave.get("pendingRecipes", [])]:
            if recipe:
                coming[ref(recipe)] = coming.get(ref(recipe), 0) + 1
    orders: list[tuple[Item, int]] = []
    for mission, progress in needs.active(state):
        for task in mission["tasks"]:
            done = progress.get(task["id"], {})
            if task.get("type") != "cook" or done.get("finished") or not task.get("item"):
                continue
            recipe = needs.recipe_for.get(ref(task["item"][0]))
            if recipe:
                left = task.get("count", 0) - done.get("count", 0) - coming.get(recipe["id"], 0)
                orders.append((recipe, left))
    for dish, count in part_chain(state, catalog, needs)[0].items():
        recipe = needs.recipe_for[dish]
        orders.append((recipe, count - coming.get(recipe["id"], 0)))
    for grave in graves:
        for dish in grave.get("materials", []):
            events.append(item_event("pick", objId=grave["id"], itemId=ref(dish)))
        queued = len(grave.get("pendingRecipes", []))
        added = 0
        for index, (recipe, left) in enumerate(orders):
            parts = {ref(p["item"]): p.get("count", 1) for p in recipe.get("ingridients", [])}
            while (
                left > 0
                and queued + added < COOK_QUEUE
                and all(storage.get(item, 0) >= count for item, count in parts.items())
            ):
                for item, count in parts.items():
                    storage[item] -= count
                events.append(
                    item_event(
                        "cook", objId=grave["id"], itemId=recipe["id"], extraId=None, repeat=False
                    )
                )
                left -= 1
                added += 1
            orders[index] = (recipe, left)
        # очередь сама не начинается: поваров надо поднять
        if not grave.get("isUp") and queued + added:
            events.append(item_event("start", objId=grave["id"]))
    return events


def plan_crafts(build: Build) -> list[Event]:
    """Изготовить в своих постройках то, что просят открытые задания «создай».

    Засчитывается само изготовление, поэтому запас готового на складе не в счёт.
    """
    state, catalog, config = build.state, build.catalog, build.config
    if not config.craft:
        return []
    storage = dict(state.storage)
    events: list[Event] = []
    for mission, progress in build.needs.active(state):
        for task in mission["tasks"]:
            done = progress.get(task["id"], {})
            left = task.get("count", 0) - done.get("count", 0)
            if task.get("type") != "craftItem" or done.get("finished"):
                continue
            wanted_items = {ref(item) for item in task.get("item", [])}
            for obj in state.objects:
                for craft in catalog.get(obj["item"]).get("crafts") or []:
                    if ref(craft.get("result", "")) not in wanted_items:
                        continue
                    if obj.get("level", 0) < craft.get("level", 0) or craft.get("delayTime"):
                        continue
                    need = {ref(m["item"]): m["count"] for m in craft.get("materials", [])}
                    coins = need.pop("COINS", 0)
                    while (
                        left > 0
                        and "CASH" not in need
                        and coins <= build.budget
                        and all(storage.get(i, 0) >= n for i, n in need.items())
                    ):
                        for i, n in need.items():
                            storage[i] -= n
                        build.budget -= coins
                        left -= craft.get("resultCount") or 1
                        events.append(item_event("craft", objId=obj["id"], itemId=craft["id"]))
    return events + upgrade_parts(build, storage)


def upgrade_parts(build: Build, storage: dict[str, int]) -> list[Event]:
    """Сделать в своих постройках детали, которых не хватает на следующие улучшения.

    На детали идёт только то, что само не нужно ни улучшениям, ни заданиям.
    """
    state, catalog = build.state, build.catalog
    keep = dict(build.needs.reserve(state))
    needed: dict[str, int] = {}
    for obj in state.objects:
        upgrades = catalog.get(obj["item"]).get("upgrades") or []
        level = obj.get("level", 0)
        for part in upgrades[level].get("materials", []) if level < len(upgrades) else []:
            needed[ref(part["item"])] = needed.get(ref(part["item"]), 0) + part["count"]
    needed.pop("COINS", None)
    for item, count in needed.items():
        keep[item] = keep.get(item, 0) + count
    events: list[Event] = []
    for obj in state.objects:
        for craft in catalog.get(obj["item"]).get("crafts") or []:
            result = ref(craft.get("result", ""))
            if obj.get("level", 0) < craft.get("level", 0) or craft.get("delayTime"):
                continue
            need = {ref(m["item"]): m["count"] for m in craft.get("materials", [])}
            coins = need.pop("COINS", 0)
            while (
                storage.get(result, 0) < needed.get(result, 0)
                and "CASH" not in need
                and coins <= build.budget
                and all(storage.get(i, 0) - keep.get(i, 0) >= n for i, n in need.items())
            ):
                for i, n in need.items():
                    storage[i] -= n
                build.budget -= coins
                storage[result] = storage.get(result, 0) + (craft.get("resultCount") or 1)
                events.append(item_event("craft", objId=obj["id"], itemId=craft["id"]))
    return events


DIG_TYPES = ("woodTree", "stone", "decoration")
# Где копать: под постройками и украшениями лежат коллекции (у каждой свои места), секретный
# клад закапывается под случайный объект. Деревья и камни идут последними.
DIG_PRIORITY = {"building": 0, "decoration": 1, "woodTree": 3, "stone": 3}


DIG_SPOTS: dict[str, list[str]] = json.loads(
    resources.files("autozf").joinpath("data/dig_spots.json").read_text(encoding="utf-8")
)
GENERIC_SPOTS = {"деревья": "woodTree", "камни": "stone", "грядки": "seed"}


def _norm(text: str) -> str:
    return " ".join(text.lower().replace("ё", "е").replace("коллекция", "").split())


def dig_tips(catalog: Catalog, collections: Iterable[str]) -> tuple[list[str], set[str]]:
    """Подсказки игроков, где копать нужные коллекции: начала названий объектов и типы."""
    names: list[str] = []
    kinds: set[str] = set()
    for collection in collections:
        for spot in DIG_SPOTS.get(_norm(catalog.get(collection).get("name", "")), []):
            if spot in GENERIC_SPOTS:
                kinds.add(GENERIC_SPOTS[spot])
            else:
                names.append(_norm(spot))
    return names, kinds


DIG_AVERAGE = 5.0  # средний балл копки: 99 копок 22.12.2026 дали 316 опыта, 5048 монет, 57 находок


def dig_value(stats: dict[str, Any] | None, wanted: set[str]) -> float:
    """Чего ждать от копки под предметом по прошлым копкам: нужные коллекции, опыт, монеты.

    Две воображаемые средние копки сглаживают случайность и дают неизвестному предмету
    средний балл, чтобы бот его тоже пробовал.
    """
    stats = stats or {}
    found = stats.get("items", {})
    hits = sum(count for item, count in found.items() if item in wanted)
    total = 10 * hits + stats.get("xp", 0) + stats.get("coins", 0) / 50 + sum(found.values())
    return (total + 2 * DIG_AVERAGE) / (stats.get("tries", 0) + 2)


def record_dig(stats: dict[str, Any], item: str, pickups: list[dict[str, Any]]) -> None:
    """Запомнить, что выпало при копке под предметом item."""
    entry = stats.setdefault(item, {"tries": 0, "coins": 0, "xp": 0, "items": {}})
    entry["tries"] += 1
    for pickup in pickups:
        kind, count = pickup.get("type"), pickup.get("count", 1)
        if kind in ("coins", "xp"):
            entry[kind] += count
        else:
            name = ref(str(pickup.get("item") or pickup.get("id") or kind))
            entry["items"][name] = entry["items"].get(name, 0) + count


def is_free(item: Item) -> bool:
    paid = any(item.get(key) for key in ("buyCash", "buyCoins", "buyReal", "originalBuyReal"))
    return bool(item) and not paid and not item.get("disabled")


def knockers(state: State, me: str) -> list[str]:
    """Кто отметился в наших праздничных постройках (`users`): к ним стоит постучать в ответ."""
    guests = (guest.get("id") for obj in state.objects for guest in obj.get("users", []))
    return list(dict.fromkeys(user for user in guests if user and user != me))


def has_full_tree(farm: dict[str, Any], catalog: Catalog, me: str) -> bool:
    """Есть ли в гостях пряничная ёлка, под которой нет места и нашего подарка."""
    for obj in farm.get("gameObjects", []):
        item = catalog.get(obj["item"])
        guests = [guest.get("id") for guest in obj.get("users", [])]
        places = item.get("placesCount", 0)
        tree = item.get("type") == "newYearTree" and places > 0
        if tree and len(guests) >= places and me not in guests:
            return True
    return False


def plan_visit(
    farm: dict[str, Any],
    catalog: Catalog,
    config: Config,
    digs: int,
    me: str = "",
    done: frozenset[str] = frozenset(),
    fertilized: bool = False,
    dig_stats: dict[str, Any] | None = None,
    wanted: frozenset[str] = frozenset(),
    collections: frozenset[str] = frozenset(),
) -> list[Event]:
    """Что сделать в гостях: сундуки, клады, бесплатные подарки, удобрение плодовых деревьев.

    done: номера ёлок и наборы, которые этому игроку уже дарили (из своего состояния).
    fertilized: этому игроку сегодня уже удобряли дерево.
    dig_stats, wanted: что раньше выпадало под предметами и какие предметы коллекций нужны;
    места копки упорядочены по ожидаемой добыче, постройки и украшения чуть впереди.
    collections: коллекции, которые просят открытые задания; объекты, под которыми их
    по опыту игроков находят (data/dig_spots.json), получают прибавку.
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
        stats = dig_stats or {}
        candidates = [obj for obj in objects if catalog.type_of(obj["item"]) in DIG_PRIORITY]

        names, kinds = dig_tips(catalog, collections)

        def value(obj: dict[str, Any]) -> float:
            item = ref(obj["item"])
            kind = catalog.type_of(item)
            tipped = any(_norm(catalog.get(item).get("name", "")).startswith(n) for n in names)
            tip = 4.0 if tipped else 0.5 if kind in kinds else 0.0
            return dig_value(stats.get(item), set(wanted)) + tip - DIG_PRIORITY[kind]

        # второй такой же предмет у того же друга чуть менее интересен, чем новый
        seen: dict[str, int] = {}
        scored = []
        for obj in candidates:
            repeat = seen.get(obj["item"], 0)
            seen[obj["item"]] = repeat + 1
            scored.append((value(obj) - repeat, -len(scored), obj))
        spots = [obj for _, _, obj in sorted(scored, key=lambda s: s[:2], reverse=True)]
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
            # в записях сервера набор, а с 25.12.2026 предмет из него
            if (
                pack and not {pack, ref(item["material"])} & used
            ):  # один бесплатный набор каждого вида на игрока
                used.add(pack)
                events.append(item_event("remoteTrickTreating", objId=obj["id"], itemId=pack))
    # удобрить одно неудобренное плодовое дерево: дерево сервер выбирает сам
    if (
        config.fertilize_trees
        and not fertilized
        and any(o.get("fertilized") is False for o in objects)
    ):
        events.append({"type": "item", "action": "remoteFertilizeFruitTree"})
    return events


def plan(
    state: State,
    catalog: Catalog,
    config: Config,
    layout: Layout | None = None,
    needs: Needs | None = None,
) -> list[Event]:
    needs = needs or Needs(catalog)
    build = Build(state, catalog, config, layout, needs)
    return (
        plan_gifts(state, config)
        + plan_daily_bonus(state, config)
        + plan_field(build)
        + plan_quest_decor(build)
        + plan_hire(build)
        + plan_upgrade(build)
        + plan_buildings(build)
        + plan_crafts(build)
        + plan_cooks(state, catalog, config, needs)
        + plan_workers(state, catalog)
        + plan_own_boxes(state, catalog)
        + plan_collections(state, config, needs)
        + plan_cleanup(state, catalog, config, needs)
        + plan_wishlist(state, catalog, config)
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
