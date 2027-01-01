"""Скрипт для Tampermonkey: заголовок и проверка в браузере на поддельном сайте.

Для браузерной части нужны playwright и его Chromium: pip install -e ".[browser]" и
playwright install chromium. Без них она пропускается.
"""

import base64
import importlib.util
import json
import re
import struct
import time
import zlib
from itertools import pairwise
from pathlib import Path

import pytest
from fake_site import EVIL, FakeSite

ROOT = Path(__file__).parent.parent
SOURCE = (ROOT / "userscript/autozf.user.js").read_text(encoding="utf-8")
RAW = "https://raw.githubusercontent.com/kotekompotek/autoZF/main/userscript/autozf.user.js"
LOADER = (ROOT / "userscript/autozf-loader.user.js").read_text(encoding="utf-8")
SITE = "https://zombiefarm.top"


def header(name, source=SOURCE):
    return re.findall(rf"^// @{name}\s+(.+)$", source, re.MULTILINE)


def test_header_allows_one_click_install_and_updates():
    assert SOURCE.startswith("// ==UserScript==\n")
    assert header("updateURL") == header("downloadURL") == [RAW]
    assert header("match") == [f"{SITE}/*"] and header("grant") == ["GM_xmlhttpRequest"]
    assert not header("require") and not header("resource")
    assert re.search(r"const VERSION = '(.+)'", SOURCE).group(1) == header("version")[0]
    assert RAW in (ROOT / "README.md").read_text(encoding="utf-8")


def test_loader_takes_the_place_of_the_script_and_only_points_at_it():
    """Загрузчик: то же имя и права, свой адрес обновления, код берёт из main. Версии растут вместе."""
    same = ("name", "namespace", "version", "match", "run-at", "grant", "connect", "icon")
    for name in same:
        assert header(name, LOADER) == header(name) != [], name
    assert "// @noframes\n" not in LOADER + SOURCE  # иначе не узнать, какая версия уже установлена
    own = RAW.replace("autozf.user.js", "autozf-loader.user.js")
    assert header("updateURL", LOADER) == header("downloadURL", LOADER) == [own]
    assert header("require", LOADER) == [RAW] and not header("resource", LOADER)
    assert all(line.startswith("//") for line in LOADER.splitlines() if line)  # своего кода нет
    assert own in (ROOT / "README.md").read_text(encoding="utf-8")


def test_changed_script_needs_a_higher_version():
    spec = importlib.util.spec_from_file_location(
        "check", ROOT / "tools/check_userscript_version.py"
    )
    check = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(check)
    old, new = "// @version 1.9.0\n", "// @version 1.10.0\n"
    assert check.problem(old, old) is None and check.problem(old, new) is None
    assert check.problem(old, old + "1") and check.problem(new, old)


def test_no_function_silently_replaces_another():
    """Две функции с одним именем: действует последняя, браузер об этом не говорит. Так 1.22.0 чуть не вышла слепой."""
    names = re.findall(r"^  (?:async )?function (\w+)", SOURCE, re.MULTILINE)
    assert len(names) > 100 and sorted(names) == sorted(set(names))


def test_script_loads_nothing_from_elsewhere():
    assert not re.search(r"\beval\(|new Function|innerHTML|insertAdjacentHTML|sendBeacon", SOURCE)
    code = SOURCE.split("==/UserScript==")[1]
    assert set(re.findall(r"https?://[\w.]+", code)) == {
        "https://github.com",  # ссылка на справку
        "https://textdb.dev",  # отчёты, только с согласия
    }
    assert code.count("GM_xmlhttpRequest(") == 1 and header("connect") == ["textdb.dev"]


def test_dig_odds_match_the_data_file():
    odds = json.loads(re.search(r"const DIG_ODDS = (\{.*?\});\n", SOURCE).group(1))
    data = json.loads((ROOT / "autozf/data/dig_odds.json").read_text(encoding="utf-8"))
    assert odds == data
    places = {o: row for row, objects in data["places"].items() for o in objects.split()}
    assert places["B_SKLEP"] == "C_1:6 C_10:6"  # как на странице Склепа в справочнике
    for row in data["places"]:  # под объектом из таблицы вещь выпадает примерно в трети копок
        assert 0.1 < sum(1 / int(x.split(":")[1]) for x in row.split()) < 0.5


@pytest.fixture(scope="module")
def chromium():
    sync = pytest.importorskip("playwright.sync_api")
    with sync.sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        yield browser
        browser.close()


class Browser:
    """Вкладки одного браузера, где скрипт уже установлен."""

    def __init__(self, chromium, source, **options):
        self.site, self.errors = FakeSite(), []
        self.context = chromium.new_context(**options)
        self.context.set_default_timeout(30_000)
        self.context.route("**/*", self.site.handle)
        # как @run-at document-idle: после разбора страницы
        self.context.add_init_script(
            f"addEventListener('DOMContentLoaded', () => {{ {source}\n }}, {{ once: true }});"
        )

    def open(self, path="/", allowed=True, **stored):
        """Открыть вкладку. allowed: человек пользовался скриптом до 1.23.0 и подтвердил, что поддержка ему разрешила."""
        if allowed and not self.context.pages:
            stored = {"autozf.schema": 1, "autozf.seeds.1.103.777": [], **stored}
        if allowed:
            stored = {"autozf.allowed": True, **stored}
        page = self.context.new_page()
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        if stored:
            page.goto(f"{SITE}/plain")
            for key, value in stored.items():
                page.evaluate("([k, v]) => localStorage.setItem(k, v)", [key, json.dumps(value)])
        page.goto(SITE + path)
        return page


def busy_day():
    """Все соседи и друзья сегодня уже обойдены: круг в тесте короче."""
    from autozf.memory import game_day

    users = [f"1.103.b{n}" for n in range(1, 11)] + ["1.103.20"]
    return {"day": game_day(), "users": users, "digs": 0}


@pytest.fixture
def web(chromium):
    made = []

    def make(source=SOURCE, fast=True, **options):
        if fast:
            assert "const PACE = 500;" in source
            source = source.replace("const PACE = 500;", "const PACE = 5;")
            assert "const CALM_PACE = 1000;" in source
            source = source.replace("const CALM_PACE = 1000;", "const CALM_PACE = 0;")
            assert "const SPEED = { real: 1, x2: 0.5 };" in source
            source = source.replace("{ real: 1, x2: 0.5 }", "{ real: 1e-4, x2: 1e-5 }")
            source = source.replace("const PACK_TIME = 20000;", "const PACK_TIME = 400;")
        made.append(Browser(chromium, source, **options))
        return made[-1]

    yield make
    for browser in made:
        browser.context.close()
        assert browser.errors == [] and browser.site.other == []  # только сайт игры


def state(page):
    return page.evaluate("JSON.parse(localStorage.getItem('autozf.state') || '{}')")


DOZE = """async () => ({ autozf: Object.fromEntries(['state', 'on', 'halt', 'errors', 'faults', 'last']
  .map((k) => [k, localStorage['autozf.' + k]])), now: Date.now(), page: document.readyState,
  shown: !!document.querySelector('.pill'), locks: await navigator.locks.query() })"""


def wait_state(page, condition):
    """Дождаться состояния. Не дождались — показать, чем был занят скрипт: редкое зависание иначе не разобрать."""
    from playwright.sync_api import Error

    try:
        page.wait_for_function(
            f"(() => {{ const s = JSON.parse(localStorage.getItem('autozf.state') || '{{}}');"
            f" return {condition}; }})()",
            timeout=120_000,  # закрытая вкладка держит замок до минуты (31.12.2026: 61,5 с), новая его ждёт
        )
    except Error as error:
        try:
            error.add_note("Чем занят скрипт: " + str(page.evaluate(DOZE))[:6000])
        except Error as broken:
            error.add_note("Страница не отвечает: " + str(broken)[:300])
        raise


def launch(page):
    page.locator(".pill").click()
    page.locator(".panel .big").click()


def tab(page, name):
    page.get_by_role("tab", name=name).click()


def test_two_clicks_start_the_whole_farm(web):
    browser = web()
    page, site = browser.open(), browser.site
    page.wait_for_timeout(300)
    assert "/zombiesp/go" not in site.paths  # сам скрипт в игру не лезет
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(site.did("pick")) >= 2 and site.did("dig") and site.did("sell")
    planted = [e for e in site.did("buy") if e["itemId"] == "P_1"]
    assert len(planted) >= 3 and [e for e in site.did("buy") if e["itemId"] == "GROUND"]
    assert site.did("gain") and site.did("remoteDig") and site.did("trick")
    assert len([e for e in site.did("gameState") if e["user"].startswith("1.103.b")]) >= 10
    assert {e["msg"] for e in site.did("sendFreeGifts")} == {""}  # подпись пустая
    free = {e["itemId"] for e in site.did("remoteTrickTreating") + site.did("remoteNewYear")}
    assert free == {"PACK_FREE", "CAKE_PACK_FREE1"}
    assert any(o["item"] == "@FENCE" for o in site.objects)  # украшения не тронуты
    page.wait_for_timeout(500)
    assert not [p for p, _ in site.posts if p.endswith("/add")]  # заявки по умолчанию не шлём
    assert "Ждёт следующего круга" in page.locator(".panel h2").inner_text()
    stored = page.evaluate("JSON.stringify(localStorage)")
    assert "SECRET" not in stored and "zf:" not in stored  # ключи игры никуда не пишутся
    page.locator(".panel .big").click()
    wait_state(page, "!s.active")
    count = len(site.paths)
    page.wait_for_timeout(500)
    assert len(site.paths) == count and "Не запущен" in page.locator(".panel h2").inner_text()


def test_digs_go_to_the_best_places_of_all_friends(web):
    browser = web()
    page, site = browser.open(), browser.site
    launch(page)
    wait_state(page, "s.cycles === 1")
    moves = [e["action"] for e in site.events if e["action"] in ("remoteDig", "gameState")]
    assert moves[: moves.index("remoteDig")].count("gameState") >= 12  # сначала смотрит всех
    farm = next(i for i, e in enumerate(site.events) if e["action"] == "dig")
    first = next(i for i, e in enumerate(site.events) if e.get("user", "").endswith(".b1"))
    assert farm < first  # своя ферма раньше обхода
    digs = len(site.did("remoteDig"))
    today = page.evaluate("JSON.parse(localStorage.getItem('autozf.guests.1.103.777'))")
    assert 0 < digs <= 100 and today["digs"] == digs and today["plan"] == {}
    book = page.evaluate("JSON.parse(localStorage.getItem('autozf.posts.1.103.777'))")
    assert len(book) == 13 and {p["again"] for p in book.values()} == {0}  # места под ёлками были
    stats = page.evaluate("JSON.parse(localStorage.getItem('autozf.digs.1.103.777'))")
    assert stats["FENCE"]["tries"] == digs and stats["B_MILL"]["tries"] == 6


def test_all_digs_go_to_the_twenty_best_farms(web):
    browser = web()
    site = browser.site
    site.friends = list(range(1001, 1041))
    site.rich = {f"1.103.{n}" for n in range(1021, 1041)}  # лучшие места у двадцати последних
    page = browser.open()
    launch(page)
    wait_state(page, "s.cycles === 1")
    assert len(site.dug) == 100 and set(site.dug) == site.rich


def digging(web, objects, *rows, missions=()):
    """Один друг, у которого стоит только заданное; соседи-боты сегодня уже пройдены."""
    browser = web(with_items(*rows))
    site = browser.site
    site.friends, site.bare = [20], {"1.103.20"}
    site.fest["1.103.20"] = [site.obj(n, i, n, 30) for n, i in objects.items()]
    site.missions = list(missions)
    return browser, {"day": busy_day()["day"], "users": [f"1.103.b{n}" for n in range(1, 11)], "digs": 0}  # fmt: skip


def dug_at(site):
    return [e["objId"] for e in site.did("remoteDig")]


def test_digs_follow_the_odds_for_the_wanted_collection(web):
    things = [f"T_{n}" for n in range(1, 6)]
    rows = [{"id": "C_1", "type": "collection", "name": "Звёздная", "items": things, "prizes": []},
            {"id": "B_SKLEP", "type": "building", "name": "Склеп", "objAnim": ["small"]},
            {"id": "SC_STONE_GRAVE", "type": "stoneGrave", "name": "Камнетёс", "objAnim": ["small"]},
            {"id": "ROCK", "type": "stone", "name": "Камень", "objAnim": ["small"]},
            {"id": "Q_1", "type": "gameMission", "name": "Сбор", "tasks": [
                {"id": "T1", "type": "collect", "item": ["@C_1"], "count": 1}]}]  # fmt: skip
    objects = {51: "ROCK", 52: "SC_STONE_GRAVE", 53: "ROCK", 54: "B_SKLEP", 55: "ROCK", 56: "ROCK"}
    quest = {"item": "@Q_1", "type": "gameMission", "finished": False, "tasks": {}}
    browser, day = digging(web, objects, *rows, missions=[quest])
    page = browser.open(**{"autozf.guests.1.103.777": day | {"digs": 98}})  # осталось две копки
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert set(dug_at(browser.site)) == {54, 52}  # Склеп: 1 из 6, Камнетёс: 1 из 9, камни: 1 из 368


FULL = {f"{c}_{n}": 1 for c in ("C_1", "C_9") for n in range(1, 6)}
ONLY = {c: {k: 1 for k in FULL if k.startswith(c)} for c in ("C_1", "C_9")}


@pytest.mark.parametrize(
    ("have", "first"),
    [
        ({}, 52),
        (ONLY["C_1"], 52),
        (ONLY["C_9"], 54),
        (FULL | {"C_1_2": 0}, 54),
        (ONLY["C_1"] | {"C_1_2": 0}, 52),
    ],
)
def test_digs_go_only_for_items_still_missing(web, have, first):
    """Склеп: C_1 в 1/6. Камнетёс: C_1 и C_9 по 1/9. Собранный набор больше не ищем."""
    sets = [{"id": c, "type": "collection", "name": c, "items": [f"{c}_{n}" for n in range(1, 6)], "prizes": []}
            for c in ("C_1", "C_9")]  # fmt: skip
    rows = [*sets, {"id": "B_SKLEP", "type": "building", "name": "Склеп", "objAnim": ["small"]},
            {"id": "SC_STONE_GRAVE", "type": "stoneGrave", "name": "Камнетёс", "objAnim": ["small"]},
            {"id": "Q_1", "type": "gameMission", "name": "Сбор", "tasks": [
                {"id": f"T{n}", "type": "collect", "item": ["@" + c["id"]], "count": 1} for n, c in enumerate(sets)]}]  # fmt: skip
    quest = {"item": "@Q_1", "type": "gameMission", "finished": False, "tasks": {}}
    browser, day = digging(web, {52: "SC_STONE_GRAVE", 54: "B_SKLEP"}, *rows, missions=[quest])
    treasure = [{"user": f"1.103.{n}", "count": 0} for n in range(500, 519)]  # 95 копок
    treasure.append({"user": "1.103.600", "count": 1})  # и ещё 4: осталась одна
    browser.site.extra = {"collectionItems": have, "remoteTreasure": treasure}
    page = browser.open(**{"autozf.guests.1.103.777": day | {"digs": 100}})  # свой счётчик врёт
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert dug_at(browser.site) == [first]


def test_no_free_digs_left_by_the_server_count(web):
    browser, day = digging(web, FENCES)
    browser.site.extra = {"remoteTreasure": [{"user": f"1.103.{n}", "count": 0} for n in range(500, 520)]}  # fmt: skip
    browser.site.storage = {"SHOVEL_EXTRA": 3}  # под забором ничего нужного: лопаты бережём
    page = browser.open(**{"autozf.guests.1.103.777": day})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert dug_at(browser.site) == []


@pytest.mark.parametrize(
    ("cook", "stops"),
    [
        ({"currentRecipe": "@RECIPE_1", "jobEndTime": -1}, True),
        ({"currentRecipe": "@RECIPE_1", "jobEndTime": -1, "pendingRecipes": ["@RECIPE_1"]}, False),
        ({"currentRecipe": None, "materials": []}, False),
    ],
)
def test_long_walk_is_cut_short_for_an_idle_cook(web, cook, stops):
    """Очередь повара кончилась: домой. Ещё варит или варить не из чего: обходим дальше."""
    source = with_items(*kitchen())
    assert source.count("const ROUNDS = 15 * 60e3") == 1
    browser = web(source.replace("const ROUNDS = 15 * 60e3", "const ROUNDS = -1"))
    site = browser.site
    site.objects = [o for o in site.objects if o["item"] not in ("@P_1", "@GROUND", "@SLAG")]
    site.objects.append(site.obj(60, "COOK", 60, 60, isUp=True, **cook))
    site.storage, site.coins = {"S_1": 0}, 0
    page = browser.open(**{"autozf.settings": {"crops": False, "plots": False}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    away = {
        e["user"] for e in site.did("gameState") if ".b" in str(e["user"])
    }  # соседи: их обходит только обход
    assert (len(away) == 0) == stops


@pytest.mark.parametrize(("hired", "bought"), [(0, 0), (1, 1)])
def test_quest_building_is_bought_after_the_rest_of_the_quest(web, hired, bought):
    """«Шопинг»: повара и Купидон. Поваров бот сам не купит, поэтому и на Купидона пока не тратит."""
    rows = [{"id": "CUPID", "type": "building", "name": "Купидон", "buyCoins": 500, "objAnim": ["small"]},
            {"id": "COOKS", "type": "cookGrave", "name": "Повара", "buyCoins": 900, "objAnim": ["small"]},
            {"id": "Q_1", "type": "gameMission", "name": "Шопинг", "tasks": [
                {"id": "T1", "type": "buy", "item": ["@COOKS"], "count": 1},
                {"id": "T2", "type": "buy", "item": ["@CUPID"], "count": 1}]}]  # fmt: skip
    browser = web(with_items(*rows))
    site = browser.site
    site.coins = 5000
    tasks = {"T1": {"count": hired, "finished": bool(hired)}}
    site.missions = [{"item": "@Q_1", "type": "gameMission", "finished": False, "tasks": tasks}]
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len([e for e in site.did("buy") if e["itemId"] == "CUPID"]) == bought


FENCES = {n: "FENCE" for n in range(51, 57)}


def test_secret_treasure_is_dug_in_one_place(web):
    browser, day = digging(web, FENCES)
    site = browser.site
    site.klads["1.103.20"] = (2, 0)
    page = browser.open(**{"autozf.guests.1.103.777": day})
    site.klads = {"1.103.20": (51, 3)}
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    dug = dug_at(site)
    at = dug.index(51)
    assert len(dug) == 5 and dug[at : at + 4] == [51] * min(4, 5 - at)
    log = str(state(page)["log"])
    assert "нашёл секретный клад" in log and "сервер отказал" not in log


@pytest.mark.parametrize(("spades", "before", "allowed"), [
    (0, 0, False), (5, 0, False), (5, 5, False), (5, 5, True), (5, 3, False),
])  # fmt: skip
def test_unfinished_treasure_takes_spades_or_waits_for_tomorrow(web, spades, before, allowed):
    """Суперлопаты, которые были у игрока до бота, остаются на складе."""
    browser, day = digging(web, FENCES)
    site = browser.site
    site.klads, site.storage = {"1.103.20": (53, 6)}, {"SHOVEL_EXTRA": spades}
    known = {"1.103.20": {"id": 53, "item": "FENCE", "n": 0, "at": 0}}
    page = browser.open(**{"autozf.guests.1.103.777": day, "autozf.settings": {"oldStock": allowed},
                           "autozf.before.1.103.777": {"SHOVEL_EXTRA": before}})  # fmt: skip
    page.evaluate("k => { for (const u in k) k[u].at = Date.now(); localStorage['autozf.klads.1.103.777'] = JSON.stringify(k); }", known)  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    dug = dug_at(site)
    saved = page.evaluate("JSON.parse(localStorage['autozf.klads.1.103.777'])")
    if allowed or spades - before >= 2:  # на седьмой копке клад кончился
        assert dug == [53] * 7 and saved == {}
    else:
        assert dug == [53] * 5 and saved["1.103.20"]["n"] == 5
        assert "вернусь завтра" in str(state(page)["log"])


@pytest.mark.parametrize(("brains", "sent"), [(1, 0), (2, 0), (3, 1), (4, 2)])
def test_worker_waits_at_home_for_a_free_brain(web, brains, sent):
    """Мозг держат повар за работой (два), остальное делят дровосеки."""
    browser = web(with_items(*kitchen(), {"id": "COOK2", "type": "cookGrave", "name": "Повара", "brainsCount": 2, "objAnim": ["small"]}))  # fmt: skip
    site = browser.site
    site.objects += [site.obj(70 + n, "TREE", 70 + n * 3, 70, materialCount=5) for n in range(3)]
    site.objects += [site.obj(61, "WG", 60, 66), site.obj(60, "COOK2", 60, 60, isUp=True, currentRecipe="@RECIPE_1")]  # fmt: skip
    site.brains, site.extra = brains, {"playerStatus": {"id": "PS", "useBrain": False}}
    page = browser.open(
        **{"autozf.settings": {"hire": False}, "autozf.guests.1.103.777": busy_day()}
    )
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(site.did("gain")) == sent
    log = str(state(page)["log"])
    assert "SERVER_NO_BRAINS" not in log and ("ждут свободного мозга" in log) == (sent < 2)


def cook_shift(web, brains, cooks, workers, food):
    """Повара и рабочие делят мозги: повар держит два, рабочий в пути один. Урожай на грядках не растёт."""
    browser = web(with_items(*kitchen(), {"id": "COOK2", "type": "cookGrave", "name": "Повара", "brainsCount": 2, "sellCoins": 5000, "objAnim": ["small"]}))  # fmt: skip
    site = browser.site
    site.objects = [o for o in site.objects if o["item"] not in ("@P_1", "@GROUND", "@SLAG")]
    site.objects += [site.obj(80 + n, "TREE", 70 + n * 3, 70, materialCount=5) for n in range(6)]
    site.objects += [site.obj(60 + n, "COOK2", 60 + n * 3, 60, isUp=up) for n, up in enumerate(cooks)]  # fmt: skip
    site.objects += [
        site.obj(70 + n, "WG", 60 + n * 3, 66, **({"jobEndTime": end, "target": {"id": 80 + n}} if end else {}))
        for n, end in enumerate(workers)
    ]  # fmt: skip
    site.storage, site.coins = {"S_1": food}, 0
    site.brains, site.extra = brains, {"playerStatus": {"id": "PS", "useBrain": False}}
    page = browser.open(
        **{"autozf.settings": {"hire": False, "crops": False, "plots": False},
           "autozf.guests.1.103.777": busy_day()}
    )  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert "SERVER_NO_BRAINS" not in str(state(page)["log"])
    return [(e["action"], e["objId"]) for e in site.events if e["action"] in ("stop", "start", "cook", "gain")]  # fmt: skip


def test_idle_cook_goes_home_and_gives_brains_to_workers(web):
    """26.12.2026 повар простоял на ногах 14 часов без заказов, а рабочие ждали его мозгов."""
    acts = cook_shift(web, 2, [True], [0, 0], food=0)
    assert acts[0] == ("stop", 60) and sorted(acts[1:]) == [("gain", 70), ("gain", 71)]


def test_cook_with_food_stays_at_work(web):
    acts = cook_shift(web, 2, [True], [0, 0], food=4)
    assert acts == [("cook", 60)] * 2


def test_cook_takes_brains_back_from_workers_who_just_left(web):
    """Рабочий ходит без остановки и сам мозг не отдаст. Отзываем тех, кому идти дольше всех; один остаётся."""
    acts = cook_shift(web, 3, [False], [5_000_000, 8_000_000, 7_000_000], food=4)
    assert (
        acts[-1] == ("start", 60) and acts.count(("cook", 60)) == 2
    )  # встаёт, когда мозги уже свободны
    assert [a for a in acts if a[0] in ("stop", "gain")] == [("stop", 71), ("stop", 72)]


def test_last_workers_are_not_called_back(web):
    acts = cook_shift(web, 2, [False], [5_000_000, 8_000_000], food=4)
    assert acts == []  # и продукты не заперты в очереди повара, которому не встать


def test_second_cook_is_not_raised_for_a_dish_on_sale(web):
    """Ради блюда на продажу хватит одного повара: остальные продукты дождутся его."""
    acts = cook_shift(web, 5, [True, False], [5_000_000, 8_000_000, 7_000_000], food=40)
    assert {n for _, n in acts} == {60} and ("stop", 60) not in acts


def test_neighbour_who_climbed_out_is_not_buried_at_once(web):
    """Сосед выбрался сам: пять минут сервер его не примет, на его место идёт другой."""
    browser = web()
    site = browser.site
    site.bury_slots = [{"enabled": True}]
    page = browser.open(
        **{"autozf.bury.1.103.777": {"rest": {}, "sent": {}, "held": ["1.103.b1"]},
           "autozf.guests.1.103.777": busy_day()}
    )  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["user"] for e in site.did("bury")] == ["1.103.b2"]


@pytest.mark.parametrize(("brains", "sent"), [(3, 3), (2, 2), (1, 1)])
def test_workers_the_server_called_back_are_not_sent_again(web, brains, sent):
    """Все трое вернулись с добычей и держат мозг, а мозгов стало меньше: лишние остаются дома."""
    browser = web(with_items(*kitchen()))
    site = browser.site
    site.objects += [site.obj(70 + n, "TREE", 70 + n * 3, 70, materialCount=5) for n in range(3)]
    site.objects += [site.obj(60 + n, "WG", 60 + n * 3, 66, materials=["@S_19"], jobEndTime=-1,
                              target={"id": 70 + n}) for n in range(3)]  # fmt: skip
    site.brains, site.extra = brains, {"playerStatus": {"id": "PS", "useBrain": False}}
    page = browser.open(
        **{"autozf.settings": {"hire": False}, "autozf.guests.1.103.777": busy_day()}
    )
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(site.did("gain")) == sent
    acts = [e["action"] for e in site.events if e.get("objId") in (60, 61, 62)]
    assert (
        acts == ["pick"] * 3 + ["gain"] * sent
    )  # добыча забирается у всех раньше, чем уходит первый


@pytest.mark.parametrize(("buried", "tries"), [(True, 0), (False, 2)])
def test_buried_player_does_not_bury_neighbours(web, buried, tries):
    """Игрока закопал другой: сервер не даёт закапывать, и бот не пробует, а говорит почему."""
    browser = web()
    browser.site.bury_slots = [{"enabled": True, "user": None} for _ in range(2)]
    browser.site.extra = {"buriedBy": "1.103.555"} if buried else {}
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(browser.site.did("bury")) == tries
    log = str(state(page)["log"])
    assert ("вас закопал другой игрок" in log) == buried
    assert "сервер отказал" not in log and "1.103.555" not in log
    assert [(e["user"], e["slot"]) for e in browser.site.did("digOut")] == (
        [("1.103.777", -1)] if buried else []
    )


def test_buried_player_digs_out_once_and_then_buries_neighbours(web):
    """Откапывание идёт не сразу: второй раз не просит, а когда закончилось, закапывает соседей."""
    browser = web(SOURCE.replace("shared.nextAt = Date.now() + delay;",
                               "delay = 1500; shared.nextAt = Date.now() + delay;"))  # fmt: skip
    site = browser.site
    site.bury_slots = [{"enabled": True, "user": None} for _ in range(2)]
    site.extra = {"buriedBy": "1.103.555"}
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles >= 2")
    assert len(site.did("digOut")) == 1 and not site.did("bury")
    site.extra = {}
    wait_state(page, "s.log.some((l) => l.text.includes('вы откопаны'))")
    wait_state(page, f"s.cycles >= {state(page)['cycles'] + 1}")
    assert len(site.did("bury")) == 2 and len(site.did("digOut")) == 1


def test_rest_of_neighbours_does_not_depend_on_page_reload(web):
    """Срок отдыха записала прежняя вкладка по своим часам: новую он не держит."""
    browser = web()
    browser.site.bury_slots = [{"enabled": True, "user": None} for _ in range(4)]
    old = {f"1.103.b{n}": 2_700_000 for n in range(1, 11)}
    fresh = {f"1.103.b{n}": int(time.time() * 1000) + 200_000 for n in range(1, 4)}
    page = browser.open(**{"autozf.guests.1.103.777": busy_day(),
                           "autozf.bury.1.103.777": {"rest": old | fresh}})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["user"][6:] for e in browser.site.did("bury")] == ["b4", "b5", "b6", "b7"]


def test_digging_out_comes_first_and_neighbours_follow_in_the_same_round(web):
    """Откопаться надо раньше остальных дел, а соседей закопать сразу, а не через круг."""
    browser = web()
    browser.site.dig_now, browser.site.extra = True, {"buriedBy": "1.103.555"}
    browser.site.bury_slots = [{"enabled": True, "user": None} for _ in range(2)]
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    deeds = [e["action"] for e in browser.site.events]
    assert deeds[0] == "digOut" and deeds.count("digOut") == 1 and deeds.count("bury") == 2
    log = log_of(page)
    assert any("сразу откопался" in line for line in log), log
    assert not any("сервер отказал" in line for line in log), log


def test_burial_at_the_end_of_the_round_does_not_wait_for_the_next_one(web):
    """Закопали посреди круга: бот видит это при последнем чтении фермы и паузу не ждёт."""
    browser = web()
    site, real = browser.site, browser.site.event
    site.dig_now = True
    site.bury_slots = [{"enabled": True, "user": f"1.103.b{n}"} for n in (1, 2)]

    def event(e):
        if e["type"] == "players" or e["action"] == "sendFreeGifts":
            site.extra = {"buriedBy": "1.103.555"}
            site.event = real
        return real(e)

    site.event = event
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert site.event == real, "никто не закопал: проверка пустая"
    assert len(site.did("digOut")) == 1 and "buriedBy" not in site.extra
    left = state(page)["nextAt"] / 1000 - time.time()
    assert left > 14 * 60, "места заняты соседями, лишний круг не нужен"


def test_lost_link_never_stops_the_bot_and_work_goes_on_by_itself(web):
    """Обрыв связи не ошибка сайта: сколько бы ни длился, решение человека не нужно."""
    browser = web()
    page = browser.open("/about", **QUIET)
    page.context.set_offline(True)
    page.route("**/*", lambda route: route.abort("internetdisconnected"))
    launch(page)
    waits, tried = [1, 2, 5, 10, 15, 15, 15], 0
    for n, wait in enumerate(waits, 1):
        wait_state(page, f"s.nextAt > {tried} && s.trouble")
        tried = state(page)["nextAt"]
        left = (tried - page.evaluate("Date.now()")) / 60e3
        assert wait - 0.2 < left <= wait
        assert (
            "Сайт игры не отвечает" in state(page)["problem"]
        )  # на панели причина видна всё время
        if n < len(waits):
            page.get_by_role("button", name="Продолжить сейчас").click()
    assert saved(page, "halt") is None and saved(page, "on") is True
    assert "работа продолжится сама" in log_of(page)[-1]
    told = [line for line in log_of(page) if "не отвечает" in line]
    assert len(told) == 1 and len(saved(page, "faults")) == 1, told  # семь попыток, запись одна
    page.unroute("**/*")
    page.context.set_offline(False)  # кнопку не нажимаем: бот замечает сам
    wait_state(page, "s.cycles === 1 && s.nextAt")
    back = [line for line in log_of(page) if "связь вернулась, продолжаю работу" in line]
    assert len(back) == 1 and "неудачных попыток: 7" in back[0], back
    assert state(page)["problem"] == ""


def test_second_outage_is_written_again(web):
    """Связь вернулась и пропала снова: это новый обрыв, у него своя запись и свой счёт."""
    browser = web()
    page = browser.open("/about", **QUIET)
    for cycle in (0, 1):
        page.route("**/zombiesp/go", lambda route: route.abort("connectionreset"))
        if cycle:  # следующий круг раньше срока: так вкладки просят друг друга
            page.evaluate("new BroadcastChannel('autozf').postMessage({ resume: true })")
        else:
            launch(page)
        wait_state(page, "s.nextAt && s.trouble === 'net'")
        page.unroute("**/zombiesp/go")
        page.get_by_role("button", name="Продолжить сейчас").click()
        wait_state(page, f"s.cycles === {cycle + 1} && s.nextAt && !s.trouble")
    log = log_of(page)
    assert sum("не отвечает" in line for line in log) == 2
    assert [line.split("попыток: ")[1] for line in log if "связь вернулась" in line] == ["1", "1"]


def test_friends_do_not_repeat_the_same_outage(web):
    """Рассылка пробует снова и снова, но один обрыв — одна запись."""
    source = brisk(with_items())
    assert source.count("LOST_WAIT = [1, 2, 5, 10, 15]") == 1
    browser = web(source.replace("LOST_WAIT = [1, 2, 5, 10, 15]", "LOST_WAIT = [0.02]"))
    stored = {"autozf.settings": {"careful": False, "invite": True}}
    page, cut = browser.open("/about", **stored | QUIET), []
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.route(
        "**/profile?tab=friends", lambda route: (cut.append(1), route.abort("connectionreset"))
    )
    page.route("**/players*", lambda route: (cut.append(1), route.abort("connectionreset")))
    for _ in range(150):
        page.wait_for_timeout(200)
        if len(cut) >= 4:
            break
    assert len(cut) >= 4, "повторов не было: проверка пустая"
    assert sum("друзья: Сайт игры не отвечает" in line for line in log_of(page)) == 1


def test_link_lost_in_the_middle_of_the_round_repeats_nothing(web):
    """Оборвалось посреди круга: новый круг читает ферму заново и сделанного не повторяет."""
    browser = web()
    page = browser.open("/about", **QUIET)
    seen = []

    def cut(route):
        body = route.request.post_data or ""
        if "EVT" in body and not seen:
            seen.append(1)
            route.fallback()
        elif len(seen) == 1:
            seen.append(2)
            route.abort("connectionreset")
        else:
            route.fallback()

    page.route("**/zombiesp/go", cut)
    launch(page)
    wait_state(page, "s.nextAt && s.log.filter((x) => x.bad).length === 1")
    done = [e["objId"] for e in browser.site.did("pick")]
    page.get_by_role("button", name="Продолжить сейчас").click()
    wait_state(page, "s.cycles === 1 && s.nextAt")
    picks = [e["objId"] for e in browser.site.did("pick")]
    assert all(picks.count(x) == 1 for x in done), picks
    assert any("связь вернулась" in line for line in log_of(page))


def test_page_is_not_reloaded_without_network(web):
    """Без сети вместо сайта откроется страница ошибки, и скрипта на ней не будет."""
    assert "|| !navigator.onLine) return;" in SOURCE.split("function renew()")[1][:400]


def test_paid_dig_out_stops_everything(web):
    """Если откопаться вдруг стоит зомбаксов, бот замечает это сразу и останавливается."""
    browser = web()
    browser.site.extra, browser.site.dig_price = {"buriedBy": "1.103.555"}, 2
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    page.wait_for_function("(localStorage['autozf.halt'] || '').includes('Зомбаксов стало меньше')")
    assert len(browser.site.did("digOut")) == 1


def test_switched_off_burying_does_not_dig_out(web):
    browser = web()
    browser.site.extra = {"buriedBy": "1.103.555"}
    page = browser.open(
        **{"autozf.settings": {"bury": False}, "autozf.guests.1.103.777": busy_day()}
    )
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert not browser.site.did("digOut")


def own_island(web, travel=None, stored=None):
    """Свой остров с грядками и дровосеком, на него ведёт пристань."""
    pier = {"id": "PIER", "type": "pier", "name": "Пристань", "objAnim": ["small"],
            "travels": [{"location": "isle_x", "level": 2, "dontOpenLocation": False} | (travel or {})]}  # fmt: skip
    browser = web(with_items(pier, {"id": "isle_x", "type": "location", "name": "Песочный"}))
    site = browser.site
    site.objects.append(site.obj(90, "PIER", 90, 90, level=2))
    site.islands = [{"locationId": "isle_x", "maxGameObjectId": 205, "occupiedBrainsCount": 1}]
    site.isles = {"isle_x": [
        site.obj(200, "P_1", 0, 0, jobFinishTime=-1), site.obj(201, "GROUND", 4, 0),
        site.obj(202, "TREE", 30, 30, materialCount=9), site.obj(203, "WG", 32, 30)]}  # fmt: skip
    page = browser.open(
        **{"autozf.settings": {"islands": True} | (stored or {}), "autozf.guests.1.103.777": busy_day()}
    )  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    return site, str(state(page)["log"])


def test_own_island_is_harvested_and_planted(web):
    site, log = own_island(web)
    trip = next(e for e in site.did("gameState") if e["locationId"] == "isle_x")
    assert (trip["user"], trip["objId"], trip["travelId"]) == (None, 90, 0)
    assert [e["objId"] for e in site.did("pick") if e.get("objId") == 200] == [200]
    assert {e["objId"] for e in site.did("buy") if e["itemId"] == "P_1"} >= {200, 201}
    assert (203, 202) in [(e["objId"], e.get("extraId")) for e in site.did("gain")]
    bought = {e["itemId"] for e in site.abroad if e["action"] == "buy"}
    assert bought == {"P_1"}  # на острове покупаются только семена
    assert "остров «Песочный»: собрано грядок 1, посажено 2, рабочих отправлено 1" in log
    assert site.isle == "main"


@pytest.mark.parametrize("travel", [
    {"level": 3}, {"materials": [{"item": "@COINS", "count": 5}]}, {"requirements": [{"x": 1}]},
    {"actions": [{"type": "replaceObjects"}]}, {"dontOpenLocation": True}, {"probability": True},
])  # fmt: skip
def test_costly_or_risky_crossings_are_left_alone(web, travel):
    site, _ = own_island(web, travel)
    assert all(e["locationId"] == "main" for e in site.did("gameState"))


@pytest.mark.parametrize("stored", [{"islands": False}, {"goal": "clear"}])
def test_islands_are_visited_only_when_asked(web, stored):
    site, _ = own_island(web, stored=stored)
    assert all(e["locationId"] == "main" for e in site.did("gameState"))


def test_nothing_starts_until_support_permission_is_confirmed(web):
    browser = web()
    game = {"/play", "/zombiesp/go", "/zombiesp/items", "/profile"}
    page = browser.open(allowed=False, **{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    agree = page.locator(".panel").get_by_role("button", name="Разрешение есть, риск беру на себя")
    agree.wait_for()
    page.get_by_role("button", name="Отмена").click()
    tab(page, "Действия")
    page.locator("[data-task=farm]").click()
    agree.wait_for()
    page.wait_for_timeout(300)
    assert not game & set(browser.site.paths)
    agree.click()
    wait_state(page, "!s.active && s.log?.some((l) => l.text.startsWith('закончено'))")
    assert browser.site.did("dig") and not browser.site.did("trick")  # сделано то, что просили
    page.reload()
    launch(page)
    wait_state(page, "s.cycles === 1")  # второй раз не спрашивает


def test_requests_keep_the_pace(web):
    browser = web(fast=False)
    page = browser.open("/about")
    page.evaluate(
        "() => { window.times = []; const old = fetch;"
        " window.fetch = (...a) => { times.push(Date.now()); return old(...a); }; }"
    )
    launch(page)
    page.wait_for_function("times.length > 8")
    times = page.evaluate("times")
    assert min(b - a for a, b in pairwise(times)) >= 480


def test_every_allowed_action_has_a_game_duration():
    allowed = re.search(r"const ALLOWED = new Set\(\[(.*?)\]\)", SOURCE).group(1)
    table = re.search(r"const COST = \{(.*?)\n  \};", SOURCE, re.DOTALL).group(1)
    timed = re.findall(r"(\w+): GAME\.", table)
    assert sorted(timed) == sorted(re.findall(r"'(\w+)'", allowed))


SPEEDS = "const SPEED = { real: 1, x2: 0.5 };"


def timed(web, tenth, settings):
    """Запустить на десятой доле игрового времени и записать запросы: [время, [действия]]."""
    browser = web(
        SOURCE.replace(SPEEDS, tenth)
        .replace("PACE = 500;", "PACE = 5;")
        .replace("PACE = 1000;", "PACE = 5;"),
        False,
    )
    stored = {"autozf.settings": settings, "autozf.guests.1.103.777": busy_day()}
    page = browser.open("/about", **stored)
    page.evaluate(
        "() => { window.sent = []; const old = fetch; window.fetch = (url, o) => {"
        " const d = o && o.body && JSON.parse(new URLSearchParams(o.body).get('data') || '{}');"
        " if (d && d.events) sent.push([performance.now(), d.events.map((e) => e.action + (e.objId || ''))]);"
        " return old(url, o); }; }"
    )
    launch(page)
    return page


@pytest.mark.parametrize(
    "settings, part",
    [({}, 0.1), ({"careful": False}, 0.1), ({"careful": False, "speed": "x2"}, 0.05)],
)
def test_actions_last_as_long_as_in_the_game(web, settings, part):
    page = timed(web, "const SPEED = { real: 0.1, x2: 0.05 };", settings)
    page.wait_for_function("[1, 2].every((n) => sent.some(([, a]) => a.includes(`dig${n}`)))")
    sent = page.evaluate("sent")
    at = {name: when for when, names in sent for name in names}
    assert all(len([n for n in names if n[:3] in ("pic", "dig")]) <= 1 for _, names in sent)
    first, second = sorted((1, 2), key=lambda n: at[f"pick{n}"])
    # работа героя 1,5 с; до соседней грядки 71 точка экрана, это ещё 0,6 с
    assert 1500 * part - 5 <= at[f"dig{first}"] - at[f"pick{first}"]
    assert 1500 * part - 5 <= at[f"pick{second}"] - at[f"dig{first}"]
    assert 2090 * part - 5 <= at[f"dig{second}"] - at[f"pick{second}"]


def test_turbo_is_dangerous_and_off_until_chosen(web):
    page = web().open(**{"autozf.settings": {"careful": False}})
    page.locator(".pill").click()
    tab(page, "Что делать")
    speed, turbo = page.locator("select[name=speed]"), page.locator("input[name=turbo]")
    assert speed.input_value() == "real" and not turbo.is_checked()
    group = page.locator("fieldset", has=turbo)
    assert group.locator("legend").inner_text().lower() == "опасное"
    turbo.check()
    assert speed.is_disabled()
    page.locator("[data-preset=farm]").click()
    assert turbo.is_checked()  # набор говорит, что делать, а не как быстро
    turbo.uncheck()
    assert speed.is_enabled()


def test_turbo_sends_actions_together(web):
    page = timed(web, SPEEDS, {"careful": False, "turbo": True})
    page.wait_for_function("[1, 2].every((n) => sent.some(([, a]) => a.includes(`dig${n}`)))")
    assert ["pick1", "dig1", "pick2", "dig2"] in [names for _, names in page.evaluate("sent")]


def test_stop_does_not_wait_for_a_slow_action(web):
    page = timed(web, "const SPEED = { real: 100, x2: 1 };", {})
    page.wait_for_function("sent.some(([, a]) => a.some((x) => x.startsWith('pick')))")
    page.locator(".panel .big").click()
    page.wait_for_function(
        "JSON.parse(localStorage.getItem('autozf.state')).active === false", timeout=5000
    )
    assert not [n for _, names in page.evaluate("sent") for n in names if n.startswith("dig")]


def test_continues_after_reload_and_in_one_tab_only(web):
    browser = web()
    first = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(first)
    wait_state(first, "s.cycles === 1")
    first.goto(f"{SITE}/news")
    wait_state(first, "s.cycles === 2")
    second = browser.open("/wiki")
    second.locator(".pill").click()
    second.wait_for_function(
        "document.querySelector('#autozf').shadowRoot.querySelector('.panel h2')"
        ".textContent.startsWith('Ждёт')"
    )
    held = second.evaluate("navigator.locks.query().then((q) => [q.held.length, q.pending.length])")
    assert held == [1, 1]
    first.close()  # работу подхватывает оставшаяся вкладка
    wait_state(second, "s.cycles === 3")
    second.locator(".panel .big").click()
    wait_state(second, "!s.active")


def test_play_page_shows_progress_instead_of_the_game(web):
    browser = web()
    page = browser.open("/play", **{"autozf.guests.1.103.777": busy_day()})
    assert page.locator("#game").is_visible() and not page.locator(".screen").is_visible()
    launch(page)
    page.wait_for_url(f"{SITE}/about")  # играет со страницы «Об игре», панель открыта сама
    page.locator(".panel h2", has_text="Ждёт следующего круга").wait_for()
    page.goto(f"{SITE}/play")
    page.locator(".screen").wait_for()
    assert page.locator("#game").count() == 0 and page.locator(".screen").is_visible()
    page.evaluate("document.body.append(Object.assign(document.createElement('embed')))")
    page.wait_for_function("document.body.children.length === 0")
    page.get_by_role("button", name="Остановить и играть самому").click()
    page.locator("#game").wait_for()
    assert not state(page)["active"] and not page.locator(".screen").is_visible()


def test_other_window_is_explained_and_waited_out(web):
    browser = web()
    page, site = browser.open(**{"autozf.guests.1.103.777": busy_day()}), browser.site
    real, site.event = site.event, lambda event: site.steal()  # ключ пропадает посреди круга
    launch(page)
    wait_state(page, "s.trouble === 'other' && s.nextAt - Date.now() > 13 * 60e3")
    assert "Игра открыта в другом окне" in page.locator(".panel .note:not(.rules)").inner_text()
    site.event = real
    page.get_by_role("button", name="Продолжить сейчас").click()
    wait_state(page, "s.cycles === 1 && !s.trouble")


def test_asks_to_sign_in(web):
    browser = web()
    browser.site.logged_in = False
    page = browser.open()
    launch(page)
    link = page.locator(".panel .note a")
    link.wait_for()
    assert link.get_attribute("href") == "/login"
    assert page.locator("input[type=password]").count() == 0
    assert "/zombiesp/go" not in browser.site.paths
    browser.site.logged_in = True
    page.reload()
    wait_state(page, "s.cycles === 1")


def test_switches_turn_actions_off(web):
    browser = web()
    names = (
        "crops sellCrops plots workers hire bury upgrade build cook craft questGifts collections "
    )
    names += "wishlist takeGifts bonus freeGifts visits host answer palace accept invite"
    page = browser.open(**{"autozf.settings": dict.fromkeys(names.split(), False)})
    launch(page)
    wait_state(page, "s.cycles === 1")
    assert browser.site.events == [] and browser.site.posts == []
    page.locator(".panel .big").click()
    wait_state(page, "!s.active")
    tab(page, "Что делать")
    page.get_by_label("Продавать дешёвые украшения с поля").check()
    page.get_by_label("Грядок не больше").fill("99999")
    page.get_by_label("Грядок не больше").blur()
    saved = page.evaluate("JSON.parse(localStorage.getItem('autozf.settings'))")
    assert saved["sellJunk"] is True and saved["maxPlots"] == 500 and saved["crops"] is False
    tab(page, "Главная")
    page.locator(".panel .big").click()
    wait_state(page, "s.cycles === 1")
    assert [e.get("objId") for e in browser.site.events] == [4]  # продан только забор


def test_day_summary_adds_up_and_skips_what_the_player_earned(web):
    browser = web()
    page, site = browser.open(), browser.site
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    first = page.evaluate("JSON.parse(localStorage['autozf.days.1.103.777'])")[0]
    assert first["by"]["crops"][0] == 2 and first["by"]["crops"][1] > 0  # две грядки, продажа
    assert first["by"]["spend"][1] < 0 and first["by"]["digs"][0] == 2 * len(site.dug) > 0
    assert sum(c[0] for c in first["by"].values()) == site.xp - 40
    assert sum(c[1] for c in first["by"].values()) == site.coins - 1000
    site.xp += 500  # человек поиграл сам между кругами
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    again = page.evaluate("JSON.parse(localStorage['autozf.days.1.103.777'])")[0]
    assert sum(c[0] for c in again["by"].values()) == site.xp - 540
    if not page.locator(".panel").is_visible():
        page.locator(".pill").click()
    table = page.locator(".panel table.day").first
    table.wait_for()
    assert "Клады" in table.inner_text() and "Всего" in table.inner_text()


def test_quests_show_progress_and_what_is_missing(web):
    source = SOURCE.replace(
        "return N;",
        """
        N.missions.Q_T = { id: 'Q_T', name: '<b>Обед</b>', tasks: [
          { id: 'T1', type: 'giveItems', count: 9, item: ['@HONEY'], description: 'Отдай мёд' },
          { id: 'T2', type: 'cook', count: 2, item: ['@HONEY'], description: 'Свари суп' }] };
        return N;""",
        1,
    )
    browser = web(source)
    browser.site.storage["HONEY"] = 4
    quest = {"item": "@Q_T", "type": "gameMission", "tasks": {"T1": {"count": 2}}}
    browser.site.missions = [quest]
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    tab(page, "Задания")
    text = page.locator(".quest").inner_text()
    assert "<b>Обед</b>" in text and "2 из 9" in text and "0 из 2" in text
    assert "HONEY: 3" in text  # 9 нужно, 2 отдали, 4 на складе
    quest["finished"] = True
    page.reload()
    wait_state(page, "s.log.some((l) => l.text.startsWith('круг закончен')) && s.cycles === 2")
    assert page.evaluate("JSON.parse(localStorage['autozf.quests.1.103.777'])") == []


def posts_book(count):
    row = {"k": ["PACK_FREE"], "t": [], "again": 0}
    return {f"1.103.{n}": row for n in range(20, 20 + count)}


def test_knocks_again_as_soon_as_the_server_allows(web):
    browser = web()
    site = browser.site
    site.friends = list(range(20, 24))
    day = busy_day() | {"users": busy_day()["users"] + ["1.103.21", "1.103.22", "1.103.23"]}
    site.packs = [{"item": "@PACK_FREE", "user": f"1.103.{n}"} for n in (20, 21, 22, 23)]
    page = browser.open(**{"autozf.guests.1.103.777": day, "autozf.posts.1.103.777": posts_book(4)})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert {e["user"] for e in site.did("gameState")} <= {"1.103.8", "1.103.9", "1.103.777"}
    site.packs = [p for p in site.packs if p["user"] != "1.103.22"]  # сервер забыл один подарок
    site.events.clear()
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert "1.103.22" in {e["user"] for e in site.did("gameState")}
    assert {"item": "@PACK_FREE", "user": "1.103.22"} in site.packs


def test_full_limit_stops_the_rounds_of_knocking(web):
    browser = web()
    site = browser.site
    site.friends = list(range(20, 26))
    day = busy_day() | {"users": busy_day()["users"] + [f"1.103.{n}" for n in range(21, 26)]}
    site.limit = 0  # сервер молча не засчитывает
    page = browser.open(**{"autozf.guests.1.103.777": day, "autozf.posts.1.103.777": posts_book(6)})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    first = len(site.did("remoteTrickTreating"))
    assert first
    page.locator(".panel .big").click()
    wait_state(page, "!s.active")
    page.locator(".panel .big").click()
    wait_state(page, "s.log.filter((l) => l.text.startsWith('круг закончен')).length === 2")
    assert len(site.did("remoteTrickTreating")) == first
    assert any("сервер принял подарков 2 из 4" in line["text"] for line in state(page)["log"])
    page.reload()  # отказ помнится и после обновления страницы
    wait_state(page, "s.log.filter((l) => l.text.startsWith('круг закончен')).length === 3")
    assert len(site.did("remoteTrickTreating")) == first


def test_besedka_requests_are_answered_without_writing_there(web):
    browser = web()
    site = browser.site
    site.friends = [20, 21]
    site.talk = [
        (20, "Ледяной дворец Постучись к другу и он сможет подарить тебе в ответ что-то."),
        (21, "Мне нужны материалы для строительства. Это МЕЧТА. Её дарят друзья."),
        (99, "Друзья, я посадил фруктовые деревья! Помогите мне."),
    ]
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert "/besedka" in site.paths and "1.103.99" not in {e["user"] for e in site.did("gameState")}
    assert not [p for p, _ in site.posts if p.startswith("/besedka")]


def test_promo_code_waits_for_the_player(web):
    browser = web()
    site = browser.site
    site.news = "Новый промокод! Промокод: SORRY-1412 Награды: Супер-урожай Активировать на сайте"
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    row = page.locator(".panel .promo")
    assert "SORRY-1412" in row.inner_text() and "Супер-урожай" in row.inner_text()
    assert not [p for p, _ in site.posts if p == "/promo"]  # сам скрипт коды не вводит
    row.get_by_role("button").click()
    row.wait_for(state="detached")
    assert [d["code"] for p, d in site.posts if p == "/promo"] == [["SORRY-1412"]]


def swap(number, give, want):
    def side(name, items):
        rows = "".join(
            f'<li class="ob-item"><b class="ob-n">× {n}</b><span class="ob-name">{title}</span></li>'
            for title, n in items
        )
        return f'<section class="{name}"><ul>{rows}</ul></section>'

    body = side("ob-give", give) + side("ob-want", want)
    return f'<div class="card ob-card">обмен № {number} {body}</div>'


def test_trades_show_only_what_is_needed_and_never_agree(web):
    source = SOURCE.replace(
        "return N;",
        """
        N.missions.Q_T = { id: 'Q_T', name: 'Обед', tasks: [
          { id: 'T1', type: 'giveItems', count: 3, item: ['@NEED'], description: 'Отдай' }] };
        return N;""",
        1,
    ).replace(
        "const need = tradeNeeds(),",
        "for (const [id, name] of [['NEED', 'Нужное'], ['EXTRA', 'Лишнее'], ['T_A', 'Двойник'],"
        " ['T_B', 'Двойник']]) { IT[id] = { id, name, type: 'storage' }; items.push(IT[id]); }"
        " const need = tradeNeeds(),",
        1,
    )
    browser = web(source)
    site = browser.site
    site.storage["EXTRA"] = 5
    site.missions = [{"item": "@Q_T", "type": "gameMission", "tasks": {}}]
    site.swaps = (
        swap(11, [("Нужное", 1)], [("Лишнее", 9)])
        + swap(12, [("Нужное", 2)], [("Лишнее", 4)])
        + swap(13, [("Лишнее", 2)], [("Нужное", 1)])
        + swap(14, [("Нужное", 2)], [("Двойник", 1)])
    )
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    saved = page.evaluate("JSON.parse(localStorage['autozf.trades.1.103.777'])")
    assert [t["no"] for t in saved["tips"]] == ["12", "11"] and saved["all"] == 4
    assert saved["tips"][0]["lack"] == "" and saved["tips"][1]["lack"] == "Лишнее: 4"
    tab(page, "Задания")
    assert "Обмен № 12" in page.locator(".swaps").inner_text()
    assert not [p for p, _ in site.posts if "obmen" in p or "trade" in p]


TRADER = "SC_TRADER_GRAVE_FIRST"


def with_items(*rows):
    """Скрипт с добавками к справочнику: поддельный справочник мал."""
    code = f"for (const i of {json.dumps(rows)}) {{ items.push(i); }} "
    mark = "    IT = Object.fromEntries("
    assert SOURCE.count(mark) == 1
    return SOURCE.replace(mark, "    " + code + mark.strip(), 1)


def brisk(source):
    """Заявки в друзья раз в 4 секунды вместо 15: тест проверяет порядок, а не темп."""
    line = "60e3 / settings.invitePace"
    assert source.count(line) == 1
    return source.replace(line, "16e3 / settings.invitePace")


def trader(**extra):
    fence = {"id": TRADER, "type": "traderGrave", "name": "Торговец", "buyCoins": 50000}
    return fence | {"level": 10, "objAnim": ["small"]} | extra


def test_saves_coins_for_the_trader_and_buys_him(web):
    browser = web(with_items(trader()))
    site = browser.site
    site.level = 12
    stored = {"autozf.settings": {"trader": True}, "autozf.guests.1.103.777": busy_day()}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    mode = state(page)["mode"]
    assert mode["name"] == "coins" and "Торговец" in mode["why"]
    assert not [e for e in site.did("buy") if e["itemId"] not in ("P_1", "GROUND", "WG")]
    assert "Режим «Монеты»" in page.locator(".panel .mode:not(.care)").inner_text()
    site.coins = 60000
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert [e["itemId"] for e in site.did("buy")].count(TRADER) == 1
    assert state(page)["mode"]["name"] != "coins" or "Торговец" not in state(page)["mode"]["why"]


def test_mode_can_be_chosen_by_hand(web):
    browser = web()
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    page.locator(".pill").click()
    tab(page, "Что делать")
    page.locator("select[name=mode]").select_option("coins")
    tab(page, "Главная")
    page.locator(".panel .big").click()
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert state(page)["mode"] == {"name": "coins", "why": "выбран вами"}


def test_quest_gift_goes_to_a_friend_who_wants_it(web):
    source = with_items({"id": "GIFT", "type": "storage", "name": "Гайка", "gift": True}).replace(
        "return N;",
        """
        N.missions.Q_T = { id: 'Q_T', name: 'Подарок', tasks: [
          { id: 'T1', type: 'sendGift', count: 2, item: ['@GIFT'], description: 'Подари' }] };
        return N;""",
        1,
    )
    browser = web(source)
    site = browser.site
    site.friends, site.storage["GIFT"] = [20, 21], 5
    site.wishes = {"1.103.21": ["@GIFT"]}
    site.missions = [{"item": "@Q_T", "type": "gameMission", "tasks": {}}]
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["gift"]["user"] for e in site.did("sendGift")] == ["1.103.21", "1.103.b1"]


def test_promo_code_is_entered_only_when_allowed(web):
    browser = web()
    site = browser.site
    site.news = "Промокод: SORRY-1412 Награды: Супер-урожай Активировать на сайте"
    stored = {"autozf.settings": {"promoAuto": True}, "autozf.guests.1.103.777": busy_day()}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [d["code"] for p, d in site.posts if p == "/promo"] == [["SORRY-1412"]]


def codes_sent(site):
    return [d["code"][0] for p, d in site.posts if p == "/promo"]


def news_again(page, site):
    """Открывает вкладку заново: бот продолжает сам и снова смотрит новости."""
    before = site.paths.count("/news")
    page.reload()
    for _ in range(600):
        if site.paths.count("/news") > before and state(page)["nextAt"]:
            return
        page.wait_for_timeout(200)
    raise AssertionError("новости не прочитаны заново")


LONG = "Дорогие фермеры! " + "Спасибо, что вы с нами. " * 12
ARTICLES = {
    26: LONG + "🎁 Промокод — ZOMBIE-5000 Вас ждут: Действует до 01.01.2099 Играть",
    25: LONG
    + "🎁 Промокод: ZOMBIE-100 Награды: - 5 зомбаксов; 📅 Промокод действует до 31.12.2020",
    24: LONG + "🎟 Промокод: SORRY-1412 🔢 Количество активаций: 500 Награды: 🌱 Супер-урожай",
    23: LONG + "🎁 Промокод: OLD-CODE Награды: 1 000 монет",
    22: LONG + "В окне «Новое» есть кнопка «ПРОМОКОД». Код вводится тут же.",
}


@pytest.mark.parametrize("goal", ["none", "story", "clear", "crops", "guests"])
def test_promo_codes_are_entered_once_and_expired_are_skipped(web, goal):
    """Тире вместо двоеточия, срок за обрезом списка, уже введённый код: так бывает на сайте."""
    browser = web()
    site = browser.site
    site.articles, site.entered = ARTICLES, "Вы уже активировали: OLD-CODE"
    stored = {"autozf.settings": {"goal": goal, "promoAuto": True}} | QUIET
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert codes_sent(site) == ["ZOMBIE-5000", "SORRY-1412"]  # первым тот, у которого есть срок
    read = [p for p in site.paths if "/news/" in p]
    assert len(read) == len(ARTICLES)
    page.evaluate("localStorage.setItem('autozf.promoDone.1.103.777', '[]')")
    site.entered = "OLD-CODE ZOMBIE-5000 SORRY-1412"
    news_again(page, site)
    assert len(codes_sent(site)) == 2
    assert [p for p in site.paths if "/news/" in p] == read  # прочитанное второй раз не открываем


@pytest.mark.parametrize(("verdict", "times"), [
    ("<b>Срок промокода истёк</b><p>Этот код больше не действует.</p>", 1),  # ответ сайта 01.01.2027
    ("<b>Подтвердите почту</b>", 3),
])  # fmt: skip
def test_promo_code_is_tried_again_only_when_it_can_still_work(web, verdict, times):
    browser = web()
    site = browser.site
    site.articles = {24: ARTICLES[24]}
    site.verdict = f'<div class="card promo-result promo-warn" role="status">{verdict}</div>'
    page = browser.open(**{"autozf.settings": {"promoAuto": True}} | QUIET)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    for _ in range(3):
        news_again(page, site)
    assert codes_sent(site) == ["SORRY-1412"] * times
    said = [line for line in log_of(page) if "промокод SORRY-1412 (" in line]
    assert said and verdict.split("</b>")[0][3:] in said[-1]


@pytest.mark.parametrize(("goal", "answer"), [
    ("none", None), ("guests", None),
    ("guests", {"status": 502, "body": ""}),  # обрыв: следующая проверка по расписанию, работа идёт
    ("guests", {"status": 403, "body": ""}),  # запрет: полная остановка, как везде
])  # fmt: skip
def test_new_promo_code_is_noticed_during_the_pause(web, goal, answer):
    """«Ходить в гости» ходит раз в сутки: ждать круга коду нельзя, запас у него мал."""
    often = "settings.promoAuto ? MINUTE * 30"
    assert SOURCE.count(often) == 1
    browser = web(SOURCE.replace(often, "settings.promoAuto ? 4000"))
    site = browser.site
    page = browser.open(**{"autozf.settings": {"goal": goal, "promoAuto": True}} | QUIET)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    planned = state(page)["nextAt"]
    if answer:
        site.failing = lambda url, data: answer if url.endswith("/news") else None
    site.articles = {24: ARTICLES[24]}
    if answer and answer["status"] == 403:
        wait_halt(page)
        return
    if answer:
        wait_state(page, "s.log.some((x) => x.text.includes('новости не прочитаны'))")
        site.failing = None
    for _ in range(150):
        if codes_sent(site):
            break
        page.wait_for_timeout(200)
    assert codes_sent(site) == ["SORRY-1412"]
    after = state(page)
    assert after["cycles"] == 1 and after["nextAt"] == planned and after["active"]


def test_promo_codes_wait_for_the_player_by_default(web):
    browser = web()
    browser.site.articles = ARTICLES
    page = browser.open(**QUIET)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert not codes_sent(browser.site)
    shown = page.locator(".panel .promo").all_inner_texts()
    assert len(shown) == 3 and not any("ZOMBIE-100" in text for text in shown)


def test_error_note_goes_away_with_the_next_try(web):
    slow = "    const text = await (await request('/zombiesp/items'"
    assert SOURCE.count(slow) == 1
    wait = (
        "    if (window.again) await new Promise((r) => setTimeout(r, 3000)); window.again = 1;\n"
    )
    browser = web(SOURCE.replace(slow, wait + slow))
    browser.site.broken = 1
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    note = page.locator(".panel .note:not(.rules)")
    wait_state(page, "s.problem.includes('502') && s.nextAt")
    assert note.is_visible()
    note.get_by_role("button").click()
    note.wait_for(state="hidden", timeout=2500)  # справочник ещё грузится, а ошибки уже нет
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert not note.is_visible() and any("502" in line["text"] for line in state(page)["log"])


def test_header_changes_would_ask_the_player_again():
    """Tampermonkey обновляет молча, пока не меняются права и адреса: менять эти строки только всерьёз."""
    rights = {name: header(name) for name in ("match", "include", "grant", "require", "connect")}
    asked = {"grant": ["GM_xmlhttpRequest"], "connect": ["textdb.dev"]}  # с 1.11.0
    assert rights == {"match": [f"{SITE}/*"], "include": [], "require": []} | asked


def watchful(loader=False):
    """Скрипт, который часто проверяет обновление. «Установленную» версию задаёт localStorage.installed."""
    source = SOURCE
    for old, new in (
        ("const LOOK = 10 * MINUTE, FRAME_WAIT = 20e3;", "const LOOK = 700, FRAME_WAIT = 1500;"),
        ("touched < 2 * MINUTE", "touched < 1000"),
        ("checkInstalled(); shareReport(); }, 60e3)", "checkInstalled(); shareReport(); }, 300)"),
        ("const VERSION = '", "const VERSION = localStorage.installed || '"),
    ):
        assert source.count(old) == 1, old
        source = source.replace(old, new)
    meta = f"const GM_info = {json.dumps({'scriptMetaStr': LOADER})};\n" if loader else ""
    # сломанная версия не запускается нигде, кроме уже открытой страницы
    return f"if (localStorage.installed !== 'broken') {{ {meta}{source}\n }}"


@pytest.mark.parametrize("loader", [False, True])
def test_page_reloads_only_when_a_new_version_is_installed(web, loader):
    browser = web(watchful(loader))
    site = browser.site
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.evaluate("window.old = true")

    def looks(count):  # дождаться ещё нескольких проверок
        end = site.paths.count("/about") + count
        for _ in range(100):
            if site.paths.count("/about") >= end:
                return page.wait_for_timeout(700)
            page.wait_for_timeout(100)
        raise AssertionError("проверок обновления нет")

    now = header("version")[0]
    for installed in ("", now, "0.9.9", "broken", "9.x"):  # та же, старая, сломанная, непонятная
        page.evaluate("v => { localStorage.installed = v; }", installed)
        looks(2)
        assert page.evaluate("window.old"), installed
    games = site.paths.count("/zombiesp/go")
    looks(1)
    assert site.paths.count("/zombiesp/go") == games  # сама проверка в игру не ходит
    page.evaluate("localStorage.installed = '10.0.0'")  # 10 больше 9, хотя по алфавиту наоборот
    page.wait_for_function("!window.old && document.querySelector('#autozf')")
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert f"скрипт обновился: {now} → 10.0.0" in [line["text"] for line in state(page)["log"]]
    assert page.locator(".panel").is_visible() and site.paths.count("/zombiesp/items") == 1
    assert page.get_by_text("через загрузчик").count() == int(loader)
    looks(2)
    assert page.locator("iframe").count() <= 1 and state(page)["cycles"] == 2


@pytest.mark.parametrize("version, told", [("99.0.0", 1), ("0.1.0", 0)])
def test_loader_newer_than_the_code_is_explained(web, version, told):
    """GitHub отдал загрузчику старую копию кода: сама она не обновится, если «Всегда» не включено."""
    info = json.dumps({"scriptMetaStr": LOADER, "script": {"version": version}})
    page = web(f"const GM_info = {info};\n{SOURCE}").open()
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    log = [line["text"] for line in state(page)["log"]]
    assert len([text for text in log if "загрузчик уже версии 99.0.0" in text]) == told


def test_new_version_waits_for_the_round_and_for_the_player(web):
    browser = web(watchful())
    site = browser.site
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.evaluate("window.old = true; localStorage.installed = '9.0.0'")
    for _ in range(12):  # человек водит колесом: страницу не трогаем
        page.mouse.wheel(0, 1)
        page.wait_for_timeout(300)
    assert page.evaluate("window.old")
    page.wait_for_function("!window.old")
    assert site.did("pick")


def test_preset_for_knocking_only(web):
    browser = web()
    site = browser.site
    site.friends = [20, 21, 22]
    site.levels = {"1.103.20": 5, "1.103.21": 60, "1.103.22": 30}
    page = browser.open()
    page.locator(".pill").click()
    tab(page, "Что делать")
    page.locator("[data-preset=knock]").click()
    on = page.locator(".panel input[type=checkbox]:checked").evaluate_all("l => l.map(e => e.name)")
    assert set(on) == {
        "careful",
        "takeGifts",
        "host",
        "answer",
        "visits",
        "treats",
        "festive",
        "besedka",
    }
    tab(page, "Главная")
    page.locator(".panel .big").click()
    wait_state(page, "s.cycles === 1 && s.nextAt")
    done = {e["action"] for e in site.events}
    assert not done & {"dig", "buy", "sell", "gain", "remoteDig", "sendFreeGifts"}
    assert site.did("remoteTrickTreating") and state(page)["mode"] is None
    seen = [e["user"].split(".")[-1] for e in site.did("gameState")]
    order = [u for u in seen if u in ("20", "21", "22")]
    assert order == ["21", "22", "20"]  # с самого высокого уровня


def test_clear_all_and_take_it_back(web):
    page = web().open(**{"autozf.settings": {"giftMsg": "Привет", "invite": True}})
    page.locator(".pill").click()
    tab(page, "Что делать")
    checked = page.locator(".panel input[type=checkbox]:checked:not([name=careful])")
    before = checked.count()
    page.get_by_role("button", name="Снять все").click()
    assert checked.count() == 0
    page.get_by_role("button", name="Вернуть как было").click()
    assert checked.count() == before and page.locator("input[name=invite]").is_checked()
    assert page.locator("input[name=giftMsg]").input_value() == "Привет"


def test_goes_where_a_gift_note_invites(web):
    browser = web()
    site = browser.site
    site.friends = [20, 21, 22, 23]
    notes = {
        20: "Тук-тук!",
        21: "Спасибо за праздничный подарок!",
        22: "Дворцы, заходи",
        23: "Штука",
    }
    site.gifts = [
        {"id": n, "item": "@CR_44", "count": 1, "msg": text, "user": f"1.103.{n}"}
        for n, text in notes.items()
    ]
    day = busy_day() | {"users": busy_day()["users"] + ["1.103.21", "1.103.22", "1.103.23"]}
    page = browser.open(**{"autozf.guests.1.103.777": day})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    went = {e["user"] for e in site.did("gameState")} & {f"1.103.{n}" for n in notes}
    assert went == {"1.103.20", "1.103.22"} and site.gifts == []


def test_plots_are_packed_to_make_room(web):
    """Четыре площадки 10×10, в середине каждой грядка: ни грядке, ни Торговцу места нет."""
    browser = web(with_items(trader(objAnim=["ground"])))
    site = browser.site
    cells = [
        int(x % 10 < 5 and y % 10 < 5 and x < 20 and y < 20) for y in range(64) for x in range(64)
    ]
    site.world = zlib.compress(struct.pack(">2i4096i", 64, 64, *cells))
    others = [o for o in site.objects if o["item"] in ("@TREE", "@WG")]
    spots = [(3, 3), (23, 3), (3, 23), (23, 23)]
    site.objects = others + [
        site.obj(20 + n, "P_1", x, y, jobFinishTime=3_600_000) for n, (x, y) in enumerate(spots)
    ]
    site.level, site.coins = 12, 60000
    stored = {"autozf.settings": {"trader": True}, "autozf.guests.1.103.777": busy_day()}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert site.did("move") and not site.did("sell")
    big = [o for o in site.objects if o["item"] in (f"@{TRADER}", "@P_1", "@GROUND")]
    assert [o["item"] for o in big].count(f"@{TRADER}") == 1 and len(big) > 5
    taken = [
        (x, y) for o in big for x in range(o["x"], o["x"] + 4) for y in range(o["y"], o["y"] + 4)
    ]
    assert len(taken) == len(set(taken))  # ничего не наложилось
    assert all(cells[(y // 2) * 64 + x // 2] for x, y in taken)  # и не вылезло за участок
    assert any("расставил ферму плотнее" in line["text"] for line in state(page)["log"])


def test_buildings_move_too_when_plots_alone_do_not_help(web):
    """Полоса 36×4, между всеми щели в 3 клетки. Впритык всё встаёт, только если сдвинуть и дом."""
    house = {"id": "HOUSE", "type": "building", "name": "Дом", "moved": True, "objAnim": ["ground"]}
    rock = {"id": "ROCK", "type": "stone", "name": "Камень", "moved": False, "objAnim": ["small"]}
    browser = web(with_items(house, rock))
    site = browser.site
    cells = [int(y < 2 and x < 18) for y in range(64) for x in range(64)]
    site.world = zlib.compress(struct.pack(">2i4096i", 64, 64, *cells))
    others = [o for o in site.objects if o["item"] in ("@TREE", "@WG")]
    spots = [(3, 0), (10, 0), (24, 0), (31, 0)]
    island = [(40, 0)]  # эта грядка вне участка: её не трогаем
    site.objects = others + [
        site.obj(20 + n, "P_1", x, y, jobFinishTime=3_600_000)
        for n, (x, y) in enumerate(spots + island)
    ]
    site.objects += [site.obj(40, "HOUSE", 17, 0), site.obj(41, "ROCK", 60, 60)]
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    moved = {e["objId"] for e in site.did("move")}
    assert moved and not moved & {24, 41}  # чужой участок и камень на месте
    inside = [o for o in site.objects if o["item"] in ("@P_1", "@HOUSE") and o["x"] < 36]
    assert sorted(o["x"] for o in inside) == list(range(0, 36, 4))  # влезли ещё четыре


def swap_with_form(number, give, want):
    form = (
        f'<form method="post" action="/obmen/{number}/accept"><input name="csrf" value="t"></form>'
    )
    return swap(number, give, want).replace("</div>", form + "</div>")


@pytest.mark.parametrize(("chosen", "price", "taken"), [
    ({}, "Лишнее", []),
    ({"tradesAuto": True}, "Лишнее", [12]),
    ({"tradesAuto": True}, "Звезда", []),  # вещи из коллекций и наборы без полного обмена не отдаём
    ({"tradesAuto": True}, "Звёзды", []),
    ({"tradesAuto": True, "allSets": True}, "Звезда", [12]),
    ({"tradesAuto": True, "allSets": True}, "Тыква", []),  # Хэллоуин не отдаём никогда
    ({"tradesAuto": True, "allSets": True}, "Хэллоуин", []),
])  # fmt: skip
def test_trade_is_accepted_only_when_allowed(web, chosen, price, taken):
    items = [
        {"id": "NEED", "name": "Нужное", "type": "storage"},
        {"id": "EXTRA", "name": "Лишнее", "type": "storage"},
        {"id": "KEEPER", "name": "Торговец", "type": "traderGrave", "objAnim": ["small"]},
        STARS | {"prizes": []}, STAR,
        STARS | {"id": "C_29", "name": "Хэллоуин", "items": ["@C_29_1"], "prizes": []},
        STAR | {"id": "C_29_1", "name": "Тыква"},
    ]  # fmt: skip
    source = with_items(*items).replace(
        "return N;",
        """
        N.missions.Q_T = { id: 'Q_T', name: 'Обед', tasks: [
          { id: 'T1', type: 'giveItems', count: 3, item: ['@NEED'], description: 'Отдай' }] };
        return N;""",
        1,
    )
    browser = web(source)
    site = browser.site
    site.storage["EXTRA"] = 5
    site.objects.append(site.obj(30, "KEEPER", 60, 60))
    site.missions = [{"item": "@Q_T", "type": "gameMission", "tasks": {}}]
    site.swaps = swap_with_form(11, [("Нужное", 1)], [(price, 9)])
    site.swaps += swap_with_form(12, [("Нужное", 2)], [(price, 4)])
    site.extra = {"collectionItems": {"C_1_1": 5, "C_29_1": 5}}
    stored = {"autozf.settings": chosen, "autozf.guests.1.103.777": busy_day()}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [p for p, _ in site.posts if "obmen" in p] == [f"/obmen/{no}/accept" for no in taken]


def test_never_pays_to_skip_and_stops_if_cash_drops(web):
    sent = re.search(r"const ALLOWED = new Set\(\[(.*?)\]\)", SOURCE).group(1)
    assert not re.search("skip|speed|buyPack|magic", sent)
    browser = web()
    browser.site.thief = True
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "!s.active && s.log.some((l) => l.text.includes('Зомбаксов стало меньше'))")
    assert page.evaluate("localStorage['autozf.on']") == "false"


@pytest.mark.parametrize("sell", [False, True])
def test_only_spare_free_gifts_are_sold(web, sell):
    house = {"id": "HOUSE", "type": "building", "name": "Дом", "objAnim": ["small"]}
    house["upgrades"] = [{"materials": [{"item": "@CR_44", "count": n}]} for n in (10, 30)]
    logs = {"id": "LOG", "type": "storage", "name": "Брёвна", "sellCoins": 9}
    peace = {"id": "CR_44", "type": "storage", "name": "Мир", "sellCoins": 500}
    source = with_items(house, logs, peace)
    browser = web(source)
    site = browser.site
    site.storage |= {"CR_44": 100, "LOG": 300}
    site.objects.append({**site.obj(50, "HOUSE", 60, 60), "level": 1})
    stored = {"autozf.settings": {"sellExtra": sell, "upgrade": False, "freeGifts": False}}
    page = browser.open(**stored, **{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    sold = {e["itemId"]: e["count"] for e in site.did("sell")}
    assert sold.get("CR_44") == (50 if sell else None) and "LOG" not in sold  # 30 на дом и 20 запас


def test_nothing_is_bought_for_experience(web):
    snowman = {"id": "B_SNOWMAN", "type": "building", "name": "Снеговик", "buyCoins": 5000}
    browser = web(with_items(snowman | {"level": 1, "xp": 50, "objAnim": ["small"]}))
    browser.site.level, browser.site.coins = 12, 90000
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert "B_SNOWMAN" not in [e["itemId"] for e in browser.site.did("buy")]
    assert state(page)["mode"]["name"] != "xp"


def test_bought_bags_stay_closed(web):
    browser = web()
    site = browser.site
    site.objects += [site.obj(50, "BAG", 50, 50), site.obj(51, "BOX", 54, 50)]
    page = browser.open()
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    picked = [e.get("objId") for e in site.did("pick")]
    assert 51 in picked and 1 in picked  # сундук от дерева у себя и сундук у друга
    assert 50 not in picked and 9 not in picked


def test_player_chooses_what_to_sow(web):
    browser = web()
    site = browser.site
    stored = {"autozf.settings": {"sow": "wait"}, "autozf.guests.1.103.777": busy_day()}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    grown = [e["itemId"] for e in site.did("buy")]
    assert "S_1" not in grown and "P_1" not in grown and site.did("pick")
    assert "жду, что вы выберете" in json.dumps(state(page)["log"], ensure_ascii=False)
    page.get_by_role("dialog").get_by_label("Что сажать").select_option("P_1")
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert "P_1" in [e["itemId"] for e in site.did("buy")]


@pytest.mark.parametrize("bought", [False, True])
def test_closed_land_is_left_alone(web, bought):
    browser = web()
    site = browser.site
    cells = [4 if x < 16 and y >= 32 else 1 for y in range(64) for x in range(64)]
    site.world = zlib.compress(struct.pack(">2i4096i", 64, 64, *cells))
    site.areas = ["second"] if bought else []
    site.objects = [o for o in site.objects if o["item"] != "@TREE"]
    site.objects.append(site.obj(5, "TREE", 10, 80, materialCount=9))
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert (5 in [e.get("extraId") for e in site.did("gain")]) == bought


def test_new_objects_get_numbers_above_other_islands(web):
    browser = web()
    site = browser.site
    site.coins = 9000
    site.islands = [
        {
            "locationId": "isle_01",
            "maxGameObjectId": 7000,
            "occupiedBrainsCount": 2,
            "openedAreas": [],
        }
    ]
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    fresh = [e["objId"] for e in site.did("buy") if e["itemId"] == "GROUND"]
    assert fresh and min(fresh) > 7000


def with_mail(source=SOURCE):
    """Скрипт с поддельной почтой: что ушло на textdb.dev, лежит в localStorage под «mail»."""
    return (
        """const GM_xmlhttpRequest = ({ method, url, data, onload, onerror }) => {
      if (localStorage.mailDown) return setTimeout(onerror);
      if (localStorage.mailPicky && typeof data === 'string') return setTimeout(() => onload({ status: 500 }));
      const all = JSON.parse(localStorage.mail || '{}');
      if (data instanceof Blob) {
        if (data.type !== 'text/plain') return setTimeout(() => onload({ status: 500 }));
        return data.text().then((t) => { all[url] = t; localStorage.mail = JSON.stringify(all); onload({ status: 200, responseText: t }); });
      }
      if (method === 'POST') { all[url] = data; localStorage.mail = JSON.stringify(all); }
      // настоящий Tampermonkey на пустой ответ даёт undefined, а не пустую строку
      if (localStorage.mailTorn && method === 'GET') return setTimeout(() => onload({ status: 200, responseHeaders: 'content-length: 38' }));
      setTimeout(() => onload({ status: 200, responseText: all[url] || undefined, responseHeaders: 'content-length: ' + (all[url] || '').length }));
    };\n"""
        + source
    )


def mail(page):
    return page.evaluate("JSON.parse(localStorage.mail || '{}')")


def test_reports_need_a_clear_yes_before_the_start(web):
    browser = web(with_mail())
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    panel = page.locator(".panel")
    panel.get_by_text("Отправлять автору отчёты").wait_for()
    page.wait_for_timeout(200)
    assert not browser.site.did("pick")  # без ответа не играет
    panel.get_by_role("button", name="Показать, что уйдёт").click()
    assert "Отчёт autoZF" in panel.get_by_label("Пример отчёта").input_value()
    panel.get_by_role("button", name="Не отправлять", exact=True).click()
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.reload()  # второй раз не спрашивает
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert mail(page) == {}


def test_running_script_sends_nothing_until_asked(web):
    page = web(with_mail()).open(**{"autozf.on": True, "autozf.guests.1.103.777": busy_day()})
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.wait_for_timeout(300)
    assert mail(page) == {}


def test_report_is_sealed_signed_and_can_be_erased(web):
    pytest.importorskip("cryptography")
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    spec = importlib.util.spec_from_file_location("reader", ROOT / "tools/read_reports.py")
    reader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reader)
    secret = rsa.generate_private_key(65537, 2048)
    form = serialization.PublicFormat.SubjectPublicKeyInfo
    public = secret.public_key().public_bytes(serialization.Encoding.DER, form)
    key = base64.b64encode(public).decode()
    source, count = re.subn(r"const REPORT_KEY = '.*?'", f"const REPORT_KEY = '{key}'", SOURCE)
    assert count == 1
    browser = web(with_mail(source))
    browser.site.xp = 13991
    page = browser.open(**{"autozf.settings": {"giftMsg": "Секретная подпись"}})
    launch(page)
    page.locator(".panel").get_by_role("button", name="Отправлять", exact=True).click()
    page.wait_for_function("localStorage['autozf.shareFail'] === '\"\"'")
    sent = {url.rsplit("/", 1)[1]: text for url, text in mail(page).items()}
    slot = sent.pop(reader.INDEX)
    sealed = sent.pop(slot)
    assert not sent and "Отчёт" not in sealed
    text = reader.decrypt(reader.verify(slot, sealed), secret)
    assert "Отчёт autoZF " in text and "собрано грядок" in text and ", 14000, " in text
    assert "Подробности:" in text and '"мозги"' in text and "запуск: " in text
    for private in ("Аня", "Вася", "1.103.", "Секретная", "13991"):
        assert private not in text
    fake = json.loads(sealed)
    fake["body"] = fake["body"][:-8] + "AAAAAAA="
    with pytest.raises(ValueError, match="подпись"):
        reader.verify(slot, json.dumps(fake))
    with pytest.raises(ValueError, match="не от этой"):
        reader.verify(slot[:-2] + "99", sealed)
    tab(page, "Действия")
    page.get_by_role("button", name="Удалить отправленные").click()
    page.get_by_text("Отправленные отчёты затёрты").wait_for()
    assert mail(page)[f"https://textdb.dev/api/data/{slot}"] == "deleted"
    page.get_by_role("button", name="Больше не отправлять").click()
    assert page.evaluate("localStorage['autozf.share']") == "false"


def last_report(page):
    return page.evaluate(
        "(JSON.parse(localStorage['autozf.shareSent'] || 'null') || {}).text || ''"
    )


def quick_beat():
    """Проверка «не пора ли отправить» идёт раз в минуту; в тесте пять раз в секунду."""
    old = "shareReport(); }, 60e3);"
    assert SOURCE.count(old) == 1
    return with_mail(SOURCE.replace(old, "shareReport(); }, 200);"))


def test_old_consent_keeps_only_the_old_reports_until_answered(web):
    browser = web(quick_beat())
    page = browser.open(**{
        "autozf.on": True, "autozf.share": True, "autozf.shareTerms": 2,
        "autozf.guests.1.103.777": busy_day(),
    })  # fmt: skip
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.wait_for_function("!!localStorage['autozf.shareSent']")
    assert "Журнал:" in last_report(page) and "Подробности:" not in last_report(page)
    if not page.locator(".panel").is_visible():
        page.locator(".pill").click()
    panel = page.locator(".panel")
    panel.get_by_text("Отчёты стали чаще и подробнее").wait_for()  # работа при этом не стоит
    assert panel.locator(".big").inner_text() == "Остановить"
    panel.get_by_role("button", name="Отправлять", exact=True).click()
    page.wait_for_function("localStorage['autozf.shareSent'].includes('Подробности:')")
    assert not panel.get_by_text("Отчёты стали чаще и подробнее").is_visible()


def test_report_tells_the_request_but_not_the_answer(web):
    """В ответе сайта бывают имена: он остаётся в браузере, автору уходит только запрос и код."""
    browser = web(quick_beat())
    browser.site.failing = lambda url, data: {"status": 502, "body": REFUSED, "headers": {"content-type": "text/html; charset=utf-8"}} if data and '"EVT"' in data else None  # fmt: skip
    page = browser.open(**{"autozf.share": True, "autozf.shareTerms": 3} | QUIET)
    launch(page)
    wait_state(page, "s.trouble === 'net'")
    page.evaluate("localStorage['autozf.shareLast'] = 0; localStorage['autozf.shareHot'] = true")
    page.wait_for_function("(localStorage['autozf.shareSent'] || '').includes('ответ 502')")
    text = last_report(page)
    assert "POST /zombiesp/go (" in text and "Вася" not in text and "Лимит заявок" not in text
    assert "Вася" in page.evaluate("localStorage['autozf.faults']")


def test_important_news_go_out_soon_and_silence_sends_nothing(web):
    browser = web(quick_beat())
    page = browser.open(**{
        "autozf.share": True, "autozf.shareTerms": 3, "autozf.guests.1.103.777": busy_day(),
        "autozf.settings": {"careful": False},
    })  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.wait_for_function("!!localStorage['autozf.shareSent']")
    ago = "(m, hot) => { localStorage['autozf.shareLast'] = Date.now() - m * 6e4;"
    ago += " localStorage['autozf.shareHot'] = hot; }"
    page.evaluate(ago.replace("(m, hot)", "([m, hot])"), [1, False])
    tab(page, "Что делать")
    page.evaluate("window.wasSent = localStorage['autozf.shareSent']")
    page.locator("select[name=speed]").wait_for()
    page.locator("select[name=speed]").select_option("x2")
    page.wait_for_timeout(700)
    assert page.evaluate("window.wasSent === localStorage['autozf.shareSent']")  # минуты мало
    page.evaluate("localStorage['autozf.shareLast'] = Date.now() - 3 * 6e4")
    page.wait_for_function("window.wasSent !== localStorage['autozf.shareSent']")
    assert "speed real → x2" in last_report(page)
    sent = page.evaluate("localStorage['autozf.shareSent']")
    page.evaluate("localStorage['autozf.shareNext'] = 1")  # срок настал, а нового нет
    page.wait_for_timeout(700)
    assert page.evaluate("localStorage['autozf.shareSent']") == sent


def test_refusal_names_the_action_in_details(web):
    source = broken(("S.playerStatus.useBrain === true ? 1 : 0", "false ? 1 : 0"))
    browser, _ = seven_pairs(web, True, source=source)
    page, _ = clear_round(browser, "wood")
    lines = [x["text"] for x in page.evaluate("JSON.parse(localStorage['autozf.trace'])")]
    assert any(x.startswith("отказ сервера: SERVER_NO_BRAINS ← gain WG") for x in lines)
    assert any("Действия: " in x and "gain 10" in x and "Этапы: " in x for x in lines)
    assert any(x.startswith("рабочие: ") and "WG2: в пути (7)" in x for x in lines)


def test_report_goes_as_a_file_when_the_manager_spoils_the_type(web):
    page = web(with_mail()).open(**{"autozf.share": True, "autozf.shareTerms": 3})
    page.evaluate("localStorage.mailPicky = 1")
    launch(page)
    page.wait_for_function("Object.keys(JSON.parse(localStorage.mail || '{}')).length === 2")


def test_unread_report_list_is_not_wiped(web):
    page = web(with_mail()).open(**{"autozf.share": True, "autozf.shareTerms": 3})
    page.evaluate("localStorage.mailTorn = 1")
    launch(page)
    page.wait_for_function("(localStorage['autozf.shareFail'] || '').includes('не прочитан')")
    assert [url for url in mail(page) if url.endswith("autozf-reports-1")] == []


def test_failed_report_does_not_stop_the_game(web):
    browser = web(with_mail())
    page = browser.open(
        **{"autozf.share": True, "autozf.shareTerms": 3, "autozf.guests.1.103.777": busy_day()}
    )
    page.evaluate("localStorage.mailDown = 1")
    launch(page)
    page.wait_for_function("(localStorage['autozf.shareFail'] || '').includes('нет связи')")
    wait_state(page, "s.cycles === 1 && s.nextAt && !s.problem")


def kitchen():
    return [
        {"id": "COOK", "type": "cookGrave", "name": "Повара", "objAnim": ["small"]},
        {"id": "S_9", "type": "storage", "name": "Суп", "sellCoins": 300},
        {"id": "S_8", "type": "storage", "name": "Пустышка", "sellCoins": 1},
    ] + [
        {"id": f"RECIPE_{n}", "type": "recipe", "name": dish, "cookingTime": 300,
         "result": f"@{dish}", "ingridients": [{"item": "@S_1", "count": 2}]}
        for n, dish in ((1, "S_9"), (2, "S_8"))
    ]  # fmt: skip


@pytest.mark.parametrize("sale", [True, False])
def test_free_cooks_make_the_dish_that_pays_best(web, sale):
    browser = web(with_items(*kitchen()))
    site = browser.site
    site.objects.append(site.obj(60, "COOK", 60, 60))
    site.storage |= {"S_1": 5, "S_9": 3}
    stored = {"autozf.settings": {"cookSell": sale}, "autozf.guests.1.103.777": busy_day()}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["itemId"] for e in site.did("cook")] == (["RECIPE_1"] * 2 if sale else [])
    assert ("S_9" in [e.get("itemId") for e in site.did("sell")]) == sale


@pytest.mark.parametrize(
    ("stock", "quest", "clover"),
    [
        (0, False, 10),
        (20, False, 10),  # запас на складе грядок не отменяет: иначе через час-другой повар встанет
        (90, False, 0),  # хватит, пока растёт подсолнух и сам клевер
        (10, True, 5),  # подсолнух просит задание: ему половина поля
        (20, "далеко", 10),  # этот урожай пока не посадить, место под него не держим
    ],
)
def test_cooks_have_beds_of_their_own(web, stock, quest, clover):
    """Повар съедает 24 клевера в час, на десяти грядках столько не вырастить: клевер занимает всё, что можно."""
    sun = {"id": "SUN", "type": "seed", "name": "Подсолнух", "buyCoins": 10, "xp": 0, "level": 1,
           "harvestTime": 14400, "storageItem": "@S_SUN", "objAnim": ["ground"]}  # fmt: skip
    rare = sun | {"id": "RARE", "name": "Роза", "level": 90, "storageItem": "@S_RARE"}
    want = "@S_RARE" if quest == "далеко" else "@S_SUN"
    rows = [sun, rare, {"id": "S_SUN", "type": "storage", "name": "Семечки", "sellCoins": 130},
            {"id": "S_RARE", "type": "storage", "name": "Розы", "sellCoins": 900},
            {"id": "Q_1", "type": "gameMission", "name": "Букет", "tasks": [
                {"id": "T1", "type": "pick", "item": [want], "count": 50}]}]  # fmt: skip
    browser = web(with_items(*kitchen(), *rows))
    site = browser.site
    site.objects = [site.obj(n, "GROUND", 4 * n, 0) for n in range(1, 11)]
    busy = {"isUp": True, "currentRecipe": "@RECIPE_1", "jobEndTime": 9_000_000}
    waits = ["@RECIPE_1", "@RECIPE_1"]
    site.objects.append(site.obj(60, "COOK", 60, 60, pendingRecipes=waits, **busy))
    site.storage, site.coins, site.prices = {"S_1": stock}, 5_000_000, {"S_1": 22}
    if quest:
        site.missions = [{"item": "@Q_1", "type": "gameMission", "finished": False, "tasks": {}}]
    stored = {"autozf.settings": {"plots": False}, "autozf.guests.1.103.777": busy_day()}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    sown = [e["itemId"] for e in site.did("buy")]
    assert (sown.count("P_1"), sown.count("SUN")) == (clover, 10 - clover)
    assert sold(site).get("S_1", 0) == max(0, stock - 40)  # запас повара не продаём, только лишнее


def paint_shop(web, level=3, coins=3000, **settings):
    """Повара, Маяк и три готовых супа: суп стоит 300, краска из него и 1000 монет — 1800."""
    craft = {"id": "7", "level": 3, "name": "Краска", "result": "@PAINT", "resultCount": 1,
             "materials": [{"item": "@S_9", "count": 1}, {"item": "@COINS", "count": 1000}]}  # fmt: skip
    rows = [{"id": "LIGHT", "type": "building", "name": "Маяк", "objAnim": ["small"], "crafts": [craft]},
            {"id": "PAINT", "type": "storage", "name": "Краска", "sellCoins": 1800}]  # fmt: skip
    browser = web(with_items(*kitchen(), *rows))
    site = browser.site
    site.objects += [site.obj(60, "COOK", 60, 60), site.obj(61, "LIGHT", 70, 70, level=level)]
    site.storage, site.coins = {"S_1": 0, "S_9": 3}, coins
    site.prices = {"S_9": 300, "PAINT": 1800, "S_1": 22}
    site.crafts = {"7": ({"S_9": 1}, 1000, "PAINT", 1)}
    stored = {"autozf.settings": settings, "autozf.guests.1.103.777": busy_day()}
    return browser, browser.open(**stored)


def sold(site):
    out = {}
    for e in site.did("sell"):
        out[e["itemId"]] = out.get(e["itemId"], 0) + e["count"]
    return out


def test_dish_is_turned_into_paint_and_sold(web):
    browser, page = paint_shop(web)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    site = browser.site
    assert len(site.did("craft")) == 3 and sold(site)["PAINT"] == 3 and "S_9" not in sold(site)
    order = [e["action"] for e in site.events if e["action"] in ("craft", "sell") and e.get("itemId") != "S_1"]  # fmt: skip
    assert order == ["craft", "sell", "craft", "craft", "sell"]  # первую пробуем одну
    assert "изготовил и продал: Краска (3)" in str(state(page)["log"])


@pytest.mark.parametrize(
    "case", [{"level": 2}, {"coins": 900}, {"craftSell": False}, {"reserve": 2500}]
)
def test_dish_is_sold_as_is_when_paint_is_out_of_reach(web, case):
    browser, page = paint_shop(web, **case)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert not browser.site.did("craft") and sold(browser.site)["S_9"] == 3


@pytest.mark.parametrize(("glue", "mode", "kept"), [(3, "parts", True), (4, "parts", False), (3, "coins", False)])  # fmt: skip
def test_dishes_wait_for_an_almost_ready_workshop(web, glue, mode, kept):
    """Маяк 2-го уровня: до 3-го не хватает деталей. Если их не больше трёх, супы копим на краску."""
    craft = {"id": "7", "level": 3, "name": "Краска", "result": "@PAINT", "materials": [
        {"item": "@S_9", "count": 1}, {"item": "@COINS", "count": 1000}]}  # fmt: skip
    rows = [{"id": "LIGHT", "type": "building", "name": "Маяк", "objAnim": ["small"], "crafts": [craft],
             "upgrades": [{}, {}, {"materials": [{"item": "@GLUE", "count": glue}]}]},
            {"id": "PAINT", "type": "storage", "name": "Краска", "sellCoins": 1800},
            {"id": "GLUE", "type": "storage", "name": "Клей"}]  # fmt: skip
    browser = web(with_items(*kitchen(), *rows))
    site = browser.site
    site.objects += [site.obj(60, "COOK", 60, 60), site.obj(61, "LIGHT", 70, 70, level=2)]
    site.storage, site.coins = {"S_1": 0, "S_9": 3}, 3000
    page = browser.open(
        **{"autozf.settings": {"mode": mode}, "autozf.guests.1.103.777": busy_day()}
    )
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert ("S_9" not in sold(site)) == kept and not site.did("craft")
    assert ("коплю блюдо" in str(state(page)["log"])) == kept


def test_refused_craft_costs_one_try_only(web):
    browser, page = paint_shop(web)
    browser.site.stubborn = {"craft"}
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(browser.site.did("craft")) == 1 and "PAINT" not in sold(browser.site)
    assert "не вышло" in str(state(page)["log"])
    browser.site.storage["S_9"] = 3  # снова есть из чего делать, но отказ помним 6 часов
    tab(page, "Действия")
    page.get_by_role("button", name="Один круг").click()  # после него сразу идёт обычный круг
    wait_state(page, "s.cycles === 3 && s.nextAt")
    assert len(browser.site.did("craft")) == 1


def test_paint_needed_for_an_upgrade_is_kept(web):
    source = with_items(*kitchen(), {"id": "PAINT", "type": "storage", "name": "Краска", "sellCoins": 1800},
        {"id": "LIGHT", "type": "building", "name": "Маяк", "objAnim": ["small"],
         "upgrades": [{}, {}, {}, {"materials": [{"item": "@PAINT", "count": 2}, {"item": "@RARE", "count": 1}]}],
         "crafts": [{"id": "7", "level": 3, "name": "Краска", "result": "@PAINT", "materials": [
             {"item": "@S_9", "count": 1}, {"item": "@COINS", "count": 1000}]}]})  # fmt: skip
    browser = web(source)
    site = browser.site
    site.objects += [site.obj(60, "COOK", 60, 60), site.obj(61, "LIGHT", 70, 70, level=3)]
    site.storage, site.coins = {"S_1": 0, "S_9": 3}, 5000
    site.prices, site.crafts = {"S_9": 300, "PAINT": 1800, "S_1": 22}, {"7": ({"S_9": 1}, 1000, "PAINT", 1)}  # fmt: skip
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(site.did("craft")) == 3 and site.storage["PAINT"] == 2 and sold(site)["PAINT"] == 1


def crop_lot(web, price, **settings):
    """Бизнес-центр берёт три клевера разом. Поодиночке клевер стоит 22, семя 10."""
    shop = {"id": "SHOP", "type": "building", "name": "Бизнес-центр", "objAnim": ["small"], "crafts": [
        {"id": "3", "level": 5, "name": "Партия", "result": "@COINS", "resultCount": price,
         "materials": [{"item": "@S_1", "count": 3}]}]}  # fmt: skip
    browser = web(with_items(shop))
    site = browser.site
    site.objects.append(site.obj(61, "SHOP", 70, 70, level=5))
    site.storage, site.prices, site.crafts = {"S_1": 5}, {"S_1": 22}, {"3": ({"S_1": 3}, 0, "COINS", price)}  # fmt: skip
    page = browser.open(**{"autozf.settings": settings, "autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    return site


def test_crops_go_to_the_shop_in_lots(web):
    site = crop_lot(web, 300)  # пять на складе и две с грядок: две партии, седьмой ждёт следующую
    assert len(site.did("craft")) == 2 and not sold(site) and site.storage["S_1"] == 1


@pytest.mark.parametrize("case", [{"price": 40}, {"price": 300, "craftSell": False}])
def test_crops_are_sold_one_by_one_when_the_lot_pays_less(web, case):
    site = crop_lot(web, **case)
    assert not site.did("craft") and sold(site) == {"S_1": 7}


@pytest.mark.parametrize("careful, tries", [(True, 1), (False, 3)])
def test_server_refusals_are_written_to_the_journal(web, careful, tries):
    browser = web()
    browser.site.bury_slots = [{"enabled": True, "user": None} for _ in range(3)]
    browser.site.bury_refusal = "SERVER_TOO_FAST_BURY"
    stored = {"autozf.settings": {"careful": careful}, "autozf.guests.1.103.777": busy_day()}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["user"] for e in browser.site.did("bury")] == [
        f"1.103.b{n}" for n in range(1, tries + 1)
    ]
    lines = [line["text"] for line in state(page)["log"] if "сервер отказал" in line["text"]]
    head = "сервер отказал: SERVER_TOO_FAST_BURY" + (" (3)" if tries > 1 else "") + " ← bury"
    assert lines[-1].startswith(head)
    assert len(lines) == (
        2 if careful else 1
    )  # аккуратный режим ещё объясняет, почему не повторяет


def test_worker_pairs_are_sent_to_work(web):
    pair = {"id": "WG2", "type": "woodGraveDouble", "name": "Пара", "objAnim": ["small"]}
    browser = web(with_items(pair))
    site = browser.site
    site.objects = [o for o in site.objects if o["item"] != "@WG"]
    site.objects.append(site.obj(61, "WG2", 60, 60))
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert (61, 5) in [(e["objId"], e.get("extraId")) for e in site.did("gain")]


def test_old_consent_is_asked_again_when_terms_change(web):
    page = web(with_mail()).open(**{"autozf.share": True, "autozf.guests.1.103.777": busy_day()})
    launch(page)
    page.locator(".panel").get_by_text("Отправлять автору отчёты").wait_for()
    assert mail(page) == {}


def workers():
    kinds = {"WG2": "woodGraveDouble", "SG": "stoneGrave", "ROCK": "stone"}
    return [
        *({"id": i, "type": t, "name": i, "objAnim": ["small"]} for i, t in kinds.items()),
        *supers(),
    ]


def supers():
    """Ускорители и наборы с ними, как в справочнике игры."""
    kinds = {"GAIN1": ("Gain", "gain", 60), "COOK_1": ("Cook", "cooking", 60)}
    kinds |= {"HARVEST_1": ("Harvest", "harvest", 300), "HARVEST_4": ("Harvest", "harvest", 43200)}
    kinds |= {"DIGGER1": ("Digger", "digging", 1800), "GAIN9": ("Gain", "gain", 3600)}
    rows = []
    for i, (kind, field, seconds) in kinds.items():
        buff, name = "BUFF_FIX_" + i, "Супер " + i
        kind = {"type": f"fix{kind}TimeBuff", f"{field}Time": seconds, "name": name}
        rows.append({"id": buff, **kind})
        rows.append({"id": "BS_" + buff, "type": "boxStorage", "items": [{"item": "@" + buff}]})
        rows[-1] |= {"name": "Набор " + i, "sellCoins": 5}
    return rows


def running(*buffs, left=3_600_000):
    """Действующие ускорители в состоянии игры: часы тестового сайта начинаются с нуля."""
    return [{"item": "@BUFF_FIX_" + i, "expire": {"type": "time", "endDate": left}} for i in buffs]


def test_goal_clear_places_stored_workers_and_buys_nothing(web):
    browser = web(with_items(*workers()))
    site = browser.site
    site.objects += [site.obj(70 + n, "TREE", 70 + n * 3, 70, materialCount=5) for n in range(5)]
    site.stored = [{"item": "@WG", "count": 5}, {"item": "@WG2", "count": 1}]
    site.brains, site.coins = 5, 90000  # один мозг занят дровосеком на поле
    page = browser.open(**{"autozf.settings": {"goal": "clear"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["itemId"] for e in site.did("placeFromStorage")] == ["WG2", "WG", "WG"]  # пара первой
    assert len(site.did("gain")) == 4  # работают и новые, и прежний
    assert not site.did("buy") and not site.did("sell") and not site.did("gameState")
    assert "Осталось: деревьев 6, камней 0" in page.locator(".panel").inner_text()


@pytest.mark.parametrize(("first", "placed"), [("stone", "SG"), ("wood", "WG")])
def test_goal_clear_follows_the_chosen_mode(web, first, placed):
    browser = web(with_items(*workers()))
    site = browser.site
    site.objects = [o for o in site.objects if o["item"] != "@WG"]
    site.objects.append(site.obj(80, "ROCK", 80, 80, materialCount=5))
    site.stored = [{"item": "@WG", "count": 1}, {"item": "@SG", "count": 1}]
    site.brains = 1
    page = browser.open(**{"autozf.settings": {"goal": "clear", "clearFirst": first}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["itemId"] for e in site.did("placeFromStorage")] == [placed]


def crew_items():
    """Рабочие, грядки и повар с настоящими размерами, мозгами и ценой продажи."""
    kinds = {"WG": ("woodGrave", 900), "WG2": ("woodGraveDouble", 300),
             "SG": ("stoneGrave", 1200), "SG2": ("stoneGraveDouble", 300)}  # fmt: skip
    rows = [
        {"id": i, "type": t, "name": i, "gainTime": s, "sellCoins": 100,
         "objAnim": ["pair" if "Double" in t else "single"]}
        for i, (t, s) in kinds.items()
    ]  # fmt: skip
    rows.append({"id": "COOK", "type": "cookGrave", "name": "Повар", "brainsCount": 2,
                 "sellCoins": 5000, "objAnim": ["single"]})  # fmt: skip
    staff = {"FISHER": ("diggerGrave", "Рыбак"), "TEAM": ("teamGrave", "Бригада"),
             "GUARD2": ("guardGrave", "Сторож"), "SHOP": ("traderGrave", "Торговец"),
             "SC_AIRFIELD": ("teamGraveWithBrains", "Аэродром")}  # fmt: skip
    rows += [{"id": i, "type": t, "name": n, "sellCoins": 100, "objAnim": ["single"]}
             for i, (t, n) in staff.items()]  # fmt: skip
    rows.append({"id": "SOUP", "type": "recipe", "name": "Суп"})
    rows.append({"id": "ROCK", "type": "stone", "name": "Камень", "objAnim": ["small"]})
    rows.append({"id": "GROUND", "type": "ground", "name": "Грядка", "buyCoins": 15,
                 "sellCoins": 15, "objAnim": ["ground"]})  # fmt: skip
    rows.append({"id": "SLAG", "type": "slag", "name": "Ямка", "sellCoins": 10,
                 "objAnim": ["ground"]})  # fmt: skip
    rows.append({"id": "P_1", "type": "seed", "name": "Клевер", "level": 1, "buyCoins": 10,
                 "sellCoins": 1, "harvestTime": 3600, "storageItem": "@S_1",
                 "objAnim": ["ground"]})  # fmt: skip
    return rows


def island(width, height):
    """Суша width×height клеток и узкая полоска y=60…61, где растут деревья и лежат камни."""
    dry = [
        1 if (x * 2 < width and y * 2 < height) or y == 30 else 8
        for y in range(64)
        for x in range(64)
    ]
    return zlib.compress(struct.pack(">2i4096i", 64, 64, *dry))


def clear_farm(web, objects, stored, brains, size=(128, 128), trees=9, rocks=9, source=None):
    browser = web(source or with_items(*crew_items()))
    site = browser.site
    site.world = island(*size)
    site.objects = [site.obj(n, item, x, y, **more) for n, (item, x, y, more) in objects.items()]
    site.objects += [site.obj(200 + n, "TREE", n, 60, materialCount=5) for n in range(trees)]
    site.objects += [site.obj(300 + n, "ROCK", 40 + n, 60, materialCount=5) for n in range(rocks)]
    site.stored = [{"item": f"@{k}", "count": n} for k, n in stored.items()]
    site.brains = brains
    return browser, site


def clear_round(browser, mode="both", plots=False, goal="clear"):
    chosen = {"goal": goal, "clearFirst": mode, "clearPlots": plots}
    page = browser.open(**{"autozf.settings": chosen, "autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    return page, "\n".join(line["text"] for line in state(page)["log"])


def names(site, action):
    return [e["itemId"] for e in site.did(action)]


def crew_of(site):
    """Кто из рабочих стоит на поле: предмет → сколько."""
    kinds = [o["item"][1:] for o in site.objects if o["item"][1:] in ("WG", "WG2", "SG", "SG2")]
    return {k: kinds.count(k) for k in sorted(set(kinds))}


BUSY = {"jobEndTime": 9_000_000, "target": {"id": 200}}


@pytest.mark.parametrize(
    ("mode", "crew", "gone"),
    [("wood", {"WG": 1, "WG2": 2}, "SG"), ("stone", {"SG": 1, "SG2": 2}, "WG")],
)
def test_clear_single_mode_keeps_only_its_workers(web, mode, crew, gone):
    field = {1: ("WG", 0, 0, {}), 2: ("SG", 20, 0, {})}
    stored = {"WG2": 2, "SG2": 2}
    browser, site = clear_farm(web, field, stored, brains=5)
    _, log = clear_round(browser, mode)
    assert crew_of(site) == crew
    assert {"item": f"@{gone}", "count": 1} in site.stored
    ours = {o["id"] for o in site.objects if o["item"][1:] in crew}
    assert {e["objId"] for e in site.did("gain")} == ours
    title = {"wood": "Вырубка лесов", "stone": "Добыча камней"}[mode]
    assert f"режим «{title}», удаление грядок запрещено" in log
    assert f"убрал на склад: {gone} (1). Причина: не нужны в режиме «{title}»" in log
    assert not site.did("buy") and not site.did("sell")


@pytest.mark.parametrize(
    ("brains", "stored", "crew"),
    [
        (4, {"WG2": 3, "SG2": 3, "WG": 3, "SG": 3}, {"WG2": 1, "SG2": 1}),
        (6, {"WG2": 1, "SG2": 1, "WG": 3, "SG": 3}, {"WG2": 1, "SG2": 1, "WG": 1, "SG": 1}),
        (4, {"WG": 5, "SG": 5}, {"WG": 2, "SG": 2}),  # пар на складе нет
        (5, {"WG": 5, "SG": 1}, {"WG": 4, "SG": 1}),  # поровну не вышло: мозги не простаивают
        (3, {"WG2": 1, "SG2": 1}, {"WG2": 1}),  # на вторую пару мозгов не хватает
    ],
)
def test_clear_hybrid_shares_brains_and_prefers_pairs(web, brains, stored, crew):
    browser, site = clear_farm(web, {}, stored, brains)
    if brains == 3:
        site.objects = [o for o in site.objects if o["id"] != 300]  # деревьев больше: пара к ним
    clear_round(browser)
    assert crew_of(site) == dict(sorted(crew.items()))
    assert len(site.did("gain")) == sum(crew.values())
    assert not site.did("moveToStorage")


def test_clear_hybrid_switches_when_one_resource_is_over(web):
    field = {1: ("WG", 0, 0, {}), 2: ("SG", 20, 0, {})}
    browser, site = clear_farm(web, field, {"SG": 3}, brains=3, trees=0)
    _, log = clear_round(browser)
    assert crew_of(site) == {"SG": 3}
    assert "убрал на склад: WG (1). Причина: для них не осталось ресурсов" in log


@pytest.mark.parametrize(("brains", "crew"), [(2, {"WG2": 1}), (3, {"WG": 1, "WG2": 1})])
def test_clear_replaces_singles_with_a_stored_pair(web, brains, crew):
    field = {n: ("WG", n * 10, 0, {"materials": ["@S_1"]}) for n in range(1, 1 + brains)}
    browser, site = clear_farm(web, field, {"WG2": 1}, brains)
    page, _ = clear_round(browser, "wood")
    assert crew_of(site) == crew
    gone = {e["objId"] for e in site.did("moveToStorage")}
    order = [(e["action"], e["objId"]) for e in site.events if e.get("objId") in gone]
    for n in gone:  # материал забираем до уборки
        assert order.index(("pick", n)) < order.index(("moveToStorage", n))
    again = len(site.did("moveToStorage"))
    page.close()
    wait_state(browser.open(), "s.cycles === 2 && s.nextAt")  # второй круг никого не двигает
    assert len(site.did("moveToStorage")) == again == 2


def seven_pairs(web, zombie, source=None, **look):
    """Ферма игрока из отчёта 23.12.2026: 17 мозгов, 7 пар и 3 одиночных."""
    field = {n: ("WG2", n * 12 - 12, 0, {}) for n in range(1, 8)}
    field |= {n: ("WG", n * 10 - 80, 20, dict(look)) for n in range(8, 11)}
    browser, site = clear_farm(web, field, {}, brains=17, trees=12, source=source)
    site.extra = {"playerStatus": {"id": "PS", "useBrain": zombie}}
    return browser, site


@pytest.mark.parametrize("zombie", [True, False])
def test_clear_counts_the_brain_of_the_zombie_player(web, zombie):
    """Персонаж-зомби сам занимает мозг: на рабочих остаётся 16 из 17."""
    browser, site = seven_pairs(web, zombie)
    page, log = clear_round(browser, "wood")
    assert crew_of(site) == {"WG": 2 if zombie else 3, "WG2": 7}
    assert len(site.did("gain")) == (9 if zombie else 10)
    assert "SERVER_NO_BRAINS" not in log
    assert ("убрал на склад: WG (1). Причина: на них не хватает мозгов" in log) == zombie
    assert ("занят персонажем 1" in log) == zombie
    again = len(site.did("moveToStorage"))
    page.close()
    wait_state(browser.open(), "s.cycles === 2 && s.nextAt")  # второй круг никого не двигает
    assert len(site.did("moveToStorage")) == again and not site.did("placeFromStorage")


@pytest.mark.parametrize("zombie", [True, False])
def test_hiring_leaves_a_brain_for_the_zombie_player(web, zombie):
    browser = web()
    site = browser.site
    site.objects += [site.obj(70 + n, "TREE", 70 + n * 3, 70, materialCount=5) for n in range(5)]
    site.brains, site.coins = 2, 90000  # один мозг у дровосека на поле
    site.extra = {"playerStatus": {"id": "PS", "useBrain": zombie}}
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    hired = [e for e in site.did("buy") if e["itemId"] == "WG"]
    assert len(hired) == (0 if zombie else 1)


def test_clear_lets_a_worker_without_a_brain_finish_the_trip(web):
    browser, site = seven_pairs(web, True, **BUSY)
    clear_round(browser, "wood")
    assert not site.did("moveToStorage") and not site.did("stop")


def steps(site, number):
    """Что делали с одним объектом, по порядку."""
    return [e["action"] for e in site.events if e.get("objId") == number]


def test_clear_sends_busy_workers_home_like_a_player(web):
    field = {1: ("SG", 0, 0, BUSY | {"materials": ["@S_1", "@S_1"]})}
    browser, site = clear_farm(web, field, {"WG2": 1}, brains=2)
    _, log = clear_round(browser, "wood")
    assert steps(site, 1) == ["stop", "pick", "pick", "moveToStorage"]
    assert crew_of(site) == {"WG2": 1} and len(site.did("gain")) == 1
    assert "отправил домой: SG (1)" in log and "собрал готовое у тех, кто уходит: 2" in log


def test_clear_keeps_workers_with_paid_auto_mode(web):
    field = {1: ("SG", 0, 0, BUSY | {"automatizeUntil": 99_000_000})}
    browser, site = clear_farm(web, field, {"WG": 2}, brains=2)
    clear_round(browser, "wood")
    assert steps(site, 1) == [] and crew_of(site) == {"SG": 1, "WG": 1}  # его мозг занят


STAFF = {
    "cook": ("COOK", {"currentRecipe": "@SOUP", "pendingRecipes": ["@SOUP"], "isUp": True,
                      "materials": ["@S_1"]}, ["pick", "cancel", "moveToStorage"]),
    "cook without orders": ("COOK", {"isUp": True}, ["stop", "moveToStorage"]),
    "fisher": ("FISHER", {"started": True, "materials": 2, "gainDone": 2},
               ["pick", "pick", "stop", "moveToStorage"]),
    "team": ("TEAM", {"started": True}, ["stop", "moveToStorage"]),
    "guard": ("GUARD2", {"started": True}, ["stop", "moveToStorage"]),
    "trader": ("SHOP", {"started": True, "countExchange": 0, "countCompleted": 0},
               ["stop", "moveToStorage"]),
    "speeded cook": ("COOK", {"currentRecipe": "@SOUP", "isUp": True, "speeduped": True}, []),
    "trader with a deal": ("SHOP", {"started": True, "countExchange": 1}, []),
    "airfield": ("SC_AIRFIELD", {"started": True}, []),
}  # fmt: skip


@pytest.mark.parametrize("who", STAFF)
def test_clear_empties_and_stores_other_workers_for_room(web, who):
    item, look, done = STAFF[who]
    field = {2: (item, 0, 0, dict(look))}
    browser, site = clear_farm(web, field, {"WG": 1}, brains=9, size=(8, 8))
    clear_round(browser, "wood", plots=True)
    assert steps(site, 2) == done
    assert crew_of(site) == ({"WG": 1} if done else {})


@pytest.mark.parametrize(("brains", "leaves"), [(2, True), (3, False)])
def test_clear_takes_brains_from_a_cook_only_when_needed(web, brains, leaves):
    cook = {2: ("COOK", 40, 0, {"currentRecipe": "@SOUP", "isUp": True})}
    browser, site = clear_farm(web, cook, {"WG": 1}, brains)
    _, log = clear_round(browser, "wood")
    assert crew_of(site) == {"WG": 1} and len(site.did("gain")) == 1
    assert steps(site, 2) == (["cancel", "moveToStorage"] if leaves else [])
    assert ("Отменил заказы: Суп (1)" in log) == leaves


def test_clear_does_not_store_who_stays_at_work(web):
    cook = {2: ("COOK", 40, 0, {"currentRecipe": "@SOUP", "isUp": True})}
    beds = bed_row("GG")
    browser, site = clear_farm(web, cook | beds, {"WG": 1}, brains=2, size=(48, 8))
    site.stubborn = {"cancel"}
    _, log = clear_round(browser, "wood", plots=True)
    assert not site.did("moveToStorage") and not site.did("sell")
    assert not site.did("placeFromStorage")
    assert "не удалось убрать на склад: Повар (не ушёл домой)" in log


def bed_row(kinds):
    """Два ряда грядок сплошь: G пустая, S после сбора, P растёт, R созрела."""
    look = {"G": ("GROUND", {}), "S": ("SLAG", {}), "P": ("P_1", {"jobFinishTime": 9_000_000}),
            "R": ("P_1", {"jobFinishTime": -1})}  # fmt: skip
    return {
        10 + x * 2 + y: (look[k][0], x * 4, y * 4, dict(look[k][1]))
        for x, k in enumerate(kinds)
        for y in range(2)
    }


@pytest.mark.parametrize(
    ("row", "gone"),
    [("PGSP", [12, 13, 14, 15]), ("PRGP", [12, 13, 14, 15]), ("GPPP", [10, 11, 12, 13])],
)
def test_clear_removes_only_needed_beds_and_empty_first(web, row, gone):
    browser, site = clear_farm(web, bed_row(row), {"WG": 1}, brains=1, size=(16, 8))
    _, log = clear_round(browser, "wood", plots=True)
    assert sorted(e["objId"] for e in site.did("sell")) == gone
    assert crew_of(site) == {"WG": 1} and len(site.did("gain")) == 1
    assert len([o for o in site.objects if o["id"] < 100]) == 4  # остальные грядки целы
    assert "удалил грядок: 4" in log
    ripe = [e["objId"] for e in site.did("pick") if e.get("objId")]
    assert ripe == ([12, 13] if "R" in row else [])  # созревшее сначала собрал


def test_clear_never_removes_beds_without_permission(web):
    browser, site = clear_farm(web, bed_row("GGGG"), {"WG": 1}, brains=1, size=(16, 8))
    _, log = clear_round(browser, "wood")
    assert not site.did("sell") and not site.did("placeFromStorage")
    assert "WG: нет места, удаление грядок запрещено" in log


def test_clear_keeps_beds_when_brains_are_missing(web):
    browser, site = clear_farm(web, bed_row("GGGG"), {"WG": 1}, brains=0, size=(16, 8))
    _, log = clear_round(browser, "wood", plots=True)
    assert not site.did("sell") and not site.did("placeFromStorage")
    assert "WG: нужно мозгов 1, свободно 0" in log


def test_clear_prefers_a_single_when_a_pair_does_not_fit(web):
    browser, site = clear_farm(web, bed_row("GGGG"), {"WG": 1, "WG2": 1}, 2, size=(16, 8))
    _, log = clear_round(browser, "wood", plots=True)
    assert crew_of(site) == {"WG": 1} and len(site.did("sell")) == 4
    assert "WG2: нет места даже с удалением грядок" in log


def singles(*spots, kind="WG"):
    return {n + 1: (kind, x, y, dict(BUSY)) for n, (x, y) in enumerate(spots)}


@pytest.mark.parametrize("plots", [False, True])
@pytest.mark.parametrize("count", [1, 2])
def test_clear_pair_takes_the_place_of_singles(web, count, plots):
    """Мозгов хватает всем, а места нет: пара важнее одиночных."""
    field = singles((0, 0), (8, 0)) if count == 2 else singles((0, 0))
    browser, site = clear_farm(web, field, {"WG2": 1}, brains=17, size=(8 + 4 * count, 12))
    _, log = clear_round(browser, "wood", plots=plots)
    assert crew_of(site)["WG2"] == 1 and len(site.did("gain")) >= 1
    assert steps(site, 1)[:2] == ["stop", "moveToStorage"]
    assert "занимает место, нужное для «WG2»" in log


def test_clear_pair_does_not_replace_faster_singles(web):
    field = singles((0, 0), (8, 0), (0, 8), (8, 8))  # вчетвером быстрее одной пары
    browser, site = clear_farm(web, field, {"WG2": 1}, brains=17, size=(16, 16))
    clear_round(browser, "wood", plots=True)
    assert crew_of(site) == {"WG": 4} and not site.did("moveToStorage")


def test_clear_pair_does_not_replace_the_other_kind(web):
    field = singles((0, 0), kind="SG")
    browser, site = clear_farm(web, field, {"WG2": 1}, brains=17, size=(12, 12))
    clear_round(browser, "both")
    assert crew_of(site) == {"SG": 1} and not site.did("moveToStorage")


def test_clear_keeps_singles_while_beds_give_room(web):
    field = singles((0, 0)) | {
        10 + x * 3 + y: ("P_1", 8 + x * 4, y * 4, {"jobFinishTime": 9_000_000})
        for x in range(3)
        for y in range(3)
    }
    browser, site = clear_farm(web, field, {"WG2": 1}, brains=17, size=(20, 12))
    clear_round(browser, "wood", plots=True)
    assert crew_of(site) == {"WG": 1, "WG2": 1} and len(site.did("sell")) == 9


@pytest.mark.parametrize("plots", [False, True])
def test_clear_says_when_only_the_tick_is_missing(web, plots):
    browser, _ = clear_farm(web, bed_row("PPPP"), {"WG": 1}, brains=9, size=(16, 8))
    page, log = clear_round(browser, "wood", plots=plots)
    note = "На складе ждёт: WG (мешают грядки: 4). Чтобы поставить, включите под целью"
    assert (note in log) != plots
    assert (note in page.locator(".goal").first.inner_text()) != plots


def test_clear_applies_the_tick_right_after_the_running_round(web):
    """Галочку включили посреди круга: не ждём следующего круга по расписанию."""
    plan = "const text = planText(p);"
    source = broken(
        (plan, plan + " if (!shared.cycles) { settings.clearPlots = true; saveSettings(); }")
    )
    browser, site = clear_farm(web, bed_row("PPPP"), {"WG": 1}, 9, size=(16, 8), source=source)
    page, _ = clear_round(browser, "wood")
    wait_state(page, "s.cycles === 2")
    assert crew_of(site) == {"WG": 1} and len(site.did("sell")) == 4


def test_clear_stopped_halfway_says_so_and_goes_on_later(web):
    late = "const late = G.filter("
    source = broken((late, "if (!store.get('once')) { store.set('once', 1); stop(); } " + late))
    field = singles((0, 0))
    browser, site = clear_farm(web, field, {"WG2": 1}, 2, size=(12, 12), source=source)
    page = browser.open(**{
        "autozf.settings": {"goal": "clear", "clearFirst": "wood"},
        "autozf.guests.1.103.777": busy_day(),
    })  # fmt: skip
    launch(page)
    wait_state(page, "(s.log || []).some((x) => x.text === 'остановлено')")
    log = "\n".join(line["text"] for line in state(page)["log"])
    assert "расстановка рабочих прервана" in log and "продолжу в следующем круге" not in log
    assert crew_of(site) == {}
    page.locator(".panel .big").click()
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert crew_of(site) == {"WG2": 1}


def blocked_farm(web, source=None):
    """Посреди каждого возможного места стоит забор: без удаления чужого рабочий не встанет."""
    field = bed_row("GGGG") | {11: ("FENCE", 2, 5, {}), 13: ("FENCE", 6, 5, {}),
                               15: ("FENCE", 10, 5, {}), 17: ("FENCE", 14, 5, {})}  # fmt: skip
    return clear_farm(web, field, {"WG": 1}, brains=1, size=(16, 8), source=source)


def broken(*pairs):
    """Скрипт с нарочно испорченной проверкой: остальные должны удержать."""
    code = with_items(*crew_items())
    for old, new in pairs:
        assert code.count(old) == 1, old
        code = code.replace(old, new)
    return code


WRONG_LIST = ("beds = spot.inWay.filter(isBed)", "beds = G.filter((o) => /FENCE/.test(o.item))")
WRONG_CHECK = ("now1.some((o, i) => !isBed(o) ||", "now1.some((o, i) =>")


@pytest.mark.parametrize("bugs", [[], [WRONG_LIST], [WRONG_LIST, WRONG_CHECK]])
def test_clear_cannot_remove_anything_but_beds(web, bugs):
    field = {1: ("FENCE", 30, 30, {}), 2: ("COOK", 40, 40, {"currentRecipe": "@R"})}
    if bugs:  # место есть, но испорченный код просит продать заборы
        source = broken(*bugs)
        browser, site = clear_farm(web, field, {"WG": 1}, brains=3, source=source)
    else:
        browser, site = blocked_farm(web)
    before = [o for o in site.objects if o["item"] in ("@FENCE", "@COOK")]
    clear_round(browser, "wood", plots=True)
    assert not site.did("sell") and all(o in site.objects for o in before)


def test_clear_stops_when_server_keeps_the_beds(web):
    browser, site = clear_farm(web, bed_row("GGGG"), {"WG": 1}, brains=1, size=(16, 8))
    site.stubborn = {"sell"}
    _, log = clear_round(browser, "wood", plots=True)
    assert len(site.did("sell")) == 4 and not site.did("placeFromStorage")
    assert "грядки остались на месте: 4, сервер их не удалил" in log
    assert "удалил грядок" not in log


def test_clear_leaves_other_workers_alone_when_nothing_is_missing(web):
    field = {2: ("COOK", 0, 0, {}), 3: ("FISHER", 20, 0, {"started": True, "materials": 1})}
    browser, site = clear_farm(web, field, {"WG": 1}, brains=9)
    clear_round(browser, "wood", plots=True)
    assert not site.did("moveToStorage") and not site.did("stop")
    assert crew_of(site) == {"WG": 1}


def test_clear_settings_do_not_touch_the_usual_game(web):
    field = bed_row("GP") | {1: ("SG", 40, 0, {})}
    browser, site = clear_farm(web, field, {"WG2": 1, "WG": 1}, brains=5)
    clear_round(browser, "wood", plots=True, goal="none")
    assert not site.did("moveToStorage") and not site.did("placeFromStorage")
    assert not site.did("stop") and not site.did("cancel")
    assert not [e for e in site.did("sell") if "objId" in e]
    assert 1 in {e["objId"] for e in site.did("gain")}  # камнетёс работает как раньше


def test_clear_plots_box_is_off_by_default_and_is_remembered(web):
    browser = web()
    page = browser.open(**{"autozf.settings": {"goal": "clear"}})
    page.locator(".pill").click()
    box = page.get_by_role("checkbox", name="Разрешить удаление грядок")
    assert not box.is_checked()
    box.check()
    page.reload()
    page.locator(".pill").click()
    assert box.is_checked()
    box.uncheck()
    assert "clearPlots" not in page.evaluate("JSON.parse(localStorage['autozf.settings'])")


def second_seed():
    return {"id": "P_2", "type": "seed", "name": "Мак", "buyCoins": 10, "xp": 0, "level": 1,
            "harvestTime": 7200, "storageItem": "@S_2", "objAnim": ["ground"]}  # fmt: skip


@pytest.mark.parametrize(
    ("plan", "grown"),
    [
        ({"mode": "cycle", "list": [{"id": "P_1"}, {"id": "P_2"}]}, {"P_1": 4, "P_2": 4}),
        ({"mode": "count", "list": [{"id": "P_1", "n": 3}, {"id": "P_2", "n": 2}], "then": "P_1"},
         {"P_1": 6, "P_2": 2}),
        ({"mode": "count", "list": [{"id": "P_2", "n": 2}], "then": ""}, {"P_2": 2}),
    ],
)  # fmt: skip
def test_goal_crops_follows_the_plan(web, plan, grown):
    browser = web(with_items(second_seed()))
    site = browser.site
    site.objects += [site.obj(90 + n, "GROUND", 60 + n * 4, 60) for n in range(5)]
    plan["list"] = [{"n": 0, **x} for x in plan["list"]]
    stored = {"autozf.settings": {"goal": "crops"}, "autozf.plan.1.103.777": plan}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    bought = [e["itemId"] for e in site.did("buy")]
    assert {i: bought.count(i) for i in set(bought)} == grown
    assert not site.did("sell") and not site.did("gameState") and not site.did("gain")
    assert page.evaluate("JSON.parse(localStorage.getItem('autozf.grown.1.103.777'))") == grown


def test_goal_is_set_up_on_the_home_tab(web):
    browser = web()
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    panel = page.locator(".panel")
    panel.get_by_label("Цель", exact=True).select_option("crops")
    panel.get_by_label("Как растить").select_option("count")
    panel.get_by_label("Добавить растение").select_option("P_1")
    amount = panel.get_by_label("Сколько, растение 1")
    amount.fill("7")
    amount.blur()
    panel.get_by_label("Потом сажать").select_option("P_1")
    plan = page.evaluate("JSON.parse(localStorage.getItem('autozf.plan.1.103.777'))")
    assert plan == {"mode": "count", "list": [{"id": "P_1", "n": 7}], "then": "P_1"}
    assert not panel.get_by_label("Что сажать").is_visible()


LIGHT, HOUSE, PEACE = (
    "B_LIGHTHOUSE",
    "B_HUT",
    "CR_44",
)  # узловая постройка, обычная, бесплатный подарок


def needs(**materials):
    return {"materials": [{"item": f"@{i}", "count": n} for i, n in materials.items()]}


def building(name, *upgrades, **extra):
    return {"id": name, "type": "building", "name": name, "objAnim": ["small"], "level": 1,
            "upgrades": list(upgrades), **extra}  # fmt: skip


def thing(name, **extra):
    return {"id": name, "type": "storage", "name": name, **extra}


REED = {"id": "REED", "type": "seed", "name": "Бамбук", "buyCoins": 10, "xp": 0, "level": 1,
        "harvestTime": 57600, "storageItem": "@S_REED", "objAnim": ["ground"]}  # fmt: skip


def play_goal(
    web, goal, *rows, objects=(), storage=None, coins=1000, missions=(), brains=0, **settings
):
    """Один круг с выбранной целью; у друзей в этот день всё уже сделано."""
    browser = web(with_items(*rows))
    site = browser.site
    site.prices, site.extra = {"S_1": 22}, {"wishlist": [None] * 5}
    site.crafts = {
        "1": ({"S_1": 3}, 0, "PAINT", 1),
        "2": ({"PAINT": 2}, 0, "WIRE", 1),
        "4": ({"GLUE": 1}, 0, "TAPE", 1),
    }
    site.objects += [
        site.obj(60 + n, item, 60 + 3 * n, 60, **more) for n, (item, more) in enumerate(objects)
    ]
    site.storage |= storage or {}
    site.coins, site.missions, site.brains = coins, list(missions), brains
    page = browser.open(
        **{"autozf.settings": {"goal": goal, **settings}, "autozf.guests.1.103.777": busy_day()}
    )
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt && !s.problem")
    return site, page


def test_new_player_starts_with_the_helper(web):
    """Свежая установка: собирает и сажает, но к друзьям не ходит и ничего не дарит."""
    browser = web()
    page, site = browser.open(allowed=False), browser.site
    launch(page)
    assert page.locator(".panel .goal select").first.input_value() == "helper"
    page.get_by_role("button", name="Разрешение есть, риск беру на себя").click()
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert site.did("pick") and site.did("buy")
    assert {e["itemId"] for e in site.did("buy")} == {"P_1"}
    assert not site.did("sendFreeGifts") and not site.did("sendGift") and not site.posts
    assert {e["objId"] for e in site.did("trick")} <= {7}  # подарки гостей в своём дворце
    assert {e["user"] for e in site.did("gameState")} <= {
        None,
        "",
        "1.103.777",
    }  # к друзьям не ходит
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert (
        page.locator(".panel .goal select").first.input_value() == "helper"
    )  # новичок им и остаётся


@pytest.mark.parametrize("saved", [{}, {"turbo": True}, {"goal": "clear"}])
def test_goal_of_an_old_player_is_kept(web, saved):
    page = web().open(**{"autozf.settings": saved, "autozf.schema": 1})
    kept = page.evaluate("JSON.parse(localStorage['autozf.settings'])")
    assert kept == {"goal": "none"} | saved
    page.reload()
    page.locator(".pill").click()
    assert page.locator(".panel .goal select").first.input_value() == kept["goal"]


def test_goal_helper_only_harvests_and_sows(web):
    quest = {"item": "@Q_1", "type": "gameMission", "finished": False, "tasks": {}}
    rows = [building(HOUSE, needs(CR_44=1), buyCoins=100), {"id": "Q_1", "type": "gameMission", "name": "Дом",
            "tasks": [{"id": "T1", "type": "buy", "item": [f"@{HOUSE}"], "count": 1}]}]  # fmt: skip
    site, page = play_goal(web, "helper", *rows, objects=[(HOUSE, {"level": 0})], storage={PEACE: 9},
                           coins=90000, missions=[quest], build=True, plots=True)  # fmt: skip
    assert {e["objId"] for e in site.did("pick")} >= {1, 2}
    assert {e["itemId"] for e in site.did("buy")} == {"P_1"}
    assert not site.did("upgrade") and not site.posts
    assert {e["user"] for e in site.did("gameState")} <= {None, ""}  # к друзьям не ходит
    assert {e["objId"] for e in site.did("trick")} <= {7}  # только подарки гостей в своём дворце
    assert page.locator(".panel").get_by_label("Что сажать").is_visible()


@pytest.mark.parametrize("goal", ["story", "none"])
def test_story_finishes_the_key_building_before_the_others(web, goal):
    rows = [building(HOUSE, needs(CR_44=5)), building(LIGHT, needs(CR_44=5))]
    site, _ = play_goal(web, goal, *rows, objects=[(HOUSE, {"level": 0}), (LIGHT, {"level": 0})],
                        storage={PEACE: 5})  # fmt: skip
    assert [e["objId"] for e in site.did("upgrade")] == [61 if goal == "story" else 60]


def test_story_goes_on_while_a_rare_part_is_asked_from_friends(web):
    rows = [
        building(HOUSE, needs(CR_44=5)),
        building(LIGHT, needs(GLUE=1)),
        thing("GLUE", gift=True),
    ]
    site, page = play_goal(web, "story", *rows, objects=[(HOUSE, {"level": 0}), (LIGHT, {"level": 0})],
                           storage={PEACE: 5})  # fmt: skip
    assert [e["objId"] for e in site.did("upgrade")] == [60]
    assert "GLUE" in [e["itemId"] for e in site.did("add")]
    shown = page.locator(".panel").inner_text()
    assert "B_LIGHTHOUSE: GLUE 1" in shown and "B_LIGHTHOUSE до" not in shown


def seated(web, coins, seats):
    """Одна растущая грядка слева, место под постройку 8×8 отведено справа, хотя ближе есть другое."""
    house = building(HOUSE, needs(S_1=500), buyCoins=2000) | {"objAnim": ["single"]}
    field = {10: ("P_1", 0, 0, {"jobFinishTime": 9_000_000})}
    source = with_items(*crew_items(), house, quest_of("Q_1", ("upgradeBuilding", HOUSE, 1)))
    browser, site = clear_farm(web, field, {}, brains=0, size=(16, 8), source=source)
    site.coins, site.prices, site.missions = coins, {"S_1": 22}, [OPEN]
    kept = {"goal": "story", "list": [{"id": HOUSE, "x": 8, "y": 0}] if seats else []}
    page = browser.open(
        **{
            "autozf.settings": {"goal": "story"},
            "autozf.guests.1.103.777": busy_day(),
            "autozf.seats.1.103.777": kept | {"at": int(time.time() * 1000)},
        }
    )
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    return [(e["itemId"], e["x"], e["y"]) for e in site.did("buy") if "x" in e]


def test_reserved_place_goes_to_its_building(web):
    assert (HOUSE, 8, 0) in seated(web, 20000, True)


@pytest.mark.parametrize("seats", [True, False])
def test_beds_do_not_take_a_reserved_place(web, seats):
    beds = [x for item, x, _ in seated(web, 1500, seats) if item == "GROUND"]
    assert beds and (max(beds) < 8) == seats


def later_on_the_right(site):
    """Правые грядки созреют позже. Иначе места слева и справа равны, и выбор между ними решала одна миллисекунда."""
    for o in site.objects:
        if o["id"] in (14, 15, 16, 17) and o["item"] == "@P_1":
            o["jobFinishTime"] = 12_000_000


def crowded_story(web, row, leave=4, coins=20000, goal="story", allowed=True, broken=("", "")):
    """Ферма сплошь в грядках 4×4, постройка 8×8 встанет только на место четырёх."""
    house = building(HOUSE, needs(S_1=500), buyCoins=2000) | {"objAnim": ["single"]}
    source = with_items(*crew_items(), house, quest_of("Q_1", ("upgradeBuilding", HOUSE, 1)))
    for old, new in (("leave: 100", f"leave: {leave}"), broken):
        assert not old or source.count(old) == 1, old
        source = source.replace(old, new) if old else source
    browser, site = clear_farm(web, bed_row(row), {}, brains=0, size=(16, 8), source=source)
    later_on_the_right(site)
    site.coins, site.prices, site.missions = coins, {"S_1": 22}, [OPEN]
    page = browser.open(
        **{
            "autozf.settings": {"goal": goal, "storyPlots": allowed},
            "autozf.guests.1.103.777": busy_day(),
        }
    )
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    sold = sorted(e["objId"] for e in site.did("sell") if e.get("objId"))
    return site, page, sold


@pytest.mark.parametrize("row", ["GGPP", "SRPP"])
def test_story_clears_empty_beds_for_a_building(web, row):
    site, page, sold = crowded_story(web, row)
    assert sold == [10, 11, 12, 13]
    assert [(e["x"], e["y"]) for e in site.did("buy") if e["itemId"] == HOUSE] == [(0, 0)]
    assert sorted(o["id"] for o in site.objects if o["id"] < 100 and o["item"] == "@P_1") == [
        14,
        15,
        16,
        17,
    ]
    assert "место для «B_HUT»" in str(state(page)["log"])


@pytest.mark.parametrize("change", [
    {"allowed": False}, {"leave": 100}, {"leave": 5}, {"coins": 6000}, {"goal": "money"}, {"goal": "none"},
])  # fmt: skip
def test_story_leaves_beds_alone_otherwise(web, change):
    _, _, sold = crowded_story(web, "GGPP", **change)
    assert not sold


def test_story_waits_until_the_beds_are_empty(web):
    """На выбранном месте новое не сажает, растения не трогает."""
    site, page, sold = crowded_story(web, "GPPP")
    assert not sold and not [e for e in site.did("buy") if e.get("objId") in (10, 11)]
    assert "освобождаю место под «B_HUT»: грядок 4" in str(state(page)["log"])


def test_story_keeps_beds_when_a_place_appears(web):
    """Место нашлось само, пока ждали урожай: расчистка отменяется, новые грядки его не занимают."""
    soon = (
        "shared.nextAt = Date.now() + delay;",
        "delay = 4000; shared.nextAt = Date.now() + delay;",
    )
    site, page, sold = crowded_story(web, "GPPP", broken=soon)
    assert not sold
    site.objects = [o for o in site.objects if o["id"] not in (14, 15, 16, 17)]
    for o in site.objects:
        if o["id"] in (12, 13):
            o.update(jobFinishTime=-1)
    wait_state(page, "s.cycles >= 3")
    assert HOUSE in [e["itemId"] for e in site.did("buy")]
    assert not [e for e in site.did("sell") if e.get("objId")]


def test_story_can_never_sell_a_growing_bed(web):
    wait = ("if (beds.some((o) => T(o) !== 'ground')) return ''; // ещё растёт", "")
    _, _, sold = crowded_story(web, "GPPP", broken=wait)
    assert 12 not in sold and 13 not in sold  # последняя проверка перед отправкой


def crowded_for_cook(web, row, soon=False, hole=None, **settings):
    """Ферма сплошь в грядках, задание просит повара 8×8, встать ему негде."""
    cook = {"id": "SC_COOK_GRAVE", "type": "cookGrave", "name": "Повара", "brainsCount": 2,
            "buyCoins": 50000, "level": 1, "objAnim": ["single"]}  # fmt: skip
    house = building(HOUSE, needs(S_1=500), buyCoins=2000) | {"objAnim": ["single"]}
    source = with_items(*crew_items(), cook, house, quest_of("Q_1", ("buy", "SC_COOK_GRAVE", 1)))
    source = source.replace("leave: 100", "leave: 4")
    if soon:
        source = source.replace("shared.nextAt = Date.now() + delay;",
                                "delay = 1500; shared.nextAt = Date.now() + delay;")  # fmt: skip
    browser, site = clear_farm(web, bed_row(row), {}, brains=0, size=(16, 8), source=source)
    later_on_the_right(site)
    site.objects = [o for o in site.objects if o["id"] != hole]
    site.coins, site.prices, site.missions = 90000, {"S_1": 22}, [OPEN]
    allowed = {"goal": "story", "moreCooks": True, "cookPlots": True} | settings
    page = browser.open(**{"autozf.settings": allowed, "autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt && !s.problem")
    sold = sorted(e["objId"] for e in site.did("sell") if e.get("objId"))
    return site, page, sold, [e for e in site.did("buy") if e["itemId"] == "SC_COOK_GRAVE"]


@pytest.mark.parametrize("yards", [True, False])
def test_story_clears_empty_beds_for_a_cook(web, yards):
    """Разрешение под поваров своё, от разрешения под постройки не зависит."""
    site, page, sold, cooks = crowded_for_cook(web, "GGPP", storyPlots=yards)
    assert sold == [10, 11, 12, 13] and [(e["x"], e["y"]) for e in cooks] == [(0, 0)]
    assert {o["id"] for o in site.objects if o["item"] == "@P_1"} >= {14, 15, 16, 17}
    log = str(state(page)["log"])
    assert "место для «Повара»" in log and "нет места на ферме" not in log


@pytest.mark.parametrize("change", [
    {"cookPlots": False}, {"cookPlots": False, "storyPlots": True}, {"moreCooks": False}, {"goal": "money"},
])  # fmt: skip
def test_beds_stay_without_permission_for_cooks(web, change):
    _, _, sold, cooks = crowded_for_cook(web, "GGPP", **change)
    assert not sold and not cooks


def test_cook_waits_until_the_beds_are_empty(web):
    """Растение не трогает; созрело и собрано — убирает грядки и ставит повара."""
    site, page, sold, cooks = crowded_for_cook(web, "GPPP", soon=True)
    assert not sold and not cooks
    assert not [e for e in site.did("buy") if e.get("objId") in (10, 11)]
    for o in site.objects:
        if o["id"] in (12, 13):
            o.update(jobFinishTime=-1)
    wait_state(page, f"s.cycles >= {state(page)['cycles'] + 3}")
    sold = sorted(e["objId"] for e in site.did("sell") if e.get("objId"))
    cooks = [e for e in site.did("buy") if e["itemId"] == "SC_COOK_GRAVE"]
    assert sold == [10, 11, 12, 13] and len(cooks) == 1


def test_nobody_takes_the_place_kept_for_a_cook(web):
    """Участок ждёт урожая, а на нём есть пустой угол. 26.12.2026 туда встала другая постройка, и повар не поместился."""
    site, page, sold, cooks = crowded_for_cook(web, "GPPP", soon=True, hole=11)
    assert not sold and not cooks
    assert not [e for e in site.did("buy") if e["x"] < 8 and e["itemId"] in ("GROUND", HOUSE)]
    for o in site.objects:
        if o["id"] in (12, 13):
            o.update(jobFinishTime=-1)
    wait_state(page, f"s.cycles >= {state(page)['cycles'] + 3}")
    sold = sorted(e["objId"] for e in site.did("sell") if e.get("objId"))
    cooks = [e for e in site.did("buy") if e["itemId"] == "SC_COOK_GRAVE"]
    assert sold == [10, 12, 13] and [(e["x"], e["y"]) for e in cooks] == [(0, 0)]


def test_beds_stay_when_the_place_for_a_cook_is_taken(web):
    """Место успели занять: пустые грядки зря не убираем."""
    site, page, _, _ = crowded_for_cook(web, "GPPP", soon=True, hole=11)
    site.objects.append(site.obj(90, "TREE", 1, 5, materialCount=5))
    for o in site.objects:
        if o["id"] in (12, 13):
            o.update(jobFinishTime=-1)
    wait_state(page, f"s.cycles >= {state(page)['cycles'] + 3}")
    sold = {e["objId"] for e in site.did("sell") if e.get("objId")}
    assert not sold & {10, 12, 13}


def messy_farm(web, **settings):
    """Участок 40×24: грядки вразброс, постройка и работники посреди поля."""
    house = building(HOUSE) | {"objAnim": ["ground"], "moved": True}
    wg = [{**x, "moved": True} for x in crew_items()]
    beds = {10 + n: ("P_1", x, y, {"jobFinishTime": 9_000_000}) for n, (x, y) in enumerate(
        [(1, 1), (6, 2), (11, 1), (16, 3), (22, 2), (30, 1), (1, 8), (7, 9), (30, 9), (35, 10), (2, 15), (9, 16), (24, 17), (31, 15)])}  # fmt: skip
    beds |= {
        40: (HOUSE, 16, 10, {"level": 0}),
        41: ("WG", 21, 10, {}),
        42: ("TREE", 13, 13, {"materialCount": 5}),
    }
    browser, site = clear_farm(
        web,
        beds,
        {},
        brains=0,
        size=(40, 24),
        source=with_items(*wg, house).replace("TIDY_TIME = 12000", "TIDY_TIME = 1500"),
    )
    chosen = {"plots": False, "hire": False, "build": False} | settings
    page = browser.open(**{"autozf.settings": chosen, "autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    return site, page


def test_farm_is_put_in_order_like_strong_players_do(web):
    """Грядки одним полем на общей сетке, постройка у края; ничего не продано, не куплено и не наложилось."""
    site, page = messy_farm(web, tidy=True)
    moved = site.did("move")
    assert moved and not site.did("buy") and not [e for e in site.did("sell") if e.get("objId")]
    assert not {e["objId"] for e in moved} & {42}  # деревья в игре не двигаются
    beds = [(o["x"], o["y"]) for o in site.objects if o["item"] == "@P_1"]
    phases = [(x % 4, y % 4) for x, y in beds]
    assert len(beds) == 14 and max(phases.count(p) for p in phases) >= 12
    house = next(o for o in site.objects if o["id"] == 40)
    assert min(house["x"], house["y"], 36 - house["x"], 20 - house["y"]) <= 2
    taken = [
        (x, y)
        for bx, by in [*beds, (house["x"], house["y"])]
        for x in range(bx, bx + 4)
        for y in range(by, by + 4)
    ]
    assert len(taken) == len(set(taken)) and all(0 <= x < 40 and 0 <= y < 24 for x, y in taken)
    assert any("навёл порядок" in line["text"] for line in state(page)["log"])
    before = len(moved)
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert len(site.did("move")) == before  # не чаще раза в сутки


def test_farm_stays_as_the_player_left_it_by_default(web):
    site, page = messy_farm(web)
    assert not site.did("move")
    tab(page, "Что делать")
    assert not page.get_by_label("Держать ферму в порядке").is_checked()


def test_new_building_goes_to_the_edge_not_onto_the_field(web):
    """Куда поставить покупку: у края участка и не на готовое место под грядку."""
    house = building(HOUSE, needs(S_1=500), buyCoins=2000) | {"objAnim": ["ground"]}
    beds = {
        10 + n: ("P_1", 8 + 4 * (n % 4), 8 + 4 * (n // 4), {"jobFinishTime": 9_000_000})
        for n in range(8)
    }
    browser, site = clear_farm(
        web,
        beds,
        {},
        brains=0,
        size=(42, 42),
        source=with_items(*crew_items(), house, quest_of("Q_1", ("upgradeBuilding", HOUSE, 1))),
    )
    site.coins, site.prices, site.missions = 90000, {"S_1": 22}, [OPEN]
    page = browser.open(
        **{
            "autozf.settings": {"goal": "story", "plots": False},
            "autozf.guests.1.103.777": busy_day(),
        }
    )
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    spot = next(e for e in site.did("buy") if e["itemId"] == HOUSE)
    assert min(spot["x"], spot["y"], 38 - spot["x"], 38 - spot["y"]) == 0


def quest_of(name, *tasks, **extra):
    return {"id": name, "type": "gameMission", "name": name, **extra, "tasks": [
        {"id": f"T{n}", "type": kind, "count": count, **(more[0] if more else {}),
         "item": [f"@{x}" for x in ([thing] if isinstance(thing, str) else thing or [])]}
        for n, (kind, thing, count, *more) in enumerate(tasks)]}  # fmt: skip


OPEN = {"item": "@Q_1", "type": "gameMission", "finished": False, "tasks": {}}


def test_story_parts_are_not_spent_on_quest_crafts(web):
    """Вёдра для задания съедали металл, и проволоки для Ёлки не было четыре дня."""
    crafts = [
        {"id": "3", "level": 0, "result": "@BUCKET", "materials": [{"item": "@CR_44", "count": 1}]}
    ]
    rows = [building(LIGHT, needs(CR_44=2, S_1=500), crafts=crafts), thing("BUCKET"),
            quest_of("Q_1", ("craftItem", "BUCKET", 9))]  # fmt: skip
    site, _ = play_goal(web, "story", *rows, objects=[(LIGHT, {"level": 0})], storage={PEACE: 2},
                        missions=[OPEN])  # fmt: skip
    assert not site.did("craft")


def test_story_does_not_wait_for_quests_that_are_not_open_yet(web):
    rows = [building(HOUSE, needs(CR_44=5)), quest_of("Q_2", ("giveItems", PEACE, 5)),
            quest_of("Q_1", ("craftItem", "BUCKET", 1), open=["@Q_2"])]  # fmt: skip
    site, _ = play_goal(web, "story", *rows, objects=[(HOUSE, {"level": 0})], storage={PEACE: 5},
                        missions=[OPEN])  # fmt: skip
    assert len(site.did("upgrade")) == 1


@pytest.mark.parametrize(
    ("goal", "cooks", "hired"), [("story", True, 1), ("story", False, 0), ("none", True, 0)]
)
def test_story_hires_workers_a_quest_asks_for(web, goal, cooks, hired):
    """Мозгов свободных нет, но «Шопинг» без пяти дровосеков не закрыть; без поваров он не закроется всё равно."""
    rows = [quest_of("Q_1", ("buy", "WG", 5), ("buy", "SC_COOK_GRAVE", 3))]
    site, _ = play_goal(web, goal, *rows, coins=9000, missions=[OPEN], brains=1, moreCooks=cooks)
    assert len([e for e in site.did("buy") if e["itemId"] == "WG"]) == hired


def test_story_makes_parts_of_parts(web):
    crafts = [{"id": "2", "level": 0, "result": "@WIRE", "materials": [{"item": "@PAINT", "count": 2}]},
              {"id": "1", "level": 0, "result": "@PAINT", "materials": [{"item": "@S_1", "count": 3}]}]  # fmt: skip
    rows = [building(LIGHT, needs(WIRE=1), crafts=crafts), thing("PAINT"), thing("WIRE")]
    site, _ = play_goal(web, "story", *rows, objects=[(LIGHT, {"level": 0})], storage={"S_1": 6})
    assert [e["itemId"] for e in site.did("craft")] == ["1", "1", "2"]
    assert site.storage["WIRE"] == 1


@pytest.mark.parametrize(("glue", "tape", "made"), [(1, 1, 1), (0, 1, 0), (1, 2, 0)])  # fmt: skip
def test_story_makes_a_rare_part_from_the_last_of_the_stock(web, glue, tape, made):
    """27.12.2026 Пирамида стояла из-за одного Скотча, хотя клей на него лежал на складе. На половину детали клей не тратим."""
    crafts = [{"id": "4", "level": 0, "result": "@TAPE", "materials": [{"item": "@GLUE", "count": 1}]}]  # fmt: skip
    rows = [building(LIGHT, needs(TAPE=tape), crafts=crafts), thing("GLUE"), thing("TAPE")]
    site, _ = play_goal(web, "story", *rows, objects=[(LIGHT, {"level": 0})], storage={"GLUE": glue})  # fmt: skip
    assert len(site.did("craft")) == made and site.storage.get("TAPE", 0) == made


@pytest.mark.parametrize("key", [True, False])
def test_story_sows_for_the_key_building_while_it_waits_for_a_part(web, key):
    """Росянка растёт сутки: сажаем её, не дожидаясь детали. Для неузловой постройки поле не занимаем."""
    name = LIGHT if key else HOUSE
    rows = [building(name, needs(GLUE=1, S_REED=30)), thing("GLUE"), REED, thing("S_REED")]
    site, _ = play_goal(web, "story", *rows, objects=[(name, {"level": 0})], coins=9000)
    assert ("REED" in [e["itemId"] for e in site.did("buy")]) == key


def test_story_waiting_building_leaves_the_harvest_to_a_ready_one(web):
    """Снеговику не хватало одного Перца, а весь Перец был отложен Пирамиде, которой до улучшения ещё далеко."""
    rows = [building(LIGHT, needs(GLUE=1, S_REED=30)), building(HOUSE, needs(S_REED=1)), thing("GLUE"), REED, thing("S_REED")]  # fmt: skip
    site, _ = play_goal(web, "story", *rows, objects=[(LIGHT, {"level": 0}), (HOUSE, {"level": 0})],
                        storage={"S_REED": 2}, coins=9000)  # fmt: skip
    assert [e["objId"] for e in site.did("upgrade")] == [61]


@pytest.mark.parametrize(("coins", "allowed", "said"), [(6000, True, False), (6000, False, True)])
def test_story_blames_the_place_only_when_it_can_not_be_freed(web, coins, allowed, said):
    """На Университет не хватало монет, а бот писал «нет места, 6 часов беру другие»."""
    _, page, sold = crowded_story(web, "GGPP", coins=coins, allowed=allowed)
    assert not sold and ("нет места на ферме" in str(state(page)["log"])) == said


@pytest.mark.parametrize(("goal", "coins", "asked", "bought"), [
    ("story", 20000, True, [HOUSE]), ("story", 5500, True, []), ("story", 20000, False, []),
    ("money", 20000, True, []),
])  # fmt: skip
def test_story_buys_only_what_quests_ask_for_and_keeps_some_coins(web, goal, coins, asked, bought):
    rows = [
        building("B_DEAR", needs(CR_44=5), buyCoins=1000),
        building(HOUSE, needs(CR_44=5), buyCoins=2000),
        quest_of("Q_1", ("upgradeBuilding", HOUSE, 1)),
    ]
    missions = [OPEN] if asked else []
    site, _ = play_goal(web, goal, *rows, coins=coins, plots=False, missions=missions)
    assert [e["itemId"] for e in site.did("buy") if e["itemId"].startswith("B_")] == bought


def story_now(page):
    return page.evaluate("JSON.parse(localStorage['autozf.goalNow.1.103.777']).story.now")


@pytest.mark.parametrize(("crops", "sites"), [(0, 6), (3000, 1)])
def test_story_runs_as_many_sites_as_beds_can_feed(web, crops, sites):
    """Ждать подарка можно хоть шести постройкам, а урожай на все сразу поле не вырастит."""
    names = [f"B_N{n}" for n in range(6)]
    need = needs(CR_44=5, S_1=crops) if crops else needs(CR_44=5)
    rows = [building(x, need, buyCoins=100 + n) for n, x in enumerate(names)]
    _, page = play_goal(web, "story", *rows, objects=[(x, {"level": 0}) for x in names])
    assert len(story_now(page)) == sites


def test_story_is_calm_when_the_next_quest_is_already_done(web):
    """Дом уже вырос до уровня, которого попросит следующее задание: следующих материалов у него нет."""
    first = quest_of("Q_1", ("addStorageItems", "PAINT", 9), chapter="@chapter_love", open=["@Q_2"])
    second = quest_of("Q_2", ("upgradeBuilding", HOUSE, 1), chapter="@chapter_love")
    crafts = [{"id": "1", "level": 0, "result": "@PAINT", "materials": [{"item": "@S_1", "count": 3}]}]  # fmt: skip
    rows = [building(LIGHT, crafts=crafts), building(HOUSE, needs(S_1=4)), thing("PAINT"), first, second]  # fmt: skip
    objects = [(LIGHT, {"level": 0}), (HOUSE, {"level": 1})]
    site, _ = play_goal(web, "story", *rows, objects=objects, storage={"S_1": 40}, missions=[OPEN])
    assert site.storage["PAINT"] == 9 and not site.did("upgrade")


@pytest.mark.parametrize(("tasks", "stands", "left"), [
    ([("upgradeBuilding", HOUSE, 1)], False, 40),
    ([("upgradeBuilding", HOUSE, 1)], True, 40),  # стоит: считаем один раз
    ([("upgradeBuilding", HOUSE, 1), ("collect", "C_1", 5)], False, 0),  # находки не от нас зависят
    ([], False, 0),
])  # fmt: skip
def test_story_grows_for_the_quest_after_the_open_one(web, tasks, stands, left):
    """За открытым заданием ждёт другое: его урожай не продаём, хотя просить ещё рано."""
    crafts = [{"id": "1", "level": 0, "result": "@PAINT", "materials": [{"item": "@S_1", "count": 3}]}]  # fmt: skip
    first = quest_of("Q_1", ("addStorageItems", "PAINT", 9), chapter="@chapter_love", open=["@Q_2"])
    rows = [building(LIGHT, crafts=crafts), building(HOUSE, needs(S_1=40, CR_44=5), buyCoins=900000),
            thing("PAINT"), first, quest_of("Q_2", *tasks, chapter="@chapter_love")]  # fmt: skip
    objects = [(LIGHT, {"level": 0})] + [(HOUSE, {"level": 0})] * stands
    site, _ = play_goal(web, "story", *rows, objects=objects, storage={"S_1": 100}, missions=[OPEN])
    assert site.storage["PAINT"] == 9
    assert site.storage.get("S_1", 0) == left


@pytest.mark.parametrize(("asked", "built"), [(True, 0), (False, 1)])
def test_story_keeps_coins_for_the_quest_before_other_buildings(web, asked, built):
    """Задание просит купить дом за 20 000: чужое улучшение за 3000 подождёт."""
    rows = [building("B_OTHER", needs(COINS=3000)), building(HOUSE, buyCoins=20000),
            quest_of("Q_1", ("buy", HOUSE, 1), chapter="@chapter_love")]  # fmt: skip
    site, _ = play_goal(web, "story", *rows, objects=[("B_OTHER", {"level": 0})], coins=21000,
                        missions=[OPEN] if asked else [])  # fmt: skip
    assert len(site.did("upgrade")) == built


GIVE = quest_of("Q_1", ("giveItems", "S_1", 50), chapter="@chapter_love")


@pytest.mark.parametrize("goal", ["none", "story", "money", "helper"])
@pytest.mark.parametrize(("coins", "sold"), [(0, True), (500, False)])
def test_empty_beds_are_worth_more_than_the_quest_stock(web, goal, coins, sold):
    """Копия фермы новичка 24.12.2026: урожай отложен заданию, монет ноль, грядки сутки пустые."""
    site, page = play_goal(web, goal, GIVE, storage={"S_1": 20}, coins=coins, missions=[OPEN])
    crop = [e for e in site.did("sell") if e.get("itemId") == "S_1"]
    assert bool(crop) == sold
    assert len({e["objId"] for e in site.did("buy") if e["itemId"] == "P_1"}) >= 3
    if sold:  # только на семена, а не весь запас
        assert sum(e["count"] for e in crop) <= 4
        assert any("из запаса" in x["text"] for x in state(page)["log"])


@pytest.mark.parametrize(("extra", "coins"), [({"reserve": 100}, 0), ({"sellCrops": False}, 0)])
def test_quest_stock_is_not_sold_against_the_settings(web, extra, coins):
    site, _ = play_goal(web, "none", GIVE, storage={"S_1": 20}, coins=coins, missions=[OPEN],
                        **extra)  # fmt: skip
    assert not site.did("sell")


@pytest.mark.parametrize(("coins", "built"), [(3000, 0), (3400, 1)])
def test_seed_money_is_left_after_an_upgrade(web, coins, built):
    """Постройка не забирает монеты, на которые засевают поле."""
    site, _ = play_goal(web, "none", building(HOUSE, needs(COINS=3000)), coins=coins, plots=False,
                        objects=[(HOUSE, {"level": 0})])  # fmt: skip
    assert len(site.did("upgrade")) == built


@pytest.mark.parametrize("goal", ["none", "money", "helper"])
@pytest.mark.parametrize(("newcomer", "allowed", "sold"), [
    (True, False, 2), (True, True, 22), (False, False, 22),
])  # fmt: skip
def test_what_the_player_had_before_the_bot_is_not_sold(web, goal, newcomer, allowed, sold):
    """Игрок запустил бота с полным складом: продаются только два собранных ботом клевера."""
    browser = web()
    site = browser.site
    site.prices, site.storage = {"S_1": 22}, {"S_1": 20}
    known = {"autozf.seeds.1.103.777": None} if newcomer else {}
    page = browser.open(**{"autozf.settings": {"goal": goal, "oldStock": allowed}, **known,
                           "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt && !s.problem")
    assert sum(e["count"] for e in site.did("sell") if e.get("itemId") == "S_1") == sold
    told = [x["text"] for x in state(page)["log"] if "до меня" in x["text"]]
    assert bool(told) == (newcomer and not allowed)
    if not allowed:  # урожай прибавился: запас уже известен и от этого не растёт
        site.storage["S_1"] = 35
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt && !s.problem")
    kept = page.evaluate("JSON.parse(localStorage['autozf.before.1.103.777'])")
    assert kept.get("S_1", 0) == (20 if newcomer and not allowed else 0)


@pytest.mark.parametrize(("closed", "bought"), [(False, 1), (True, 0)])
def test_flowers_are_bought_only_for_an_open_quest(web, closed, bought):
    """Закрытое задание покупок не считает: бот брал бы букет за 5000 каждый круг."""
    flower = {"id": "D_FLOWER1", "type": "decoration", "name": "Букет", "buyCoins": 5000,
              "level": 1, "objAnim": ["small"]}  # fmt: skip
    quest = {"id": "Q1_1", "type": "gameMission", "name": "Цветы", "tasks": [
        {"id": "Q1_1_T3", "type": "buy", "item": ["@D_FLOWER1"], "count": 3}]}  # fmt: skip
    mine = {"item": "@Q1_1", "type": "gameMission", "finished": False, "disabled": closed,
            "tasks": {}}  # fmt: skip
    site, _ = play_goal(web, "none", flower, quest, coins=20000, missions=[mine])
    assert len([e for e in site.did("buy") if e["itemId"] == "D_FLOWER1"]) == bought


def test_half_of_a_poor_field_grows_for_sale(web):
    """Монет меньше, чем на одно поле: заданию не больше половины грядок."""
    rows = [
        {"id": "P_2", "type": "seed", "name": "Мак", "level": 1, "buyCoins": 10, "xp": 0,
         "harvestTime": 36000, "storageItem": "@S_2", "objAnim": ["ground"]},
        {"id": "S_2", "type": "storage", "name": "Мак", "sellCoins": 11},
        quest_of("Q_1", ("pick", "S_2", 50)),
    ]  # fmt: skip
    for coins, quest, beds in ((900, 6, 6), (0, 2, 4)):  # два собранных клевера дают 44 монеты
        site, _ = play_goal(web, "none", *rows, objects=[("GROUND", {})] * 3, coins=coins,
                            missions=[OPEN], plots=False)  # fmt: skip
        sown = [e["itemId"] for e in site.did("buy")]
        assert (sown.count("P_2"), len(sown)) == (quest, beds)


@pytest.mark.parametrize(("stock", "built"), [(3, 0), (5, 1)])
def test_story_saves_what_makes_a_human(web, stock, built):
    """Гипносон растёт только с 50-го уровня: три штуки ждут Зомбиума."""
    rows = [building(HOUSE, needs(R_11=2)), thing("R_11")]
    site, _ = play_goal(
        web, "story", *rows, objects=[(HOUSE, {"level": 0})], storage={"R_11": stock}
    )
    assert len(site.did("upgrade")) == built


@pytest.mark.parametrize(("goal", "allowed", "brains", "coins", "bought"), [
    ("money", True, 3, 90000, 1), ("money", False, 3, 90000, 0), ("money", True, 2, 90000, 0),
    ("money", True, 3, 9000, 0), ("helper", True, 3, 90000, 0),
])  # fmt: skip
def test_cooks_are_bought_only_with_permission_and_free_brains(
    web, goal, allowed, brains, coins, bought
):
    cook = {"id": "SC_COOK_GRAVE", "type": "cookGrave", "name": "Повара", "brainsCount": 2,
            "buyCoins": 50000, "level": 1, "objAnim": ["small"]}  # fmt: skip
    site, _ = play_goal(web, goal, cook, coins=coins, brains=brains, moreCooks=allowed)
    assert len([e for e in site.did("buy") if e["itemId"] == cook["id"]]) == bought


@pytest.mark.parametrize("goal", ["story", "none"])
def test_story_opens_an_island_as_soon_as_its_pier_is_ready(web, goal):
    pier = {"id": "PIER", "type": "pier", "name": "Пристань", "objAnim": ["small"],
            "travels": [{"id": 0, "location": "isle_x", "level": 2}]}  # fmt: skip
    browser = web(with_items(pier, {"id": "isle_x", "type": "location", "name": "Песочный"}))
    site = browser.site
    site.objects.append(site.obj(90, "PIER", 90, 90, level=2))
    site.isles = {"isle_x": [site.obj(200, "P_1", 0, 0, jobFinishTime=-1)]}
    page = browser.open(**{"autozf.settings": {"goal": goal, "islands": True},
                           "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    seen = [e["locationId"] for e in site.did("gameState") if e["locationId"] != "main"]
    assert seen[:1] == (["isle_x"] if goal == "story" else [])
    assert ("открыт новый остров: Песочный" in str(state(page)["log"])) == (goal == "story")


# Сюжет игры: задания «Первых шагов» и «Любви Зомби»


def doing(*tasks, **extra):
    """Открытое задание Q_1 и всё, что нужно play_goal."""
    return {"missions": [OPEN], "coins": 90000, **extra}, quest_of("Q_1", *tasks)


JAM = {"id": "RECIPE_J", "type": "recipe", "name": "Джем", "cookingTime": 300, "result": "@R_J",
       "ingridients": [{"item": "@CHERRY", "count": 1}, {"item": "@S_1", "count": 2}]}  # fmt: skip


@pytest.mark.parametrize(
    ("cherries", "tree", "built"), [(0, False, 1), (0, True, 0), (9, False, 0)]
)
def test_story_saves_nothing_for_a_dish_it_cannot_cook(web, cherries, tree, built):
    """Вишню не посадить: без своего дерева задание с джемом не держит чужие материалы."""
    more, quest = doing(("cook", ["R_J"], 3))
    rows = [building(HOUSE, needs(S_1=5)), thing("R_J"), thing("CHERRY"), JAM, quest,
            {"id": "FT_1", "type": "fruitTree", "name": "Дерево", "objAnim": ["small"], "storageItem": "@CHERRY"}]  # fmt: skip
    objects = [(HOUSE, {"level": 0})] + [("FT_1", {"jobFinishTime": 1e12})] * tree
    site, _ = play_goal(web, "story", *rows, objects=objects, storage={"S_1": 6, "CHERRY": cherries}, crops=False, **more)  # fmt: skip
    assert len(site.did("upgrade")) == built


def test_story_gives_a_scarce_part_to_the_building_a_quest_asks_for(web):
    """Краска одна: её получает дом из задания, а не узловой Маяк."""
    rows = [building(LIGHT, needs(PAINT=1)), building(HOUSE, needs(PAINT=1)), thing("PAINT"),
            quest_of("Q_1", ("upgradeBuilding", HOUSE, 1))]  # fmt: skip
    objects = [(LIGHT, {"level": 0}), (HOUSE, {"level": 0})]
    site, _ = play_goal(web, "story", *rows, objects=objects, storage={"PAINT": 1}, missions=[OPEN])
    assert [e["objId"] for e in site.did("upgrade")] == [61]


def test_story_never_takes_parts_kept_for_an_earlier_building(web):
    """Маяк ждёт три краски, есть одна и одну сделаем: проволока для дома эти две не забирает."""
    crafts = [{"id": "1", "level": 0, "result": "@PAINT", "materials": [{"item": "@S_1", "count": 3}]},
              {"id": "2", "level": 0, "result": "@WIRE", "materials": [{"item": "@PAINT", "count": 2}]}]  # fmt: skip
    rows = [building(LIGHT, needs(PAINT=3), crafts=crafts), building(HOUSE, needs(WIRE=1)), thing("PAINT"), thing("WIRE")]  # fmt: skip
    objects = [(LIGHT, {"level": 0}), (HOUSE, {"level": 0})]
    site, _ = play_goal(web, "story", *rows, objects=objects, storage={"S_1": 3, "PAINT": 1})
    assert [e["itemId"] for e in site.did("craft")] == ["1"]
    assert site.storage["PAINT"] == 2


def test_story_frees_a_wish_made_for_a_dish_it_cannot_cook(web):
    more, quest = doing(("cook", ["R_J"], 3))
    browser = web(with_items(building(HOUSE, needs(CR_44=5)), thing("R_J"), thing("CHERRY", gift=True), JAM, quest))  # fmt: skip
    site = browser.site
    site.objects.append(site.obj(60, HOUSE, 60, 60, level=0))
    site.missions, site.extra = more["missions"], {"wishlist": ["@CHERRY"]}
    page = browser.open(**{"autozf.settings": {"goal": "story"}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt && !s.problem")
    assert [(e["itemId"], e["index"]) for e in site.did("add") if e["type"] == "wishlist"] == [(PEACE, 0)]  # fmt: skip


@pytest.mark.parametrize(
    ("goal", "slots", "mine", "asked"),
    [
        ("none", ["@OLD"], ["OLD"], [(PEACE, 0)]),  # ставили сами, постройки в плане уже нет
        ("none", ["@OLD"], [], []),  # поставил игрок: не трогаем
        ("story", ["@OLD"], [], [(PEACE, 0)]),  # подарку для стройки встать некуда
        ("story", ["@OLD", None], [], [(PEACE, 1)]),  # есть пустое место
        ("story", ["@OLD", "@OLD_2"], ["OLD_2"], [(PEACE, 1)]),  # сначала уступает своё
    ],
)
def test_an_old_wish_does_not_hold_the_slot_forever(web, goal, slots, mine, asked):
    olds = [thing("OLD", gift=True), thing("OLD_2", gift=True)]
    browser = web(with_items(building(HOUSE, needs(**{PEACE: 5})), *olds))
    site = browser.site
    site.objects.append(site.obj(60, HOUSE, 60, 60, level=0))
    site.extra = {"wishlist": slots}
    page = browser.open(**{"autozf.settings": {"goal": goal}, "autozf.wishes.1.103.777": mine, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt && !s.problem")
    assert [(e["itemId"], e["index"]) for e in site.did("add") if e["type"] == "wishlist"] == asked


@pytest.mark.parametrize("goal", ["story", "none"])
def test_story_sows_for_a_building_before_the_dish_for_sale(web, goal):
    """Монет хватает: сначала долгий урожай для постройки, поварам остальное поле."""
    reed = {"id": "REED", "type": "seed", "name": "Бамбук", "buyCoins": 10, "xp": 0, "level": 1,
            "harvestTime": 57600, "storageItem": "@S_REED", "objAnim": ["ground"]}  # fmt: skip
    rows = [*kitchen(), reed, thing("S_REED"), building(HOUSE, needs(S_REED=2))]
    site, _ = play_goal(web, goal, *rows, objects=[(HOUSE, {"level": 0}), ("COOK", {})], coins=90000)  # fmt: skip
    sown = [e["itemId"] for e in site.did("buy") if e["itemId"] in ("REED", "P_1")]
    assert (
        sown[0] == ("REED" if goal == "story" else "P_1") and "P_1" in sown
    )  # дальше по одной каждого вида: проверка цены
    assert sown.count("REED") == 2 if goal == "story" else sown.count("REED") <= 2


@pytest.mark.parametrize(
    ("coins", "asked", "sown"),
    [
        (
            90_000,
            False,
            (5, 0, 5),
        ),  # монеты ещё нужны: половина поля постройке, остальное поварам на продажу
        (900_000, False, (10, 0, 0)),  # монет с запасом: всё поле постройке
        (900_000, True, (7, 3, 0)),  # урожай для открытого задания не вытесняем
    ],
)
def test_rich_story_gives_the_whole_field_to_buildings(web, coins, asked, sown):
    """29.12.2026 при 800 тысячах монет половина поля кормила поваров, а Школа ждала урожая ещё трое суток."""
    reed = {"id": "REED", "type": "seed", "name": "Бамбук", "buyCoins": 10, "xp": 0, "level": 1,
            "harvestTime": 57600, "storageItem": "@S_REED", "objAnim": ["ground"]}  # fmt: skip
    poppy = reed | {"id": "POPPY", "name": "Мак", "harvestTime": 3600, "storageItem": "@S_POPPY"}
    rows = [*kitchen(), reed, poppy, thing("S_REED"), thing("S_POPPY"), building(HOUSE, needs(S_REED=40)),
            quest_of("Q_1", ("pick", "S_POPPY", 3))]  # fmt: skip
    browser = web(with_items(*rows))
    site = browser.site
    site.objects = [site.obj(n, "GROUND", 4 * n, 0) for n in range(1, 11)]
    site.objects += [site.obj(60, "COOK", 60, 60), site.obj(61, HOUSE, 70, 70, level=0)]
    site.storage, site.coins, site.prices = {}, coins, {"S_1": 22}
    site.missions = [OPEN] if asked else []
    page = browser.open(**{"autozf.settings": {"goal": "story", "plots": False}} | QUIET)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    got = [
        e["itemId"] for e in site.did("buy") if e["objId"] <= 10
    ]  # без грядок, что бот добавил сам
    assert (got.count("REED"), got.count("POPPY"), got.count("P_1")) == sown


@pytest.mark.parametrize(("goal", "count"), [("story", 3), ("none", 0)])
def test_story_puts_the_cheapest_decorations_a_quest_asks_for(web, goal, count):
    rows = [{"id": f"D_{n}", "type": "decoration", "name": f"D_{n}", "objAnim": ["small"], "level": 1,
             "buyCoins": 900 - 100 * n} for n in range(1, 8)]  # fmt: skip
    more, quest = doing(("buy", [f"D_{n}" for n in range(1, 8)], 3))
    site, _ = play_goal(web, goal, *rows, quest, **more)
    bought = [e["itemId"] for e in site.did("buy") if e["itemId"].startswith("D_")]
    assert bought == ["D_7"] * count
    places = {(e["x"], e["y"]) for e in site.did("buy") if e["itemId"] == "D_7"}
    assert len(places) == count


@pytest.mark.parametrize(("done", "raised"), [(False, 1), (True, 0)])
def test_story_raises_the_workshop_a_quest_needs(web, done, raised):
    """«Изготовь 20 цемента»: Мельница делает его с третьего уровня, до него её и растим."""
    craft = [{"id": "9", "level": 1, "result": "@BUCKET", "materials": [{"item": "@CR_44", "count": 1}]}]  # fmt: skip
    rows = [building("B_MILL", needs(CR_44=2), crafts=craft, buyCoins=9), building(HOUSE, needs(CR_44=2), buyCoins=5),
            thing("BUCKET"), quest_of("Q_1", ("craftItem", "BUCKET", 1))]  # fmt: skip
    quest = OPEN | {"tasks": {"T0": {"count": 1, "finished": True}} if done else {}}
    site, _ = play_goal(web, "story", *rows, storage={PEACE: 2}, missions=[quest],
                        objects=[(HOUSE, {"level": 0}), ("B_MILL", {"level": 0})])  # fmt: skip
    assert len([e for e in site.did("upgrade") if e["objId"] == 61]) == raised


@pytest.mark.parametrize(("allowed", "stones"), [(True, 5), (False, 0)])
def test_story_sells_what_a_quest_asks_but_stones_only_with_permission(web, allowed, stones):
    rows = [thing("NAIL", sellCoins=5), thing("S_26", sellCoins=5)]
    more, quest = doing(("sell", "NAIL", 3), ("sell", "S_26", 5))
    site, _ = play_goal(web, "story", *rows, quest, storage={"NAIL": 9, "S_26": 9},
                        questStones=allowed, **more)  # fmt: skip
    sold = {e["itemId"]: e["count"] for e in site.did("sell") if "itemId" in e}
    assert (sold.get("NAIL"), sold.get("S_26", 0)) == (3, stones)


def test_story_never_sells_other_goods_or_in_other_goals(web):
    rows = [thing("NAIL", sellCoins=5)]
    more, quest = doing(("sell", "NAIL", 3))
    site, _ = play_goal(web, "none", *rows, quest, storage={"NAIL": 9}, **more)
    assert "NAIL" not in [e.get("itemId") for e in site.did("sell")]


def test_story_wears_what_a_quest_asks_and_dresses_back(web):
    rows = [{"id": "CL_1", "type": "clothes", "name": "Каска", "hat": True, "level": 1, "buyCoins": 500},
            {"id": "CL_2", "type": "clothes", "name": "Шляпа", "hat": True, "level": 1, "buyCoins": 0, "buyCash": 9}]  # fmt: skip
    quest = quest_of("Q_1", ("setClothes", ["CL_2", "CL_1"], 1))
    browser = web(with_items(*rows, quest))
    site = browser.site
    site.missions, site.coins = [json.loads(json.dumps(OPEN))], 90000
    site.extra = {"wishlist": [None] * 5, "playerSettings": {"userName": "Я", "hatId": "OLD", "dressId": "D"}}  # fmt: skip
    page = browser.open(**{"autozf.settings": {"goal": "story"}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["itemId"] for e in site.did("buy") if e["itemId"].startswith("CL_")] == ["CL_1"]
    worn = [e["playerSettings"] for e in site.did("setPlayerSettings")]
    assert worn == [{"userName": "Я", "hatId": "CL_1", "dressId": "D"}]
    site.missions[0]["finished"] = True
    site.extra["playerSettings"] = worn[0]
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert site.did("setPlayerSettings")[-1]["playerSettings"]["hatId"] == "OLD"


@pytest.mark.parametrize(("goal", "times"), [("story", 2), ("none", 0)])
def test_story_digs_out_and_buries_only_neighbour_bots(web, goal, times):
    _, quest = doing(("bury", None, 2))
    browser = web(with_items(quest))
    site = browser.site
    site.missions, site.extra = [OPEN], {"wishlist": [None] * 5}
    site.bury_slots = [{"enabled": True, "user": u} for u in ("1.103.8", "1.103.b1", "1.103.b2", "1.103.b3")]  # fmt: skip
    page = browser.open(**{"autozf.settings": {"goal": goal}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["user"] for e in site.did("digOut")] == ["1.103.b1", "1.103.b2"][:times]
    assert [(e["user"], e["slot"]) for e in site.did("bury")] == [("1.103.b4", 1), ("1.103.b5", 2)][:times]  # fmt: skip
    assert all(x["user"] for x in site.bury_slots)  # ни одного мозга не потеряно


def test_story_never_buries_a_neighbour_dug_out_five_minutes_ago(web):
    _, quest = doing(("digOut", None, 40))  # больше, чем соседей
    browser = web(with_items(quest))
    site = browser.site
    site.missions, site.extra = [OPEN], {"wishlist": [None] * 5}
    site.bury_slots = [{"enabled": True, "user": f"1.103.b{n}"} for n in range(1, 5)]
    page = browser.open(**{"autozf.settings": {"careful": False, "goal": "story"}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    for n in range(1, 4):
        wait_state(page, f"s.cycles === {n} && s.nextAt")
        page.reload()
    wait_state(page, "s.cycles === 4 && s.nextAt")
    assert len(site.did("digOut")) == 6  # отдохнувших было шестеро, дальше ждём
    assert "SERVER_TOO_FAST_BURY" not in " ".join(log_of(page))
    assert all(x["user"] for x in site.bury_slots)


def test_neighbour_refused_by_the_server_is_replaced_by_another(web):
    browser = web()
    site = browser.site
    site.bury_slots = [{"enabled": True, "user": None}]
    site.dug_out["1.103.b1"] = time.time()  # откопался сам, скрипт об этом не знает
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert [e["user"] for e in site.did("bury")] == ["1.103.b1", "1.103.b2"]


def test_story_refuses_free_gifts_only_as_many_as_asked(web):
    _, quest = doing(("cancelGift", None, 2))
    browser = web(with_items(quest))
    site = browser.site
    site.missions, site.extra = [OPEN], {"wishlist": [None] * 5}
    site.gifts = [{"id": n, "item": "@CR_44", "count": 1, "free": n > 1, "msg": ""} for n in range(1, 6)]  # fmt: skip
    page = browser.open(**{"autozf.settings": {"goal": "story"}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["gift"]["id"] for e in site.did("cancelGift")] == [2, 3]
    assert {e["gift"]["id"] for e in site.did("applyGift")} >= {1, 4, 5}


def underground(web, *tasks, level=2, storage=None, goal="story", isle=()):
    """Колодец на ферме, под ним Подножье: спуск дальше, грядка и подземные ресурсы."""
    down = {"id": "B_WELL", "type": "building", "name": "Колодец", "objAnim": ["small"], "level": 1,
            "upgrades": [needs(CR_44=1), needs(CR_44=1)], "travels": [{"location": "un_01", "level": 2}]}  # fmt: skip
    deep = down | {
        "id": "B_UN_02",
        "name": "Тоннель",
        "travels": [{"location": "un_02", "level": 2}],
    }
    place = {"type": "location", "allowCompositionIds": ["GROUND_1", "SLAG_1", "P_45", "UN_CAR"]}
    rows = [down, deep, place | {"id": "un_01", "name": "Подножье"}, place | {"id": "un_02", "name": "Пещеры"},
            {"id": "GROUND_1", "type": "ground", "name": "Земля", "objAnim": ["small"]},
            {"id": "P_45", "type": "seed", "name": "Зомбильон", "storageItem": "@S_45", "harvestTime": 60, "buyCoins": 5,
             "level": 1, "locations": ["un_01"], "objAnim": ["small"]}, thing("S_45", sellCoins=1),
            {"id": "UN_CAR", "type": "woodTree", "name": "Ресурс", "material": "@CR_44", "objAnim": ["small"],
             "locations": ["un_01"]}, {"id": "MAGIC_WAND", "type": "magicWand", "name": "Палочка"},
            quest_of("Q_1", *tasks)]  # fmt: skip
    browser = web(with_items(*rows))
    site = browser.site
    site.objects.append(site.obj(90, "B_WELL", 90, 90, level=level))
    site.isles = {"un_01": [site.obj(300, "B_UN_02", 9, 9, level=0), site.obj(301, "GROUND_1", 0, 0),
                            site.obj(302, "UN_CAR", 20, 20, materialCount=5), site.obj(303, "UN_CAR", 24, 20, materialCount=2),
                            *isle], "un_02": []}  # fmt: skip
    site.missions, site.extra, site.coins = [json.loads(json.dumps(OPEN))], {"wishlist": [None] * 5}, 90000  # fmt: skip
    site.storage |= storage or {}
    page = browser.open(**{"autozf.settings": {"goal": goal}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    return site, page


@pytest.mark.parametrize(("level", "goal", "seen"), [(2, "story", True), (0, "story", False), (2, "helper", False)])  # fmt: skip
def test_story_goes_down_when_the_way_is_built(web, level, goal, seen):
    site, page = underground(web, ("travelToLocation", "un_01", 1), level=level, goal=goal)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    trips = [(e["locationId"], e["objId"], e["travelId"]) for e in site.did("gameState") if e["locationId"] != "main"]  # fmt: skip
    assert trips[:1] == ([("un_01", 90, 0)] if seen else [])
    assert site.isle == "main"


def test_story_builds_the_next_way_down_on_the_island_itself(web):
    task = ("upgradeBuilding", "B_UN_02", 1), ("travelToLocation", "un_01", 1)
    site, page = underground(web, *task, storage={PEACE: 1})
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert {e["objId"] for e in site.abroad if e["action"] == "upgrade"} == {300}
    assert not [e for e in site.did("upgrade") if e["objId"] == 300 and e not in site.abroad]


@pytest.mark.parametrize(("wands", "cut"), [(9, [(303, 2), (302, 5)]), (4, [(303, 2)]), (1, [])])
def test_story_cuts_underground_things_with_wands_smallest_first(web, wands, cut):
    task = ("travelToLocation", "un_01", 1), ("destroy", "UN_CAR", 5)
    site, page = underground(web, *task, storage={"MAGIC_WAND": wands})
    wait_state(page, "s.cycles === 1 && s.nextAt")
    done = [(e["objId"], e["instruments"]["MAGIC_WAND"]) for e in site.did("chop")]
    assert done == cut and all(e in site.abroad for e in site.did("chop"))


def test_story_sows_underground_only_what_grows_there(web):
    task = ("travelToLocation", "un_01", 1), ("pick", "S_45", 5)
    site, page = underground(web, *task)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert {e["itemId"] for e in site.abroad if e["action"] == "buy"} == {"P_45"}
    assert "P_45" not in [e["itemId"] for e in site.did("buy") if e not in site.abroad]


def test_story_waits_on_the_island_a_quest_names(web):
    site, page = underground(
        web, ("stayOnLocation", None, None, {"location": "@un_01", "time": 43200})
    )
    page.wait_for_function("JSON.parse(localStorage['autozf.state'] || '{}').log?.some((l) => l.text.includes('остаюсь здесь'))")  # fmt: skip
    assert site.isle == "un_01"
    assert not [e for e in site.did("remoteDig")]


STARS = {"id": "C_1", "type": "collection", "name": "Звёзды", "items": ["@C_1_1"], "prizes": [{"item": "@PAINT"}]}  # fmt: skip
STAR = {"id": "C_1_1", "type": "collectionItem", "name": "Звезда", "sellCoins": 5}
SACRED = ("C_29", "C_42", "C_48", "C_51")  # Хэллоуин, Изумрудная, палача, Временная


def sets_farm(web, chosen, asks=("C_1",), done=0, extra=()):
    """Полные наборы C_1, C_2 и четырёх неприкосновенных, у всех приз, нужный постройке."""
    ids = ("C_1", "C_2", *SACRED)
    sets = [STARS | {"id": c, "name": "Набор " + c, "items": [f"@{c}_1"]} for c in ids]
    things = [STAR | {"id": c + "_1", "name": "Вещь " + c} for c in ids]
    quest = quest_of("Q_1", ("collect", "C_1", 2))
    quest["tasks"][0]["item"] = ["@" + c for c in asks]
    browser = web(with_items(*sets, *things, thing("PAINT"), building("HUT", needs(PAINT=1)), quest, *extra))  # fmt: skip
    site = browser.site
    site.objects.append(site.obj(50, "HUT", 50, 50, level=0))
    site.missions = [OPEN | {"tasks": {quest["tasks"][0]["id"]: {"count": done}}}]
    site.extra = {"wishlist": [None] * 5, "collectionItems": {c + "_1": 5 for c in ids}}
    page = browser.open(**{"autozf.settings": chosen, "autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    return site, page, {e["itemId"]: e["count"] for e in site.did("collect")}


@pytest.mark.parametrize(("chosen", "done", "gone"), [
    ({}, 0, {"C_1": 2}),
    ({}, 1, {"C_1": 1}),
    ({"goal": "story"}, 0, {"C_1": 2}),
    ({"goal": "money"}, 0, {"C_1": 2}),
    ({"collections": False}, 0, {}),
    ({"goal": "story", "collections": False}, 0, {}),
    ({"goal": "guests"}, 0, {}),
    ({"goal": "clear"}, 0, {}),
])  # fmt: skip
def test_collections_go_only_to_an_open_quest(web, chosen, done, gone):
    """Просьба пользователя 25.12.2026: ровно столько, сколько не хватает заданию, и ничего сверх."""
    assert sets_farm(web, chosen, done=done)[2] == gone


@pytest.mark.parametrize("goal", ["none", "story", "money"])
@pytest.mark.parametrize("full", [False, True])
def test_four_collections_are_never_exchanged(web, goal, full):
    """Хэллоуин, Изумрудная, палача и Временная: ни для задания, ни при полном обмене."""
    _, page, gone = sets_farm(web, {"goal": goal, "allSets": full}, asks=SACRED)
    assert not set(gone) & set(SACRED)
    assert set(gone) == ({"C_1", "C_2"} if full else set())
    told = [e["text"] for e in state(page)["log"] if "Бот её не меняет" in e["text"]]
    assert len(told) == 1 and "«Набор C_29» (2)" in told[0]


def test_full_exchange_is_off_until_chosen(web):
    _, page, _ = sets_farm(web, {})
    tab(page, "Что делать")
    assert not page.get_by_label("Менять любые собранные коллекции").is_checked()
    assert page.get_by_label("Менять коллекцию, когда этого просит задание").is_checked()


@pytest.mark.parametrize(("goal", "chapter", "left"), [
    ("story", "chapter_love", 3), ("story", "chapter_sport", 5), ("none", "chapter_love", 5),
])  # fmt: skip
def test_full_exchange_keeps_collections_for_later_story_quests(web, goal, chapter, left):
    """Обмен засчитывается, только пока задание открыто: два набора ждут, остальные идут в дело."""
    row = {"id": "C_1", "type": "collection", "name": "Звёзды", "items": ["@C_1_1"], "prizes": []}
    rows = [row, quest_of("Q_1", ("buy", "NONE", 1)),
            quest_of("Q_9", ("collect", "C_1", 2), chapter="@" + chapter)]  # fmt: skip
    browser = web(with_items(*rows))
    site = browser.site
    site.missions = [OPEN, OPEN | {"item": "@Q_9", "disabled": True}]
    site.extra = {"wishlist": [None] * 5, "collectionItems": {"C_1_1": 5}}
    page = browser.open(**{"autozf.settings": {"goal": goal, "allSets": True}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert site.did("collect")[0]["count"] == left


@pytest.mark.parametrize(("chosen", "gone"), [
    ({}, {"C_1": 2}),  # без разрешения только заданию
    ({"partSets": True}, {"C_1": 2, "C_2": 1}),  # краска нужна одна: меняем один набор, а не все пять
    ({"partSets": True, "collections": False}, {"C_2": 1}),
])  # fmt: skip
@pytest.mark.parametrize("goal", ["story", "none"])
def test_sets_go_for_a_part_that_is_needed(web, goal, chosen, gone):
    """Награды двух наборов: C_1 даёт вещь, которая никому не нужна, C_2 краску для дома."""
    sets = [STARS | {"id": "C_1", "items": ["@C_1_1"], "prizes": [{"item": "@INK"}]},
            STARS | {"id": "C_2", "items": ["@C_2_1"], "prizes": [{"item": "@PAINT"}, {"item": "@XP", "count": 9}]}]  # fmt: skip
    sets += [STARS | {"id": c, "items": [f"@{c}_1"]} for c in SACRED]
    ids = ("C_1", "C_2", *SACRED)
    quest = quest_of("Q_1", ("collect", "C_1", 2))
    browser = web(with_items(*sets, *(STAR | {"id": c + "_1"} for c in ids), thing("PAINT"), thing("INK"), thing("XP"),
                             building("HUT", needs(PAINT=1)), quest))  # fmt: skip
    site = browser.site
    site.objects.append(site.obj(50, "HUT", 50, 50, level=0))
    site.missions = [OPEN]
    site.extra = {"wishlist": [None] * 5, "collectionItems": {c + "_1": 5 for c in ids}}
    page = browser.open(**{"autozf.settings": {"goal": goal, "upgrade": False, **chosen}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert {e["itemId"]: e["count"] for e in site.did("collect")} == gone
    told = [e["text"] for e in state(page)["log"] if "нужна награда" in e["text"]]
    assert [t.split("нужна награда, ")[1] for t in told] == (["PAINT"] if "C_2" in gone else [])


@pytest.mark.parametrize(("own", "gone"), [(3, 0), (4, 1), (9, 5)])
@pytest.mark.parametrize("goal", ["story", "none"])
def test_sets_for_parts_leave_what_the_story_will_ask(web, goal, own, gone):
    """Стройке нужно пять красок, а три набора любой из двух коллекций потом попросит сюжет: они остаются."""
    rows = [STARS, STAR, thing("PAINT"), building("HUT", needs(PAINT=5)), quest_of("Q_1", ("buy", "NONE", 1)),
            quest_of("Q_9", ("collect", ["C_1", "C_2"], 3), chapter="@chapter_love")]  # fmt: skip
    browser = web(with_items(*rows))
    site = browser.site
    site.objects.append(site.obj(50, "HUT", 50, 50, level=0))
    site.missions = [OPEN, OPEN | {"item": "@Q_9", "disabled": True}]
    site.extra = {"wishlist": [None] * 5, "collectionItems": {"C_1_1": own}}
    page = browser.open(**{"autozf.settings": {"goal": goal, "partSets": True, "upgrade": False}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert sum(e["count"] for e in site.did("collect")) == gone


@pytest.mark.parametrize(("chosen", "gone"), [({"partSets": True}, 2), ({}, 0)])
def test_ready_sets_come_before_a_long_crop(web, chosen, gone):
    """31.12.2026: Замок двое суток ждал бы краску с грядок, а она лежала в собранных наборах."""
    paint = {"id": "P_1", "type": "seed", "name": "Краска", "storageItem": "@PAINT", "harvestTime": 86400,
             "buyCoins": 5, "level": 1, "objAnim": ["small"]}  # fmt: skip
    rows = [STARS, STAR, paint, thing("PAINT"), building("HUT", needs(PAINT=2)), quest_of("Q_1", ("buy", "NONE", 1))]  # fmt: skip
    browser = web(with_items(*rows))
    site = browser.site
    site.objects.append(site.obj(50, "HUT", 50, 50, level=0))
    site.missions = [OPEN]
    site.extra = {"wishlist": [None] * 5, "collectionItems": {"C_1_1": 9}}
    page = browser.open(**{"autozf.settings": {"goal": "story", "upgrade": False, **chosen}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert sum(e["count"] for e in site.did("collect")) == gone


SWAPS = {"goal": "story", "setTrades": True, "upgrade": False}
SHOP = {"id": "SHOP", "type": "traderGrave", "name": "Торговец", "objAnim": ["small"]}


def swap_farm(web, chosen, offers, own=9, later=0, deal="", lots=(), extra=(), **stored):
    """Школе из задания нужны три болта. Торговцы друзей 20, 21… предлагают (отдаём, получаем)."""
    ids = ("C_1", "C_33", *SACRED)
    sets = [
        STARS | {"id": c, "name": "Набор " + c, "items": [f"@{c}_1"], "prizes": []} for c in ids
    ]
    rows = [*sets, *(STAR | {"id": c + "_1", "name": "Вещь " + c} for c in ids), SHOP,
            thing("CR_53", sellCoins=2000), thing("CR_99"), thing("PAINT"),
            building("HUT", needs(PAINT=1), needs(CR_53=3)),
            quest_of("Q_1", ("upgradeBuilding", "HUT", 1, {"level": 2})),
            quest_of("Q_9", ("collect", "C_1", later), ("collect", "C_33", 9), chapter="@chapter_love"), *extra]  # fmt: skip
    browser = web(with_items(*rows))
    site = browser.site
    site.deal = deal
    site.objects += [site.obj(50, "HUT", 50, 50, level=0), site.obj(51, "SHOP", 60, 60)]
    site.missions = [OPEN, OPEN | {"item": "@Q_9", "disabled": True}]
    site.extra = {"wishlist": [None] * 5, "collectionItems": {c + "_1": own for c in ids}}
    site.friends = list(range(20, 20 + len(offers)))
    side = lambda x: [{"item": f"@{i}", "count": n} for i, n in x.items()]
    site.fest = {
        f"1.103.{20 + n}": [
            site.obj(30, "SHOP", 20, 20, started=True, countExchange=1, user=None, give=side(get), want=side(pay))
        ]
        for n, (pay, get) in enumerate(offers)
    }  # fmt: skip
    title = lambda i: "Набор " + i if i.startswith("C_") else i
    for number, pay, get in lots:
        site.swaps += swap_with_form(number, [(title(i), n) for i, n in get.items()], [(title(i), n) for i, n in pay.items()])  # fmt: skip
        site.lots[str(number)] = (side(pay), side(get))
    page = browser.open(**{"autozf.settings": SWAPS | chosen, **stored})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    return site, page, [e["give"][0]["item"][1:] for e in site.did("remoteExchange")]


@pytest.mark.parametrize(("chosen", "pay", "get", "later", "made"), [
    ({}, {"C_1": 4}, {"CR_53": 3}, 0, 1),
    ({"setTrades": False}, {"C_1": 4}, {"CR_53": 3}, 0, 0),
    ({"setTrades": False, "friendTrades": True}, {"C_1": 4}, {"CR_53": 3}, 0, 0),
    ({}, {"C_1": 10}, {"CR_53": 3}, 0, 0),  # столько наборов нет
    ({}, {"C_1": 4}, {"CR_53": 3}, 5, 1),
    ({}, {"C_1": 5}, {"CR_53": 3}, 5, 0),  # пять из девяти попросит сюжет
    ({}, {"C_1": 4}, {"CR_99": 3}, 0, 0),  # не та деталь
    ({}, {"C_1": 4}, {"CR_53": 18}, 0, 0),  # дороже, чем игра даёт получить за сутки
    ({}, {"C_1_1": 4}, {"CR_53": 3}, 0, 0),  # вещи из коллекций по одной не отдаём
    ({}, {"PAINT": 1}, {"CR_53": 3}, 0, 0),
    ({}, {"C_33": 3}, {"CR_53": 3}, 0, 1),  # «Любовные» разрешены и из запаса сюжета
    ({}, {"C_33": 4}, {"CR_53": 3}, 0, 0),  # но не больше одной за деталь
    ({}, {"C_33": 5}, {"CR_53": 9}, 0, 0),  # лишние болты в счёт не идут
    *[({"allSets": True}, {c: 1}, {"CR_53": 3}, 0, 0) for c in SACRED],
    *[({}, {"C_1": 1, c: 1}, {"CR_53": 3}, 0, 0) for c in SACRED],
])  # fmt: skip
def test_spare_sets_go_to_a_friends_trader_for_rare_parts(web, chosen, pay, get, later, made):
    _, page, gone = swap_farm(web, chosen, [(pay, get)], later=later)
    assert len(gone) == made
    if made:
        assert any("обмен сверен со складом: CR_53 0 → 3" in e["text"] for e in state(page)["log"])


@pytest.mark.parametrize(("on", "made"), [(True, 1), (False, 0)])
def test_trader_is_checked_when_we_answer_a_knock(web, on, made):
    """31.12.2026: обход друзей кончился утром, и пять болтов за три «Любовных» прошли мимо."""
    guests = busy_day() | {"came": ["1.103.20"], "answered": []}
    chosen = {"setTrades": on, "visits": False}
    offer = ({"C_33": 3}, {"CR_53": 5})
    site, page, gone = swap_farm(web, chosen, [offer], **{"autozf.guests.1.103.777": guests})
    assert len(gone) == made
    assert site.storage.get("CR_53", 0) == 5 * made
    assert any(e["text"].startswith("ответный стук: зашёл к") for e in state(page)["log"])


def test_swaps_end_when_there_are_enough_parts(web):
    site, _, gone = swap_farm(web, {}, [({"C_1": 1}, {"CR_53": 2})] * 4)
    assert len(gone) == 2  # нужно три болта: два, потом ещё два, больше незачем
    assert site.storage["CR_53"] == 4


@pytest.mark.parametrize(("deal", "tries", "told"), [
    ("robbed", 1, "Больше так не меняюсь"),
    ("late", 3, "коллекции на месте"),
    ("gift", 3, "детали лежат в окне подарков"),
])  # fmt: skip
def test_swaps_stop_when_the_parts_do_not_come(web, deal, tries, told):
    """Набор ушёл, а деталей нет: дальше решает человек. Просто отказ обменов не останавливает."""
    _, page, gone = swap_farm(web, {}, [({"C_1": 1}, {"CR_53": 1})] * 3, deal=deal)
    assert len(gone) == tries
    assert any(told in e["text"] for e in state(page)["log"])
    stop = page.evaluate("JSON.parse(localStorage['autozf.swapStop.1.103.777'] || 'null')")
    assert bool(stop) == (deal == "robbed")


@pytest.mark.parametrize(("chosen", "taken"), [({}, ["12"]), ({"setTrades": False}, [])])
def test_spare_sets_go_to_the_best_offer_of_the_site(web, chosen, taken):
    lots = [(11, {"C_1": 6}, {"CR_53": 3}), (12, {"C_1": 2}, {"CR_53": 3}),
            (13, {"C_29": 1}, {"CR_53": 3}), (14, {"C_1": 1}, {"CR_99": 9})]  # fmt: skip
    site, page, _ = swap_farm(web, chosen, [], lots=lots)
    posts = [p.split("/")[2] for p, _ in site.posts if "obmen" in p]
    assert posts == taken
    if taken:
        assert any("обмен сверен со складом" in e["text"] for e in state(page)["log"])


def test_swaps_are_off_until_chosen(web):
    _, page, _ = sets_farm(web, {})
    tab(page, "Что делать")
    assert not page.get_by_label("Менять лишние коллекции на редкие детали").is_checked()


@pytest.mark.parametrize(("bolts", "first"), [(0, "CUPID"), (9, "SCHOOL")])
def test_story_first_finishes_what_closes_a_quest(web, bolts, first):
    """31.12.2026: краски хватало Купидону целиком, но она ждала Школу, которой не хватало ещё и болтов."""
    school = building("SCHOOL", needs(PAINT=2), needs(CR_53=9))
    cupid = building("CUPID", needs(PAINT=2), needs(INK=1))
    rows = [thing("PAINT"), thing("INK"), thing("CR_53"), school, cupid,
            quest_of("Q_1", ("upgradeBuilding", "SCHOOL", 1, {"level": 2}), chapter="@chapter_love"),
            quest_of("Q_2", ("upgradeBuilding", "CUPID", 1, {"level": 2}), chapter="@chapter_help")]  # fmt: skip
    browser = web(with_items(*rows))
    site = browser.site
    site.objects += [site.obj(50, "SCHOOL", 50, 50, level=0), site.obj(51, "CUPID", 60, 50, level=0)]  # fmt: skip
    site.missions = [OPEN, OPEN | {"item": "@Q_2"}]
    site.storage |= {"PAINT": 2, "INK": 1, "CR_53": bolts}
    page = browser.open(**{"autozf.settings": {"goal": "story"}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert site.did("upgrade")[0]["objId"] == {"SCHOOL": 50, "CUPID": 51}[first]


def test_sets_for_parts_are_off_until_chosen(web):
    _, page, _ = sets_farm(web, {})
    tab(page, "Что делать")
    assert not page.get_by_label("Менять коллекции ради нужных деталей").is_checked()


ROGUE = {
    "exchange": "item('collect', { itemId: 'C_1', count: 1 })",
    "gift": "{ type: 'gift', action: 'sendGift', gift: { item: '@C_1_1', count: 1, user: '1.103.b1', msg: '' } }",
    "gift_set": "{ type: 'gift', action: 'sendGift', gift: { item: '@C_1', count: 1, user: '1.103.b1', msg: '' } }",
    "sell": "item('sell', { itemId: 'C_1_1', count: 1 })",
    "trade": "{ type: 'trader', action: 'remoteExchange', objId: 1, give: [{ item: '@C_1_1', count: 1 }], want: [{ item: '@CR_44', count: 1 }] }",
    "craft": "item('craft', { objId: 50, itemId: '7' })",
    "upgrade": "item('upgrade', { objId: 50 })",
}  # fmt: skip


@pytest.mark.parametrize("mode", ["", "partSets", "allSets"])
@pytest.mark.parametrize("way", ROGUE)
def test_last_check_stops_everything_that_spends_collections(web, way, mode):
    """Даже если в плане появится такое действие, последняя проверка его не выпустит."""
    kept = (
        "C_29" if mode == "allSets" else "C_1"
    )  # при полном обмене заперты только четыре коллекции
    crafts = [{"id": "7", "level": 0, "result": "@CR_44", "materials": [{"item": f"@{kept}_1", "count": 1}]}]  # fmt: skip
    hut = building("HUT", needs(**{kept: 1}), crafts=crafts)
    source = with_items(STARS | {"id": kept, "items": [f"@{kept}_1"]}, STAR | {"id": kept + "_1"}, hut).replace(
        "    if (ordinary()) setsNote(swaps);\n", f"    ev.push({ROGUE[way].replace('C_1', kept)}, item('sell', {{ itemId: 'CR_44', count: 1 }}));\n", 1)  # fmt: skip
    assert "itemId: 'CR_44', count: 1 }));" in source
    browser = web(source)
    site = browser.site
    site.storage["CR_44"] = 50
    site.objects.append(site.obj(50, "HUT", 50, 50, level=0))
    site.extra = {"wishlist": [None] * 5, "collectionItems": {kept + "_1": 5}}
    page = browser.open(**{"autozf.settings": {**({mode: True} if mode else {}), "upgrade": False, "craft": False, "craftSell": False}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [
        e for e in site.did("sell") if e.get("itemId") == "CR_44"
    ]  # соседнее обычное действие ушло
    for action in ("collect", "sendGift", "remoteExchange", "craft", "upgrade"):
        assert site.did(action) == []
    assert not [e for e in site.did("sell") if e.get("itemId") == kept + "_1"]


@pytest.mark.parametrize(("hands", "cooked"), [(3, 1), (2, 0)])
def test_story_cooks_from_stock_what_can_not_be_grown(web, hands, cooked):
    """Чернила варят из Белой руки: грядкой её не вырастить, но на складе она уже есть."""
    rows = [thing("HAND"), thing("INK"), {"id": "RECIPE_9", "type": "recipe", "name": "Чернила", "result": "@INK",
            "cookingTime": 60, "ingridients": [{"item": "@HAND", "count": 3}]},
            {"id": "COOK1", "type": "cookGrave", "name": "Повара", "brainsCount": 0, "objAnim": ["small"]}]  # fmt: skip
    more, quest = doing(("addStorageItems", "INK", 1))
    site, _ = play_goal(web, "story", *rows, quest, objects=[("COOK1", {"isUp": True})], storage={"HAND": hands}, **more)  # fmt: skip
    assert len([e for e in site.did("cook") if e["itemId"] == "RECIPE_9"]) == cooked


@pytest.mark.parametrize("goal", ["story", "none"])
def test_wishes_for_a_quest_gift_that_is_never_free(web, goal):
    more, quest = doing(("applyGift", "GARLIC", 100))
    site, _ = play_goal(web, goal, thing("GARLIC", gift=True), quest, **more)
    assert "GARLIC" in [e["itemId"] for e in site.did("add")]


def wishes(
    web, slots, *, ours=(), hours=None, storage=None, free=0, goal="story", seen=None, cash=()
):
    """Задание просит дом 3-го уровня. Возвращает, что бот поставил в желания, и его записи."""
    names = ("PIPE", "BOLT", "NUT", "WOOD", "TILE", "OLD")
    parts = [thing(x, gift=True, **({"buyCash": 2} if x in cash else {})) for x in names]
    more, quest = doing(("upgradeBuilding", HOUSE, 1, {"level": 3}))
    first = needs(TILE=1, **({PEACE: free} if free else {}))
    house = building(HOUSE, first, needs(PIPE=20, BOLT=15), needs(NUT=15, WOOD=15))
    browser = web(with_items(*parts, house, quest))
    site, now = browser.site, time.time() * 1000
    site.objects.append(site.obj(60, HOUSE, 60, 60, level=0))
    site.storage |= {"TILE": 1} | (storage or {})
    site.missions, site.extra = more["missions"], {"wishlist": slots}
    page = browser.open(**{
        "autozf.settings": {"goal": goal}, "autozf.guests.1.103.777": busy_day(),
        "autozf.wishes.1.103.777": list(ours),
        "autozf.wishAt.1.103.777": {k: now - h * 36e5 for k, h in (hours or {}).items()},
        "autozf.wishSeen.1.103.777": {k: now - h * 36e5 for k, h in (seen or {}).items()},
    })  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt && !s.problem")
    asked = [(e["itemId"], e["index"]) for e in site.did("add") if e["type"] == "wishlist"]
    return asked, saved(page, "wishAt.1.103.777") or {}, page


@pytest.mark.parametrize("goal", ["story", "none"])
def test_wishes_cover_every_level_the_quest_asks_for(web, goal):
    """30.12.2026: Школе до 3-го уровня нужны болты, трубы, гайки и фанера, а бот просил по одной вещи."""
    asked, at, _ = wishes(web, [None] * 4, goal=goal)
    assert asked == [("PIPE", 0), ("BOLT", 1), ("NUT", 2), ("WOOD", 3)]  # TILE уже есть
    assert set(at) == {"PIPE", "BOLT", "NUT", "WOOD"}


def test_wishes_do_not_ask_for_what_is_in_stock(web):
    asked, _, _ = wishes(web, [None] * 4, storage={"PIPE": 20, "NUT": 14})
    assert [x for x, _ in asked] == ["BOLT", "NUT", "WOOD"]


@pytest.mark.parametrize(
    ("ours", "hours", "expected"),
    [
        # срок вышел у обеих: место получают те, кого ещё не просили
        (["PIPE", "BOLT"], {"PIPE": 7, "BOLT": 7}, [("NUT", 0), ("WOOD", 1)]),
        (["PIPE", "BOLT"], {"PIPE": 7, "BOLT": 5}, [("NUT", 0)]),  # одна ещё стоит свой срок
        (["PIPE", "BOLT"], {"PIPE": 1, "BOLT": 1}, []),
        (["BOLT"], {"BOLT": 7}, [("NUT", 1)]),  # трубу поставил игрок: её не трогаем
        # всех уже просили: дольше всех ждёт фанера, потом гайки
        (["PIPE", "BOLT"], {"PIPE": 7, "BOLT": 8, "NUT": 20, "WOOD": 30}, [("WOOD", 0), ("NUT", 1)]),
    ],
)  # fmt: skip
def test_wishes_take_turns(web, ours, hours, expected):
    asked, _, page = wishes(web, ["@PIPE", "@BOLT"], ours=ours, hours=hours)
    assert asked == expected
    assert any("(вместо: " in line for line in log_of(page)) == bool(expected)


@pytest.mark.parametrize(
    ("seen", "first"), [({}, "BOLT"), ({"PIPE": 20}, "BOLT"), ({"PIPE": 40}, "PIPE")]
)
def test_what_we_can_make_does_not_jump_the_queue(web, monkeypatch, seen, first):
    """31.12.2026: Бамбук и Лилии ещё не просили ни разу, и они обошли болты, которые взять негде."""
    mark = "const self = (i) => from.has(i)"
    assert SOURCE.count(mark) == 1
    monkeypatch.setitem(
        globals(), "SOURCE", SOURCE.replace(mark, "const self = (i) => i === 'PIPE' || from.has(i)")
    )
    asked, _, _ = wishes(web, [None], hours={"BOLT": 14, "NUT": 13, "WOOD": 13}, seen=seen)
    assert asked == [(first, 0)]


@pytest.mark.parametrize(("slots", "ours", "cash", "expected"), [
    # три детали за зомбаксы и одно место продукту, хотя деталей хватило бы на все четыре
    ([None] * 4, [], ["BOLT", "NUT", "WOOD"], {"BOLT", "NUT", "WOOD", "PIPE"}),
    ([None] * 3, [], ["BOLT", "NUT", "WOOD"], {"BOLT", "NUT", "PIPE"}),
    ([None], [], ["BOLT"], {"BOLT"}),  # место одно: оно детали
    ([None] * 2, [], ["WOOD"], {"WOOD", "PIPE"}),
    (["@PIPE", None], [], ["BOLT", "NUT"], {"BOLT"}),  # продукт поставил игрок: второго не надо
])  # fmt: skip
def test_wishes_keep_one_place_for_what_friends_give_in_bulk(web, slots, ours, cash, expected):
    asked, _, _ = wishes(web, slots, ours=ours, cash=cash)
    assert {x for x, _ in asked} == expected


@pytest.mark.parametrize(("ours", "expected"), [(["PIPE"], [("BOLT", 0)]), ([], [])])
def test_a_less_needed_part_gives_way_at_once(web, monkeypatch, ours, expected):
    """Сосед-бот дарит в сутки одну деталь из желаний: труба, которую мы делаем сами, перехватила бы болт."""
    mark = "const self = (i) => from.has(i)"
    assert SOURCE.count(mark) == 1
    source = SOURCE.replace(mark, "const self = (i) => i === 'PIPE' || from.has(i)")
    monkeypatch.setitem(globals(), "SOURCE", source)
    asked, _, _ = wishes(web, ["@PIPE"], ours=ours, hours={"PIPE": 1}, cash=["PIPE", "BOLT"])
    assert asked == expected  # поставленное игроком не трогаем


def test_wish_that_stays_after_its_turn_starts_a_new_term(web):
    """Иначе вещь с самым старым сроком держала бы место вечно."""
    stock = {"NUT": 15, "WOOD": 15}
    asked, at, _ = wishes(web, ["@PIPE", "@BOLT"], ours=["PIPE", "BOLT"], hours={"PIPE": 7, "BOLT": 9}, storage=stock)  # fmt: skip
    assert asked == []
    assert all(time.time() * 1000 - at[x] < 5 * 60e3 for x in ("PIPE", "BOLT")), at


def test_free_gifts_get_one_wish_and_rare_parts_the_rest(web):
    """Бесплатных подарков приходят сотни в день, им хватает одного места."""
    asked, _, _ = wishes(web, [None] * 4, free=500)
    assert [x for x, _ in asked] == [PEACE, "PIPE", "BOLT", "NUT"]


@pytest.mark.parametrize(("goal", "bought"), [("story", 1), ("none", 0)])
def test_story_builds_the_workshop_for_things_a_quest_collects(web, goal, bought):
    """Пружины делает Замок, а бот ждал их только из коллекций."""
    craft = [{"id": "9", "level": 1, "result": "@SPRING", "materials": [{"item": "@CR_44", "count": 1}]}]  # fmt: skip
    rows = [building("B_CASTLE", needs(CR_44=50), crafts=craft, buyCoins=80000), thing("SPRING")]
    more, quest = doing(("addStorageItems", "SPRING", 30))
    site, _ = play_goal(web, goal, *rows, quest, **more)
    assert len([e for e in site.did("buy") if e["itemId"] == "B_CASTLE"]) == bought


@pytest.mark.parametrize(("goal", "count"), [("story", 7), ("none", 0)])
def test_story_gives_any_gifts_from_spare_crops_only(web, goal, count):
    """«Подари 100 подарков», всё равно каких: уходит лишний урожай, материалы остаются."""
    more, quest = doing(("sendGift", None, 7))
    crop = thing("S_1", gift=True, sellCoins=22)
    seed = {"id": "P_1", "type": "seed", "name": "Семя", "storageItem": "@S_1", "harvestTime": 3600,
            "buyCoins": 5, "level": 1, "objAnim": ["small"]}  # fmt: skip
    site, _ = play_goal(web, goal, seed, crop, thing("NAIL", gift=True, sellCoins=1), quest,
                        storage={"S_1": 40, "NAIL": 40, "GIFT": 99}, sellCrops=False, **more)  # fmt: skip
    sent = [e["gift"]["item"] for e in site.did("sendGift")]
    assert sent == ["@S_1"] * count


@pytest.mark.parametrize(("goal", "hired"), [("story", True), ("helper", False)])
def test_story_hires_a_woodcutter_on_the_island_with_palms(web, goal, hired):
    """Подсказка игры: брёвна пальмы можно добыть на острове Любви. Рабочий нужен там же."""
    rows = [
        {"id": "isle_03", "type": "location", "name": "Остров Любви", "mapFile": "world"},
        {"id": "PALM", "type": "woodTree", "name": "Пальма", "material": "@CR_41", "objAnim": ["small"]},
        {"id": "WG", "type": "woodGrave", "name": "Дровосек", "buyCoins": 1000, "level": 1, "objAnim": ["small"]},
        thing("CR_41"), quest_of("Q_1", ("gain", "CR_41", 50)),
    ]  # fmt: skip
    browser = web(with_items(*rows))
    site = browser.site
    site.isles = {"isle_03": [site.obj(400, "PALM", 20, 20, materialCount=35)]}
    site.islands = [{"locationId": "isle_03", "maxGameObjectId": 400}]
    site.missions, site.extra, site.coins = [json.loads(json.dumps(OPEN))], {"wishlist": [None] * 5}, 90000  # fmt: skip
    page = browser.open(**{"autozf.settings": {"goal": goal}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert ("WG" in [e["itemId"] for e in site.abroad if e["action"] == "buy"]) == hired
    if hired:
        assert [e["extraId"] for e in site.abroad if e["action"] == "gain"] == [400]
    assert site.isle == "main"


def festive():
    """Яма, бесплатная лопата к ней, сторож и плодовое дерево."""
    return [
        {"id": "PIT", "type": "monsterPit", "name": "Яма", "objAnim": ["small"],
         "instruments": [{"depth": 100}, {"depth": 500}]},
        {"id": "MONSTER_PIT_1_INSTRUMENT_PACK_DEFAULT", "type": "storageBox", "buyCash": 0},
        {"id": "GUARD", "type": "guardGrave", "name": "Сторож", "objAnim": ["small"]},
        {"id": "APPLE", "type": "fruitTree", "name": "Яблоня", "objAnim": ["small"]},
    ]  # fmt: skip


def game(name, level, **extra):
    return {
        "id": name,
        "type": "roulette",
        "level": level,
        "delayTime": 86400,
        "prizes": [],
    } | extra


def test_plays_only_free_building_games_and_not_twice(web):
    cost = {"item": "@O_CHIPS", "count": 5}
    fill = {"type": "fillToLimit", "item": "@O_CHIPS", "limit": 10}
    games = [
        game("FREE", 4),
        game("LATER", 5),
        game("PAID", 0, playCost=cost),
        game("WAIT", 0),
        game("SPENT", 0, playsCount=3),
        game("ENDS", 0, actions=[{"type": "remove"}]),
        game("FULL", 0, **fill),
    ]
    mill = {"id": "MILL", "type": "building", "name": "Мельница", "objAnim": ["small"]}
    browser = web(with_items(mill | {"games": games}))
    site = browser.site
    site.storage["O_CHIPS"] = 10
    wait = {"nextPlayTimes": {"WAIT": 9_000_000}, "playsCounts": {"SPENT": 3}}
    site.objects.append(site.obj(50, "MILL", 50, 50, level=4, **wait))
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    played = [
        (e["type"], e["objId"], e["extraId"]) for e in site.did("play") if e["type"] == "game"
    ]
    assert played == [("game", 50, "FREE")]
    assert any("игры построек: Мельница" in line["text"] for line in state(page)["log"])


def fest_items():
    gifts = {"gifts": ["@BOX_PAID", "@BOX_SWAP", "@BOX_GIFT"]}
    return [
        {"id": "LOVE", "type": "valentineTower", "name": "Дерево Страсти", "objAnim": ["small"]},
        {"id": "TABLE", "type": "thanksgivingTable", "name": "Стол", "platesCount": 2,
         "objAnim": ["small"]} | gifts,
        {"id": "CLOTH", "type": "thanksgivingTable", "name": "Скатерть", "platesCount": 2,
         "objAnim": ["small"], "gifts": ["@BOX_SWAP"]},
        {"id": "BOX_PAID", "type": "thanksgivingBox", "buyCash": 3},
        {"id": "BOX_SWAP", "type": "thanksgivingBox", "buyCash": 0,
         "buyItem": {"item": "@CR_44", "count": 25}},
        {"id": "BOX_GIFT", "type": "thanksgivingBox", "buyCash": 0},
        {"id": "ICE", "type": "friendTransformObject", "name": "Ловушка", "objAnim": ["small"]},
    ]  # fmt: skip


def test_festive_things_of_friends_are_used_for_free(web):
    browser = web(with_items(*fest_items()))
    site, obj = browser.site, browser.site.obj
    site.friends = [20, 21, 22]
    site.fest = {
        "1.103.20": [
            obj(30, "LOVE", 20, 20, count=5),
            obj(31, "CLOTH", 22, 20, usedPlatesCount=0),
            obj(32, "TABLE", 24, 20, usedPlatesCount=1),
            obj(33, "TABLE", 26, 20, usedPlatesCount=0),
            obj(34, "ICE", 28, 20),
        ],
        "1.103.21": [
            obj(30, "LOVE", 20, 20, count=0),
            obj(32, "TABLE", 24, 20, usedPlatesCount=2),
            obj(34, "ICE", 28, 20, transformed=True),
            obj(35, "ICE", 30, 20),
        ],
        "1.103.22": [obj(30, "LOVE", 20, 20, count=5), obj(32, "TABLE", 24, 20)],
    }
    met = [{"user": "1.103.22", "count": 0}]
    site.extra = {
        "remoteValentineCollect": met,
        "remoteThanksgiving": met,
        "friendsTransformCount": 49,  # до предела осталась одна
    }
    page = browser.open()
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["objId"] for e in site.did("remoteValentineCollect")] == [30]
    assert [(e["objId"], e["itemId"]) for e in site.did("remoteThanksgiving")] == [(32, "BOX_GIFT")]
    assert len(site.did("remoteFriendTransform")) == 1


TRADER_CASES = {
    "good": ({}, {}, 1),
    "off": ({}, {"friendTrades": False}, 0),
    "resting": ({"started": False}, {}, 0),
    "sold_out": ({"countExchange": 0}, {}, 0),
    "for_another": ({"user": "1.103.5"}, {}, 0),
    "for_me": ({"user": "1.103.777"}, {}, 1),
    "too_dear": ({"want": [{"item": "@CR_44", "count": 51}]}, {}, 0),
    "useless": ({"give": [{"item": "@CR_44", "count": 1}]}, {}, 0),
    "collection_item": ({"want": [{"item": "@C_1_1", "count": 1}]}, {}, 0),
    "collection": ({"want": [{"item": "@C_1", "count": 1}]}, {}, 0),
}


@pytest.mark.parametrize("case", TRADER_CASES)
def test_trades_with_friends_trader_only_spare_for_needed(web, case):
    offer, chosen, deals = TRADER_CASES[case]
    hut = {"id": "HUT", "type": "building", "name": "Склеп", "objAnim": ["small"],
           "upgrades": [{"materials": [{"item": "@PAINT", "count": 3}]}]}  # fmt: skip
    paint = {"id": "PAINT", "type": "storage", "name": "Краска"}
    shop = {"id": "SHOP", "type": "traderGrave", "name": "Торговец", "objAnim": ["small"]}
    browser = web(with_items(hut, paint, shop, STARS, STAR))
    site = browser.site
    site.friends = [20]
    site.storage["CR_44"] = 50
    site.extra = {"collectionItems": {"C_1_1": 9}}
    site.objects.append(site.obj(50, "HUT", 50, 50, level=0))
    lot = {
        "started": True,
        "countExchange": 1,
        "user": None,
        "give": [{"item": "@PAINT", "count": 3}],
        "want": [{"item": "@CR_44", "count": 5}],
    }
    site.fest = {"1.103.20": [site.obj(30, "SHOP", 20, 20, **(lot | offer))]}
    page = browser.open(**{"autozf.settings": {"friendTrades": True} | chosen})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    made = site.did("remoteExchange")
    assert len(made) == deals
    if made:
        assert (made[0]["give"], made[0]["want"]) == (lot["want"], lot["give"])
        assert any("обменялся с Торговцем друга" in line["text"] for line in state(page)["log"])


def test_own_table_takes_gifts_of_friends_only(web):
    browser = web(with_items(*fest_items()))
    site, obj = browser.site, browser.site.obj
    present = {"item": "@CR_44", "count": 1}
    mine = [{"id": "1.103.20", "present": present}, {"id": "1.103.20", "present": present}]
    other = [{"id": "1.103.20", "present": present}, {"id": "1.103.99", "present": present}]
    site.objects += [obj(50, "TABLE", 50, 50, users=mine), obj(51, "TABLE", 53, 50, users=other)]
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    took = {(e["type"], e["objId"], e["index"]) for e in site.did("applyThanksgivingGift")}
    assert took == {("thanksgivingTable", 50, 0)}


DIGGER = {
    "id": "SC_DIGGER_GRAVE", "type": "diggerGrave", "name": "Кладоискатель", "buyCoins": 300000,
    "level": 15, "needFriends": 30, "objAnim": ["small"],
}  # fmt: skip


@pytest.mark.parametrize("started", [False, True])
def test_digger_gives_treasures_and_goes_back_to_work(web, started):
    browser = web(with_items(DIGGER))
    site = browser.site
    site.brains = 5
    site.objects.append(site.obj(50, "SC_DIGGER_GRAVE", 50, 50, materials=2, started=started))
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len([e for e in site.did("pick") if e.get("objId") == 50]) == 2
    assert len([e for e in site.did("start") if e["objId"] == 50]) == (0 if started else 1)


@pytest.mark.parametrize("wish, mates, bought", [(True, 30, 1), (True, 29, 0), (False, 30, 0)])
def test_digger_is_bought_only_on_request(web, wish, mates, bought):
    browser = web(with_items(DIGGER))
    site = browser.site
    site.level, site.coins, site.brains = 15, 400_000, 9
    site.friends = list(range(20, 20 + mates))
    day = {"autozf.guests.1.103.777": busy_day()}
    page = browser.open(**{"autozf.settings": {"digger": wish, "visits": False}} | day)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["itemId"] for e in site.did("buy")].count("SC_DIGGER_GRAVE") == bought


def test_own_fruit_tree_is_picked_when_ripe(web):
    tree = {"id": "FT", "type": "fruitTree", "name": "Яблоня", "storageItem": "@S_51",
            "objAnim": ["small"]}  # fmt: skip
    fruit = {"id": "S_51", "type": "storage", "name": "Яблоко", "sellCoins": 719}
    browser = web(with_items(tree, fruit))
    site = browser.site
    site.storage["S_51"] = 1
    site.objects += [
        site.obj(50, "FT", 50, 50, jobFinishTime=-1),
        site.obj(51, "FT", 52, 50, jobFinishTime=9_000_000),
    ]
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    picked = [e["objId"] for e in site.did("pick") if e.get("objId") in (50, 51)]
    assert set(picked) == {50}
    assert "S_51" in {e.get("itemId") for e in site.did("sell")}


def test_goal_guests_walks_by_level_and_counts(web):
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends = [31, 32, 33]
    site.levels = {"1.103.31": 5, "1.103.32": 40, "1.103.33": 20}
    site.bare, site.pit_owners = {"1.103.33"}, {"1.103.32"}
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    went = [e["user"] for e in site.did("gameState")]
    order = [went.index(f"1.103.{n}") for n in (32, 33, 31)]
    assert order == sorted(order)  # от старшего уровня к младшему
    assert not site.did("remoteMonsterPit") and not site.did("remoteDig") and not site.did("buy")
    text = page.locator(".panel").inner_text()
    assert "обошёл друзей 3, подарок оставлен или шишка собрана у 2, таких построек нет у 1" in text


GUEST_ACTIONS = {
    "gameState", "getInfo", "trick", "applyNewYearGift", "add",
    "remoteTrickTreating", "remoteValentineCollect", "remoteThanksgiving",
}  # fmt: skip


def test_goal_guests_only_leaves_gifts(web):
    browser = web(with_items(*festive(), *fest_items()))
    site, obj = browser.site, browser.site.obj
    site.friends, site.brains = [31, 32], 5
    site.guarded, site.orchards, site.pit_owners = {"1.103.31"}, {"1.103.32"}, {"1.103.32"}
    fest = [obj(30, "LOVE", 20, 20, count=5), obj(34, "ICE", 28, 20)]
    site.fest = {"1.103.32": [*fest, obj(33, "TABLE", 26, 20, usedPlatesCount=0)]}
    everything = ["boxes", "digs", "fertilize", "festive", "answer", "besedka", "freeGifts",
                  "bonus", "palace", "takeGifts", "games", "friendTrades"]  # fmt: skip
    chosen = {"goal": "guests"} | dict.fromkeys(everything, True)
    page = browser.open(**{"autozf.settings": chosen})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert {e["action"] for e in site.events} <= GUEST_ACTIONS
    assert [e["itemId"] for e in site.did("remoteThanksgiving")] == ["BOX_GIFT"]
    assert [e["objId"] for e in site.did("remoteValentineCollect")] == [30]
    assert not site.opened and "/besedka" not in site.paths


def skipped(page, start):
    return " ".join(line["text"] for line in state(page)["log"] if line["text"].startswith(start))


def test_goal_guests_does_not_call_a_refusal_a_limit(web):
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends, site.limit = [31, 32], 0  # сервер молча не засчитывает
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    text = skipped(page, "пропущено") + skipped(page, "обход остановлен")
    assert "сервер не засчитал и причину не сообщил (засчитано 0 из 100)" in text
    assert "лимит исчерпан" not in text


@pytest.mark.parametrize("goal", ["guests", "none"])
def test_closed_building_is_named_as_closed(web, goal):
    old = {"id": "OLD", "type": "halloweenTower", "name": "Дом Страха", "material": "@BELL",
           "transformationDate": 1700000000000, "objAnim": ["small"]}  # fmt: skip
    bell = {"id": "BELL_FREE", "type": "bellBox", "item": "@BELL", "name": "Колокольчик"}
    browser = web(with_items(*festive(), old, bell))
    site = browser.site
    site.friends = [31]
    site.fest = {"1.103.31": [site.obj(30, "OLD", 20, 20)]}
    page = browser.open(**{"autozf.settings": {"goal": goal}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert "BELL_FREE" not in {e["itemId"] for e in site.did("remoteTrickTreating")}
    if goal == "guests":
        text = skipped(page, "пропущено")
        assert re.search(r"Дом Страха: праздник кончился 1[45]\.11\.2023, постройка закрыта", text)


def test_guest_book_keeps_where_what_and_whether_we_replied(web):
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends = [8]  # один из двух гостей у нас в друзьях
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    book = page.evaluate("JSON.parse(localStorage['autozf.book.1.103.777'])")
    friend, other = book["1.103.8"], book["1.103.9"]
    assert friend["log"][-1]["at"] == "Дворец" and friend["log"][-1]["cash"] == 5
    assert other["log"][-1]["cash"] == 0
    assert friend["reply"]["ok"] and friend["given"]
    assert other["reply"]["text"] == "его нет в друзьях"
    assert skipped(page, "гостей сегодня: 2, наш подарок есть у 1; его нет в друзьях: 1")
    page.locator(".pill").click() if not page.locator(".panel").is_visible() else None
    tab(page, "Гости")
    assert "Сегодня к вам стучали: 2." in page.locator(".panel").inner_text()
    row = page.locator(".guest").first.inner_text()
    assert "Дворец" in row and "за 5 зомбаксов" in row and "наш подарок у него" in row


def test_goal_guests_only_event_buildings_and_owes_nothing(web):
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends = [31, 32]
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert {e["action"] for e in site.events if e["action"].startswith("remote")} == {
        "remoteTrickTreating"
    }
    went = {e["user"] for e in site.did("gameState")}
    assert not {"1.103.8", "1.103.9"} & went  # к постучавшим в ответ не ходит
    day = page.evaluate("JSON.parse(localStorage['autozf.guests.1.103.777'])")
    book = page.evaluate("JSON.parse(localStorage['autozf.book.1.103.777'])")
    assert {"1.103.8", "1.103.9"} <= set(day["came"]) and {"1.103.8", "1.103.9"} <= set(book)


def event_items():
    """Чудо-ель и вторая башня со своим подарком: лимиты у подарков раздельные."""
    return [
        {"id": "WONDER", "type": "valentineTower", "name": "Чудо-ель", "objAnim": ["small"]},
        {"id": "STAR_TREE", "type": "halloweenTower", "name": "Новогодняя ёлка",
         "material": "@STAR", "objAnim": ["small"]},
        {"id": "STAR_FREE", "type": "bellBox", "item": "@STAR", "name": "Звёздочка"},
    ]  # fmt: skip


def test_goal_guests_spent_ordinary_trees_do_not_matter(web):
    browser = web(with_items(*festive(), *event_items()))
    site, obj = browser.site, browser.site.obj
    site.friends, site.forest = [31, 32], 3
    site.trees = [{"user": "1.103.900", "treeId": n} for n in range(150)]  # 150 из 150
    site.fest = {"1.103.32": [obj(30, "WONDER", 20, 20, count=25), obj(31, "STAR_TREE", 24, 20)]}
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    gifts = {(p["user"], p["item"]) for p in site.packs}
    assert gifts == {("1.103.31", "@PACK_FREE"), ("1.103.32", "@PACK_FREE"),
                     ("1.103.32", "@STAR_FREE")}  # fmt: skip
    assert site.cones == [{"user": "1.103.32", "count": 0}] and not site.did("remoteNewYear")
    assert "лка" not in skipped(page, "пропущено")


def test_goal_guests_one_spent_gift_does_not_stop_the_others(web):
    browser = web(with_items(*festive(), *event_items()))
    site, obj = browser.site, browser.site.obj
    site.friends = [31, 32]
    site.packs = [{"item": "@PACK_FREE", "user": f"1.103.{900 + n}"} for n in range(100)]
    site.fest = {f"1.103.{n}": [obj(31, "STAR_TREE", 24, 20)] for n in (31, 32)}
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["itemId"] for e in site.did("remoteTrickTreating")] == ["STAR_FREE"] * 2
    text = skipped(page, "пропущено")
    assert "суточный лимит исчерпан, сервер засчитал 100 из 100 (друзей: 2)" in text


@pytest.mark.parametrize("goal", ["guests", "none", "story"])
def test_gifts_are_counted_when_the_server_names_the_thing_inside(web, goal):
    """25.12.2026 в записях вместо @PACK_FREE стало @CAKE, и бот стучал после предела."""
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends, site.by_thing, site.says_limit = [31, 32], True, True
    site.packs = [{"item": "@CAKE", "user": f"1.103.{900 + n}"} for n in range(100)]
    page = browser.open(**{"autozf.settings": {"goal": goal}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert not site.did("remoteTrickTreating")


@pytest.mark.parametrize("careful", [True, False])
@pytest.mark.parametrize("goal", ["guests", "none"])
def test_gifts_stop_at_the_first_word_about_the_limit(web, goal, careful):
    """Записи могут снова смениться: ответа сервера о пределе достаточно, и он помнится до полуночи."""
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends, site.limit, site.says_limit = list(range(31, 40)), 0, True
    chosen = {"goal": goal, "careful": careful, "turbo": not careful}
    page = browser.open(**{"autozf.settings": chosen})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(site.did("remoteTrickTreating")) == 1
    assert sum("на сегодня кончились" in line for line in log_of(page)) == 1
    until = page.evaluate("JSON.parse(localStorage['autozf.refused.1.103.777']).PACK_FREE")
    assert until % (24 * HOUR) == 21 * HOUR and 0 < until - page.evaluate("Date.now()") <= 24 * HOUR


@pytest.mark.parametrize(("goal", "left", "digs"), [("none", -1, 0), ("none", 9e7, 1)])
def test_a_pit_past_its_time_is_left_alone(web, goal, left, digs):
    """Срок раскопок вышел, а в записи всё ещё DIGGING: SERVER_MONSTER_PIT_INCORRECT_INSTRUMENT."""
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends, site.pit_owners = [31], {"1.103.31"}
    site.pit = {"state": "DIGGING", "users": [{"user": "x", "depth": 7}], "endDate": left}
    page = browser.open(**{"autozf.settings": {"goal": goal}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(site.did("remoteMonsterPit")) == digs


@pytest.mark.parametrize("goal", ["guests", "none"])
def test_a_finished_tree_is_asked_once_a_day(web, goal):
    """Достроенная ёлка подарков не берёт; другие уровни и другие подарки идут как шли."""
    browser = web(with_items(*event_items()))
    site, obj = browser.site, browser.site.obj
    site.friends = list(range(31, 37))
    levels = {31: 4, 32: 4, 33: 4, 34: 2, 35: 4, 36: 2}
    site.fest = {f"1.103.{n}": [obj(31, "STAR_TREE", 24, 20, level=lv)] for n, lv in levels.items()}
    site.finished = {f"1.103.{n}": [31] for n, lv in levels.items() if lv == 4}
    page = browser.open(**{"autozf.settings": {"goal": goal}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    stars = [e for e in site.did("remoteTrickTreating") if e["itemId"] == "STAR_FREE"]
    taken = {p["user"] for p in site.packs if p["item"] == "@STAR_FREE"}
    assert taken == {"1.103.34", "1.103.36"} and len(stars) == 3
    assert sum("больше не берёт подарки" in line for line in log_of(page)) == 1
    refused = page.evaluate("JSON.parse(localStorage['autozf.refused.1.103.777'] || '{}')")
    assert "STAR_FREE" not in refused  # отказ одной ёлки не закрывает подарок целиком


@pytest.mark.parametrize("goal", ["guests", "none"])
def test_no_gifts_for_buildings_of_a_past_holiday(web, goal):
    old = [
        {"id": "OLD_TOWER", "type": "halloweenTower", "name": "Маяк", "material": "@OLD",
         "objAnim": ["small"], "transformationDate": "1"},
        {"id": "OLD_FREE", "type": "bellBox", "item": "@OLD"},
    ]  # fmt: skip
    browser = web(with_items(*event_items(), *old))
    site, obj = browser.site, browser.site.obj
    site.friends = [31, 32]
    site.fest = {f"1.103.{n}": [obj(31, "OLD_TOWER", 24, 20)] for n in (31, 32)}
    page = browser.open(**{"autozf.settings": {"goal": goal}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    given = {e["itemId"] for e in site.did("remoteTrickTreating")}
    assert "PACK_FREE" in given and "OLD_FREE" not in given


def test_goal_guests_stops_when_nothing_is_left_and_goes_on_later(web):
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends = [31, 32]
    site.packs = [{"item": "@PACK_FREE", "user": f"1.103.{900 + n}"} for n in range(100)]
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    went = {e["user"] for e in site.did("gameState")}
    assert not {"1.103.31", "1.103.32"} & went  # делать там нечего
    assert "сервер засчитал 100 из 100" in skipped(page, "обход остановлен")
    site.packs = []  # сервер снова принимает
    page.get_by_role("button", name="Обойти сейчас").click()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert {p["user"] for p in site.packs} == {"1.103.31", "1.103.32"}


HOUR = 3600e3


def guests_page(web, **extra):
    browser = web(with_items(*festive()))
    browser.site.friends = [8]  # Вася у нас в друзьях, другого гостя там нет
    page = browser.open(**{"autozf.settings": {"goal": "guests"}} | extra)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    return browser.site, page


def test_goal_guests_walks_once_a_day_even_after_reload(web):
    site, page = guests_page(web)
    left = page.evaluate("JSON.parse(localStorage['autozf.state']).nextAt - Date.now()")
    assert 23.9 * HOUR < left <= 24 * HOUR
    page.locator(".panel").get_by_text(  # такая же строка есть и на скрытом экране вместо игры
        re.compile(r"Продолжит через (23 ч 5\d|24 ч 0) мин, в \d\d:\d\d")
    ).first.wait_for()
    seen = len(site.did("gameState"))
    page.reload()  # новая версия или обновлённая страница обход заново не начинает
    wait_state(page, "s.active && s.nextAt")
    again = page.evaluate("JSON.parse(localStorage['autozf.state']).nextAt - Date.now()")
    assert abs(again - left) < 60e3 and len(site.did("gameState")) == seen
    page.locator(".pill").click() if not page.locator(".panel").is_visible() else None
    due = "JSON.parse(localStorage['autozf.state']).nextAt"
    before = page.evaluate(due)
    page.get_by_role("button", name="Обойти сейчас").click()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert page.evaluate(due) > before + 500  # срок отсчитан заново, от нового обхода


def test_goal_guests_start_button_does_not_wait_a_day(web):
    _, page = guests_page(web)
    page.get_by_role("button", name="Остановить", exact=True).click()
    wait_state(page, "!s.active")
    page.get_by_role("button", name="Запустить", exact=True).click()
    wait_state(page, "s.active && s.cycles === 1 && s.nextAt")
    assert skipped(page, "круг закончен").count("круг закончен") == 2


def test_other_goal_does_not_inherit_the_day_long_wait(web):
    _, page = guests_page(web)
    page.locator(".panel").get_by_label("Цель", exact=True).select_option("helper")
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert (
        page.evaluate("JSON.parse(localStorage['autozf.state']).nextAt - Date.now()") <= 60.1 * 60e3
    )
    assert not page.get_by_role("button", name="Обойти сейчас").is_visible()


def test_goal_guests_retries_soon_when_a_farm_did_not_open(web):
    browser = web(with_items(*festive()))
    browser.site.friends = [31]
    browser.site.silent = {"1.103.31"}
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    left = page.evaluate("JSON.parse(localStorage['autozf.state']).nextAt - Date.now()")
    assert left <= 15.1 * 60e3


def test_home_tab_names_who_knocked_and_whom_we_answered(web):
    _, page = guests_page(web)
    box = page.locator("#view-home .knocks")
    text = box.inner_text()
    assert "Сегодня стучали 2 игрока. Отвечено 1 из 2." in text
    assert "Его нет в друзьях: 1" in text and "Не ответили: 1" in text and "Ответили: 1" in text
    for group in box.locator("summary").all():
        group.click()
    rows = box.locator("li").all_inner_texts()
    assert len(rows) == 2
    assert "Его нет в друзьях" in rows[0] and "Наш подарок у него: " in rows[1]
    assert box.locator("a").first.get_attribute("href") == "/players/9"
    # имена видны только в панели: в отчёт список не попадает
    tab(page, "Действия")
    page.get_by_role("button", name="Собрать отчёт для автора").click()
    report = page.get_by_label("Отчёт", exact=True).input_value()
    assert not [n for n in ("Аня", "Вася", "1.103.") if n in report]


def test_yesterdays_answers_stay_until_new_guests_come(web):
    def guest(name, ok, text):
        back = {"day": "2020-01-05", "ok": ok, "text": text}
        reply = {"day": "2020-01-06", "ok": False, "text": "до него ещё не дошли"}
        days = {"2020-01-05": 1, "2020-01-04": 1}
        counts = {"free": 1, "paid": 0, "gifts": 1, "cash": 0}
        return {"name": name, "days": days, "back": back, "reply": reply} | counts

    old = guest("Зоя", True, "наш подарок у него") | {"days": {"2020-01-04": 1}}
    book = {
        "1.103.8": guest("Вася", True, "наш подарок у него"),
        "1.103.9": guest("Аня", False, "суточный лимит исчерпан раньше, чем до него дошла очередь"),
        "1.103.10": old,
    }
    page = web().open(**{"autozf.user": "1.103.777", "autozf.book.1.103.777": book})
    page.locator(".pill").click()
    tab(page, "Гости")
    text = page.locator("#view-guests .knocks").inner_text()
    assert "05.01 стучали 2 игрока. Отвечено 1 из 2." in text
    assert "Не хватило подарков, суточный лимит исчерпан: 1" in text and "Зоя" not in text


GOAL_NAMES = ["helper", "none", "story", "money", "clear", "crops", "guests", "treasure"]


def test_every_goal_explains_itself(web):
    page = web().open()
    page.locator(".pill").click()
    panel = page.locator(".panel")
    pick = panel.get_by_label("Цель", exact=True)
    assert [o.get_attribute("value") for o in pick.locator("option").all()] == GOAL_NAMES
    panel.get_by_text("Подробнее: что делает эта цель").click()
    seen = set()
    for name in GOAL_NAMES:
        pick.select_option(name)
        about = panel.locator(".about")
        text = about.inner_text()
        assert "По шагам" in text and "На что тратит" in text and "Как часто" in text
        assert about.locator("ol li").count() >= 3
        seen.add(text)
    assert len(seen) == len(GOAL_NAMES)
    pick.select_option("helper")
    assert "Собирать урожай и сажать" in panel.locator(".about").inner_text()
    assert "Копать клады" not in panel.locator(".about").inner_text()


def test_goal_guests_settles_what_an_interrupted_walk_sent(web):
    from autozf.memory import game_day

    browser = web(with_items(*festive(), *event_items()))
    site = browser.site
    site.friends = [31, 32]
    site.cones = [{"user": "1.103.31", "count": 0}]
    rows = [{"at": "Чудо-ель", "id": "WONDER", "obj": 30, "kind": "cone", "pack": "CR",
             "gift": "Шишка", "lim": [0, 300], "res": "sent", "why": ""}]  # fmt: skip
    by = {f"1.103.{n}": {"n": "друг", "l": 1, "t": 1, "rows": rows} for n in (31, 32)}
    tour = {"day": game_day(), "at": 1, "by": by}
    stored = {"autozf.settings": {"goal": "guests"}, "autozf.tour.1.103.777": tour}
    page = browser.open(**stored)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    by = page.evaluate("JSON.parse(localStorage['autozf.tour.1.103.777']).by")
    assert by["1.103.31"]["rows"][0]["res"] == "ok"
    assert by["1.103.32"]["rows"][0]["res"] == "no"
    assert "не засчитал и причину не сообщил" in by["1.103.32"]["rows"][0]["why"]


def test_goal_guests_journal_names_everything_and_stays_out_of_reports(web):
    browser = web(with_items(*festive(), *event_items()))
    site, obj = browser.site, browser.site.obj
    site.friends, site.names, site.levels = [31], {"1.103.31": "Вурдалак"}, {"1.103.31": 67}
    site.fest = {"1.103.31": [obj(30, "WONDER", 20, 20, count=0)]}
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    tab(page, "Гости")
    page.locator(".panel summary", has_text="Журнал обхода").click()
    text = page.locator(
        ".tour", has_text="Вурдалак"
    ).inner_text()  # список рисуется после раскрытия
    assert "Вурдалак, уровень 67" in text
    assert "Дворец (PALACE) ← " in text and "(PACK_FREE): доступен, оставлен" in text
    assert "перед попыткой 0 из 100" in text
    assert "Чудо-ель (WONDER)" in text and "сервер сообщил 0; по данным сервера" in text
    assert "Вурдалак" not in " ".join(line["text"] for line in state(page)["log"])


def test_guarded_boxes_are_left_alone(web):
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends, site.guarded = [31, 32], {"1.103.31"}
    page = browser.open()
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert "1.103.32" in site.opened and "1.103.31" not in site.opened


@pytest.mark.parametrize("used, helped", [(0, 2), (19, 1), (20, 0)])
def test_fruit_trees_are_watered_up_to_the_daily_limit(web, used, helped):
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends, site.orchards = [31, 32, 33], {"1.103.31", "1.103.32", "1.103.b1"}
    site.ripe = {"1.103.33"}
    site.watered = [{"user": f"1.103.{900 + n}"} for n in range(used)]
    page = browser.open()
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(site.did("remoteFertilizeFruitTree")) == helped


@pytest.mark.parametrize(
    "pit", [{"state": "BURIED"}, {}, {"state": "DIGGING", "users": [{"user": "x", "depth": 100}]}]
)
def test_pit_is_dug_only_while_the_free_spade_works(web, pit):
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends, site.pit_owners, site.pit = [31], {"1.103.31"}, pit
    page = browser.open()
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert "1.103.31" in [e["user"] for e in site.did("gameState")]
    assert not site.did("remoteMonsterPit")


def test_guest_streak_is_shown(web):
    from datetime import UTC, datetime, timedelta

    today = datetime.now(UTC) + timedelta(hours=3)
    days = {(today - timedelta(days=n)).strftime("%Y-%m-%d"): 1 for n in (1, 2, 3, 5)}
    guest = {"name": "Аня", "days": days, "free": 4, "paid": 0, "gifts": 4, "cash": 0}
    page = web().open(**{"autozf.user": "1.103.777", "autozf.book.1.103.777": {"1.103.9": guest}})
    page.locator(".pill").click()
    tab(page, "Гости")
    page.locator(".panel").get_by_text("подряд 3").wait_for()


def test_report_is_shown_to_the_player_and_has_no_names(web):
    browser = web()
    page = browser.open(**{"autozf.settings": {"giftMsg": "Секретная подпись"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    tab(page, "Действия")
    page.get_by_role("button", name="Собрать отчёт для автора").click()
    text = page.get_by_label("Отчёт", exact=True).input_value()
    assert "Отчёт autoZF " in text and "Журнал:" in text and "круг закончен" in text
    assert "Аня" not in text and "Вася" not in text and "1.103." not in text
    assert "Секретная" not in text


def test_unanswered_guests_wait_for_the_limit_and_the_next_day(web):
    old = {"day": "2020-01-01", "users": [], "digs": 0}
    old |= {"came": ["1.103.21", "1.103.20"], "answered": ["1.103.20"]}
    source = SOURCE.replace("it.type === 'newYearTree' && treePack(it)", "false", 1)
    browser = web(source)
    site = browser.site
    site.limit, site.friends = 0, [20, 21]
    page = browser.open(**{"autozf.guests.1.103.777": old, "autozf.settings": {"visits": False}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    day = page.evaluate("JSON.parse(localStorage['autozf.guests.1.103.777'])")
    assert "1.103.21" in day["came"] and "1.103.20" not in day["came"]  # долг перешёл
    assert not {"1.103.21", "1.103.8", "1.103.9"} & set(day["answered"])  # никому не засчитано
    assert any("ждут ответа" in line["text"] for line in state(page)["log"])


def test_catalog_is_downloaded_once(web):
    browser = web()
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    page.reload()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert browser.site.paths.count("/zombiesp/items") == 1


def test_guest_name_is_text_and_payers_come_first(web):
    browser = web()
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    page.locator(".pill").click()
    tab(page, "Действия")
    page.locator("[data-task=guests]").click()
    wait_state(page, "!s.active && s.log?.some((l) => l.text.startsWith('ответный стук'))")
    assert not browser.site.did("dig") and len(browser.site.did("trick")) == 2
    tab(page, "Гости")
    names = page.locator(".guest a")
    names.first.wait_for()
    assert names.all_inner_texts() == [EVIL, "Аня"]
    assert names.first.get_attribute("href") == "/players/8"
    assert "5 зомбаксов" in page.locator(".guest").first.inner_text()
    assert page.evaluate("window.hacked") is None and page.locator(".panel img").count() == 0


def test_friend_requests_are_slow_and_never_repeated(web):
    browser = web(brisk(with_items()))
    stored = {"autozf.settings": {"invite": True}, "autozf.guests.1.103.777": busy_day()}
    page = browser.open(**stored, zfAsked=["13"])
    launch(page)
    for _ in range(40):  # первая заявка сразу, вторая через 4 с (в игре через 15)
        page.wait_for_timeout(500)
        if len(browser.site.posts) >= 2:
            break
    sent = [(path.rsplit("/", 1)[1], data["id"][0]) for path, data in browser.site.posts]
    assert sent[:2] == [("answer", "25"), ("friend", "31")] and ("add", "13") not in sent
    left = page.evaluate("JSON.parse(localStorage.getItem('autozf.friendNext')) - Date.now()")
    assert left > 0  # следующая заявка ждёт своего времени, в какой бы вкладке ни шла работа


def test_newcomers_are_asked_within_minutes_after_the_list_is_walked(web):
    """Весь список обойдён: дальше читаем только страницу новичков и новому игроку пишем сразу."""
    source = with_items()
    assert source.count("NEWS = 3e5") == 1
    browser = web(brisk(source.replace("NEWS = 3e5", "NEWS = 3e3")))
    site = browser.site
    stored = {"autozf.settings": {"careful": False, "invite": True, "accept": False}}  # fmt: skip
    page = browser.open(**stored, **{"autozf.guests.1.103.777": busy_day(), "autozf.asked.1.103.777": ["13", "14", "31"],
                                     "autozf.playersDone.1.103.777": int(time.time() * 1000)})  # fmt: skip
    launch(page)
    for _ in range(60):
        page.wait_for_timeout(200)
        if len(site.lists) >= 2:
            break
    assert set(site.lists) == {"новички"} and not site.posts
    site.newcomers = [77, 13, 14]
    for _ in range(60):
        page.wait_for_timeout(200)
        if site.posts:
            break
    assert [(path.rsplit("/", 1)[1], data["id"][0]) for path, data in site.posts] == [("add", "77")]
    page.wait_for_timeout(4500)
    assert len(site.posts) == 1 and set(site.lists) == {"новички"}  # второй раз не зовём


def test_newcomer_does_not_wait_for_the_end_of_a_long_page(web):
    """На странице 50 игроков, это 13 минут: новичка зовём раньше, а к недочитанной странице возвращаемся."""
    source = with_items()
    assert source.count("NEWS = 3e5") == 1
    browser = web(brisk(source.replace("NEWS = 3e5", "NEWS = 6e3")))
    site = browser.site
    site.everyone, site.newcomers = range(40, 60), []
    stored = {"autozf.settings": {"careful": False, "invite": True, "accept": False}}
    page = browser.open("/about", **stored | QUIET, **{"autozf.asked.1.103.777": ["31"]})
    launch(page)
    for _ in range(200):
        page.wait_for_timeout(200)
        if site.posts:
            site.newcomers = [77]
        if len(site.posts) >= 6:
            break
    sent = [int(data["id"][0]) for _, data in site.posts]
    assert 77 in sent[1:5]
    assert [n for n in sent if n != 77] == list(
        range(40, 40 + len(sent) - 1)
    )  # никого не пропустили


def test_pause_between_requests_starts_after_the_answer(web):
    """Заявка постояла в очереди или сайт отвечал долго: следующая всё равно не раньше чем через 15 секунд."""
    slow = """const go = window.fetch.bind(window); window.fetch = async (url, o) => { if (!/(add|friend)$/.test(url)) return go(url, o);
      await new Promise((f) => setTimeout(f, 3000)); const r = await go(url, o); localStorage.answered = Date.now(); return r; };"""
    page = web(slow + with_items()).open(
        "/about", **{"autozf.settings": {"careful": False, "invite": True, "accept": False}} | QUIET
    )
    launch(page)
    page.wait_for_function("localStorage.answered && JSON.parse(localStorage['autozf.friendNext']) - localStorage.answered >= 15000")  # fmt: skip


def test_whole_list_is_walked_once_a_day(web):
    browser = web(brisk(with_items()))
    stored = {"autozf.settings": {"careful": False, "invite": True, "accept": False}}  # fmt: skip
    page = browser.open(**stored, **{"autozf.guests.1.103.777": busy_day(),
                                     "autozf.asked.1.103.777": ["13", "14", "31"]})  # fmt: skip
    launch(page)
    page.wait_for_function("localStorage['autozf.playersDone.1.103.777']")
    page.wait_for_timeout(7000)
    assert browser.site.lists == ["новички", "весь"]


REFUSED = "<html><head><title>Стоп</title></head><body><nav>Меню</nav><main>Лимит заявок, Вася</main></body></html>"  # fmt: skip


@pytest.mark.parametrize("code", [403, 429])
def test_forbidden_friend_request_is_explained_and_switches_the_mailing_off(web, code):
    """Видно, какой запрос отклонили и что ответил сайт; после нового запуска заявки сами не пойдут."""
    browser = web()
    site = browser.site
    site.failing = lambda url, data: {"status": code, "body": REFUSED, "headers": {"content-type": "text/html; charset=utf-8"}} if url.endswith("/friends/add") else None  # fmt: skip
    stored = {"autozf.settings": {"invite": True, "accept": False}, "autozf.asked.1.103.777": ["31"]}  # fmt: skip
    page = browser.open("/about", **stored | QUIET)
    launch(page)
    wait_halt(page)
    page.wait_for_function("!JSON.parse(localStorage['autozf.settings']).invite")
    stop = saved(page, "halt")
    assert "POST /profile/friends/add, ответ " + str(code) in stop["where"]
    assert stop["more"] == "Ответ: «Стоп Лимит заявок, Вася»"
    wait_state(page, "s.log.some((l) => l.text.includes('рассылка заявок выключена'))")
    faults = saved(page, "faults")
    assert "Защита сработала" in faults[0]["text"] and "/profile/friends/add" in faults[0]["text"]
    assert all("Вася" in x["more"] and "Вася" not in x["text"] for x in faults[:2])
    site.failing = None
    page.reload()
    launch(page)
    wait_state(page, "s.active && s.cycles >= 1")
    page.wait_for_timeout(1500)
    assert not [path for path, _ in site.posts if path.endswith("/add")]


def test_three_refused_requests_switch_the_mailing_off(web):
    browser = web(brisk(with_items()))
    browser.site.refuse, browser.site.newcomers = "Игрок не принимает заявки", [71, 72, 73, 74]
    stored = {"autozf.settings": {"careful": False, "invite": True, "accept": False}, "autozf.asked.1.103.777": ["31"]}  # fmt: skip
    page = browser.open("/about", **stored | QUIET)
    launch(page)
    wait_state(page, "s.log.some((l) => l.text.includes('рассылка заявок выключена'))")
    page.wait_for_timeout(5000)
    assert len(browser.site.posts) == 3 and not saved(page, "settings").get("invite")
    assert saved(page, "halt") is None and saved(page, "on") is True  # остальная работа идёт
    one = next(x for x in saved(page, "faults") if "не принял заявку" in x["text"])
    assert one["more"] == "Ответ: «Игрок не принимает заявки»"


def test_site_error_tells_what_was_asked_and_answered(web):
    """Ошибка посреди круга: запрос, действие, этап и ответ. Чужой текст в отчёт не уходит."""
    browser = web()
    site = browser.site
    site.failing = lambda url, data: {"status": 502, "body": REFUSED, "headers": {"content-type": "text/html; charset=utf-8"}} if data and '"EVT"' in data else None  # fmt: skip
    page = browser.open("/about", **QUIET)
    launch(page)
    wait_state(page, "s.trouble === 'net'")
    line = next(x for x in state(page)["log"] if "ответил ошибкой 502" in x["text"])
    assert "POST /zombiesp/go (" in line["text"] and "ответ 502 через" in line["text"]
    assert "этап «" in line["text"] and line["more"] == "Ответ: «Стоп Лимит заявок, Вася»"
    panel = page.get_by_role("dialog", name="autoZF")
    panel.get_by_text("Последние ошибки").click()
    panel.get_by_role("button", name="Скопировать ошибки").wait_for()
    assert "Лимит заявок, Вася" in panel.inner_text()


def test_broken_panel_does_not_stop_the_farm(web):
    """Сбой в рисовании панели записан, а круг идёт дальше."""
    broken = with_items().replace("for (const view of views) try { view(); }", "for (const view of views) try { view(); if (mine) throw new Error('панель'); }")  # fmt: skip
    assert broken != with_items()
    page = web(broken).open("/about", **QUIET)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [x["phase"] for x in saved(page, "errors")] == ["панель"]


def test_broken_loop_starts_again(web):
    """Главный цикл оборвался: причина в журнале, работа начинается заново."""
    line = "begin(); fails = {}; fine = 0; toldCare = '';"
    source = with_items()
    assert source.count(line) == 1
    page = web(source.replace(line, line + " if (!window.fell) { window.fell = 1; throw new Error('обрыв'); }")).open("/about", **QUIET)  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert any("работа прервалась" in x and "обрыв" in x for x in log_of(page))
    assert saved(page, "errors")[0]["phase"] == "главный цикл"


def test_full_storage_is_reported(web):
    browser = web()
    page = browser.open("/about", **QUIET)
    page.evaluate("""() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) {
        if (k.startsWith('autozf.days.')) throw new DOMException('мало места', 'QuotaExceededError'); return set.call(this, k, v); }; }""")
    launch(page)
    wait_state(
        page,
        "s.log.some((l) => /браузер не сохранил запись «days» .QuotaExceededError/.test(l.text))",
    )


@pytest.mark.parametrize("careful", [True, False])
@pytest.mark.parametrize(("saved_pace", "gap"), [(15, 15_000), (9, 15_000), (2, 30_000)])
def test_friend_requests_go_four_a_minute_at_most(web, careful, saved_pace, gap):
    """Прежние 9 и 15 в минуту сами становятся четырьмя, меньшее число остаётся."""
    browser = web()
    stored = {"careful": careful, "invite": True, "accept": False, "invitePace": saved_pace}
    page = browser.open("/about", **{"autozf.settings": stored} | QUIET)
    launch(page)
    left = page.wait_for_function(
        "JSON.parse(localStorage['autozf.friendNext'] || '0') - Date.now() > 0"
        " && JSON.parse(localStorage['autozf.friendNext']) - Date.now()"
    ).json_value()
    assert gap - 3000 < left <= gap


def today():
    return time.strftime("%Y-%m-%d", time.gmtime(time.time() + 3 * 3600))  # сутки по Москве


ENOUGH = "Заявки в друзья на сегодня закончились. Попробуйте завтра."


@pytest.mark.parametrize(("sent", "wait"), [(7, None), (0, 3 * HOUR)])
def test_daily_limit_of_requests_is_waited_out(web, sent, wait):
    """29.12.2026 после такого ответа рассылка выключалась насовсем. Теперь ждём новых суток с одного отказа."""
    browser = web(brisk(with_items()))
    site = browser.site
    site.refuse, site.newcomers = ENOUGH, [71, 72, 73, 74]
    stored = {"autozf.settings": {"careful": False, "invite": True, "accept": False}, "autozf.asked.1.103.777": ["31"],
              "autozf.askDay.1.103.777": {"day": today(), "n": sent}}  # fmt: skip
    page = browser.open("/about", **stored | QUIET)
    launch(page)
    wait_state(
        page,
        f"s.log.some((l) => l.text.includes('с полуночи по Москве отправлено {sent}. Продолжу сам'))",
    )
    page.wait_for_timeout(6000)
    assert len(site.posts) == 1 and saved(page, "settings")["invite"] is True
    assert "71" not in saved(page, "asked.1.103.777") and saved(page, "halt") is None
    left = saved(page, "askFull.1.103.777") - page.evaluate("Date.now()")
    midnight = (24 - (time.time() / 3600 + 3) % 24) * HOUR + 600_000
    assert abs(left - (wait or midnight)) < 60_000
    # сутки прошли: тот же игрок получает заявку, включать ничего не надо
    site.refuse = False
    page.evaluate("localStorage['autozf.askFull.1.103.777'] = '1'")
    page.reload()  # работа продолжается сама
    for _ in range(100):
        page.wait_for_timeout(200)
        if len(site.posts) > 1:
            break
    assert site.posts[1][1]["id"][0] == site.posts[0][1]["id"][0]


def test_five_hundred_requests_are_not_our_limit(web):
    """Предел 500 в день действует в игре. Через сайт зовём дальше и сами счёт не обрываем."""
    browser = web(brisk(with_items()))
    site = browser.site
    site.newcomers = [71, 72, 73]
    stored = {"autozf.settings": {"careful": False, "invite": True, "accept": False}, "autozf.asked.1.103.777": ["31"],
              "autozf.askDay.1.103.777": {"day": today(), "n": 499}}  # fmt: skip
    page = browser.open("/about", **stored | QUIET)
    launch(page)
    page.wait_for_function(
        "(JSON.parse(localStorage['autozf.askDay.1.103.777']) || {}).n >= 502", timeout=40_000
    )
    assert {path for path, _ in site.posts} == {"/profile/friends/add"}
    assert not any('"friend"' in str(e) for e in site.did("outgoing"))  # игрой заявки не шлём
    assert saved(page, "askFull.1.103.777") is None


def test_incoming_requests_are_accepted_when_ours_are_over(web):
    browser = web(brisk(with_items()))
    stored = {
        "autozf.settings": {"careful": False, "invite": True},
        "autozf.askFull.1.103.777": 9e12,
    }
    page = browser.open("/about", **stored | QUIET)
    launch(page)
    wait_state(page, "s.log.some((l) => l.text.includes('одобрено входящих'))")
    page.wait_for_timeout(3000)
    assert {path.rsplit("/", 1)[1] for path, _ in browser.site.posts} == {"answer"}
    assert browser.site.lists == []


def test_slows_down_when_the_site_asks(web):
    browser = web()
    browser.site.refuse = "Слишком часто. Подождите минуту и попробуйте снова."
    stored = {"autozf.settings": {"invite": True, "accept": False}}
    page = browser.open(**stored, **{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.log.some((l) => l.text.includes('сайт просит реже'))")
    page.wait_for_timeout(1500)
    assert len(browser.site.posts) == 1  # больше не стучимся
    assert page.evaluate("JSON.parse(localStorage['autozf.friendNext']) - Date.now()") > 100_000
    assert "31" not in page.evaluate("localStorage['autozf.asked.1.103.777'] || ''")


def test_old_browser_loop_records_are_adopted(web):
    browser = web()
    book = {
        "1.103.8": {"name": "Боря", "days": {"d": 1}, "free": 1, "paid": 0, "gifts": 1, "cash": 0}
    }
    page = browser.open(zfBook=book, zfGuests=busy_day())
    page.evaluate("localStorage.setItem('zfGiftMsg', 'привет')")
    page.evaluate("localStorage.removeItem('autozf.schema')")
    page.evaluate("localStorage.removeItem('autozf.settings')")
    page.reload()
    launch(page)
    wait_state(page, "s.cycles === 1")
    assert {e["msg"] for e in browser.site.did("sendFreeGifts")} == {"привет"}
    assert not [e for e in browser.site.did("gameState") if ".b" in e["user"]]  # уже были сегодня
    page.get_by_role("tab", name="Гости").click()
    page.get_by_role("link", name="Аня").wait_for()
    days = page.evaluate(
        "JSON.parse(localStorage.getItem('autozf.book.1.103.777'))['1.103.8'].days"
    )
    assert "d" in days and len(days) == 2


def test_stops_when_the_site_objects(web):
    browser = web()
    page = browser.open("/play", **{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    page.wait_for_url(f"{SITE}/about")
    wait_state(page, "s.cycles === 1")
    page.goto(f"{SITE}/play")
    page.locator(".screen").wait_for()
    page.evaluate(
        "() => { const box = document.createElement('div'); box.className = 'play-other';"
        " box.innerHTML = '<h2 id=playclienth>Обнаружен сторонний скрипт</h2>';"
        " document.body.append(box); }"
    )
    wait_state(page, "!s.active")
    page.locator(".pill").click()
    assert page.locator("#playclienth").is_visible() and not page.locator(".screen").is_visible()
    assert "Остановлен сайтом" in page.locator(".panel h2").inner_text()
    assert page.locator(".panel .big").is_disabled()


def test_strict_site_policy_does_not_break_the_panel(web):
    browser = web()
    browser.site.csp = "default-src 'self'; script-src 'self'; style-src 'self'; worker-src 'none'"
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    page.locator(".panel h2", has_text="Ждёт следующего круга").wait_for()
    assert page.locator(".panel .big").evaluate("e => getComputedStyle(e).fontSize") == "17px"
    assert page.get_by_text("держите эту вкладку видимой").is_visible()


# Отправка коллекций


LEV = {"id": 2683, "name": "Lev", "level": 39}


def album():
    """Полный набор C_1, неполный C_2, закрытая для передачи C_29 и предмет вне коллекций."""
    groups = {"C_1": 3, "C_2": 3, "C_29": 2}
    out = [{"id": "excluded_collections", "type": "group", "items": ["@C_29"]}]
    for group, size in groups.items():
        parts = [f"{group}_{n}" for n in range(1, size + 1)]
        out.append(
            {
                "id": group,
                "type": "collection",
                "name": group,
                "prizes": [],
                "items": [f"@{x}" for x in parts],
            }
        )
        out += [{"id": x, "type": "collectionItem", "name": f"Вещь {x}"} for x in parts]
    return [*out, {"id": "REMOTE_SHOVEL", "type": "collectionItem"}]


def collector(web, source=SOURCE, people=(LEV,), **things):
    """Ферма с коллекциями и открытый раздел отправки. Паузы после обрыва связи короткие."""
    assert "RETRY = [5000, 15000, 30000]" in source
    browser = web(source=source.replace("RETRY = [5000, 15000, 30000]", "RETRY = [20, 20, 20]"))
    site = browser.site
    site.album, site.people = album(), list(people)
    have = things or {"C_1_1": 3, "C_1_2": 1, "C_1_3": 1, "C_2_1": 2, "C_2_2": 0, "C_29_1": 4}
    site.extra = {"collectionItems": {**have, "REMOTE_SHOVEL": 5}}
    site.storage = {"S_1": 9, "GIFT": 3}
    page = browser.open("/about", **{"autozf.share": False, "autozf.shareTerms": 3})
    page.locator(".pill").click()
    tab(page, "Коллекции")
    return browser, page


def find_player(page, name="Lev", level="39"):
    page.get_by_label("Ник игрока").fill(name)
    page.get_by_label("Уровень, можно не указывать").fill(level)
    page.get_by_role("button", name="Найти игрока").click()


def offer_all(page):
    find_player(page)
    page.get_by_role("button", name="Отправить всё").click()
    page.get_by_role("button", name="Подтвердить отправку").wait_for()


def confirm(page):
    page.get_by_role("button", name="Подтвердить отправку").click()


def parcel(page, done=True):
    if done:
        page.wait_for_function(
            "(() => { const p = JSON.parse(localStorage['autozf.parcel.1.103.777'] || 'null');"
            " return p && !p.active && !JSON.parse(localStorage['autozf.state']).active; })()"
        )
    return page.evaluate("JSON.parse(localStorage['autozf.parcel.1.103.777'] || 'null')")


def sent_packs(site):
    """Подарки, которые ушли одним запросом, вместе."""
    packs = [[e["gift"]["item"] for e in q if e["action"] == "sendGift"] for q in site.batches]
    return [p for p in packs if p]


def sent_things(site):
    return [e["gift"]["item"] for e in site.did("sendGift")]


def test_parcel_sends_whole_sets_then_the_rest_to_the_confirmed_player(web):
    browser, page = collector(web)
    site = browser.site
    row = page.locator(".tabs")
    assert row.evaluate("e => e.scrollWidth <= e.clientWidth")  # все вкладки видны сразу
    offer_all(page)
    box = page.get_by_role("alertdialog")
    text = box.inner_text()
    assert "Lev" in text and "Уровень 39, ID 2683" in text and "к отправке: 7" in text
    assert "уйдёт целиком: 1" in text
    assert "не даёт их передавать: 9" in text  # C_29 и вещь вне коллекций
    assert not site.did("sendGift")  # до подтверждения ничего не ушло
    confirm(page)
    run = parcel(page)
    assert (run["total"], run["sent"], run["skipped"], run["stop"]) == (7, 7, 0, "")
    assert sent_packs(site) == [["@C_1_1", "@C_1_2", "@C_1_3"], ["@C_1_1"], ["@C_1_1"], ["@C_2_1"], ["@C_2_1"]]  # fmt: skip
    assert run["sets"] == 1
    assert {e["gift"]["user"] for e in site.did("sendGift")} == {"1.103.2683"}
    assert {e["gift"]["count"] for e in site.did("sendGift")} == {1}
    assert site.extra["collectionItems"]["C_29_1"] == 4 and site.storage == {"S_1": 9, "GIFT": 3}
    assert (site.coins, site.cash) == (1000, 7)
    # другие сценарии не тронуты: кроме чтения и подарков, событий нет
    assert {e["action"] for e in site.events} <= {"sendGift", "getInfo", "gameState"}
    assert page.evaluate("localStorage['autozf.on'] || 'false'") == "false"
    shown = page.locator(".parcel").inner_text()
    assert "Итог последней отправки" in shown and "100%" in shown and "завершена" in shown
    log = page.evaluate("JSON.parse(localStorage['autozf.parcelLog.1.103.777'])")
    assert len(log) == 7 and all(x[2] == "ok" for x in log) and "Вещь C_1_1" in log[0][1]
    report = page.evaluate("localStorage['autozf.state'] + localStorage['autozf.trace']")
    assert "Lev" not in report and "2683" not in report  # получателя в журнале для отчётов нет


def test_parcel_sends_every_complete_set_whole(web):
    browser, page = collector(web, C_1_1=3, C_1_2=2, C_1_3=2, C_2_1=1, C_2_2=1, C_2_3=1, C_29_1=1, C_29_2=1)  # fmt: skip
    offer_all(page)
    confirm(page)
    run = parcel(page)
    one = ["@C_1_1", "@C_1_2", "@C_1_3"]
    assert sent_packs(browser.site) == [one, one, ["@C_2_1", "@C_2_2", "@C_2_3"], ["@C_1_1"]]
    assert (run["total"], run["sent"], run["sets"], run["stop"]) == (10, 10, 3, "")
    shown = page.locator(".parcel").inner_text()
    assert re.search(r"Из них целых коллекций\s*3", shown)


def test_parcel_set_with_a_refused_item_goes_on_as_the_rest(web):
    """Одну вещь набора сервер не принял: больше её не шлём, остальные уходят по одной."""
    browser, page = collector(web, C_1_1=2, C_1_2=2, C_1_3=2)
    browser.site.refusing = {"C_1_2": "SERVER_CANT_SEND"}
    offer_all(page)
    confirm(page)
    run = parcel(page)
    assert sent_packs(browser.site) == [["@C_1_1", "@C_1_2", "@C_1_3"], ["@C_1_1"], ["@C_1_3"]]
    assert (run["sent"], run["sets"], run["skipped"]) == (4, 0, 2)
    assert run["why"] == {"SERVER_CANT_SEND": 2} and run["stop"] == ""


def test_parcel_search_never_picks_an_ambiguous_player(web):
    twins = [
        LEV,
        {"id": 2700, "name": "lev", "level": 39},
        {"id": 2701, "name": "Levsha", "level": 39},
    ]
    browser, page = collector(web, people=[*twins, {"id": 2702, "name": "Lev", "level": 12}])
    find_player(page)
    page.get_by_text("Подходят несколько игроков").wait_for()
    assert (
        page.get_by_role("button", name="Выбрать").count() == 2
    )  # оба Lev 39, со второй страницы тоже
    assert page.get_by_role("button", name="Отправить всё").count() == 0
    page.get_by_role("button", name="Выбрать").nth(1).click()
    page.get_by_role("button", name="Отправить всё").click()
    page.get_by_role("alertdialog").get_by_text("ID 2700").wait_for()
    page.get_by_role("button", name="Отмена").click()
    page.get_by_text("ничего не отправлено").wait_for()
    find_player(page, "Lev", "50")
    page.get_by_text("Точного совпадения нет").wait_for()
    assert page.get_by_role("button", name="Выбрать").count() == 4
    find_player(page, "2701", "")  # по номеру
    page.get_by_text("Найден один игрок").wait_for()
    find_player(page, "Никто", "")
    page.get_by_text("Никого не нашёл").wait_for()
    assert not browser.site.did("sendGift")


def test_parcel_goes_only_to_friends(web):
    evil = {"id": 5, "name": EVIL, "level": 1, "friend": False}
    browser, page = collector(web, people=[evil])
    find_player(page, "Вася", "")
    page.get_by_role("button", name="Выбрать").click()
    page.get_by_text("дарить игра даёт только друзьям").wait_for()
    assert page.get_by_role("button", name="Отправить всё").is_disabled()
    assert page.evaluate("window.hacked") is None
    assert "/zombiesp/go" not in browser.site.paths


def test_parcel_skips_refused_items_and_names_the_reason(web):
    browser, page = collector(web)
    browser.site.refusing = {"C_1_1": "SERVER_CANT_SEND"}
    offer_all(page)
    confirm(page)
    run = parcel(page)
    assert (run["sent"], run["skipped"], run["why"]) == (4, 3, {"SERVER_CANT_SEND": 3})
    assert sent_things(browser.site).count("@C_1_1") == 1  # отказанное не повторяем
    assert "Пропущено 3: SERVER_CANT_SEND" in page.locator(".parcel").inner_text()


def test_parcel_stops_at_a_limit_and_after_refusals_in_a_row(web):
    browser, page = collector(web)
    browser.site.refusing = {"C_1_2": "SERVER_GIFTS_LIMIT_REACHED"}
    offer_all(page)
    confirm(page)
    run = parcel(page)
    assert (run["sent"], run["skipped"]) == (2, 0) and "SERVER_GIFTS_LIMIT_REACHED" in run["stop"]
    assert len(sent_things(browser.site)) == 3  # после предела ни одного запроса
    things = {f"C_{g}_{n}": 2 for g in (1, 2) for n in (1, 2, 3)}
    browser, page = collector(web, **things)
    browser.site.refusing = dict.fromkeys(things, "SERVER_NO")
    offer_all(page)
    confirm(page)
    run = parcel(page)
    assert run["sent"] == 0 and "6 раз подряд" in run["stop"]
    assert len(sent_packs(browser.site)) == 2


@pytest.mark.parametrize("lost", ["after", "before"])
def test_parcel_checks_the_stock_when_the_answer_is_lost(web, lost):
    browser, page = collector(web)
    offer_all(page)
    browser.site.lose = [lost]
    confirm(page)
    run = parcel(page)
    assert (run["sent"], run["stop"]) == (7, "")
    assert len(sent_things(browser.site)) == 7  # ни одного лишнего
    assert set(browser.site.extra["collectionItems"].values()) == {0, 4, 5}


def test_parcel_trusts_the_stock_when_the_server_is_silent(web):
    browser, page = collector(web)
    browser.site.silent = True
    offer_all(page)
    confirm(page)
    assert parcel(page)["sent"] == 7
    log = page.evaluate("JSON.parse(localStorage['autozf.parcelLog.1.103.777'])")
    assert {x[2] for x in log} == {"checked"}


def test_parcel_stop_button_and_fresh_stock_next_time(web):
    slow = SOURCE.replace("menu: 900,", "menu: 3e6,")  # 0,3 секунды на подарок
    assert slow != SOURCE
    browser, page = collector(web, slow, C_1_1=30, C_2_1=5)
    site = browser.site
    offer_all(page)
    confirm(page)
    page.wait_for_function(
        "(JSON.parse(localStorage['autozf.parcel.1.103.777'] || '{}').sent || 0) > 1"
    )
    shown = page.locator(".parcel").inner_text()
    assert "отправка выполняется" in shown and "Вещь C_1_1" in shown
    assert not page.get_by_label("Ник игрока").is_visible()  # получателя на ходу не сменить
    second = browser.open("/about")  # вторая вкладка второй отправки не начнёт
    second.locator(".pill").click()
    tab(second, "Коллекции")
    assert second.get_by_role("button", name="Отправить всё").count() == 0
    second.get_by_role("button", name="Остановить отправку").click()
    run = parcel(page)
    count = len(sent_things(site))
    assert run["stop"] == "Вы остановили отправку." and run["sent"] == count < 35
    page.wait_for_timeout(700)
    assert len(sent_things(site)) == count
    site.extra["collectionItems"]["C_2_1"] = 1  # пока стояли, вещи ушли по-другому
    page.bring_to_front()
    page.get_by_role("button", name="Отправить всё").click()
    page.get_by_text(f"к отправке: {30 - count + 1}").wait_for()


def test_parcel_asks_again_when_the_number_changed(web):
    browser, page = collector(web)
    offer_all(page)
    browser.site.extra["collectionItems"]["C_1_2"] = 9
    confirm(page)
    page.get_by_text("Количество предметов изменилось").wait_for()
    assert not browser.site.did("sendGift")
    page.get_by_text("к отправке: 15").wait_for()
    page.get_by_role("button", name="Подтвердить отправку").dblclick()
    assert parcel(page)["sent"] == 15 and len(sent_things(browser.site)) == 15


def test_parcel_stops_when_the_game_is_opened_elsewhere_and_waits_for_the_bot(web):
    slow = SOURCE.replace("menu: 900,", "menu: 3e6,")
    browser, page = collector(web, slow, C_1_1=30)
    offer_all(page)
    confirm(page)
    page.wait_for_function(
        "(JSON.parse(localStorage['autozf.parcel.1.103.777'] || '{}').sent || 0) > 1"
    )
    browser.site.steal()
    run = parcel(page)
    assert (
        "другом окне" in run["stop"]
        and run["sent"] == 30 - browser.site.extra["collectionItems"]["C_1_1"]
    )
    page.evaluate("localStorage.setItem('autozf.on', 'true')")
    page.get_by_text("autoZF сейчас играет").wait_for()
    assert page.get_by_role("button", name="Отправить всё").is_disabled()


# Цель «Ходить в гости и копать клады»


def hunt_items():
    """Что встречается у соседей: ящики разных видов, рабочие с мешками, двое из справочника."""
    box = {"type": "pickupBox", "objAnim": ["small"]}
    digger = {"type": "diggerGrave", "objAnim": ["small"]}
    return [
        *festive(),
        {"id": "FAKE_USERS", "type": "fakeUsers", "fakeUsers": ["@[BOT]friend2", "@[BOT]friend1"]},
        {"id": "[BOT]friend1", "name": "Юдо", "level": 10},
        {"id": "[BOT]friend2", "name": "Чудо", "level": 58},
        {"id": "OWN", "name": "Ловушка", "openOnlyByOwner": True, **box},
        {"id": "PRICED", "name": "Закрытый сундук", "openingPrice": [{"item": "@CASH", "count": 5}], **box},
        {"id": "LATER", "name": "Подарок", "openDate": "4102444800000", **box},
        {"id": "CLUB", "name": "Ящик клуба", "openRequirements": [{"type": "groupMemberRequirement"}], **box},
        {"id": "DIGGER", "name": "Кладоискатель", **digger},
        {"id": "FISHER", "name": "Рыбак", "subType": "fisherGrave", **digger},
        {"id": "SHOVEL_EXTRA", "type": "storage", "name": "Супер-лопата"},
    ]  # fmt: skip


BOTS = [f"1.103.b{n}" for n in range(1, 11)] + ["[BOT]friend2", "[BOT]friend1"]
VISITOR = {"gameState", "getInfo", "pick", "remoteDig", "remoteNewYear"}
VISITOR |= {"remoteFertilizeFruitTree", "remoteMonsterPit"}
VISITOR |= {"remoteValentineCollect", "remoteThanksgiving", "remoteFriendTransform"}


def hunt(web, friends=(31,), source=None, run=True, saved=None, **site):
    browser = web(source or with_items(*hunt_items()))
    fake = browser.site
    fake.live, fake.friends, fake.extra = True, list(friends), {"remoteTreasure": []}
    fake.names = {u: f"Сосед{u[-1]}" for u in BOTS} | {f"1.103.{n}": f"Друг{n}" for n in friends}
    for key, value in site.items():
        setattr(fake, key, value)
    page = browser.open(**{"autozf.settings": {"goal": "treasure"}} | (saved or {}))
    if run:
        launch(page)
        wait_state(page, "s.cycles === 1 && s.nextAt")
        assert not fake.paid
        assert {e["action"] for e in fake.events} <= VISITOR
    return fake, page


def hunt_sum(page):
    return page.evaluate("JSON.parse(localStorage['autozf.huntSum.1.103.777'])")


def hunt_log(page, player):
    panel = page.locator(".panel")
    find = panel.get_by_label("Найти игрока в журнале кладов")
    if not find.is_visible():
        panel.locator("summary", has_text="Журнал кладов").click()
    find.fill(player)
    book = panel.locator(".tour", has_text=re.compile("^" + player))
    book.wait_for()
    return book.inner_text()


def visited(site):
    return [e["user"] for e in site.did("gameState") if e["user"] != "1.103.777"]


def test_hunt_visits_characters_then_friends_by_level_once(web):
    levels = {"1.103.31": 4, "1.103.32": 60, "1.103.33": 25}
    site, page = hunt(web, (31, 32, 33), levels=levels, coins=500, cash=9)
    assert visited(site) == [*BOTS, "1.103.32", "1.103.33", "1.103.31"]
    total = hunt_sum(page)
    assert (total["npc"], total["npcAll"], total["mates"], total["matesAll"]) == (12, 12, 3, 3)
    assert total["bad"] == 0 and total["guard"] == 0
    # на обычной ферме: сундук, мешок с подарками, ёлка и четыре места для копки
    assert total["chest"] == 15 and total["other"] == 15 and total["tree"] == 15
    assert total["klads"] == total["used"] == len(site.dug) and total["left"] == 100 - len(site.dug)
    assert len(site.did("remoteNewYear")) == 15 and not site.did("remoteTrickTreating")
    assert (site.coins, site.cash) == (500, 9)
    text = page.locator(".panel .goal").inner_text()
    assert "Посещено персонажей: 12 из 12, друзей: 3 из 3." in text and "Ошибок: 0." in text


def test_hunt_spends_five_spades_each_and_a_hundred_a_day(web):
    friends = range(31, 45)
    rich = {*BOTS, *(f"1.103.{n}" for n in friends)}
    site, page = hunt(web, friends, rich=rich)
    dug = [site.dug.count(u) for u in visited(site)]
    assert dug == [5] * 20 + [0] * 6  # персонажи входят в общие сто
    assert len(site.opened) == 26  # лопаты кончились, а остальное продолжается
    assert hunt_sum(page)["left"] == 0
    assert "дневной лимит лопат исчерпан: 100 из 100" in hunt_log(page, "Друг")


def test_hunt_limits_are_separate(web):
    used = {"trees": [{"user": f"x{n}", "treeId": "1"} for n in range(150)]}
    used["watered"] = [{"user": f"x{n}"} for n in range(20)]
    used["orchards"] = {"1.103.31"}
    site, page = hunt(web, **used)
    assert not site.did("remoteNewYear") and not site.did("remoteFertilizeFruitTree")
    assert len(site.opened) == 13 and site.dug.count("1.103.31") > 0
    text = hunt_log(page, "Друг31")
    assert "суточный лимит исчерпан, сервер засчитал 150 из 150" in text
    assert "дневной лимит исчерпан, сервер засчитал 20 из 20" in text


def test_hunt_waters_friends_up_to_the_limit_but_not_characters(web):
    friends = (31, 32, 33)
    garden = {"1.103.b1", "[BOT]friend1", *(f"1.103.{n}" for n in friends)}
    site, page = hunt(web, friends, orchards=garden, watered=[{"user": f"x{n}"} for n in range(18)])
    assert [e["user"] for e in site.watered[18:]] == ["1.103.31", "1.103.32"]
    assert hunt_sum(page)["water"] == 2 and hunt_sum(page)["lim"]["water"] == [20, 20]


def test_hunt_skips_digging_only_where_the_server_says_so(web):
    site, page = hunt(web, (31, 32, 33), spent_farms={"1.103.31"}, away={"1.103.32"})
    assert "1.103.33" in site.dug and not {"1.103.31", "1.103.32"} & set(site.dug)
    assert {"1.103.31", "1.103.32"} <= site.opened
    assert "сервер сообщил, что кладов у него сегодня больше нет" in hunt_log(page, "Друг31")
    assert "хозяин давно не заходил" in hunt_log(page, "Друг32")


def test_hunt_never_digs_without_the_server_count(web):
    site, page = hunt(web, extra={}, storage={"SHOVEL_EXTRA": 9})
    assert not site.did("remoteDig") and hunt_sum(page)["left"] is None
    assert (
        "сервер не сообщил остаток, поэтому не копаю" in page.locator(".panel .goal").inner_text()
    )


def test_hunt_keeps_bought_spades(web):
    count = [{"user": f"1.103.{n}", "count": 0} for n in range(500, 519)]
    site, page = hunt(
        web, (31, 32), extra={"remoteTreasure": count}, rich={*BOTS}, storage={"SHOVEL_EXTRA": 9}
    )
    assert len(site.dug) == 5 and site.storage["SHOVEL_EXTRA"] == 9
    assert hunt_sum(page)["left"] == 0


def test_hunt_leaves_a_secret_treasure_when_free_spades_are_over(web):
    """В «Обычной игре» на найденный клад идут супер-лопаты, здесь только пять бесплатных."""
    spades, place = {"SHOVEL_EXTRA": 9}, {"1.103.31": (10, 7)}
    site, page = hunt(web, rich={"1.103.31"}, klads=place, storage=spades)
    digs = [e["objId"] for e in site.did("remoteDig")]
    assert (
        site.dug.count("1.103.31") == 5 and digs.count(10) >= 4
    )  # первая копка могла быть по пути
    assert "секретный клад" in hunt_log(page, "Друг31")


def test_hunt_stops_digging_after_three_surprise_refusals(web):
    site, page = hunt(web, (31, 32), refusing={"dig": "SERVER_REMOTE_TREASURE_NO_TRIES"})
    assert len(site.did("remoteDig")) == 3 and not site.dug
    assert len(site.opened) == 14  # остальное не остановилось
    assert hunt_sum(page)["klads"] == 0 and hunt_sum(page)["bad"] == 3


def test_hunt_uses_the_spade_found_in_a_treasure(web):
    site, page = hunt(web, rich={"1.103.31"}, finds=["1.103.31"])
    assert site.dug.count("1.103.31") == 6
    total = hunt_sum(page)  # кладов на один больше, чем потрачено лопат: сводка объясняет почему
    assert total["found"] == 1 and total["klads"] == total["used"] + 1
    assert "Лопат нашлось в кладах: 1" in page.locator(".panel .goal").inner_text()


def test_hunt_leaves_guarded_things_and_says_so(web):
    fest = {"1.103.31": [FakeSite.obj(50, "DIGGER", 30, 9, materials=3)]}
    site, page = hunt(web, guarded={"1.103.31"}, fest=fest)
    assert "1.103.31" not in site.opened and hunt_sum(page)["guard"] == 5
    assert "1.103.31" in site.dug  # сторож бережёт сундуки, а не клады
    assert "Кладоискатель × 3: пропущено, охраняет сторож" in hunt_log(page, "Друг31")


def test_hunt_takes_only_what_a_guest_may_open(web):
    obj = FakeSite.obj
    names = ["OWN", "PRICED", "LATER", "CLUB"]
    shelf = [obj(60 + n, name, 30, 9 + n) for n, name in enumerate(names)]
    shelf += [obj(70, "DIGGER", 40, 9, materials=3), obj(71, "FISHER", 45, 9, materials=2)]
    site, page = hunt(web, fest={"1.103.31": shelf}, stolen={1})
    taken = [e["objId"] for e in site.did("pick") if e.get("objId", 0) >= 50]
    assert sorted(taken) == [70, 70, 70, 71, 71]
    total = hunt_sum(page)
    assert total["bag"] == 3 and total["other"] == 13 + 2 and total["chest"] == 0
    assert total["bad"] == 0  # чужой успел раньше: это не ошибка
    text = hunt_log(page, "Друг31")
    assert "Ловушка: пропущено, открывает только хозяин" in text
    assert "Закрытый сундук: пропущено, открывается за плату" in text
    assert "Подарок: пропущено, откроется 01.01.2100" in text
    assert "Ящик клуба: пропущено, для открытия есть особое условие" in text
    assert "уже забрал другой игрок" in text and "SERVER_PICKUPBOX_STOLEN" in text


@pytest.mark.parametrize(
    ("state", "depth", "extra", "digs"),
    [
        ("DIGGING", 99, {}, 1),
        ("DIGGING", 100, {}, 0),
        ("DIGGING", 250, {}, 0),
        ("BURIED", 7, {}, 0),
        ("READY_FOR_DIG", 0, {}, 0),
        ("DIGGING", 7, {"endDate": -1}, 0),
    ],
)
def test_hunt_digs_a_pit_only_while_it_is_free(web, state, depth, extra, digs):
    pit = {"state": state, "users": [{"user": "x", "depth": depth}], **extra}
    site, page = hunt(web, pit_owners={"1.103.31"}, pit=pit)
    sent = site.did("remoteMonsterPit")
    assert len(sent) == digs == hunt_sum(page)["pit"]
    assert {e["itemId"] for e in sent} <= {"MONSTER_PIT_1_INSTRUMENT_PACK_DEFAULT"}
    assert f"Яма, выкопано {depth} м" in hunt_log(page, "Друг31")


def test_hunt_counts_only_what_the_server_confirmed(web):
    site, page = hunt(web, stubborn={"remoteNewYear"})
    total = hunt_sum(page)
    assert site.did("remoteNewYear") and total["tree"] == 0 and total["bad"] >= 1
    assert "сервер не засчитал" in hunt_log(page, "Друг31")


def test_hunt_journal_has_names_and_the_common_log_has_none(web):
    _, page = hunt(web)
    text = hunt_log(page, "Чудо")
    assert "Чудо, персонаж, уровень 58" in text and "добыча: монеты" in text
    assert "Копка, " in text and "Лопаты: осталось здесь " in text
    common = " ".join(line["text"] for line in state(page)["log"])
    assert "Посещено персонажей: 12 из 12" in common
    assert (
        "Друг31" not in common
        and "Чудо" not in common.replace("Чудо-ел", "")
        and "1.103." not in common
    )


def test_hunt_goes_once_a_day_and_does_not_share_the_date_with_guests(web):
    site, page = hunt(web)
    left = page.evaluate("JSON.parse(localStorage['autozf.state']).nextAt - Date.now()")
    assert 23.9 * HOUR < left <= 24 * HOUR
    keys = page.evaluate("Object.keys(localStorage).filter((k) => /walkAt|huntAt/.test(k))")
    assert keys == ["autozf.huntAt.1.103.777"] or page.evaluate(
        "localStorage['autozf.walkAt.1.103.777']"
    ) in ("0", None)
    seen = len(visited(site))
    page.locator(".panel").get_by_role("button", name="Обойти сейчас").click()
    wait_state(page, "s.cycles === 2 && s.nextAt")
    assert len(visited(site)) == seen  # сегодня уже у всех были
    assert "сегодня все персонажи и друзья уже обойдены" in skipped(page, "сегодня")


def test_hunt_continues_with_those_not_visited_yet(web):
    from autozf.memory import game_day

    done = {u: {"n": "", "l": 0, "t": 0, "rows": []} for u in [*BOTS[:11], "1.103.31"]}
    done["1.103.33"] = {"n": "", "l": 1, "t": 0, "rows": [], "part": True, "fail": 1}
    log = {"autozf.hunt.1.103.777": {"day": game_day(), "at": 0, "by": done}}
    site, page = hunt(web, (31, 32, 33), saved=log)
    assert sorted(visited(site)) == ["1.103.32", "1.103.33", "[BOT]friend1"]
    assert hunt_sum(page)["npc"] == 12 and hunt_sum(page)["mates"] == 3


def test_hunt_names_a_farm_that_did_not_open(web):
    site, page = hunt(web, (31, 32), silent={"1.103.31"})
    assert hunt_sum(page)["bad"] == 1 and "1.103.32" in site.opened
    assert "сервер не прислал ферму" in hunt_log(page, "Друг31")
    left = page.evaluate("JSON.parse(localStorage['autozf.state']).nextAt - Date.now()")
    assert left <= HOUR / 4  # за ним вернёмся скоро, а не завтра


def test_priced_chest_is_not_opened_in_the_usual_game(web):
    browser = web(with_items(*hunt_items()))
    site = browser.site
    site.friends, site.fest = [31], {"1.103.31": [site.obj(61, "PRICED", 30, 9)]}
    page = browser.open()
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert "1.103.31" in site.opened and 61 not in [e.get("objId") for e in site.did("pick")]


# Максимально аккуратный режим


CAREFUL = "Максимально аккуратный режим"
QUIET = {"autozf.guests.1.103.777": busy_day()}  # у друзей сегодня уже были: круг короткий


def log_of(page):
    return [line["text"] for line in state(page)["log"]]


def saved(page, key):
    return page.evaluate(f"JSON.parse(localStorage.getItem('autozf.{key}'))")


def wait_halt(page):
    """Дождаться полной остановки. Запуск сам пишет в autozf.halt null, поэтому строки в хранилище мало."""
    page.wait_for_function("!!JSON.parse(localStorage.getItem('autozf.halt') || 'null')")
    wait_state(page, "!s.active")


def calls(site):
    """Сколько запросов ушло в игру и на страницы сайта. Невидимая страница версии и свои заходы не в счёт."""
    return len([p for p in site.paths if p not in ("/about", "/plain", "/")])


def stays_silent(page, site, ms=1500):
    before = calls(site)
    page.wait_for_timeout(ms)
    assert calls(site) == before


def watch(page, slow=60):
    """Записать начало и конец каждого запроса страницы вместе с телом ответа."""
    page.add_init_script(WATCH.replace("SLOW", str(slow)))
    page.reload()


WATCH = """
  const plain = fetch;
  window.fetch = async (url, o) => {
    const at = Date.now(), r = await plain(url, o), body = await r.arrayBuffer();
    await new Promise((done) => setTimeout(done, String(url).includes('q=Lev') ? 500 : SLOW));
    const list = JSON.parse(localStorage.getItem('spans') || '[]');
    const d = o && o.body ? JSON.parse(new URLSearchParams(o.body).get('data') || '{}') : {};
    list.push([at, Date.now(), String(url), (d.events || []).map((e) => e.action)]);
    localStorage.setItem('spans', JSON.stringify(list));
    const copy = new Response(body, { status: r.status, headers: r.headers });
    Object.defineProperty(copy, 'url', { value: r.url });
    Object.defineProperty(copy, 'redirected', { value: r.redirected });
    return copy;
  };
"""


def spans(page):
    return sorted(page.evaluate("JSON.parse(localStorage.getItem('spans') || '[]')"))


def test_careful_is_on_for_everyone_and_survives_a_restart(web):
    for stored in ({"autozf.settings": {"turbo": True, "speed": "x2"}}, {}):  # давний игрок, новый
        browser = web()
        page = browser.open(allowed=bool(stored), **stored)
        page.locator(".pill").click()
        home = page.locator(".panel .home")
        assert f"{CAREFUL}: включён" in home.inner_text()
        tab(page, "Что делать")
        careful, turbo = page.locator("input[name=careful]"), page.locator("input[name=turbo]")
        speed = page.locator("select[name=speed]")
        assert careful.is_checked() and not turbo.is_checked() and speed.input_value() == "real"
        assert turbo.is_disabled() and speed.is_disabled()
        text = page.locator("label", has=careful).inner_text()
        assert CAREFUL in text and (
            "При включении бот работает с пониженной интенсивностью, без турборежима, параллельных "
            "игровых действий и чрезмерной нагрузки на игровой сервер. Приоритет — безопасность "
            "аккаунта, а не скорость выполнения задач."
        ) in re.sub(r"\s+", " ", text)
        careful.uncheck()
        assert turbo.is_enabled() and speed.is_enabled()
        turbo.check()
        page.reload()
        page.locator(".pill").click()
        assert f"{CAREFUL}: выключен" in home.inner_text() and "«Турбо»" in home.inner_text()
        tab(page, "Что делать")
        assert not careful.is_checked() and turbo.is_checked()
        careful.check()  # ускорения снимаются сами и не возвращаются
        assert not turbo.is_checked() and turbo.is_disabled()
        assert "turbo" not in saved(page, "settings")
        page.locator("[data-preset=farm]").click()  # набор говорит, что делать, а не как быстро
        assert careful.is_checked()
        page.reload()
        page.locator(".pill").click()
        tab(page, "Что делать")
        assert careful.is_checked() and not turbo.is_checked()


@pytest.mark.parametrize("fast", [{"turbo": True}, {"speed": "x2"}, {"turbo": True, "speed": "x2"}])
def test_careful_ignores_saved_speedups(web, fast):
    page = timed(web, "const SPEED = { real: 0.1, x2: 0.001 };", fast)
    page.wait_for_function("[1, 2].every((n) => sent.some(([, a]) => a.includes(`dig${n}`)))")
    sent = page.evaluate("sent")
    assert all(len(names) <= 1 for _, names in sent)
    at = {name: when for when, names in sent for name in names}
    assert at["dig1"] - at["pick1"] >= 145
    assert any("ускорение выключено" in line for line in log_of(page))
    assert not {"turbo", "speed"} & set(saved(page, "settings"))


def test_careful_pause_starts_after_the_answer(web):
    source = SOURCE.replace(SPEEDS, "const SPEED = { real: 1e-4, x2: 1e-5 };")
    source = source.replace("const CALM_PACE = 1000;", "const CALM_PACE = 200;")
    browser = web(source, False)
    page = browser.open("/about", **QUIET)
    watch(page)
    launch(page)
    page.wait_for_function("JSON.parse(localStorage.getItem('spans') || '[]').length > 12")
    list1 = spans(page)
    assert min(b[0] - a[1] for a, b in pairwise(list1)) >= 190


def test_careful_real_pause_is_a_second(web):
    browser = web(fast=False)
    page = browser.open("/about", **QUIET)
    watch(page)
    launch(page)
    page.wait_for_function("JSON.parse(localStorage.getItem('spans') || '[]').length > 5")
    assert min(b[0] - a[1] for a, b in pairwise(spans(page))) >= 980


def search_beside(browser, page):
    """Долгий поиск игрока в соседней вкладке, и во время него запуск бота в этой."""
    browser.site.people = [LEV] * 20  # десять страниц
    second = browser.open("/wiki")
    watch(second, 5)  # медленный только сам поиск: играть может любая из двух вкладок
    second.locator(".pill").click()
    tab(second, "Коллекции")
    page.bring_to_front()
    page.locator(".pill").click()
    find_player(second)
    page.locator(".panel .big").click()


@pytest.mark.parametrize("careful", [True, False])
def test_requests_never_overlap_even_from_two_tabs(web, careful):
    """Ферма, заявки в друзья и поиск игроков из соседней вкладки идут через одну очередь."""
    browser = web(brisk(with_items()))
    stored = {"careful": careful, "invite": True}
    page = browser.open("/about", **{"autozf.settings": stored})
    watch(page, 5)
    search_beside(browser, page)
    page.wait_for_function(  # на медленной машине круг вместе с поиском идёт дольше обычного
        "JSON.parse(localStorage.getItem('autozf.state')).cycles === 1", timeout=60_000
    )
    list1 = spans(page)
    kinds = ["search" if "q=Lev" in x[2] else "bot" for x in list1]
    assert len(list1) > 40 and "bot" in kinds[: len(kinds) - kinds[::-1].index("search")]
    assert all(b[0] >= a[1] - 1 for a, b in pairwise(list1))


def test_careful_friends_wait_for_the_end_of_the_round(web):
    """Круг здесь длится дольше пяти секунд: столько поток заявок ждёт, пока откроется игра."""
    browser = web()
    chosen = {"goal": "treasure", "invite": True, "accept": False}
    page = browser.open("/about", **{"autozf.settings": chosen})
    watch(page, 170)
    launch(page)
    page.wait_for_function(
        r"JSON.parse(localStorage.getItem('spans') || '[]').some((x) => /\/(add|friend)$/.test(x[2]))",
        timeout=40_000,
    )
    list1 = spans(page)
    games = [x for x in list1 if x[2].endswith("/zombiesp/go")]
    first = next(x for x in list1 if x[2].startswith("/players"))
    assert games[-1][0] - games[0][0] > 6000
    assert first[0] > games[-1][1] and state(page)["cycles"] == 1
    left = saved(page, "friendNext") - page.evaluate("Date.now()")
    assert left > 5000  # не чаще восьми в минуту


@pytest.mark.parametrize("careful, least, most", [(True, 15, 15), (False, 1, 2)])
def test_careful_round_is_not_sooner_than_in_fifteen_minutes(web, careful, least, most):
    browser = web()
    site = browser.site
    site.objects.append(site.obj(90, "P_1", 44, 0, jobFinishTime=120_000))  # созреет через 2 минуты
    page = browser.open(**{"autozf.settings": {"careful": careful, "goal": "helper"}} | QUIET)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    left = (state(page)["nextAt"] - page.evaluate("Date.now()")) / 60e3
    assert least - 0.1 < left <= most + 0.1
    if careful:
        assert any("круги идут не чаще раза в 15 минут" in line for line in log_of(page))


@pytest.mark.parametrize("goal", GOAL_NAMES)
def test_careful_works_in_every_goal(web, goal):
    source = with_items(*hunt_items(), *crew_items())
    _, page = hunt(web, (31, 32), source, run=False)
    page.evaluate(
        "(goal) => localStorage.setItem('autozf.settings', JSON.stringify({ goal, turbo: true }))",
        goal,
    )
    watch(page, 1)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert any(line.startswith(f"{CAREFUL}: ВКЛЮЧЁН") for line in log_of(page))
    list1 = spans(page)
    # одно действие в запросе; вместе только то, что и в игре принимают одной кнопкой
    together = {"applyGift", "applyNewYearGift", "trick"}
    assert all(len([a for a in x[3] if a != "pick"]) <= 1 or set(x[3]) <= together for x in list1)
    assert all(b[0] >= a[1] - 1 for a, b in pairwise(list1))
    left = state(page)["nextAt"] - page.evaluate("Date.now()")
    assert left > 14 * 60e3


def test_careful_off_is_the_former_mode(web):
    browser = web()
    page = browser.open(**{"autozf.settings": {"careful": False}} | QUIET)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert any(f"{CAREFUL}: ВЫКЛЮЧЕН, скорость: реалистичная" in line for line in log_of(page))
    assert state(page)["nextAt"] - page.evaluate("Date.now()") <= 15 * 60e3


def reply(**fields):
    return lambda url, data: {"json": {"cmd": "EVT", "id": "1", **fields}} if data else None


def status(code, body="", **headers):
    return lambda url, data: {"status": code, "body": body, "headers": headers} if data else None


ALARMS = {
    "too many requests": (status(429, **{"Retry-After": "600"}), "код 429) и просит подождать 10 мин"),
    "forbidden": (status(403), "код 403"),
    "captcha": (status(200, '<div class="g-recaptcha"></div>'), "вы не робот"),
    "captcha behind an error": (status(503, "<script src=/challenge-platform/x></script>"), "вы не робот"),
    "ban event": (reply(events=[{"type": "user", "action": "ban", "msg": "до 1 января"}]), "аккаунт заблокирован: «до 1 января»"),
    "banned": (reply(state={"banned": True}), "аккаунт заблокирован"),
    "ban message": (reply(state={"banMsg": "за бота"}), "аккаунт заблокирован: «за бота»"),
    "redirect": ((lambda url, data: {"json": {"cmd": "REDIRECT"}} if data else None), "по другому адресу"),
}  # fmt: skip


@pytest.mark.parametrize("careful", [True, False])
@pytest.mark.parametrize("alarm", ALARMS)
def test_serious_warning_stops_everything_until_the_player_decides(web, alarm, careful):
    answer, text = ALARMS[alarm]
    browser = web()
    site = browser.site
    site.failing = answer
    page = browser.open(
        "/about", **{"autozf.settings": {"careful": careful, "invite": True}} | QUIET
    )
    launch(page)
    wait_halt(page)
    assert saved(page, "on") is False and text in saved(page, "halt")["why"]
    assert len([p for p in site.paths if p == "/zombiesp/go"]) == 1  # повторов нет
    stays_silent(page, site)
    page.reload()  # перезагрузка ничего не снимает
    page.locator(".pill", has_text="нужно внимание").click()
    note = page.locator(".panel .note:not(.rules)")
    assert text in note.inner_text() and "нажмёте «Запустить»" in note.inner_text()
    assert "Остановлен для безопасности" in page.locator(".panel h2").inner_text()
    assert page.title().startswith("⚠ autoZF остановлен")
    stays_silent(page, site)
    tab(page, "Действия")
    page.locator(".panel").get_by_role(
        "button", name="Один круг"
    ).click()  # и отдельной кнопкой нельзя
    stays_silent(page, site, 700)
    assert len([line for line in log_of(page) if "Защита сработала" in line]) == 1
    site.failing = None
    page.locator(".panel .big").click()  # решение человека
    wait_state(page, "s.cycles === 1")
    assert saved(page, "halt") is None and not page.title().startswith("⚠")


def test_stop_reaches_the_other_tab(web):
    """Запрет получила вкладка с поиском игроков, а останавливается та, где идёт работа."""
    browser = web()
    site = browser.site
    page = browser.open("/about", **QUIET)
    playing = lambda: "/zombiesp/go" in site.paths
    site.failing = lambda url, data: {"status": 403} if "q=" in url and playing() else None
    search_beside(browser, page)
    wait_halt(page)
    assert saved(page, "on") is False and "код 403" in saved(page, "halt")["why"]
    stays_silent(page, site)


def test_ban_notice_instead_of_the_game_is_not_a_missing_login(web):
    browser = web()
    note = "<main><h1>Аккаунт заблокирован</h1><p>До 1 января за нарушение правил.</p></main>"
    browser.site.failing = lambda url, data: {"content_type": "text/html; charset=utf-8", "body": note} if url.endswith("/play") else None  # fmt: skip
    page = browser.open("/about", **QUIET)
    launch(page)
    wait_halt(page)
    assert "заблокировал аккаунт" in saved(page, "halt")["why"]
    assert "/zombiesp/go" not in browser.site.paths


@pytest.mark.parametrize("careful, tries", [(True, 1), (False, 3)])
def test_unknown_server_error_stops_the_bot(web, careful, tries):
    browser = web()
    browser.site.failing = reply(cmd="ERR", msg="SERVER_SOMETHING_NEW")
    page = browser.open("/about", **{"autozf.settings": {"careful": careful}} | QUIET)
    launch(page)
    for n in range(1, tries):
        wait_state(page, f"s.nextAt && s.log.filter((x) => x.bad).length === {n}")
        page.get_by_role("button", name="Продолжить сейчас").click()
    wait_halt(page)
    assert "SERVER_SOMETHING_NEW" in saved(page, "halt")["why"]
    assert len([p for p in browser.site.paths if p == "/zombiesp/go"]) == tries


def test_words_from_the_game_stop_the_careful_bot_but_stay_out_of_the_common_log(web):
    browser = web()
    site = browser.site
    real = site.event
    warning = {"type": "alert", "msg": "Вася, мы заметили автоматическую игру"}
    site.event = lambda e: warning if e["action"] == "dig" else real(e)
    page = browser.open("/about", **QUIET)
    launch(page)
    wait_halt(page)
    assert "мы заметили автоматическую игру" in saved(page, "halt")["why"]
    assert "Вася" not in " ".join(log_of(page)), log_of(page)


@pytest.mark.parametrize(
    "careful, waits, most", [(True, [5, 15, 30, 60], 5), (False, [1, 2, 3, 4], 20)]
)
def test_temporary_errors_wait_longer_each_time_and_then_stop(web, careful, waits, most):
    browser = web()
    browser.site.failing = status(502)
    page = browser.open("/about", **{"autozf.settings": {"careful": careful}} | QUIET)
    launch(page)
    for n in range(1, most):
        wait_state(page, f"s.nextAt && s.log.filter((x) => x.bad).length === {n}")
        if n <= len(waits):
            left = (state(page)["nextAt"] - page.evaluate("Date.now()")) / 60e3
            assert waits[n - 1] - 0.2 < left <= waits[n - 1]
        page.get_by_role("button", name="Продолжить сейчас").click()
    wait_halt(page)
    assert f"Ошибок подряд: {most}" in saved(page, "halt")["why"]


def test_retry_after_is_respected(web):
    browser = web()
    browser.site.failing = status(503, **{"Retry-After": "7200"})
    page = browser.open("/about", **QUIET)
    launch(page)
    wait_state(page, "s.nextAt")
    assert 119 * 60e3 < state(page)["nextAt"] - page.evaluate("Date.now()") <= 120 * 60e3


def test_maintenance_is_waited_out(web):
    browser = web()
    browser.site.failing = lambda url, data: {"json": {"status": "maintenance"}} if data else None
    page = browser.open("/about", **QUIET)
    launch(page)
    wait_state(page, "s.trouble === 'maint' && s.nextAt")
    assert 29 * 60e3 < state(page)["nextAt"] - page.evaluate("Date.now()") <= 30 * 60e3
    browser.site.failing = None
    page.get_by_role("button", name="Продолжить сейчас").click()
    wait_state(page, "s.cycles === 1 && !s.trouble")


def test_careful_checks_the_login_three_times_only(web):
    browser = web()
    browser.site.logged_in = False
    page = browser.open("/about")
    launch(page)
    for n in (1, 2):
        wait_state(page, f"s.nextAt && s.log.filter((x) => x.bad).length === {n}")
        page.get_by_role("button", name="Продолжить сейчас").click()
    wait_halt(page)
    assert "Войдите сами" in saved(page, "halt")["why"]
    assert page.locator(".panel .note a[href='/login']").is_visible()
    assert browser.site.paths.count("/play") == 3


def test_careful_does_not_repeat_a_refused_action(web):
    browser = web()
    site = browser.site
    real = site.event

    def event(e):
        if e["action"] != "buy":
            return real(e)
        site.events.append(e)
        return {"id": e["id"], "type": "alert", "msg": "SERVER_NOT_NOW"}

    site.event, site.coins = event, 50_000
    page = browser.open("/about", **QUIET)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(site.did("buy")) == 3
    told = [line for line in log_of(page) if "повтор отменён" in line]
    assert len(told) == 1 and "SERVER_NOT_NOW" in told[0]


def test_careful_stops_giving_when_nothing_is_counted(web):
    browser = web(with_items(*festive()))
    site = browser.site
    site.friends, site.stubborn = list(range(31, 91)), {"remoteTrickTreating"}
    page = browser.open(**{"autozf.settings": {"goal": "guests"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len(site.did("remoteTrickTreating")) == 20
    assert any("не засчитал ни одного" in line for line in log_of(page))
    assert state(page)["nextAt"] - page.evaluate("Date.now()") > 23 * HOUR


def test_careful_checks_gifts_every_twenty(web):
    for careful, checks in ((True, 3), (False, 2)):
        browser = web(with_items(*festive()))
        browser.site.friends = list(range(31, 81))
        page = browser.open(**{"autozf.settings": {"goal": "guests", "careful": careful}})
        launch(page)
        wait_state(page, "s.cycles === 1 && s.nextAt")
        home = [e for e in browser.site.did("gameState") if e["user"] == "1.103.777"]
        assert len(browser.site.packs) == 50 and len(home) == checks + 1  # и возвращение домой


def test_careful_waits_an_hour_after_too_often(web):
    browser = web()
    browser.site.refuse = "Слишком часто. Подождите минуту и попробуйте снова."
    page = browser.open("/about", **{"autozf.settings": {"invite": True, "accept": False}} | QUIET)
    launch(page)
    page.wait_for_function("Number(localStorage['autozf.friendNext'] || 0) - Date.now() > 3e6")
    page.wait_for_timeout(700)
    assert len(browser.site.posts) == 1


def test_parcel_is_refused_while_stopped(web):
    browser, page = collector(web)
    find_player(page)
    page.get_by_role("button", name="Отправить всё").wait_for()
    page.evaluate("localStorage.setItem('autozf.halt', JSON.stringify({ t: 1, why: 'Причина.' }))")
    before = calls(browser.site)
    page.get_by_role("button", name="Отправить всё").click()
    page.get_by_text("снимите остановку там").wait_for()
    assert calls(browser.site) == before


def fest_hunt():
    obj = FakeSite.obj
    return {
        "1.103.31": [
            obj(30, "LOVE", 20, 20, count=5),
            obj(32, "TABLE", 24, 20, usedPlatesCount=1),
            obj(33, "TABLE", 26, 20, usedPlatesCount=0),
            obj(34, "ICE", 28, 20),
            obj(35, "ICE", 30, 20, transformed=True),
        ],
        "1.103.32": [
            obj(30, "LOVE", 20, 20, count=0),
            obj(31, "CLOTH", 22, 20, usedPlatesCount=0),
            obj(32, "TABLE", 24, 20, usedPlatesCount=2),
            obj(34, "ICE", 28, 20),
        ],
        "1.103.33": [obj(30, "LOVE", 20, 20, count=5), obj(32, "TABLE", 24, 20), obj(34, "ICE", 28, 20)],
    }  # fmt: skip


def test_hunt_takes_cones_tables_and_traps(web):
    source = with_items(*hunt_items(), *fest_items())
    site, page = hunt(web, (31, 32, 33), source, fest=fest_hunt(), tables=[{"user": "1.103.33"}])
    assert [c["user"] for c in site.cones] == ["1.103.31", "1.103.33"]
    gifts = site.did("remoteThanksgiving")
    assert [(e["objId"], e["itemId"]) for e in gifts] == [(32, "BOX_GIFT")]
    assert [e["objId"] for e in site.did("remoteFriendTransform")] == [34] * 3
    total = hunt_sum(page)
    assert (total["cone"], total["table"], total["trap"]) == (2, 1, 3) and total["bad"] == 0
    assert total["lim"]["cone"][1] == 300 and total["lim"]["trap"][1] == 50
    assert total["lim"]["table"] == [2, 100]
    text = hunt_log(page, "Друг32")
    assert "на ней сейчас ничего нет" in text and "все места заняты" in text
    assert "бесплатного подарка для него нет" in text
    assert "уже сработало" in hunt_log(page, "Друг31")
    assert not site.did("remoteTrickTreating")  # ивентовые башни остались за «Ходить в гости»
    # всё у одного игрока за один визит
    assert visited(site).count("1.103.31") == 1


def test_hunt_limits_of_cones_tables_and_traps_are_separate(web):
    source = with_items(*hunt_items(), *fest_items())
    used = [{"user": f"x{n}", "count": 0} for n in range(300)]
    extra = {"remoteTreasure": [], "friendsTransformCount": 49}
    site, page = hunt(web, (31, 32, 33), source, fest=fest_hunt(), cones=used, extra=extra)
    assert not site.did("remoteValentineCollect") and len(site.did("remoteThanksgiving")) == 2
    assert len(site.did("remoteFriendTransform")) == 1 and len(site.opened) == 15
    assert "сервер засчитал 300 из 300" in hunt_log(page, "Друг31")
    assert "дневной лимит исчерпан: 50 из 50" in hunt_log(page, "Друг33")


def test_hunt_trusts_the_server_about_the_trap_limit(web):
    source = with_items(*hunt_items(), *fest_items())
    site, page = hunt(web, (31, 32, 33), source, fest=fest_hunt(), refusing={"trap": "SERVER_FRIEND_TRANSFORM_LIMIT_REACHED"})  # fmt: skip
    assert len(site.did("remoteFriendTransform")) == 1 and hunt_sum(page)["trap"] == 0


def test_hunt_names_the_sweeper_who_guards_the_traps(web):
    source = with_items(*hunt_items(), *fest_items())
    site, page = hunt(web, (31,), source, fest=fest_hunt(), refusing={"trap": "SWEEPER_GUARD_SERVER"})  # fmt: skip
    assert site.did("remoteFriendTransform") and hunt_sum(page)["trap"] == 0
    assert "ловушки охраняет Дворник" in hunt_log(page, "Друг31")


# ---------------------------------------------------------------- зомбаксы (просьба 25.12.2026: исключить все возможности траты)


def again(page):
    """Остановить и запустить снова, не перезагружая страницу."""
    page.locator(".panel .big").click()
    wait_state(page, "!s.active")
    page.locator(".panel .big").click()


CASH3 = {"item": "@CASH", "count": 3}
PAID = {
    "chest": ("item('pick', { objId: 50 })", {"id": "X", "type": "pickupBox", "openingPrice": [CASH3]}),
    "dig": ("item('dig', { objId: 50 })", {"id": "X", "type": "seed", "buyCash": 9, "harvestTime": 9}),
    "buy": ("item('buy', { objId: 51, itemId: 'X', x: 9, y: 9 })", {"id": "X", "type": "decoration", "buyCash": 9}),
    "buy_both": ("item('buy', { objId: 51, itemId: 'X', x: 9, y: 9 })", {"id": "X", "type": "decoration", "buyCash": 9, "buyCoins": 9}),
    "buy_early": ("item('buy', { objId: 51, itemId: 'X', x: 9, y: 9 })", {"id": "X", "type": "decoration", "buyCoins": 9, "openCash": 4, "level": 9}),
    "buy_unknown": ("item('buy', { objId: 51, itemId: 'NEW', x: 9, y: 9 })", {"id": "X", "type": "decoration"}),
    "craft": ("item('craft', { objId: 50, itemId: '7' })", {"id": "X", "type": "building", "crafts": [{"id": "7", "level": 0, "result": "@CR_44", "materials": [CASH3]}]}),
    "upgrade": ("item('upgrade', { objId: 50 })", {"id": "X", "type": "building", "upgrades": [{"materials": [CASH3]}]}),
    "cook": ("item('cook', { objId: 50, itemId: 'X' })", {"id": "X", "type": "recipe", "result": "@CR_44", "ingridients": [CASH3]}),
    "game": ("{ type: 'game', action: 'play', objId: 50, extraId: 'g' }", {"id": "X", "type": "building", "games": [{"id": "g", "type": "roulette", "replayCost": CASH3}]}),
    "clothes": ("{ type: 'settings', action: 'setPlayerSettings', playerSettings: { hatId: 'X' } }", {"id": "X", "type": "clothes", "hat": True, "buyCash": 9}),
    "gift": ("{ type: 'gift', action: 'sendGift', gift: { item: '@X', count: 1, user: '1.103.b1', msg: '' } }", {"id": "X", "type": "storage", "buyCash": 2}),
    "fertilizer": ("item('fertilize', { objId: 1, itemId: 'X' })", {"id": "X", "type": "fertilizer", "buyCash": 2}),
    "wands": ("{ type: 'chop', action: 'chop', instruments: { X: 1 }, objId: 5 }", {"id": "X", "type": "storage", "buyCash": 2}),
    "knock": ("item('remoteTrickTreating', { objId: 7, itemId: 'PACK_PAID' })", {"id": "X", "type": "storage"}),
    "skip": ("item('skipWait', { objId: 50 })", {"id": "X", "type": "storage"}),
}  # fmt: skip


@pytest.mark.parametrize("way", PAID)
def test_nothing_that_may_cost_zombucks_is_sent(web, way):
    """Каждый способ, которым игра берёт зомбаксы: даже попав в план, действие не уходит на сервер."""
    event, row = PAID[way]
    source = with_items({"name": "Ловушка", "objAnim": ["small"]} | row).replace(
        "    if (ordinary()) setsNote(swaps);\n", f"    ev.push({event}, item('sell', {{ itemId: 'CR_44', count: 1 }}));\n", 1)  # fmt: skip
    assert "itemId: 'CR_44', count: 1 }));" in source
    browser = web(source)
    site = browser.site
    site.storage["CR_44"] = 50
    site.objects.append(site.obj(50, "X", 50, 50, level=0, jobFinishTime=9_000_000))
    page = browser.open(**{"autozf.settings": {"upgrade": False, "craft": False, "craftSell": False}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [
        e for e in site.did("sell") if e.get("itemId") == "CR_44"
    ]  # обычное действие рядом ушло
    name = re.search(r"action: '(\w+)'|item\('(\w+)'", event)
    action = name.group(1) or name.group(2)
    marks = {50, "X", "NEW", "@X", "PACK_PAID"}
    for e in site.did(action):
        assert not marks & {e.get("objId"), e.get("itemId"), (e.get("gift") or {}).get("item")}, e
        assert action not in ("chop", "setPlayerSettings", "skipWait")
    assert site.cash == 7


def test_gift_is_never_bought_in_the_shop(web):
    """Чего нет на складе, игра тем же действием покупает в магазине: второй подарок из одной вещи не уходит."""
    gift = PAID["gift"][0]
    source = with_items(thing("X") | {"buyCash": 2}).replace(
        "    if (ordinary()) setsNote(swaps);\n", f"    ev.push({gift}, {gift});\n", 1
    )
    browser = web(source)
    site = browser.site
    site.storage |= {"X": 1, "GIFT": 5}  # поддельный сервер списывает подарок с GIFT
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert len([e for e in site.did("sendGift") if e["gift"]["item"] == "@X"]) == 1


def test_every_action_has_its_own_zombuck_check():
    """Новое действие без ответа на вопрос «сколько это стоит» не пройдёт ни проверку, ни тесты."""
    names = lambda text: set(re.findall(r"'(\w+)'", text))
    allowed = names(re.search(r"const ALLOWED = new Set\(\[(.*?)\]\)", SOURCE).group(1))
    gratis = names(re.search(r"const GRATIS = new Set\(\[(.*?)\]\)", SOURCE).group(1))
    priced = re.search(r"const PRICED = \{(.*?)\n  \};", SOURCE, re.DOTALL).group(1)
    priced = set(re.findall(r"(\w+): \(e", priced))
    assert allowed == gratis | priced and not gratis & priced


@pytest.mark.parametrize("turbo", [False, True])
def test_new_price_costs_one_piece_at_most(web, turbo):
    """Семена вдруг стали стоить зомбаксов: бот купил одно, увидел остаток и остановился."""
    browser = web()
    site = browser.site
    site.surprise = {"P_1": 1}
    page = browser.open(**{"autozf.settings": {"careful": not turbo, "turbo": turbo}, "autozf.guests.1.103.777": busy_day()})  # fmt: skip
    launch(page)
    wait_halt(page)
    assert len([e for e in site.did("buy") if e["itemId"] == "P_1"]) == 1 and site.cash == 6
    why = saved(page, "halt")["why"]
    assert "было 7, стало 6" in why and "buy Клевер" in why


def test_spending_by_the_player_does_not_stop_the_bot(web):
    """Игрок сам зашёл в игру и что-то купил: ключ сессии тот же, но бот тут ни при чём."""
    browser = web()
    page, site = browser.open(**{"autozf.guests.1.103.777": busy_day()}), browser.site
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    site.steal()
    site.cash = 2
    again(page)
    wait_state(
        page, "s.cycles === 1 && s.nextAt && !s.trouble"
    )  # новый запуск считает круги заново
    assert any(
        "пока autoZF не был в игре: было 7, стало 2" in e["text"] for e in state(page)["log"]
    )
    assert not saved(page, "halt")


@pytest.mark.parametrize("why", ["maintenance", "hash"])
def test_prices_are_read_again_when_they_may_have_changed(web, why):
    browser = web()
    site = browser.site
    site.items_hash = "aaa"
    page = browser.open("/about", **QUIET)
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert site.paths.count("/zombiesp/items") == 1
    if why == "maintenance":
        site.failing = lambda url, data: {"json": {"status": "maintenance"}} if data else None
        again(page)
        wait_state(page, "s.trouble === 'maint' && s.nextAt")
        site.failing = None
        page.get_by_role("button", name="Продолжить сейчас").click()
        wait_state(page, "s.cycles === 1 && !s.trouble")
    else:
        site.items_hash = "bbb"
        page.reload()
        wait_state(page, "s.cycles === 2 && !s.trouble")
    assert site.paths.count("/zombiesp/items") == 2


def love_island_items():
    return [
        *workers(),
        {
            "id": "PIER_LOVE",
            "type": "pier",
            "name": "На остров Любви",
            "objAnim": ["small"],
            "travels": [{"id": 0, "location": "isle_01", "level": 2}],
        },
        {"id": "isle_01", "type": "location", "name": "Остров Любви", "mapFile": "world"},
    ]


def test_clear_island_menu_shows_open_and_blocks_closed(web):
    extra = [
        *love_island_items(),
        {
            "id": "PIER_SAND",
            "type": "pier",
            "name": "Пристань Песочная",
            "objAnim": ["small"],
            "travels": [{"id": 0, "location": "isle_sand", "level": 2}],
        },
        {"id": "isle_sand", "type": "location", "name": "Песочный", "mapFile": "world"},
        {
            "id": "PIER_PAID",
            "type": "pier",
            "name": "Автобус",
            "objAnim": ["small"],
            "travels": [
                {
                    "id": 0,
                    "location": "isle_paid",
                    "level": 1,
                    "materials": [{"item": "@S_1", "count": 1}],
                }
            ],
        },
        {"id": "isle_paid", "type": "location", "name": "Платный"},
        {
            "id": "PIER_FAR",
            "type": "pier",
            "name": "Мост",
            "objAnim": ["small"],
            "travels": [{"id": 0, "location": "isle_far", "level": 1}],
        },
        {"id": "isle_far", "type": "location", "name": "Далёкий"},
    ]
    browser = web(with_items(*extra))
    site = browser.site
    site.objects += [
        site.obj(90, "PIER_LOVE", 90, 90, level=2),
        site.obj(91, "PIER_SAND", 92, 90, level=1),
        site.obj(92, "PIER_PAID", 94, 90, level=1),
    ]
    page = browser.open(**{"autozf.settings": {"goal": "clear"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    opts = page.locator("select[aria-label='Остров для очистки'] option").evaluate_all(
        "els => els.map(e => ({v: e.value, d: e.disabled, t: e.textContent}))"
    )
    by_id = {x["v"]: x for x in opts}
    assert by_id["main"]["d"] is False
    assert by_id["isle_01"]["d"] is False and "пристань готова" in by_id["isle_01"]["t"]
    assert by_id["isle_sand"]["d"] is True and "закрыт" in by_id["isle_sand"]["t"]
    assert by_id["isle_paid"]["d"] is True and "платный" in by_id["isle_paid"]["t"]
    assert by_id["isle_far"]["d"] is True and "нет пристани" in by_id["isle_far"]["t"]


@pytest.mark.parametrize("case", ["unfinished", "missing", "paid", "materials"])
def test_clear_never_flies_to_closed_or_paid_island(web, case):
    items = love_island_items()
    if case == "paid":
        items[-1]["paid"] = True
    elif case == "materials":
        items[-2]["travels"][0]["materials"] = [{"item": "@S_1", "count": 5}]
    browser = web(with_items(*items))
    site = browser.site
    if case == "unfinished":
        site.objects.append(site.obj(90, "PIER_LOVE", 90, 90, level=1))
    elif case in ("paid", "materials"):
        site.objects.append(site.obj(90, "PIER_LOVE", 90, 90, level=2))
    site.isles = {"isle_01": [site.obj(201, "TREE", 40, 40, materialCount=5)]}
    page = browser.open(**{"autozf.settings": {"goal": "clear", "clearIsland": "isle_01"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert all(e["locationId"] == "main" for e in site.did("gameState"))
    assert site.isle == "main"
    assert any("закрыт" in line["text"] or "платный" in line["text"] for line in state(page)["log"])


def test_clear_selected_island_places_stored_workers_and_chops(web):
    browser = web(with_items(*love_island_items()))
    site = browser.site
    site.objects = [o for o in site.objects if o["item"] not in ("@TREE", "@WG")]
    site.objects.append(site.obj(90, "PIER_LOVE", 90, 90, level=2))
    site.isles = {
        "isle_01": [
            site.obj(201, "TREE", 40, 40, materialCount=5),
            site.obj(202, "TREE", 44, 40, materialCount=5),
            site.obj(203, "TREE", 48, 40, materialCount=5),
        ]
    }
    site.stored = [{"item": "@WG2", "count": 1}, {"item": "@WG", "count": 2}]
    site.brains = 3
    page = browser.open(**{"autozf.settings": {"goal": "clear", "clearIsland": "isle_01"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    trip = next(e for e in site.did("gameState") if e["locationId"] == "isle_01")
    assert (trip["user"], trip["objId"], trip["travelId"]) == (None, 90, 0)
    assert [e["itemId"] for e in site.did("placeFromStorage")] == ["WG2", "WG"]
    assert all(
        o["item"] not in ("@WG2", "@WG") for o in site.objects
    )  # на домашнем ничего не ставили
    assert {o["item"] for o in site.isles["isle_01"]} >= {"@WG2", "@WG"}
    assert len(site.did("gain")) == 2
    assert not site.did("buy")
    assert "Остров «Остров Любви». Осталось: деревьев 3, камней 0" in (
        page.locator(".panel").inner_text()
    )


def test_clear_remote_island_stores_home_workers_for_brains(web):
    cook = {
        "id": "COOK",
        "type": "cookGrave",
        "name": "Повар",
        "brainsCount": 2,
        "sellCoins": 5000,
        "objAnim": ["small"],
    }
    browser = web(with_items(*love_island_items(), cook))
    site = browser.site
    site.track_home_brains = True
    site.objects = [o for o in site.objects if o["item"] not in ("@TREE", "@WG")]
    site.objects += [
        site.obj(90, "PIER_LOVE", 90, 90, level=2),
        site.obj(95, "COOK", 50, 50, currentRecipe="@RECIPE_1", isUp=True),
    ]
    site.isles = {"isle_01": [site.obj(201, "TREE", 40, 40, materialCount=5)]}
    site.stored = [{"item": "@WG2", "count": 1}]
    site.brains = 2
    page = browser.open(**{"autozf.settings": {"goal": "clear", "clearIsland": "isle_01"}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert all(
        o["item"] != "@COOK" for o in site.objects
    )  # домашний повар убран на склад ради мозгов
    assert any(x["item"] == "@COOK" for x in site.stored)
    assert [e["itemId"] for e in site.did("placeFromStorage")] == ["WG2"]
    assert any(o["item"] == "@WG2" for o in site.isles["isle_01"])
    assert len(site.did("gain")) == 1


def test_clear_super_mining_prefers_singles_and_replaces_pair(web):
    browser = web(with_items(*workers()))
    site = browser.site
    site.buffs = running("GAIN1")
    site.objects = [o for o in site.objects if o["item"] != "@WG"]
    site.objects += [
        site.obj(61, "WG2", 60, 60),
        site.obj(70, "TREE", 70, 70, materialCount=5),
        site.obj(71, "TREE", 73, 70, materialCount=5),
    ]
    site.stored = [{"item": "@WG", "count": 2}]
    site.brains = 2
    page = browser.open(**{"autozf.settings": {"goal": "clear", "clearSuper": True}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert all(o["item"] != "@WG2" for o in site.objects)  # пара убрана на склад
    assert [e["itemId"] for e in site.did("placeFromStorage")] == ["WG", "WG"]
    assert len(site.did("gain")) == 2


def test_clear_super_mining_uses_pairs_when_singles_run_out(web):
    browser = web(with_items(*workers()))
    site = browser.site
    site.buffs = running("GAIN1")
    site.objects = [o for o in site.objects if o["item"] != "@WG"]
    site.objects += [
        site.obj(70, "TREE", 70, 70, materialCount=5),
        site.obj(71, "TREE", 73, 70, materialCount=5),
    ]
    site.stored = [{"item": "@WG", "count": 1}, {"item": "@WG2", "count": 1}]
    site.brains = 3
    page = browser.open(**{"autozf.settings": {"goal": "clear", "clearSuper": True}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert [e["itemId"] for e in site.did("placeFromStorage")] == ["WG", "WG2"]
    assert len(site.did("gain")) == 2


def test_clear_super_mining_hybrid_balances_singles(web):
    browser = web(with_items(*workers()))
    site = browser.site
    site.buffs = running("GAIN1")
    site.objects = [o for o in site.objects if o["item"] != "@WG"]
    site.objects += [
        site.obj(70, "TREE", 70, 70, materialCount=5),
        site.obj(71, "ROCK", 74, 70, materialCount=5),
    ]
    site.stored = [
        {"item": "@WG2", "count": 1},
        {"item": "@WG", "count": 2},
        {"item": "@SG", "count": 2},
    ]
    site.brains = 2
    page = browser.open(
        **{"autozf.settings": {"goal": "clear", "clearFirst": "both", "clearSuper": True}}
    )
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert sorted(e["itemId"] for e in site.did("placeFromStorage")) == ["SG", "WG"]


@pytest.mark.parametrize(("chosen", "trip", "least", "most"), [
    ({}, 60_000, 2, 3.1),  # три ящика по минуте, а не 15 минут, как было до 31.12.2026
    ({"careful": False}, 60_000, 2, 3.1),
    ({"clearSuper": False}, 60_000, 14.9, 15.1),
    ({}, 900_000, 14.9, 15.2),  # галочка есть, а бонуса в игре нет: ходка обычная
])  # fmt: skip
def test_clear_super_mining_comes_when_the_boxes_are_full(web, chosen, trip, least, most):
    browser = web(with_items(*workers()))
    site = browser.site
    site.trip, site.brains = trip, 3
    site.buffs = running("GAIN1") if trip == 60_000 else []
    site.extra = {"playerStatus": {"useBrain": 0}}  # с ним тестовый сайт ведёт счёт ходкам
    site.objects = [o for o in site.objects if o["item"] != "@WG"]
    site.objects += [site.obj(70 + n, "TREE", 70 + n * 3, 70, materialCount=50) for n in range(2)]
    site.stored = [{"item": "@WG", "count": 2}]
    settings = {"goal": "clear", "clearSuper": True} | chosen
    page = browser.open(**{"autozf.settings": settings})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert site.did("gain")
    left = (state(page)["nextAt"] - page.evaluate("Date.now()")) / 60e3
    assert least < left <= most
    if chosen == {} and trip == 60_000:
        assert any("наберётся по 3 ящика" in line for line in log_of(page))


@pytest.mark.parametrize(("buffs", "first"), [
    (["GAIN1"], "WG"),
    ([], "WG2"),  # галочка стоит, а бонуса нет
    (["HARVEST_1", "COOK_1", "DIGGER1"], "WG2"),  # суперы другие: рубку не ускоряют
    (["GAIN9"], "WG2"),  # тот же вид, но ходка не короче обычной
    (["GAIN1", "ended"], "WG2"),
])  # fmt: skip
def test_clear_super_mining_works_only_while_its_own_bonus_is_on(web, buffs, first):
    browser = web(with_items(*workers()))
    site = browser.site
    site.buffs = running(*[b for b in buffs if b != "ended"], left=1 if "ended" in buffs else 3.6e6)
    site.objects = [o for o in site.objects if o["item"] != "@WG"]
    site.objects += [site.obj(70 + n, "TREE", 70 + n * 3, 70, materialCount=5) for n in range(3)]
    site.stored = [{"item": "@WG", "count": 2}, {"item": "@WG2", "count": 1}]
    site.brains = 2
    page = browser.open(**{"autozf.settings": {"goal": "clear", "clearSuper": True}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert site.did("placeFromStorage")[0]["itemId"] == first
    said = any("«Супер-добыча» сейчас не действует" in line for line in log_of(page))
    assert said == (first == "WG2")


@pytest.mark.parametrize("goal", ["none", "story", "clear", "helper"])
def test_supers_are_left_for_the_player(web, goal):
    """Набор с ускорителем ложится на склад, а сам ускоритель включился бы сразу: его не берём."""
    browser = web(with_items(*workers()))
    site = browser.site
    site.gifts = [
        {"id": 1, "item": "@BUFF_FIX_GAIN1", "count": 1, "free": True},
        {"id": 2, "item": "@BS_BUFF_FIX_GAIN1", "count": 1},
        {"id": 3, "item": "@CLOVER", "count": 1},
    ]
    site.storage |= {"BS_BUFF_FIX_HARVEST_1": 3, "BS_BUFF_FIX_COOK_1": 1}
    settings = {"goal": goal, "sellExtra": True, "oldStock": True}
    page = browser.open(**{"autozf.settings": settings})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert sorted(e["gift"]["id"] for e in site.did("applyGift")) == [2, 3]
    assert not site.did("cancelGift") and not site.did("useStorageItem")
    assert not [e for e in site.events if "BUFF" in json.dumps(e)]
    log = log_of(page)
    assert any("оставил в окне подарков: Супер GAIN1" in line for line in log)
    assert any("принял подарков из окна подарков: 2" in line for line in log)


def test_guard_stops_every_way_to_spend_a_super(web):
    """Последняя проверка перед отправкой: даже если ошибётся другая часть скрипта."""
    pack, buff = "BS_BUFF_FIX_GAIN1", "BUFF_FIX_GAIN1"
    tries = [
        {"type": "item", "action": "useStorageItem", "itemId": pack},
        {"type": "item", "action": "sell", "itemId": pack, "count": 1},
        {"type": "item", "action": "buy", "itemId": buff},
        {"type": "gift", "action": "sendGift", "gift": {"item": "@" + pack, "count": 1}},
        {"type": "gift", "action": "applyGift", "gift": {"id": 1}},
        {"type": "gift", "action": "cancelGift", "gift": {"id": 1}},
        {"type": "item", "action": "sell", "itemId": "CLOVER", "count": 1},  # обычное проходит
    ]
    mark = "    if (on('workers') && !remoteClear) ev.push(...diggers(desk));"
    source = with_items(*workers())
    assert source.count(mark) == 1
    browser = web(source.replace(mark, mark + f" ev.push(...{json.dumps(tries)});"))
    site = browser.site
    site.gifts = [{"id": 1, "item": "@" + buff, "count": 1, "free": True}]
    site.storage |= {pack: 3, "CLOVER": 50}
    page = browser.open(**{"autozf.settings": {"goal": "none", "oldStock": True}})
    launch(page)
    wait_state(page, "s.cycles === 1 && s.nextAt")
    assert "CLOVER" in {e["itemId"] for e in site.did("sell")}
    assert not site.did("applyGift") and not site.did("cancelGift")
    assert not [e for e in site.events if "BUFF" in json.dumps(e)]


def test_clear_super_mining_checkbox_is_off_by_default_and_remembered(web):
    browser = web()
    page = browser.open(**{"autozf.guests.1.103.777": busy_day()})
    page.locator(".pill").click()
    panel = page.locator(".panel")
    panel.get_by_label("Цель", exact=True).select_option("clear")
    box = panel.get_by_label("Супер добыча (приоритет одиночных рабочих)")
    assert not box.is_checked()
    box.check()
    assert page.evaluate("JSON.parse(localStorage.getItem('autozf.settings')).clearSuper") is True
    page.reload()
    page.locator(".pill").click()
    assert panel.get_by_label("Супер добыча (приоритет одиночных рабочих)").is_checked()
