from __future__ import annotations

import tomllib
from dataclasses import dataclass, field, fields
from pathlib import Path

RPS_LIMIT = 10.0  # условие разрешения администрации от 21.12.2026
FRIENDS_PER_MINUTE_LIMIT = 10.0  # не больше 10 заявок в друзья в минуту


@dataclass
class Config:
    user_agent: str = ""  # пусто: бот называет себя (auth.USER_AGENT)
    max_rps: float = 2.0
    min_sleep: float = 60
    max_sleep: float = 1800
    accept_gifts: bool = True
    sell_crops: bool = True
    sell_materials: bool = False
    coin_reserve: int = 0
    crop: str | None = None
    crop_goal: str = "xp"  # что растить, когда заданиям ничего не нужно: "xp" или "coins"
    keep: dict[str, int] = field(default_factory=dict)
    quest_crops: bool = True
    quest_decor: bool = True
    quest_reserve: bool = True  # не продавать то, что нужно открытым и следующим заданиям
    exchange_collections: bool = True  # только для открытого задания
    exchange_all_collections: bool = False  # любые, на усмотрение бота
    daily_bonus: bool = True
    bury_neighbours: bool = True
    hire_workers: bool = True  # нанимать дровосеков и камнетёсов, пока есть свободные мозги
    free_gifts: bool = True  # раз в сутки дарить друзьям и соседям бесплатный подарок
    free_gift: str = "CR_44"  # что дарить («Мир»); если его нет в списке бесплатных, первое оттуда
    gift_message: str = ""  # подпись к бесплатным подаркам
    accept_guests: bool = True  # принимать подарки гостей и вести книгу гостей
    quest_gifts: bool = True  # дарить соседям-ботам со склада то, что просят подарить задания
    cook: bool = True  # варить блюда, которые просят открытые задания
    craft: bool = True  # изготавливать в постройках то, что просят открытые задания
    buy_buildings: bool = True  # покупать постройки для открытых заданий и из списка buildings
    buildings: list[str] = field(default_factory=lambda: ["B_LIGHTHOUSE", "B_MILL", "B_PYRAMID"])
    upgrade_buildings: bool = True  # улучшать постройки, когда всё нужное есть на складе
    wishlist: bool = True  # ставить в пустые слоты желаний бесплатные подарки, нужные заданиям
    # мусор: дешёвые украшения на поле продаются; продажа необратима, поэтому выключено
    sell_junk: bool = False
    junk_max_price: int = 1500
    keep_objects: list[str] = field(default_factory=list)
    keep_unbuyable: bool = True  # не продавать то, что на текущем уровне не купить обратно
    # новые грядки
    expand: bool = True
    max_plots: int = 200
    # друзья
    add_friends: bool = True
    friends_per_minute: float = 10.0
    friend_actions_per_cycle: int = 10
    friend_pages_per_cycle: int = 3
    other_window_wait: int = 900  # игру открыли в другом окне: столько секунд не мешать
    # гости
    visit_friends: bool = True
    visits_per_cycle: int = 10
    neighbours: list[str] = field(default_factory=lambda: [f"b{n}" for n in range(1, 11)])
    digs_per_friend: int = 5
    digs_per_day: int = 100
    use_shovels: bool = True  # сверх бесплатных копок тратить супер-лопаты со склада
    open_boxes: bool = True
    new_year_gifts: bool = True
    knock_towers: bool = True
    fertilize_trees: bool = True  # удобрять плодовое дерево друга (раз в день у каждого)

    def __post_init__(self) -> None:
        if not 0 < self.max_rps <= RPS_LIMIT:
            raise ValueError(f"max_rps должен быть больше 0 и не больше {RPS_LIMIT:g}")
        if not 0 < self.friends_per_minute <= FRIENDS_PER_MINUTE_LIMIT:
            raise ValueError(
                f"friends_per_minute должен быть больше 0 и не больше {FRIENDS_PER_MINUTE_LIMIT:g}"
            )
        if self.crop_goal not in ("xp", "coins"):
            raise ValueError('crop_goal: "xp" или "coins"')
        if not 0 < self.min_sleep <= self.max_sleep:
            raise ValueError("нужно 0 < min_sleep <= max_sleep")


def load(path: Path) -> Config:
    if not path.exists():
        return Config()
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    unknown = set(data) - {f.name for f in fields(Config)}
    if unknown:
        raise ValueError(f"неизвестные параметры в {path}: {', '.join(sorted(unknown))}")
    return Config(**data)
