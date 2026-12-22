"""Настройки на странице: что показывать, как проверять и как записать в config.toml."""

from __future__ import annotations

import json
import os
import re
import shutil
import tomllib
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Any

from .. import config
from ..config import FRIENDS_PER_MINUTE_LIMIT, RPS_LIMIT, Config


@dataclass(frozen=True)
class Option:
    """Одна настройка. kind: switch, number, text или choice."""

    name: str
    label: str
    hint: str = ""
    kind: str = "switch"
    low: float = 0
    high: float = 0
    unit: str = ""
    whole: bool = True
    danger: bool = False
    choices: tuple[tuple[str, str], ...] = ()


def number(name: str, label: str, low: float, high: float, unit: str = "", **extra: Any) -> Option:
    return Option(name, label, kind="number", low=low, high=high, unit=unit, **extra)


GROUPS: list[tuple[str, list[Option]]] = [
    (
        "Грядки и урожай",
        [
            Option("sell_crops", "Продавать урожай", "Кроме того, что придержано для заданий."),
            Option("quest_crops", "Сначала сажать то, что просят задания"),
            Option("quest_reserve", "Придерживать урожай для заданий", "Не продавать нужное."),
            Option("expand", "Докупать грядки", "За монеты, рядом с имеющимися."),
            number("max_plots", "Грядок не больше", 0, 1000, "шт."),
            Option(
                "crop_goal",
                "Когда заданиям ничего не нужно, растить",
                kind="choice",
                choices=(("xp", "то, что даёт больше опыта"), ("coins", "то, что даёт монеты")),
            ),
            number(
                "coin_reserve",
                "Неприкосновенный запас монет",
                0,
                1_000_000_000,
                "монет",
                hint="Столько монет бот не тратит.",
            ),
        ],
    ),
    (
        "Постройки и улучшения",
        [
            Option("upgrade_buildings", "Улучшать постройки", "Когда всё нужное есть на складе."),
            Option("buy_buildings", "Покупать постройки для заданий", "Только за монеты."),
            Option("quest_decor", "Покупать украшения для заданий", "Только за монеты."),
        ],
    ),
    (
        "Задания",
        [
            Option("cook", "Варить блюда", "Те, что просят открытые задания."),
            Option("craft", "Изготавливать предметы", "Для заданий и улучшения построек."),
            Option(
                "quest_gifts",
                "Дарить со склада, когда просит задание",
                "Подарки получает сосед-бот, а не живой игрок.",
            ),
        ],
    ),
    (
        "Коллекции и желания",
        [
            Option("exchange_collections", "Менять собранные коллекции на награду"),
            Option(
                "wishlist",
                "Заполнять список желаний",
                "Бесплатными подарками, которые нужны заданиям и постройкам.",
            ),
        ],
    ),
    (
        "Работники",
        [
            Option("hire_workers", "Нанимать дровосеков и камнетёсов", "За монеты."),
            Option(
                "bury_neighbours",
                "Закапывать соседей-ботов",
                "Каждый даёт мозг для работника. Живых игроков бот не трогает.",
            ),
        ],
    ),
    (
        "Подарки",
        [
            Option("accept_gifts", "Принимать подарки"),
            Option("daily_bonus", "Забирать ежедневный бонус"),
            Option("free_gifts", "Дарить друзьям бесплатный подарок", "Раз в сутки каждому."),
            Option("gift_message", "Подпись к подарку", "Можно оставить пустой.", kind="text"),
        ],
    ),
    (
        "Друзья и заявки",
        [
            Option("add_friends", "Принимать и отправлять заявки в друзья"),
            number(
                "friends_per_minute",
                "Заявок в минуту, не больше",
                1,
                FRIENDS_PER_MINUTE_LIMIT,
                "шт.",
                whole=False,
            ),
            number("friend_actions_per_cycle", "Заявок за один круг", 1, 100, "шт."),
            number("friend_pages_per_cycle", "Страниц списка игроков за круг", 1, 50, "шт."),
        ],
    ),
    (
        "В гостях у друзей",
        [
            Option("visit_friends", "Обходить друзей и соседей", "Каждого раз в день."),
            number("visits_per_cycle", "Ферм за один круг", 1, 200, "шт."),
            Option("open_boxes", "Открывать сундуки"),
            Option("new_year_gifts", "Класть бесплатный подарок под ёлки"),
            Option("knock_towers", "Стучать в праздничные постройки", "Бесплатным подарком."),
            Option("fertilize_trees", "Удобрять плодовые деревья"),
        ],
    ),
    (
        "Гости у вас",
        [
            Option("accept_guests", "Принимать подарки гостей", "И записывать их в книгу гостей."),
        ],
    ),
    (
        "Клады",
        [
            number("digs_per_friend", "Копок у одного друга в день", 0, 5, "шт."),
            number("digs_per_day", "Бесплатных копок в день", 0, 100, "шт."),
            Option(
                "use_shovels",
                "Тратить суперлопаты",
                "Те, что лежат на складе, когда бесплатные копки кончились.",
            ),
        ],
    ),
    (
        "Необратимые продажи",
        [
            Option(
                "sell_materials",
                "Продавать брёвна, камни и другие материалы",
                "Вернуть проданное нельзя, а материалы нужны для построек.",
                danger=True,
            ),
            Option(
                "sell_junk",
                "Продавать дешёвые украшения с поля",
                "Вернуть проданное нельзя: купить заново стоит в десять раз дороже.",
                danger=True,
            ),
            number("junk_max_price", "Дешёвым считать украшение до", 1, 1_000_000, "монет"),
            Option(
                "keep_unbuyable",
                "Оставлять украшения, которые сейчас не купить заново",
                "Лучше не выключать.",
            ),
        ],
    ),
    (
        "Темп и паузы",
        [
            number(
                "max_rps",
                "Запросов в секунду, не больше",
                0.1,
                RPS_LIMIT,
                whole=False,
                hint="Больше 10 нельзя: это условие разрешения от поддержки игры.",
            ),
            number("min_sleep", "Самая короткая пауза между кругами", 10, 86400, "с"),
            number("max_sleep", "Самая длинная пауза между кругами", 10, 86400, "с"),
            number(
                "other_window_wait",
                "Сколько ждать, если вы сами открыли игру",
                60,
                86400,
                "с",
            ),
        ],
    ),
]
OPTIONS = {option.name: option for _, options in GROUPS for option in options}


def view(settings: Config) -> list[dict[str, Any]]:
    """Настройки для страницы: только те, что в ней есть."""
    return [
        {
            "title": title,
            "options": [asdict(option) | {"value": getattr(settings, option.name)} for option in o],
        }
        for title, o in GROUPS
    ]


def check(name: str, value: Any) -> Any:
    option = OPTIONS.get(name)
    if option is None:
        raise ValueError("такой настройки нет")
    problem = f"«{option.label}»: "
    if option.kind == "switch":
        if not isinstance(value, bool):
            raise ValueError(problem + "нужно включено или выключено")
    elif option.kind == "choice":
        if value not in [key for key, _ in option.choices]:
            raise ValueError(problem + "выберите вариант из списка")
    elif option.kind == "text":
        if not isinstance(value, str) or len(value) > 200 or not value.isprintable():
            raise ValueError(problem + "нужен текст в одну строку, не длиннее 200 знаков")
    else:
        good = isinstance(value, int | float) and not isinstance(value, bool)
        if not good or not option.low <= value <= option.high:
            raise ValueError(f"{problem}нужно число от {option.low:g} до {option.high:.12g}")
        if option.whole and value != int(value):
            raise ValueError(problem + "нужно целое число")
        return int(value) if option.whole else float(value)
    return value


def toml_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int | float):
        return repr(value)
    if isinstance(value, str):
        # правила строк в JSON подходят и TOML, кроме знака DEL
        return json.dumps(value, ensure_ascii=False).replace("\x7f", "\\u007f")
    if isinstance(value, list):
        return "[" + ", ".join(toml_value(v) for v in value) + "]"
    raise TypeError(f"не умею записывать {type(value).__name__}")


def dump(data: dict[str, Any]) -> str:
    """Весь файл заново, без комментариев. Таблицы после простых значений, как требует TOML."""
    tables = {key: value for key, value in data.items() if isinstance(value, dict)}
    lines = [f"{key} = {toml_value(value)}" for key, value in data.items() if key not in tables]
    for key, table in tables.items():
        lines += ["", f"[{key}]", *(f"{toml_value(k)} = {toml_value(v)}" for k, v in table.items())]
    return "\n".join(lines) + "\n"


def _comment(rest: str) -> str:
    """Комментарий после значения; знак # внутри строки комментарием не считается."""
    for match in re.finditer("#", rest):
        try:
            tomllib.loads("x = " + rest[: match.start()])
        except tomllib.TOMLDecodeError:
            continue
        value = rest[: match.start()]
        return value[len(value.rstrip()) :] + rest[match.start() :]
    return ""


def edit(text: str, changes: dict[str, Any]) -> str:
    """Поменять значения в тексте файла, не трогая остальные строки и комментарии."""
    expected = tomllib.loads(text) | changes
    lines = text.splitlines()
    top = next((i for i, line in enumerate(lines) if line.lstrip().startswith("[")), len(lines))
    added = []
    for key, value in changes.items():
        pattern = re.compile(rf"\s*{re.escape(key)}\s*=(.*)")
        for index in range(top):
            if match := pattern.fullmatch(lines[index]):
                lines[index] = f"{key} = {toml_value(value)}{_comment(match.group(1))}"
                break
        else:
            added.append(f"{key} = {toml_value(value)}")
    result = "\n".join([*lines[:top], *added, *lines[top:]]) + "\n"
    try:
        if tomllib.loads(result) == expected:
            return result
    except tomllib.TOMLDecodeError:
        pass
    return dump(expected)  # необычная запись, например значение на несколько строк


def save(path: Path, changes: dict[str, Any]) -> Config:
    """Проверить и записать изменения. Прежний файл остаётся рядом с окончанием .bak."""
    current = config.load(path)
    changes = {name: check(name, value) for name, value in changes.items()}
    changes = {name: v for name, v in changes.items() if v != getattr(current, name)}
    if not changes:
        return current
    values = {f.name: getattr(current, f.name) for f in fields(Config)}
    if not 0 < (values | changes)["min_sleep"] <= (values | changes)["max_sleep"]:
        raise ValueError("Самая короткая пауза должна быть не больше самой длинной.")
    updated = Config(**(values | changes))
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    result = edit(text, changes)
    if path.exists():
        shutil.copy2(path, path.with_name(path.name + ".bak"))
    fresh = path.with_name(path.name + ".tmp")
    fresh.write_text(result, encoding="utf-8")
    os.replace(fresh, path)
    return updated
