"""Что пригодится в заданиях: чего нельзя продавать, удалять и обменивать раньше времени.

Правила выведены из справочника игры (881 задание):

- «купить» считает покупки, а не то, что уже стоит на поле, поэтому покупные задания
  ничего не защищают;
- задания любого другого вида (перенести на остров, продать, подарить, отдать, сварить,
  обменять коллекцию) считают действие в тот момент, когда задание открыто. Значит,
  предмет надо сохранить до этого момента.
"""

from __future__ import annotations

from typing import Any

from .state import Catalog, State, ref

# Поля справочника, где предмет что-то расходует или требует: материалы улучшений, ремёсел и
# поездок, продукты рецептов, плата за игру, условия и то, что постройка заменяет собой.
INPUT_KEYS = {
    "materials",
    "ingridients",
    "buyItem",
    "playCost",
    "required",
    "requirements",
    "source",
}
SACRED = {
    "C_29",
    "C_42",
    "C_48",
    "C_51",
}  # Хэллоуин, Изумрудная, палача, Временная: не меняем никогда
MAX_ALTERNATIVES = 5  # «продай любое из…»: при длинном списке запас не держим


def refs(value: Any, found: set[str] | None = None) -> set[str]:
    """Все ссылки вида @ID внутри значения."""
    found = set() if found is None else found
    if isinstance(value, str):
        if value.startswith("@"):
            found.add(value[1:])
    elif isinstance(value, list):
        for part in value:
            refs(part, found)
    elif isinstance(value, dict):
        for part in value.values():
            refs(part, found)
    return found


def inputs(value: Any, found: set[str]) -> None:
    """Ссылки, стоящие внутри полей из INPUT_KEYS."""
    if isinstance(value, list):
        for part in value:
            inputs(part, found)
    elif isinstance(value, dict):
        for key, part in value.items():
            if key in INPUT_KEYS:
                refs(part, found)
            else:
                inputs(part, found)


class Needs:
    """Сводка по справочнику: считается один раз при запуске."""

    def __init__(self, catalog: Catalog) -> None:
        self.catalog = catalog
        self.missions = {item["id"]: item for item in catalog.all() if "tasks" in item}
        self.by_mission = {
            mission_id: refs([task for task in mission["tasks"] if task.get("type") != "buy"])
            for mission_id, mission in self.missions.items()
        }
        self.static: set[str] = set()  # что расходуется вне заданий: рецепты, улучшения, поездки
        for item in catalog.all():
            if "tasks" not in item:
                inputs(item, self.static)
        self.recipe_for = {
            ref(item["result"]): item
            for item in catalog.all()
            if item.get("type") == "recipe" and item.get("result")
        }

    def _finished(self, state: State) -> set[str]:
        return {ref(m["item"]) for m in state.missions if m.get("finished")}

    def active(self, state: State) -> list[tuple[dict[str, Any], dict[str, Any]]]:
        """Открытые задания: пары (задание из справочника, его прогресс)."""
        return [
            (self.missions[ref(m["item"])], m.get("tasks", {}))
            for m in state.missions
            if m.get("type") == "gameMission"
            and not m.get("finished")
            and not m.get("disabled")
            and ref(m["item"]) in self.missions
        ]

    def later(self, state: State) -> set[str]:
        """Всё, что упомянуто в незавершённых заданиях (кроме «купить») и вне заданий."""
        finished = self._finished(state)
        found = set(self.static)
        for mission_id, items in self.by_mission.items():
            if mission_id not in finished:
                found |= items
        return found

    def soon(self, state: State) -> set[str]:
        """Что просят открытые задания и те, что откроются сразу за ними."""
        found: set[str] = set()
        for mission, _ in self.active(state):
            for mission_id in (mission["id"], *mission.get("open", [])):
                found |= set(self.by_mission.get(ref(mission_id), ()))
        return found

    def wanted_collections(self, state: State, only_open: bool = False) -> set[str]:
        """Коллекции, которые просят обменять открытые задания или все незавершённые."""
        finished = self._finished(state)
        opened = {mission["id"] for mission, _ in self.active(state)}
        return {
            ref(collection)
            for mission_id, mission in self.missions.items()
            if (mission_id in opened if only_open else mission_id not in finished)
            for task in mission["tasks"]
            if task.get("type") == "collect"
            for collection in task.get("item", [])
        }

    def wanted_collection_items(self, state: State) -> set[str]:
        """Предметы коллекций, которые понадобятся незавершённым заданиям: их и ищем лопатой."""
        return {
            ref(item)
            for collection in self.wanted_collections(state)
            for item in self.catalog.get(collection).get("items", [])
        }

    def collection_plan(self, state: State, everything: bool = False) -> dict[str, int]:
        """Какие коллекции и сколько раз можно обменять сейчас без потерь для заданий.

        Обмен засчитывается, только пока открыто задание «собери коллекцию». Поэтому
        меняем ровно столько, сколько просит открытое задание, а коллекции, которые
        попросят сразу следом, не трогаем. Остальные меняем, только если разрешено
        (everything), а четыре коллекции из SACRED не меняем никогда.
        """
        have = {
            c["id"]: min((state.collection.get(ref(p), 0) for p in c.get("items", [])), default=0)
            for c in self.catalog.collections
            if c["id"] not in SACRED
        }
        plan: dict[str, int] = {}
        for mission, progress in self.active(state):
            for task in mission["tasks"]:
                done = progress.get(task["id"], {})
                left = task.get("count", 0) - done.get("count", 0)
                if task.get("type") != "collect" or done.get("finished"):
                    continue
                for item in task.get("item", []):
                    count = min(left, have.get(ref(item), 0) - plan.get(ref(item), 0))
                    if count > 0:
                        plan[ref(item)] = plan.get(ref(item), 0) + count
                        left -= count
        if not everything:
            return plan
        soon = self.soon(state)
        for collection in self.catalog.collections:
            parts = {collection["id"], *(ref(p) for p in collection.get("items", []))}
            if not parts & soon and have.get(collection["id"], 0) > 0:
                plan[collection["id"]] = have[collection["id"]]
        return plan

    def reserve(self, state: State) -> dict[str, int]:
        """Сколько чего держать на складе для открытых заданий и тех, что откроются следом."""
        keep: dict[str, int] = {}

        def hold(item: str, count: int) -> None:
            keep[ref(item)] = max(keep.get(ref(item), 0), count)

        def scan(mission: dict[str, Any], progress: dict[str, Any], is_open: bool) -> None:
            for task in mission["tasks"]:
                done = progress.get(task["id"], {})
                left = task.get("count", 0) - done.get("count", 0)
                items = task.get("item", [])
                if done.get("finished") or left <= 0 or not items:
                    continue
                kind = task.get("type")
                if kind == "cook":  # нужны продукты по рецепту
                    recipe = self.recipe_for.get(ref(items[0]), {})
                    for part in recipe.get("ingridients", []):
                        hold(part["item"], part.get("count", 1) * left)
                elif kind in ("giveItems", "sendGift", "removeStorageItems") and len(items) == 1:
                    hold(items[0], left)
                elif kind == "sell" and not is_open and len(items) <= MAX_ALTERNATIVES:
                    for item in items:  # продажа засчитается, когда задание откроется
                        hold(item, left)

        opened_next: set[str] = set()
        for mission, progress in self.active(state):
            scan(mission, progress, is_open=True)
            opened_next.update(mission.get("open", []))
        for mission_id in opened_next:
            if mission_id in self.missions:
                scan(self.missions[mission_id], {}, is_open=False)
        return keep
