"""Решения бота. Чистые функции: состояние на входе, список действий на выходе."""

from __future__ import annotations

import json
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


def quest_tasks(state: State, catalog: Catalog) -> list[QuestTask]:
    """Что осталось купить или посадить по открытым заданиям (достижения не в счёт)."""
    tasks = []
    for mission in state.missions:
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
        if mission.get("type") != "achievementGameMission" or mission.get("finished"):
            continue
        info = catalog.get(mission["item"])
        prizes = [p for block in info.get("achievementPrizes", []) for p in block.get("prizes", [])]
        xp = sum(p.get("count", 0) for p in prizes if ref(p.get("item", "")) == "XP")
        for task in info.get("tasks", []):
            done = mission.get("tasks", {}).get(task["id"], {})
            if done.get("finished") or not xp or done.get("count", 0) >= task.get("count", 0):
                continue
            items = {ref(item) for item in task.get("item", [])}
            for seed in catalog.seeds:
                if (task.get("type") == "buy" and seed["id"] in items) or (
                    task.get("type") == "pick" and ref(seed.get("storageItem", "")) in items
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
        self.tasks = quest_tasks(state, catalog) if config.quest_crops or config.quest_decor else []
        self._next_id = max((obj["id"] for obj in state.objects), default=0) + 1
        self._placed: list[dict[str, Any]] = []

    def spots(self, item_id: str, anchor: tuple[int, int], step: int) -> list[tuple[int, int]]:
        if self.layout is None or self.state.location != "main":
            return []
        farm = replace(self.state, objects=[*self.state.objects, *self._placed])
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


def coin_priced(item: Item, state: State) -> bool:
    """Можно купить за монеты прямо сейчас: без зомбаксов, по уровню, не сезонное."""
    places = item.get("locations")
    return (
        item.get("buyCoins", 0) > 0
        and not item.get("buyCash")
        and not item.get("buyReal")
        and item.get("level", 0) <= state.level
        and not item.get("startSellingDate")
        and not item.get("endSellingDate")
        and (not places or state.location in places)
    )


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
    if not config.expand or not plots or count <= 0 or not coin_priced(ground, state):
        return events
    if size is None or size[2] != size[3]:
        return events
    anchor = (plots[0]["x"], plots[0]["y"])  # новые грядки встают на сетку имеющихся
    for spot in build.spots(GROUND, anchor, step=size[2])[:count]:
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
            if catalog.type_of(item) == "decoration" and coin_priced(catalog.get(item), state)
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
            if item.get("type") == worker_type and coin_priced(item, state)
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
    state: State, catalog: Catalog, config: Config, users: list[str]
) -> list[Event]:
    """Подарить бесплатный подарок всем из users, кому сегодня ещё не дарили.

    Подарок бесплатный и со склада ничего не берёт. Одному игроку можно дарить раз в сутки:
    сервер записывает его в state.freeGiftUsers с blockedUntil.
    """
    if not config.free_gifts:
        return []
    gift = free_gift_item(state, catalog, config.free_gift)
    blocked = {
        entry.get("user")
        for entry in state.free_gift_users
        if entry.get("blockedUntil", 0) > state.now
    }
    todo = list(dict.fromkeys(user for user in users if user not in blocked))
    if gift is None or not todo:
        return []
    return [
        {
            "type": "gifts",
            "action": "sendFreeGifts",
            "itemId": gift,
            "userIds": todo[start : start + GIFT_BATCH],
            "msg": "",
        }
        for start in range(0, len(todo), GIFT_BATCH)
    ]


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
        if item.get("type") != "building" or level >= len(upgrades):
            continue
        need = {ref(m["item"]): m["count"] for m in upgrades[level].get("materials", [])}
        coins = need.pop("COINS", 0)
        if "CASH" in need or coins > build.budget:
            continue
        if all(state.storage.get(i, 0) - keep.get(i, 0) >= n for i, n in need.items()):
            build.budget -= coins
            return [item_event("upgrade", objId=obj["id"])]
    return []


def plan_wishlist(state: State, catalog: Catalog, config: Config) -> list[Event]:
    """Заполнить пустые слоты списка желаний подарками, которые задания просят принять.

    Берёт только постоянные бесплатные подарки: их друзья могут дарить каждый день. Занятые
    слоты не трогает: их мог поставить владелец.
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
            done = progress.get(task["id"], {})
            if task.get("type") != "applyGift" or done.get("finished"):
                continue
            for item in map(ref, task.get("item", [])):
                if item in free and item not in wanted and item not in state.wishlist:
                    wanted.append(item)
    empty = [index for index, slot in enumerate(state.wishlist) if not slot]
    return [
        {"type": "wishlist", "action": "add", "itemId": item, "index": index}
        for index, item in zip(empty, wanted, strict=False)
    ]


def plan_collections(state: State, config: Config, needs: Needs) -> list[Event]:
    """Обменять коллекции: только те, что засчитаются открытому заданию или никому не нужны."""
    if not config.exchange_collections:
        return []
    return [
        item_event("collect", itemId=collection, count=count)
        for collection, count in needs.collection_plan(state).items()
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
        if config.keep_unbuyable and not coin_priced(item, state):
            continue  # обратно не купить: не продаётся за монеты или уровень ещё не тот
        if 0 < price <= config.junk_max_price:
            events.append(item_event("sell", objId=obj["id"]))
    return events


def plan_daily_bonus(state: State, config: Config) -> list[Event]:
    if not config.daily_bonus or state.daily_from is None or state.daily_from > state.now:
        return []
    return [{"type": "dailyBonus", "action": "play"}]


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
# Где копать: под постройками и украшениями лежат коллекции (у каждой свои места), секретный
# клад закапывается под случайный объект. Деревья и камни идут последними.
DIG_PRIORITY = {"building": 0, "decoration": 1, "woodTree": 2, "stone": 2}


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


def dig_value(stats: dict[str, Any] | None, wanted: set[str]) -> float:
    """Чего ждать от копки под предметом по прошлым копкам: нужные коллекции и опыт.

    Неизвестный предмет получает средний балл, чтобы бот его тоже пробовал.
    """
    if not stats or not stats.get("tries"):
        return 1.0
    hits = sum(count for item, count in stats.get("items", {}).items() if item in wanted)
    return (10 * hits + stats.get("xp", 0) / 5 + len(stats.get("items", {}))) / stats["tries"]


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
    копать бот идёт под постройки и украшения разных видов, лучшие по прошлым копкам первыми.
    collections: нужные заданиям коллекции; объекты, под которыми их по опыту игроков
    находят (data/dig_spots.json), идут самыми первыми.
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

        def rank(obj: dict[str, Any]) -> tuple[int, int, float]:
            item = ref(obj["item"])
            kind = catalog.type_of(item)
            tipped = any(_norm(catalog.get(item).get("name", "")).startswith(n) for n in names)
            value = dig_value(stats.get(item), set(wanted)) + (0.5 if kind in kinds else 0)
            return (0 if tipped else 1), DIG_PRIORITY[kind], -value

        spots, seen = [], set()
        for obj in sorted(
            candidates, key=rank
        ):  # сначала по одной постройке и украшению каждого вида
            if DIG_PRIORITY[catalog.type_of(obj["item"])] < 2 and obj["item"] not in seen:
                seen.add(obj["item"])
                spots.append(obj)
        spots += [obj for obj in sorted(candidates, key=rank) if obj not in spots]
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
        + plan_workers(state, catalog)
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
