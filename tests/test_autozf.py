import importlib.util
import io
import json
import struct
import zlib
from pathlib import Path

import pytest

from autozf import agent
from autozf.auth import AuthError, GameAuth, parse_flashvars
from autozf.bot import Bot
from autozf.client import GameClient, RateLimiter
from autozf.config import Config
from autozf.friends import Friends, parse_players
from autozf.layout import Layout, LayoutError, parse_compositions, parse_world
from autozf.memory import Memory
from autozf.needs import SACRED, Needs
from autozf.planner import (
    Build,
    achievement_bonus,
    coin_priced,
    free_gift_item,
    has_full_tree,
    knockers,
    next_wakeup,
    part_chain,
    plan,
    plan_buildings,
    plan_bury,
    plan_cleanup,
    plan_cooks,
    plan_crafts,
    plan_free_gifts,
    plan_host,
    plan_own_boxes,
    plan_quest_gifts,
    plan_visit,
    plan_wishlist,
    plan_workers,
    recipe_tasks,
    record_dig,
    stuck_missions,
)
from autozf.protocol import ProtocolError, ServerError, decode, encode, md5, salt
from autozf.state import Catalog, State

ITEMS = [
    {"id": "GROUND", "type": "ground", "buyCoins": 15, "objAnim": ["ground_00"]},
    {"id": "SLAG", "type": "slag", "objAnim": ["ground_00"]},
    {"id": "main", "type": "location", "areas": [{"name": "mount", "cells": [2]}]},
    {"id": "ROCK", "type": "stone", "objAnim": ["rock", "rock_turned"]},
    {"id": "Q1", "type": "gameMission", "tasks": [
        {"id": "T1", "type": "buy", "item": ["@P_14R"], "count": 2},
        {"id": "T2", "type": "buy", "item": ["@ROCK"], "count": 3}]},
    {"id": "FLOWER", "type": "decoration", "buyCoins": 50, "level": 1, "objAnim": ["rock"]},
    {"id": "XMAS", "type": "decoration", "buyCoins": 1, "objAnim": ["rock"],
     "endSellingDate": "1799960340000"},
    {"id": "GEM", "type": "decoration", "buyCoins": 1, "buyCash": 9, "objAnim": ["rock"]},
    {"id": "Q2", "type": "gameMission", "tasks": [
        {"id": "T1", "type": "buy", "item": ["@XMAS", "@GEM", "@FLOWER"], "count": 3}]},
    {"id": "QLONG", "type": "gameMission", "tasks": [
        {"id": "T1", "type": "pick", "item": ["@S_09"], "count": 100}]},
    {"id": "Q3", "type": "gameMission", "tasks": [
        {"id": "T1", "type": "pick", "item": ["@S_14"], "count": 3}]},
    {"id": "CAR", "type": "decoration", "buyCash": 15, "sellCoins": 750, "objAnim": ["rock"]},
    {"id": "LAMP", "type": "decoration", "buyCoins": 15000, "sellCoins": 1500, "objAnim": ["rock"]},
    {"id": "IDOL", "type": "decoration", "buyCoins": 50000, "sellCoins": 5000, "objAnim": ["rock"]},
    {"id": "CRYPT", "type": "decoration", "buyCash": 1000, "sellCoins": 0, "objAnim": ["rock"]},
    {"id": "BENCH", "type": "decoration", "buyCoins": 3500, "sellCoins": 350, "objAnim": ["rock"]},
    {"id": "CRYPTB", "type": "building", "objAnim": ["rock"], "upgrades": [
        {"xp": 10, "materials": [{"item": "@S_19", "count": 5}, {"item": "@COINS", "count": 500}]},
        {"xp": 20, "materials": [{"item": "@S_19", "count": 5}, {"item": "@CASH", "count": 1}]}]},
    {"id": "C_SIGNS", "type": "collection", "name": "Коллекция знаков", "items": ["@C_SIGNS_1"]},
    {"id": "CLOWN", "type": "decoration", "name": "Клоун", "objAnim": ["rock"]},
    {"id": "SAND", "type": "decoration", "name": "Песок жёлтый", "objAnim": ["rock"]},
    {"id": "QPEACE", "type": "gameMission", "tasks": [
        {"id": "T1", "type": "applyGift", "item": ["@CR_44"], "count": 30},
        {"id": "T2", "type": "applyGift", "item": ["@CR_31", "@EGG"], "count": 5}]},
    {"id": "ACH_PUMPKIN", "type": "achievementGameMission",
     "achievementPrizes": [{"prizes": [{"item": "@XP", "count": 350}]}],
     "tasks": [{"id": "ACH_PUMPKIN", "type": "pick", "item": ["@S_14"], "count": 100}]},
    {"id": "ACH_COINS", "type": "achievementGameMission",
     "achievementPrizes": [{"prizes": [{"item": "@COINS", "count": 9000}]}],
     "tasks": [{"id": "ACH_COINS", "type": "buy", "item": ["@P_03R"], "count": 10}]},
    {"id": "FREE_GIFTS", "type": "freeGifts", "freeGifts": [
        {"item": "@EGG", "level": 0, "endDate": "1776027540000"},
        {"item": "@CR_31", "level": 0},
        {"item": "@CR_44", "level": 0},
        {"item": "@CR_208", "level": 0, "limit": 20},
        {"item": "@CR_99", "level": 30}]},
    {"id": "SG", "type": "stoneGrave", "buyCoins": 1000, "level": 1, "objAnim": ["rock"]},
    {"id": "SG2", "type": "stoneGraveDouble", "buyCoins": 20000, "level": 11, "objAnim": ["rock"]},
    {"id": "COOKS", "type": "cookGrave", "brainsCount": 2, "buyCoins": 50000, "objAnim": ["rock"]},
    {"id": "FERN", "type": "decoration", "level": 38, "buyCoins": 12000, "sellCoins": 1200,
     "objAnim": ["rock"]},
    {"id": "QB", "type": "gameMission", "tasks": [
        {"id": "T1", "type": "buy", "item": ["@BENCH", "@LAMP"], "count": 50}]},
    {"id": "BARN", "type": "building", "buyCoins": 1000, "sellCoins": 100, "objAnim": ["rock"]},
    {"id": "MOVE", "type": "gameMission", "tasks": [
        {"id": "T1", "type": "moveGameObjectToLocation", "composition": "@CAR", "location": "@isle"}]},
    {"id": "QC", "type": "gameMission", "open": ["QC2"], "tasks": [
        {"id": "T1", "type": "collect", "item": ["@C_5", "@C_6"], "count": 3},
        {"id": "T2", "type": "cook", "item": ["@R_02"], "count": 2},
        {"id": "T3", "type": "sell", "item": ["@S_09"], "count": 9}]},
    {"id": "QC2", "type": "gameMission", "tasks": [
        {"id": "T1", "type": "collect", "item": ["@C_7"], "count": 8},
        {"id": "T2", "type": "sell", "item": ["@S_03", "@S_14"], "count": 30},
        {"id": "T3", "type": "giveItems", "item": ["@S_09"], "count": 4}]},
    {"id": "RECIPE_02", "type": "recipe", "result": "@R_02",
     "ingridients": [{"item": "@S_14", "count": 1}, {"item": "@S_03", "count": 2}]},
    {"id": "HUT", "type": "building", "upgrades": [{"materials": [{"item": "@LAMP", "count": 1}]}]},
    {"id": "C_6", "type": "collection", "items": ["@C_6_1"]},
    {"id": "C_7", "type": "collection", "items": ["@C_7_1"]},
    {"id": "C_4", "type": "collection", "items": ["@C_4_1", "@C_4_2"]},
    {"id": "C_5", "type": "collection", "items": ["@C_5_1", "@C_5_2"]},
    {"id": "A1", "type": "achievement", "tasks": [
        {"id": "A1", "type": "buy", "item": ["@P_09"], "count": 300}]},
    {"id": "P_03R", "type": "seed", "level": 1, "buyCoins": 10, "harvestTime": 3600,
     "storageItem": "@S_03", "objAnim": ["ground_00"]},
    {"id": "P_14R", "type": "seed", "level": 1, "buyCoins": 40, "harvestTime": 7200,
     "storageItem": "@S_14"},
    {"id": "P_09", "type": "seed", "level": 2, "buyCoins": 65, "harvestTime": 3600,
     "storageItem": "@S_09"},
    {"id": "P_01", "type": "seed", "level": 9, "buyCoins": 25, "harvestTime": 14400, "xp": 9,
     "storageItem": "@S_14"},
    {"id": "P_47", "type": "seed", "level": 9, "buyCoins": 55, "harvestTime": 14400, "xp": 9,
     "storageItem": "@S_14"},
    {"id": "P_45", "type": "seed", "level": 1, "buyCoins": 1, "harvestTime": 60,
     "storageItem": "@S_09", "locations": ["un_01"]},
    {"id": "P_C", "type": "seed", "level": 1, "buyCoins": 1, "buyCash": 1, "harvestTime": 60,
     "storageItem": "@S_09"},
    {"id": "S_03", "type": "storage", "sellCoins": 22},
    {"id": "S_14", "type": "storage", "sellCoins": 61},
    {"id": "S_09", "type": "storage", "sellCoins": 202},
    {"id": "S_19", "type": "storageMaterial", "sellCoins": 200},
    {"id": "WG", "type": "woodGrave"},
    {"id": "TREE", "type": "woodTree"},
    {"id": "BOX", "type": "pickupBox"},
    {"id": "FREE", "type": "prizeStorageBox", "buyCash": 0, "buyCoins": 0},
    {"id": "PAID", "type": "prizeStorageBox", "buyCash": 5},
    {"id": "OFF", "type": "prizeStorageBox", "buyCash": 0, "disabled": True},
    {"id": "ELKA", "type": "newYearTree", "gifts": ["@PAID", "@OFF", "@FREE"], "placesCount": 2},
    {"id": "TOWER", "type": "halloweenTower", "material": "@BALL"},
    {"id": "PALACE", "type": "halloweenTower", "material": "@GOLD"},
    {"id": "BALL_1", "type": "bellBox", "item": "@BALL", "buyCash": 0, "buyCoins": 0},
    {"id": "BALL_10", "type": "bellBox", "item": "@BALL", "buyCash": 3},
    {"id": "GOLD_5", "type": "bellBox", "item": "@GOLD", "buyCash": 5},
]  # fmt: skip
CATALOG = Catalog(ITEMS)


def make_state(objects, **extra):
    base = {"coins": 30, "cash": 20, "xp": 0, "level": 1, "location": "main"}
    base |= {"storage": {}, "gifts": [], "now": 1000}
    return State(**{**base, **extra}, objects=objects)


def plot(obj_id, item, **extra):
    return {"id": obj_id, "item": f"@{item}", "x": obj_id, "y": 0, **extra}


def test_encode_matches_client_algorithm():
    form = encode({"type": "TIME"}, request_id=1, user="1.103.5", auth_key="k", session_key=None)
    body = json.loads(form["data"])
    assert body["auth"] == md5("1k" + "2" + md5("1kstufff..."))
    assert form["crc"] == md5(form["data"] + salt(form["data"]))
    body = json.loads(encode({}, request_id=7, user="u", auth_key="k", session_key="zf:5")["data"])
    assert body["sig"] == md5("zf:57klocal") and "auth" not in body


def test_decode():
    plain = b"0" * 32 + b'${"cmd":"TIME","time":1}'
    assert decode(plain)["time"] == decode(zlib.compress(plain))["time"] == 1
    with pytest.raises(ServerError, match="oops"):
        decode(b'{"cmd":"ERR","msg":"oops"}')
    with pytest.raises(ProtocolError):
        decode(b"<html>")


def test_flashvars():
    html = 'x; flashvars = {\nUID: "5", auth: "abc", channelid: "1", siteid: "103"\n};'
    assert parse_flashvars(html) == GameAuth("1.103.5", "abc")
    with pytest.raises(AuthError):
        parse_flashvars("<html>Вход</html>")


def test_rps_cannot_exceed_permission():
    with pytest.raises(ValueError):
        Config(max_rps=10.1)
    now, slept = [0.0], []

    def sleep(seconds):
        slept.append(seconds)
        now[0] += seconds

    limiter = RateLimiter(10, clock=lambda: now[0], sleep=sleep)
    for _ in range(11):
        limiter.wait()
    assert now[0] == pytest.approx(1.0) and len(slept) == 10


def test_field_cycle_picks_digs_sells_and_plants():
    state = make_state([plot(1, "P_14R", jobFinishTime=-5), plot(2, "P_03R", jobFinishTime=5000)])
    events = plan(state, CATALOG, Config())
    assert [e["action"] for e in events] == ["pick", "dig", "sell", "buy"]
    assert events[2] == {"type": "item", "action": "sell", "itemId": "S_14", "count": 1}
    assert events[3]["itemId"] == "P_03R" and events[3]["objId"] == 1


def test_planting_respects_budget_reserve_and_crop():
    state = make_state([plot(i, "GROUND") for i in range(1, 6)])
    assert len(plan(state, CATALOG, Config())) == 3
    assert len(plan(state, CATALOG, Config(coin_reserve=20))) == 1
    rich = make_state([plot(1, "GROUND")], coins=100)
    assert plan(rich, CATALOG, Config(crop="P_14R"))[0]["itemId"] == "P_14R"


def test_sales_keep_reserve_and_materials():
    state = make_state([], storage={"S_03": 5, "S_19": 4})
    assert plan(state, CATALOG, Config(keep={"S_03": 2}))[0]["count"] == 3
    assert len(plan(state, CATALOG, Config())) == 1
    assert len(plan(state, CATALOG, Config(sell_materials=True))) == 2


def test_workers():
    grave = plot(1, "WG", materials=["@S_19"])
    trees = [plot(9, "TREE", materialCount=5), plot(4, "TREE", materialCount=5)]
    events = plan(make_state([grave, *trees]), CATALOG, Config())
    assert events == [
        {"type": "item", "action": "pick", "objId": 1, "itemId": "S_19"},
        {"type": "item", "action": "gain", "objId": 1, "extraId": 4},
    ]
    working = plot(1, "WG", jobEndTime=9000, target={"id": 4})
    assert plan(make_state([working, *trees]), CATALOG, Config()) == []


def test_next_wakeup():
    state = make_state([plot(1, "P_03R", jobFinishTime=121_000)])
    assert next_wakeup(state, Config()) == 125
    assert next_wakeup(make_state([]), Config()) == 1800


class FakeServer:
    """Минимальный сервер: применяет pick, dig и buy к одной грядке."""

    def __init__(self):
        self.item, self.calls, self.events, self.here = "@P_14R", [], [], "home"

    def post(self, url, data=None, timeout=None):
        body = json.loads(data["data"])
        self.calls.append(body["type"])
        reply = {"cmd": body["type"], "id": str(body["id"])}
        if body["type"] == "TIME":
            reply |= {"key": "zf:5", "time": 1000}
        elif body["type"] == "START":
            assert body["sig"]
            plant = {"id": 1, "item": self.item, "x": 0, "y": 0}
            if self.item.startswith("@P"):
                plant["jobFinishTime"] = -1 if self.item == "@P_14R" else 10**9
            reply["state"] = {"gameMoney": 30, "cashMoney": 0, "experience": 0, "level": 1,
                              "storageItems": []}  # fmt: skip
            reply["params"] = {"event": {"location": {"id": "main"}, "gameObjects": [plant]}}
        else:
            reply["events"] = []
            for event in body["events"]:
                self.events.append(event)
                answer = {"id": event["id"]}
                if event["action"] == "gameState":
                    answer |= {"type": "gameState", "haveTreasure": True, "gameObjects": GUEST}
                elif event["action"] == "remoteDig":
                    loot = [{"type": "coins", "count": 10}, {"type": "xp", "count": 2}]
                    answer |= {"type": "pickup", "action": "add", "pickups": loot}
                elif self.here == "home":
                    after = {"pick": "@SLAG", "dig": "@GROUND"}
                    if event["action"] == "buy":
                        self.item = "@" + event["itemId"]
                    self.item = after.get(event["action"], self.item)
                if event["action"] == "gameState":
                    self.here = "home" if event["user"] == "1.103.5" else event["user"]
                reply["events"].append(answer)

        class Response:
            content = zlib.compress(("0" * 32 + "$" + json.dumps(reply)).encode())

            def raise_for_status(self):
                pass

        return Response()


GUEST = [plot(1, "BOX"), plot(2, "TREE"), plot(3, "TREE"), plot(4, "ELKA")]


def make_bot(server, **settings):
    client = GameClient(server, GameAuth("1.103.5", "k"), RateLimiter(10, sleep=lambda _: None))
    return Bot(client, CATALOG, Config(**{"visit_friends": False, **settings}))


def test_bot_cycle_end_to_end():
    server = FakeServer()
    make_bot(server).cycle()
    assert server.item == "@P_03R"
    assert server.calls == ["TIME", "START", "EVT", "START"]
    dry = FakeServer()
    make_bot(dry).cycle(dry_run=True)
    assert "EVT" not in dry.calls


def test_agent_blocks_unsafe_actions():
    server, out = FakeServer(), io.StringIO()
    requests = [
        {"cmd": "state"},
        {"cmd": "act", "events": [{"type": "item", "action": "buy", "itemId": "P_C"}]},
        {"cmd": "act", "events": [{"type": "bury", "action": "bury"}]},
        {"cmd": "act", "events": [{"type": "item", "action": "pick", "objId": 1}]},
    ]
    agent.serve(make_bot(server), io.StringIO("\n".join(map(json.dumps, requests))), out)
    replies = [json.loads(line) for line in out.getvalue().splitlines()]
    assert [r["ok"] for r in replies] == [True, False, False, True]
    assert replies[0]["result"]["suggested"] and server.item == "@SLAG"


PLAYERS_HTML = """
<form method="get" action="/players"><input name="q"><select name="sort"></select></form>
<ul>
<li class="person"><form method="post" action="/profile/friends/add">
 <input type="hidden" name="csrf" value="T"><input type="hidden" name="id" value="13">
 <button type="submit">В друзья</button></form></li>
<li class="person"><form method="post" action="/profile/friends/remove">
 <input type="hidden" name="csrf" value="T"><input type="hidden" name="id" value="20">
 <button>Удалить</button></form></li>
<li class="person"><form method="post" action="/profile/friends/answer">
 <input type="hidden" name="csrf" value="T"><input type="hidden" name="id" value="25">
 <button name="accept" value="1">Принять</button><button name="accept" value="0">Отклонить</button>
 </form></li>
<li class="person"><form method="post" action="/profile/friends/cancel">
 <input type="hidden" name="csrf" value="T"><input type="hidden" name="id" value="27">
 <button>Отозвать</button></form></li>
<li class="person"><form method="post" action="/profile/friends/add">
 <input type="hidden" name="csrf" value="T"><input type="hidden" name="id" value="44">
 <button>В друзья</button></form></li>
</ul>
<a href="/players?sort=id&amp;page=2">Дальше →</a>
"""


class FakeSite:
    flash = "Заявка в друзья отправлена."

    def __init__(self, pages):
        self.pages, self.posts, self.gets = pages, [], []

    def get(self, url, timeout=None):
        self.gets.append(url)
        page = self.pages[url]

        class Response:
            text = page

            def raise_for_status(self):
                pass

        Response.url = url
        return Response()

    def post(self, url, data=None, timeout=None):
        self.posts.append((url.removeprefix("https://zombiefarm.top"), data))
        reply = self.get("https://zombiefarm.top/players?sort=id")
        type(reply).text += self.flash
        return reply


def make_friends(site):
    waits = []
    quiet = RateLimiter(10, sleep=lambda _: None)
    slow = RateLimiter(10 / 60, clock=lambda: 0.0, sleep=waits.append)
    return Friends(site, quiet, slow), waits


def test_parse_players_page():
    forms, next_href = parse_players(PLAYERS_HTML)
    assert [(f.kind, f.player) for f in forms] == [
        ("add", "13"), ("remove", "20"), ("answer", "25"), ("cancel", "27"), ("add", "44"),
    ]  # fmt: skip
    assert forms[0].fields == {"csrf": "T", "id": "13"} and next_href == "/players?sort=id&page=2"


def test_friends_sync_accepts_adds_and_respects_limits():
    first, second = (
        "https://zombiefarm.top/players?sort=id",
        "https://zombiefarm.top/players?sort=id&page=2",
    )
    site = FakeSite({first: PLAYERS_HTML, second: "<p>пусто</p>"})
    friends, waits = make_friends(site)
    result = friends.sync(None, max_actions=10, max_pages=5)
    assert site.posts == [
        ("/profile/friends/add", {"csrf": "T", "id": "13"}),
        ("/profile/friends/answer", {"csrf": "T", "id": "25", "accept": "1"}),
        ("/profile/friends/add", {"csrf": "T", "id": "44"}),
    ]
    assert (result.added, result.accepted, result.next_url) == (2, 1, None)
    assert result.friends == {"20", "25"} and result.strangers == {"13", "27", "44"}
    assert waits == [6.0, 6.0]  # между заявками не меньше 6 секунд: 10 в минуту

    again = make_friends(site)[0].sync(None, 10, 5, frozenset(result.asked))
    assert result.asked == {"13", "44"} and again.added == 0  # второй раз не зовём

    site = FakeSite({first: PLAYERS_HTML})
    limited = make_friends(site)[0].sync("https://evil.example/players", max_actions=1, max_pages=5)
    assert len(site.posts) == 1 and limited.next_url == first and site.gets[0] == first
    with pytest.raises(ValueError):
        Config(friends_per_minute=11)


def test_plan_visit():
    farm = {"haveTreasure": True, "gameObjects": GUEST}
    events = plan_visit(farm, CATALOG, Config(), digs=1)
    assert events == [
        {"type": "item", "action": "pick", "objId": 1},
        {"type": "item", "action": "remoteDig", "objId": 2, "x": 2, "y": 0},
        {"type": "item", "action": "remoteNewYear", "objId": 4, "itemId": "FREE"},
    ]
    quiet = Config(open_boxes=False, new_year_gifts=False)
    assert plan_visit({**farm, "haveTreasure": False}, CATALOG, quiet, digs=5) == []
    assert plan_visit({**farm, "isAway": True}, CATALOG, quiet, digs=5) == []
    orchard = {"gameObjects": [{"id": 7, "item": "@TREE", "x": 0, "y": 0, "fertilized": False}]}
    feed = {"type": "item", "action": "remoteFertilizeFruitTree"}
    assert plan_visit(orchard, CATALOG, quiet, digs=0) == [feed]
    assert plan_visit(orchard, CATALOG, quiet, digs=0, fertilized=True) == []
    fed = {"gameObjects": [{"id": 7, "item": "@TREE", "x": 0, "y": 0, "fertilized": True}]}
    assert plan_visit(fed, CATALOG, quiet, digs=0) == []


def test_bot_visits_each_friend_once_a_day(tmp_path):
    server = FakeServer()
    bot = make_bot(server, visit_friends=True, neighbours=["b1"], digs_per_day=3)
    bot.memory = Memory(tmp_path / "state.json")
    bot.memory.data["friends"] = ["20"]
    bot.cycle()
    visits = [e["user"] for e in server.events if e["action"] == "gameState"]
    assert visits == ["1.103.b1", "1.103.20", "1.103.5"]  # двое в гостях и домой
    digs = [e for e in server.events if e["action"] == "remoteDig"]
    picked = [e for e in server.events if e["type"] == "pickup"]
    assert len(digs) == 3 and len(picked) == 2  # дневной предел копок соблюдён
    assert picked[0]["pickups"][0] == {"type": "coins", "count": 10}
    assert server.item == "@P_03R"  # действия в гостях не тронули свою грядку
    saved = Memory(tmp_path / "state.json").data
    assert saved["visited"] == ["1.103.b1", "1.103.20"] and saved["digs"] == 3
    before = len(server.events)
    bot.cycle()
    assert not [e for e in server.events[before:] if e["action"] == "gameState"]


def test_friends_sync_stops_at_the_site_limit():
    first = "https://zombiefarm.top/players?sort=id"
    site = FakeSite({first: PLAYERS_HTML})
    site.flash = "Слишком много заявок"
    result = make_friends(site)[0].sync(None, max_actions=10, max_pages=5)
    assert (len(site.posts), result.added, result.asked, result.next_url) == (1, 0, set(), first)


PALACE = Catalog(
    [
        {"id": "ICE", "type": "halloweenTower", "material": "@CAKE", "tts": [15, 50]},
        {"id": "ELKA", "type": "newYearTree"},
        {"id": "FREE", "type": "bellBox", "count": 1, "buyCash": 0},
        {"id": "TEN", "type": "bellBox", "count": 10, "buyCash": 5},
        {"id": "CAKE", "type": "storageMaterial"},
    ]
)


def test_guest_gifts_are_accepted_and_payers_are_seen():
    guests = [{"id": "me"}, {"id": "u1", "itemId": "FREE"}, {"id": "u2", "itemId": "TEN"}]
    tree = plot(2, "ELKA", users=[{"id": "u3", "gift": {"item": "@CAKE", "count": 1}}])
    state = make_state([plot(1, "ICE", users=guests), tree], storage={"CAKE": 15})
    events, visits = plan_host(state, PALACE, "me")
    assert events == [
        {"type": "item", "action": "trick", "objId": 1, "extraId": "u1", "itemId": "FREE"},
        {"type": "item", "action": "trick", "objId": 1, "extraId": "u2", "itemId": "TEN"},
        {"type": "item", "action": "upgrade", "objId": 1},
        {"type": "newYearTree", "action": "applyNewYearGift", "objId": 2, "index": 0},
    ]
    assert [(v["user"], v["count"], v["cash"]) for v in visits] == [
        ("u1", 1, 0), ("u2", 10, 5), ("u3", 1, 0),
    ]  # fmt: skip
    poor = make_state([plot(1, "ICE", level=1)], storage={"CAKE": 49})
    assert plan_host(poor, PALACE, "me") == ([], [])


def test_free_gifts_follow_wishes_and_limits():
    entries = [{"item": "@CR_44"}, {"item": "@CR_16"}, {"item": "@CONE", "limit": 1}]
    gifts = Catalog([{"id": "FREE_GIFTS", "freeGifts": entries}])
    wishes = {"a": ["CONE", "CR_16"], "b": ["CONE", "CR_16"], "c": ["GOLD"]}
    config = Config(gift_message="привет")
    events = plan_free_gifts(make_state([]), gifts, config, ["a", "b", "c"], wishes)
    assert {e["itemId"]: e["userIds"] for e in events} == {
        "CONE": ["a"], "CR_16": ["b"], "CR_44": ["c"],
    }  # fmt: skip
    assert {e["msg"] for e in events} == {"привет"}


def test_bot_answers_a_knock_once(monkeypatch):
    server = FakeServer()
    bot = make_bot(server, visit_friends=True, neighbours=["b1"])
    bot.cycle()
    monkeypatch.setattr("autozf.bot.knockers", lambda state, me: ["1.103.b1"])
    before = len(server.events)
    bot.cycle()
    bot.cycle()
    later = server.events[before:]
    assert [e["user"] for e in later if e["action"] == "gameState"] == ["1.103.b1", "1.103.5"]
    assert not [e for e in later if e["action"] == "remoteDig"]  # копки только в первый визит


def test_knockers_skips_self_and_repeats():
    guest = {"id": "1.103.7"}
    farm = type("Farm", (), {})()
    farm.objects = [{"users": [guest, {"id": "me"}]}, {"users": [guest]}, {}]
    assert knockers(farm, "me") == ["1.103.7"]


def soc(entries):
    out = struct.pack(">i", len(entries))
    for name, rect, parts in entries:
        out += struct.pack(">i", len(name)) + name.encode() + b"\x00" + struct.pack(">4i", *rect)
        out += struct.pack(">i", parts) + b"\x00" * 12 * parts
    return out


def world(rows):
    flat = [value for row in rows for value in row]
    return zlib.compress(struct.pack(f">2i{len(flat)}i", len(rows[0]), len(rows), *flat))


SOC = soc(
    [("ground_00", (0, 0, 4, 4), 1), ("rock", (0, 0, 2, 1), 2), ("rock_turned", (-1, 0, 1, 2), 0)]
)
# Карта 6×4 клетки, то есть 12×8 единиц: слева участок 1, справа участок 2 (mount), угол 5 (вода).
WORLD = world([[1, 1, 1, 1, 2, 2], [1, 1, 1, 1, 2, 2], [1, 1, 1, 1, 2, 2], [5, 5, 1, 1, 2, 2]])
LAYOUT = Layout(parse_compositions(SOC), parse_world(WORLD), CATALOG)


def test_client_files_parse_and_reject_garbage():
    assert parse_compositions(zlib.compress(SOC))["rock_turned"] == (-1, 0, 1, 2)
    assert parse_world(WORLD)[3] == [5, 5, 1, 1, 2, 2]
    for broken in (SOC[:-1], SOC + b"\x00", b"\x78garbage", struct.pack(">i", -1)):
        with pytest.raises(LayoutError):
            parse_compositions(broken)
    with pytest.raises(LayoutError):
        parse_world(struct.pack(">3i", 2, 2, 1))


def test_layout_rects_follow_rotation():
    assert LAYOUT.rect(plot(1, "ROCK")) == (1, 0, 2, 1)
    assert LAYOUT.rect({"id": 1, "item": "@ROCK", "x": 5, "y": 5, "rotate": 1}) == (4, 5, 1, 2)
    assert LAYOUT.rect(plot(1, "TREE")) is None


def test_free_spots_avoid_objects_water_and_closed_areas():
    seeded = {"id": 1, "item": "@P_03R", "x": 0, "y": 0, "jobFinishTime": 10**9}
    rock = {"id": 2, "item": "@ROCK", "x": 5, "y": 4, "rotate": 0}
    state = make_state([seeded, rock])
    # (0,4) залезает в воду, (4,4) занят камнем, (8,*) лежит в закрытом участке
    assert LAYOUT.free_spots(state, "GROUND", (0, 0), 4) == [(4, 0)]
    opened = make_state([seeded, rock], opened_areas=["mount"])
    assert LAYOUT.free_spots(opened, "GROUND", (0, 0), 4) == [(4, 0), (8, 0), (8, 4)]
    unknown = make_state([seeded, plot(3, "TREE")])
    assert LAYOUT.unknown(unknown) == ["@TREE"]
    assert LAYOUT.free_spots(unknown, "GROUND", (0, 0), 4) == []


def test_expansion_buys_plots_within_budget_and_limit():
    seeded = {"id": 7, "item": "@P_03R", "x": 0, "y": 0, "jobFinishTime": 10**9}
    state = make_state([seeded], coins=60, opened_areas=["mount"])
    events = plan(state, CATALOG, Config(), LAYOUT)
    assert events == [
        {"type": "item", "action": "buy", "objId": 8, "itemId": "GROUND", "x": 4, "y": 0},
        {"type": "item", "action": "buy", "itemId": "P_03R", "objId": 8, "x": 4, "y": 0},
        {"type": "item", "action": "buy", "objId": 9, "itemId": "GROUND", "x": 4, "y": 4},
        {"type": "item", "action": "buy", "itemId": "P_03R", "objId": 9, "x": 4, "y": 4},
    ]  # 60 монет: две грядки с клевером по 25, на третью уже не хватает
    rich = make_state([seeded], coins=10**6, opened_areas=["mount"])
    assert len(plan(rich, CATALOG, Config(max_plots=2), LAYOUT)) == 2
    assert plan(rich, CATALOG, Config(expand=False), LAYOUT) == []
    assert plan(rich, CATALOG, Config()) == []  # без карты бот не строит
    away = make_state([seeded], coins=10**6, location="un_01")
    assert not [e for e in plan(away, CATALOG, Config(), LAYOUT) if e["itemId"] == "GROUND"]


def test_quest_crops_come_first_but_achievements_do_not():
    missions = [
        {"item": "@Q1", "type": "gameMission", "finished": False,
         "tasks": {"T1": {"count": 1, "finished": False}}},
        {"item": "@A1", "type": "achievement", "finished": False, "tasks": {}},
    ]  # fmt: skip
    state = make_state([plot(i, "GROUND") for i in (1, 2)], coins=1000, level=2, missions=missions)
    bought = [e["itemId"] for e in plan(state, CATALOG, Config())]
    assert bought == ["P_14R", "P_09"]  # одна тыква по заданию, дальше самое выгодное
    assert [e["itemId"] for e in plan(state, CATALOG, Config(quest_crops=False))] == ["P_09"] * 2


def test_client_resource_urls():
    class Http:
        def __init__(self):
            self.urls = []

        def get(self, url, timeout=None):
            self.urls.append(url.removeprefix("https://zombiefarm.top"))

            class Response:
                text = "world.bin=aa\n!world.bin=150\nres/compositions.soc=bb\n"
                content = b"data"

                def raise_for_status(self):
                    pass

            return Response()

    http = Http()
    auth = GameAuth("1.103.5", "k", "VER")
    client = GameClient(http, auth, RateLimiter(10, sleep=lambda _: None))
    assert client.resource("res/compositions.soc") == client.resource("world.bin") == b"data"
    assert http.urls == [
        "/zf/res-sp/VERdigests.txt", "/zf/res-sp/res/bbcompositions.soc", "/zf/res-sp/aaworld.bin",
    ]  # fmt: skip
    with pytest.raises(ProtocolError):
        client.resource("res/objects.sob")


def test_visit_gifts_only_free_and_only_once():
    def gifts(objects, **extra):
        farm = {"gameObjects": objects}
        quiet = Config(open_boxes=False)
        return [
            (e["action"], e["objId"], e["itemId"])
            for e in plan_visit(farm, CATALOG, quiet, 0, **extra)
        ]

    def elka(i, *users):
        return plot(i, "ELKA", users=[{"id": u} for u in users])

    farm = [elka(1), elka(2, "a", "b"), elka(3, "me"), elka(4, "a"), plot(5, "TOWER"),
            plot(6, "TOWER"), plot(7, "PALACE")]  # fmt: skip
    assert gifts(farm, me="me", done=frozenset({"4"})) == [
        ("remoteNewYear", 1, "FREE"),  # под ёлкой 2 нет места, под 3 уже лежит наш, 4 помним
        ("remoteTrickTreating", 5, "BALL_1"),  # второй такой же башне набор уже не положен
    ]  # у PALACE бесплатного набора нет: платные бот не трогает
    assert gifts(farm, me="me", done=frozenset({"1", "4", "BALL_1"})) == []
    # с 25.12.2026 сервер записывает не набор, а предмет из него
    assert gifts(farm, me="me", done=frozenset({"1", "4", "BALL"})) == []
    off = Config(open_boxes=False, new_year_gifts=False, knock_towers=False)
    assert plan_visit({"gameObjects": farm}, CATALOG, off, 0) == []


def test_agent_refuses_paid_gifts():
    out = io.StringIO()
    asks = [
        {"cmd": "act", "events": [{"type": "item", "action": "remoteTrickTreating", "objId": 5,
                                   "itemId": "BALL_10"}]},
        {"cmd": "act", "events": [{"type": "item", "action": "remoteNewYear", "objId": 1,
                                   "itemId": "FREE"}]},
    ]  # fmt: skip
    agent.serve(make_bot(FakeServer()), io.StringIO("\n".join(map(json.dumps, asks))), out)
    assert [json.loads(line)["ok"] for line in out.getvalue().splitlines()] == [False, True]


def test_quest_decor_is_bought_for_coins_and_placed_far_from_plots():
    seeded = {"id": 7, "item": "@P_03R", "x": 0, "y": 0, "jobFinishTime": 10**9}
    quest = {"item": "@Q2", "type": "gameMission", "tasks": {"T1": {"count": 1}}}
    state = make_state([seeded], coins=120, missions=[quest])
    events = plan(state, CATALOG, Config(expand=False), LAYOUT)
    assert events == [  # нужно ещё два, оба влезают в 120 монет; платные и сезонные не берём
        {"type": "item", "action": "buy", "objId": 8, "itemId": "FLOWER", "x": 6, "y": 7},
        {"type": "item", "action": "buy", "objId": 9, "itemId": "FLOWER", "x": 6, "y": 6},
    ]
    poor = make_state([seeded], coins=60, missions=[quest])
    assert len(plan(poor, CATALOG, Config(expand=False), LAYOUT)) == 1
    assert plan(state, CATALOG, Config(expand=False, quest_decor=False), LAYOUT) == []
    assert plan(state, CATALOG, Config(expand=False)) == []  # без карты ничего не ставим
    # грядки покупаются раньше украшений, и украшение не встаёт на новую грядку
    both = plan(state, CATALOG, Config(max_plots=2), LAYOUT)
    assert [(e["itemId"], e["x"], e["y"]) for e in both] == [
        ("GROUND", 4, 0), ("P_03R", 4, 0), ("FLOWER", 6, 7),
    ]  # fmt: skip


def test_collections_wait_for_their_quest():
    have = {"C_4_1": 2, "C_4_2": 3, "C_5_1": 4, "C_5_2": 4, "C_6_1": 9, "C_7_1": 5}
    idle = make_state([], collection=have, daily_from=900)
    # без открытых заданий ничего не меняем, пока не разрешён полный обмен
    assert plan(idle, CATALOG, Config())[0] == {"type": "dailyBonus", "action": "play"}
    everything = {"C_4": 2, "C_5": 4, "C_6": 9, "C_7": 5}
    assert Needs(CATALOG).collection_plan(idle) == {}
    assert Needs(CATALOG).collection_plan(idle, True) == everything
    quest = {"item": "@QC", "type": "gameMission", "tasks": {"T1": {"count": 1}}}
    busy = make_state([], collection=have, missions=[quest])
    plan_now = Needs(CATALOG).collection_plan(busy)
    assert plan_now == {"C_5": 2}
    plan_now = Needs(CATALOG).collection_plan(busy, True)
    # заданию осталось 2 обмена: берём их из C_5; C_7 ждёт следующего задания
    assert plan_now == {"C_5": 2, "C_4": 2}
    finished = make_state([], collection=have, missions=[{**quest, "finished": True}])
    assert Needs(CATALOG).collection_plan(finished, True) == everything
    later = make_state([], collection=have, daily_from=1001)
    assert plan(later, CATALOG, Config(exchange_collections=False)) == []


def test_four_collections_are_never_exchanged():
    rows = [{"id": c, "type": "collection", "items": [f"@{c}_1"]} for c in sorted(SACRED)]
    ask = [{"id": "T1", "type": "collect", "item": ["@" + r["id"] for r in rows], "count": 9}]
    catalog = Catalog([*rows, {"id": "QS", "type": "gameMission", "tasks": ask}])
    quest = {"item": "@QS", "type": "gameMission", "tasks": {}}
    state = make_state([], collection={c + "_1": 5 for c in SACRED}, missions=[quest])
    assert len(SACRED) == 4 and Needs(catalog).collection_plan(state, True) == {}


def test_sales_keep_crops_we_cannot_grow_yet():
    rare = {"id": "P_22", "type": "seed", "level": 34, "storageItem": "@S_22"}
    common = {"id": "P_01", "type": "seed", "level": 1, "storageItem": "@S_01"}
    goods = [{"id": i, "type": "storage", "sellCoins": 9} for i in ("S_22", "S_01")]
    state = make_state([], storage={"S_22": 2, "S_01": 3})
    sold = [e["itemId"] for e in plan(state, Catalog([rare, common, *goods]), Config())]
    assert sold == ["S_01"]


def test_sales_keep_what_quests_will_need():
    quest = {"item": "@QC", "type": "gameMission", "tasks": {"T2": {"count": 1}}}
    state = make_state([], storage={"S_03": 40, "S_14": 40, "S_09": 10}, missions=[quest])
    needs = Needs(CATALOG)
    # сварить осталось 1 раз: 1 тыква и 2 клевера; следующее задание попросит продать по 30
    # клевера или тыквы и отдать 4 гипносолнуха; а продавать гипносолнух уже просят сейчас
    assert needs.reserve(state) == {"S_14": 30, "S_03": 30, "S_09": 4}
    sold = {e["itemId"]: e["count"] for e in plan(state, CATALOG, Config())}
    assert sold == {"S_03": 10, "S_14": 10, "S_09": 6}
    assert plan(state, CATALOG, Config(quest_reserve=False))[0]["count"] == 40


def test_cleanup_sells_only_cheap_decorations_nobody_needs():
    farm = [plot(1, "CAR"), plot(2, "LAMP"), plot(3, "IDOL"), plot(4, "CRYPT"), plot(5, "BARN"),
            plot(6, "WG"), plot(7, "P_03R", jobFinishTime=10**9), plot(8, "BENCH"), plot(9, "TREE")]  # fmt: skip
    needs, on = Needs(CATALOG), Config(sell_junk=True)

    def sold(state, config=on):
        return [e["objId"] for e in plan_cleanup(state, CATALOG, config, needs)]

    state = make_state(farm)
    # машину попросят перенести на остров, фонарь нужен для улучшения постройки;
    # скамейку просят только «купить», а это покупка, не предмет на поле
    assert sold(state) == [8]
    moved = make_state(farm, missions=[{"item": "@MOVE", "type": "gameMission", "finished": True}])
    assert sold(moved) == [8]  # машина стоит зомбаксов: за монеты её обратно не купить
    loose = {"sell_junk": True, "keep_unbuyable": False}
    assert sold(moved, Config(**loose)) == [1, 8]
    assert sold(moved, Config(**loose, junk_max_price=5000)) == [1, 3, 8]
    assert sold(moved, Config(**loose, keep_objects=["CAR"])) == [8]
    assert sold(moved, Config()) == []
    events = plan_cleanup(moved, CATALOG, Config(**loose), needs)
    assert events[0] == {"type": "item", "action": "sell", "objId": 1}
    # папоротник открывается на 38-м уровне: до него бот его не продаёт
    fern = [plot(1, "FERN")]
    assert sold(make_state(fern, level=5)) == []
    assert sold(make_state(fern, level=38)) == [1]
    assert sold(make_state(fern, level=5), Config(**loose)) == [1]


def test_shortest_harvest_quest_is_planted_first():
    missions = [{"item": "@Q3", "type": "gameMission"}, {"item": "@QLONG", "type": "gameMission"}]
    field = [plot(i, "GROUND") for i in range(1, 6)]
    state = make_state(field, coins=1000, level=2, missions=missions)
    bought = [e["itemId"] for e in plan(state, CATALOG, Config(expand=False))]
    # тыкв просят три, гипносолнухов сто: сначала тыквы, хотя гипносолнух выгоднее
    assert bought == ["P_14R"] * 3 + ["P_09"] * 2


def test_crop_goal_prefers_experience_then_quick_payback():
    field = [plot(1, "GROUND")]
    grown = make_state(field, coins=1000, level=9)
    # опыт в час у черники и дракона одинаковый, черника окупается быстрее
    assert plan(grown, CATALOG, Config())[0]["itemId"] == "P_01"
    assert plan(grown, CATALOG, Config(crop_goal="coins"))[0]["itemId"] == "P_09"
    # сам сбор тоже даёт опыт, поэтому без «опытных» культур побеждает часовая, а не двухчасовая
    assert plan(make_state(field, coins=1000, level=8), CATALOG, Config())[0]["itemId"] == "P_09"
    assert plan(make_state(field, coins=1000), CATALOG, Config())[0]["itemId"] == "P_03R"
    with pytest.raises(ValueError):
        Config(crop_goal="fun")


def test_agent_cannot_sell_objects_from_the_field():
    out = io.StringIO()
    asks = [
        {"cmd": "act", "events": [{"type": "item", "action": "sell", "objId": 5}]},
        {
            "cmd": "act",
            "events": [{"type": "item", "action": "sell", "itemId": "S_03", "count": 1}],
        },
    ]
    agent.serve(make_bot(FakeServer()), io.StringIO("\n".join(map(json.dumps, asks))), out)
    assert [json.loads(line)["ok"] for line in out.getvalue().splitlines()] == [False, True]


def test_bury_only_neighbour_bots_into_free_slots():
    slots = [
        {"enabled": True, "user": "1.103.b1"},
        {"enabled": True, "user": None},
        {"enabled": False, "user": None},
        {"enabled": True, "user": None},
    ]
    state = make_state([], bury_slots=slots)
    config = Config(neighbours=["b1", "b2"])
    assert plan_bury(state, config, "1.103") == [
        {"type": "bury", "action": "bury", "user": "1.103.b2", "slot": 1}
    ]  # b1 уже закопан, слот 2 закрыт, на слот 3 соседей не осталось
    assert plan_bury(state, Config(bury_neighbours=False), "1.103") == []


def test_harvest_quests_plant_the_right_crop_once():
    quest = {"item": "@Q3", "type": "gameMission", "tasks": {"T1": {"count": 1}}}
    growing = plot(9, "P_14R", jobFinishTime=10**9)
    state = make_state(
        [growing, *(plot(i, "GROUND") for i in (1, 2, 3))], coins=500, missions=[quest]
    )
    # нужно собрать ещё две тыквы, одна уже растёт: сажаем одну, остальное — самое выгодное
    assert [e["itemId"] for e in plan(state, CATALOG, Config())] == ["P_14R", "P_03R", "P_03R"]


def test_daily_bonus_waits_for_its_time():
    assert plan(make_state([], daily_from=900), CATALOG, Config()) == [
        {"type": "dailyBonus", "action": "play"}
    ]
    assert plan(make_state([], daily_from=1001), CATALOG, Config()) == []
    assert plan(make_state([], daily_from=900), CATALOG, Config(daily_bonus=False)) == []


def test_hire_one_worker_per_cycle_when_a_brain_is_free():
    seeded = {"id": 1, "item": "@P_03R", "x": 0, "y": 0, "jobFinishTime": 10**9}
    stones = [{"id": 2, "item": "@ROCK", "x": 5, "y": 4, "materialCount": 9},
              {"id": 3, "item": "@ROCK", "x": 5, "y": 6, "materialCount": 9}]  # fmt: skip
    farm = make_state([seeded, *stones], coins=5000, brains=1)

    def hired(state, config=None):
        events = plan(state, CATALOG, config or Config(expand=False), LAYOUT)
        return [(e["itemId"], e["x"], e["y"]) for e in events if e["action"] == "buy"]

    assert hired(farm) == [("SG", 5, 3)]  # ближайшее свободное место к камню без работника
    assert hired(make_state([seeded, *stones], coins=5000)) == []  # мозгов нет
    assert hired(make_state([seeded, *stones], coins=999, brains=1)) == []
    assert hired(farm, Config(expand=False, hire_workers=False)) == []
    assert hired(make_state([seeded, stones[0] | {"materialCount": 0}], coins=5000, brains=1)) == []
    # один камнетёс уже занял мозг; второго не нанимаем, пока первый стоит без дела
    idle = {"id": 4, "item": "@SG", "x": 6, "y": 0}
    assert hired(make_state([seeded, stones[0], idle], coins=5000, brains=2)) == []
    busy = idle | {"target": {"id": 2}, "jobEndTime": 10**9}
    assert hired(make_state([seeded, *stones, busy], coins=5000, brains=1)) == []
    assert len(hired(make_state([seeded, *stones, busy], coins=5000, brains=2))) == 1
    pair = {"id": 4, "item": "@SG2", "x": 6, "y": 0, "target": {"id": 2}, "jobEndTime": 10**9}
    assert hired(make_state([seeded, *stones, pair], coins=5000, brains=2)) == []
    cooks = {"id": 4, "item": "@COOKS", "x": 6, "y": 0}  # повара занимают два мозга, даже без дела
    assert hired(make_state([seeded, *stones, cooks], coins=5000, brains=2)) == []
    assert len(hired(make_state([seeded, *stones, cooks], coins=5000, brains=3))) == 1
    # мозги, купленные на время, под постоянного работника не считаются
    assert hired(make_state([seeded, *stones], coins=5000, brains_temporary=5)) == []


def test_brains_split_into_lasting_and_temporary():
    message = {
        "state": {"gameMoney": 1, "cashMoney": 0, "experience": 0, "level": 1, "storageItems": [],
                  "brainsCount": 3, "burySlots": [{"user": "1.103.b1"}, {"enabled": True}],
                  "buyedBrains": [{"count": 2, "endTime": 5000}, {"count": 1, "endTime": 10}]},
        "params": {"event": {"location": {"id": "main"}, "gameObjects": []}},
    }  # fmt: skip
    parsed = State.parse(message, now=1000)
    assert (parsed.brains, parsed.brains_temporary) == (3 + 1, 2)


def test_free_gifts_once_a_day_to_everyone_in_batches():
    users = [f"1.103.{n}" for n in range(25)]
    given = [{"user": "1.103.0", "blockedUntil": 5000}, {"user": "1.103.1", "blockedUntil": 10}]
    state = make_state([], free_gift_users=given)
    events = plan_free_gifts(state, CATALOG, Config(), [*users, "1.103.2"])
    assert [len(e["userIds"]) for e in events] == [20, 4]  # первому сегодня уже дарили
    assert events[0] | {"userIds": []} == {
        "type": "gifts", "action": "sendFreeGifts", "itemId": "CR_44", "userIds": [], "msg": ""
    }  # fmt: skip
    assert "1.103.1" in events[0]["userIds"]  # его запрет уже истёк
    assert plan_free_gifts(state, CATALOG, Config(free_gifts=False), users) == []
    # праздничные, ограниченные и не по уровню не выбираются; без нужного берётся первый постоянный
    assert free_gift_item(state, CATALOG, "EGG") == "CR_31"
    assert free_gift_item(state, CATALOG, "CR_99") == "CR_31"


def test_achievements_add_experience_to_their_crop():
    open_ = {"item": "@ACH_PUMPKIN", "type": "achievement", "tasks": {}}
    paid = {"item": "@ACH_COINS", "type": "achievement"}
    field = [plot(1, "GROUND")]
    state = make_state(field, coins=1000, missions=[open_, paid])
    # монетная награда опыт не добавляет; тыквам 350 опыта на 100 сборов
    assert achievement_bonus(state, CATALOG) == {"P_14R": 3.5, "P_01": 3.5, "P_47": 3.5}
    assert plan(state, CATALOG, Config(expand=False))[0]["itemId"] == "P_14R"
    # последние тыквы уже растут: надбавка больше не нужна
    last = open_ | {"tasks": {"ACH_PUMPKIN": {"count": 99}}}
    grown = make_state([*field, {**plot(2, "P_14R"), "jobFinishTime": 10**9}], missions=[last])
    assert achievement_bonus(grown, CATALOG) == {}
    done = open_ | {"tasks": {"ACH_PUMPKIN": {"count": 100, "finished": True}}}
    state = make_state(field, coins=1000, missions=[done])
    assert achievement_bonus(state, CATALOG) == {}
    assert plan(state, CATALOG, Config(expand=False))[0]["itemId"] == "P_03R"


def test_wishlist_gets_free_gifts_that_quests_want_to_receive():
    quest = {"item": "@QPEACE", "type": "gameMission", "tasks": {}}
    state = make_state([], missions=[quest], wishlist=[None, "D_OWN", None, None])
    assert plan_wishlist(state, CATALOG, Config()) == [
        {"type": "wishlist", "action": "add", "itemId": "CR_44", "index": 0},
        {"type": "wishlist", "action": "add", "itemId": "CR_31", "index": 2},
    ]  # праздничное яйцо не ставится, занятый владельцем слот не трогается
    full = make_state([], missions=[quest], wishlist=["CR_44", "D_OWN", "CR_31", None])
    assert plan_wishlist(full, CATALOG, Config()) == []
    assert plan_wishlist(state, CATALOG, Config(wishlist=False)) == []
    # задание закрыто: слот с отработавшим подарком отдаём тому, чего не хватает на улучшение
    parts = [{"item": "@CR_31", "count": 5}, {"item": "@S_19", "count": 5}]
    pier = {"id": "PIER", "type": "pier", "upgrades": [{"materials": parts}]}
    gifts = Catalog([pier, CATALOG.get("FREE_GIFTS")])
    old = make_state([plot(1, "PIER")], wishlist=["CR_44", "D_OWN"], storage={"CR_31": 1})
    assert plan_wishlist(old, gifts, Config()) == [
        {"type": "wishlist", "action": "add", "itemId": "CR_31", "index": 0}
    ]


def test_upgrade_one_building_when_materials_are_spare():
    crypt = plot(1, "CRYPTB")
    rich = make_state([crypt], coins=600, storage={"S_19": 5})

    def ups(state, config=None):
        return [e for e in plan(state, CATALOG, config or Config()) if e["action"] == "upgrade"]

    assert ups(rich) == [{"type": "item", "action": "upgrade", "objId": 1}]
    assert ups(make_state([crypt], coins=499, storage={"S_19": 5})) == []
    assert ups(make_state([crypt], coins=600, storage={"S_19": 4})) == []
    assert ups(rich, Config(upgrade_buildings=False)) == []
    # следующий уровень просит зомбаксы: не улучшаем
    assert ups(make_state([crypt | {"level": 1}], coins=600, storage={"S_19": 9})) == []
    assert ups(make_state([crypt | {"level": 2}], coins=600, storage={"S_19": 9})) == []


def test_digs_go_under_buildings_and_learn_what_lies_there():
    farm = {"haveTreasure": True, "gameObjects": [
        {"id": 1, "item": "@TREE", "x": 0, "y": 0},
        {"id": 2, "item": "@LAMP", "x": 1, "y": 0},
        {"id": 3, "item": "@LAMP", "x": 2, "y": 0},
        {"id": 4, "item": "@BARN", "x": 3, "y": 0},
        {"id": 5, "item": "@BENCH", "x": 4, "y": 0}]}  # fmt: skip
    quiet = Config(open_boxes=False, new_year_gifts=False, fertilize_trees=False)

    def dug(**extra):
        return [e["objId"] for e in plan_visit(farm, CATALOG, quiet, digs=4, **extra)]

    # постройка первой, потом по одному украшению каждого вида, дерево последним
    assert dug() == [4, 2, 5, 3]
    stats: dict = {}
    record_dig(stats, "BENCH", [{"type": "coins", "count": 40}, {"type": "xp", "count": 2},
                                {"type": "collection", "item": "@C_5_1", "count": 1}])  # fmt: skip
    record_dig(stats, "LAMP", [{"type": "coins", "count": 40}])
    assert stats["BENCH"] == {"tries": 1, "coins": 40, "xp": 2, "items": {"C_5_1": 1}}
    # под скамейкой нашлась нужная коллекция: она обгоняет даже постройку
    assert dug(dig_stats=stats, wanted=frozenset({"C_5_1"})) == [5, 4, 2, 1]


def test_digs_follow_players_tips_for_needed_collections():
    farm = {"haveTreasure": True, "gameObjects": [
        {"id": 1, "item": "@BARN", "x": 0, "y": 0},
        {"id": 2, "item": "@CLOWN", "x": 1, "y": 0},
        {"id": 3, "item": "@SAND", "x": 2, "y": 0},
        {"id": 4, "item": "@TREE", "x": 3, "y": 0}]}  # fmt: skip
    quiet = Config(open_boxes=False, new_year_gifts=False, fertilize_trees=False)
    signs = frozenset({"C_SIGNS"})
    # «знаков» по таблице игроков копают под песком: песок первым, дальше обычный порядок
    dug = plan_visit(farm, CATALOG, quiet, digs=4, collections=signs)
    assert [e["objId"] for e in dug] == [3, 1, 2, 4]
    assert [e["objId"] for e in plan_visit(farm, CATALOG, quiet, digs=4)] == [1, 2, 3, 4]


def test_shop_window_decides_what_is_sold():
    lamp = CATALOG.get("LAMP") | {"level": 0}
    window = [lamp, {"id": "HEART", "type": "building", "buyCoins": 1000}]
    window += [{"id": "PLOT", "type": "ground", "buyCoins": 15}]
    window += [{"id": "shop", "type": "shop", "decorations": ["@LAMP"]}]
    shop, state = Catalog(window), make_state([], coins=9**9)
    assert coin_priced(shop.get("LAMP"), state, shop)
    assert not coin_priced(shop.get("HEART"), state, shop)  # цена есть, но на витрине нет
    assert coin_priced(shop.get("PLOT"), state, shop)  # грядок на витрине нет, но они продаются
    assert Catalog([lamp]).sold("LAMP")  # справочник без витрины ничего не запрещает


KITCHEN = Catalog([
    {"id": "SC", "type": "cookGrave"},
    {"id": "R1", "type": "recipe", "result": "@DISH", "ingridients": [
        {"item": "@A", "count": 1}, {"item": "@B", "count": 2}]},
    {"id": "Q", "type": "gameMission", "tasks": [
        {"id": "T", "type": "cook", "item": ["@DISH"], "count": 3}]},
    {"id": "QC", "type": "gameMission", "tasks": [
        {"id": "T", "type": "craftItem", "item": ["@PIPE"], "count": 2}]},
    {"id": "QB", "type": "gameMission", "tasks": [
        {"id": "T", "type": "buy", "item": ["@HUT"], "count": 1}]},
    {"id": "QLATER", "type": "gameMission", "tasks": [
        {"id": "T", "type": "buy", "item": ["@SWING"], "count": 1}]},
    {"id": "MILL", "type": "building", "buyCoins": 500, "objAnim": ["rock"], "crafts": [
        {"id": "1", "level": 3, "result": "@PIPE", "resultCount": 1, "delayTime": 0,
         "materials": [{"item": "@IRON", "count": 1}, {"item": "@COINS", "count": 10}]}]},
    {"id": "HUT", "type": "building", "buyCoins": 300, "objAnim": ["rock"]},
    {"id": "SWING", "type": "building", "buyCoins": 100, "objAnim": ["rock"]},
    {"id": "BOX", "type": "pickupBox"},
    {"id": "WG", "type": "woodGrave"},
    {"id": "OAK", "type": "woodTree"},
])  # fmt: skip


def quest(name):
    return {"item": f"@{name}", "type": "gameMission", "tasks": {}}


def test_cooks_fill_the_queue_for_quests_and_wake_up():
    needs = Needs(KITCHEN)
    idle = {"id": 1, "item": "@SC", "x": 0, "y": 0, "isUp": False, "materials": ["@DISH"]}
    state = make_state([idle], missions=[quest("Q")], storage={"A": 9, "B": 9})
    events = plan_cooks(state, KITCHEN, Config(), needs)
    assert [e["action"] for e in events] == ["pick", "cook", "cook", "start"]
    assert events[1] == {"type": "item", "action": "cook", "objId": 1, "itemId": "R1",
                         "extraId": None, "repeat": False}  # fmt: skip
    # два блюда уже готовятся: до трёх не хватает одного, будить поваров не нужно
    busy = idle | {"isUp": True, "materials": [], "currentRecipe": "@R1", "pendingRecipes": ["@R1"]}
    state = make_state([busy], missions=[quest("Q")], storage={"A": 9, "B": 9})
    assert [e["action"] for e in plan_cooks(state, KITCHEN, Config(), needs)] == ["cook"]
    poor = make_state([idle | {"materials": []}], missions=[quest("Q")], storage={"A": 9, "B": 1})
    assert plan_cooks(poor, KITCHEN, Config(), needs) == []
    assert plan_cooks(state, KITCHEN, Config(cook=False), needs) == []


def test_crafts_for_open_quests_in_a_grown_building():
    def crafts(level, missions, **extra):
        mill = {"id": 5, "item": "@MILL", "x": 0, "y": 0, "level": level}
        state = make_state([mill], missions=missions, storage={"IRON": 9}, **extra)
        return plan_crafts(Build(state, KITCHEN, Config(), None))

    one = {"type": "item", "action": "craft", "objId": 5, "itemId": "1"}
    assert crafts(3, [quest("QC")]) == [one, one]
    assert crafts(3, [quest("QC")], coins=15) == [one]  # на второе не хватает монет
    assert crafts(2, [quest("QC")]) == []
    assert crafts(3, []) == []


def test_buildings_wait_for_the_quest_that_counts_the_purchase():
    def bought(missions, coins=1000, **config):
        config = Config(buildings=["SWING", "MILL"], **config)
        layout = Layout(parse_compositions(SOC), parse_world(WORLD), KITCHEN)
        build = Build(make_state([], coins=coins, missions=missions), KITCHEN, config, layout)
        return [e["itemId"] for e in plan_buildings(build)]

    assert bought([quest("QB")]) == ["HUT"]
    # качели попросит купить будущее задание: берём мельницу
    assert bought([]) == ["MILL"]
    assert bought([quest("QLATER")]) == ["SWING"]
    assert bought([], coins=400) == []
    assert bought([quest("QB")], buy_buildings=False) == []


def test_workers_finish_small_trees_and_boxes_are_opened():
    worker = {"id": 1, "item": "@WG", "x": 0, "y": 0}
    trees = [{"id": 2, "item": "@OAK", "x": 1, "y": 0, "materialCount": 9},
             {"id": 3, "item": "@OAK", "x": 90, "y": 0, "materialCount": 1}]  # fmt: skip
    state = make_state([worker, *trees, {"id": 4, "item": "@BOX", "x": 5, "y": 0}])
    assert plan_workers(state, KITCHEN)[0]["extraId"] == 3
    assert plan_own_boxes(state, KITCHEN) == [{"type": "item", "action": "pick", "objId": 4}]


def test_quest_gifts_go_to_a_neighbour_bot_from_storage():
    task = {"id": "T", "type": "sendGift", "item": ["@DISH"], "count": 5}
    catalog = Catalog([{"id": "QG", "type": "gameMission", "tasks": [task]}])
    started = {"item": "@QG", "type": "gameMission", "tasks": {"T": {"count": 1}}}
    state = make_state([], missions=[started], storage={"DISH": 2})
    events = plan_quest_gifts(state, catalog, Config(), Needs(catalog), "1.103")
    gift = {"item": "@DISH", "count": 1, "msg": "", "user": "1.103.b1"}
    assert events == [{"type": "gift", "action": "sendGift", "gift": gift}] * 2
    empty = make_state([], missions=[started])
    assert plan_quest_gifts(empty, catalog, Config(), Needs(catalog), "1.103") == []


def test_crops_are_planted_for_quest_recipes_only_when_all_are_available():
    def kitchen(pea_level):
        return Catalog([
            {"id": "R", "type": "recipe", "result": "@DISH", "ingridients": [
                {"item": "@CORN", "count": 10}, {"item": "@PEA", "count": 5}]},
            {"id": "Q", "type": "gameMission", "tasks": [
                {"id": "T", "type": "cook", "item": ["@DISH"], "count": 2}]},
            {"id": "P_C", "type": "seed", "storageItem": "@CORN", "buyCoins": 1, "level": 1},
            {"id": "P_P", "type": "seed", "storageItem": "@PEA", "buyCoins": 1,
             "level": pea_level}])  # fmt: skip

    state = make_state([plot(1, "P_C")], missions=[quest("Q")], storage={"CORN": 4})
    ready, locked = kitchen(1), kitchen(14)
    tasks = recipe_tasks(state, ready, Needs(ready))
    assert [(t.items, t.left) for t in tasks] == [({"P_C"}, 15), ({"P_P"}, 10)]
    assert recipe_tasks(state, locked, Needs(locked)) == []  # гороха ещё не купить


def test_nothing_is_planted_for_a_quest_that_cannot_be_finished_yet():
    catalog = Catalog([
        {"id": "R", "type": "recipe", "result": "@DISH", "ingridients": [
            {"item": "@PEA", "count": 5}]},
        {"id": "Q", "type": "gameMission", "tasks": [
            {"id": "C", "type": "cook", "item": ["@DISH"], "count": 1},
            {"id": "P", "type": "pick", "item": ["@CORN"], "count": 50}]},
        {"id": "P_C", "type": "seed", "storageItem": "@CORN", "buyCoins": 1, "level": 1},
        {"id": "P_P", "type": "seed", "storageItem": "@PEA", "buyCoins": 1, "level": 14},
    ])  # fmt: skip
    needs = Needs(catalog)

    def tasks(**extra):
        state = make_state([], missions=[quest("Q")], **extra)
        return stuck_missions(state, catalog, needs), Build(state, catalog, Config(), None).tasks

    assert tasks(level=8) == ({"Q"}, [])
    stuck, grown = tasks(level=14)
    assert not stuck and {"P_C"} in [t.items for t in grown]
    assert tasks(level=8, storage={"PEA": 5})[0] == set()  # горох уже есть


def test_parts_for_upgrades_are_crafted_from_spare_materials():
    pipe = {"id": "2", "level": 3, "result": "@PIPE", "materials": [
        {"item": "@IRON", "count": 1}, {"item": "@GEAR", "count": 1}]}  # fmt: skip
    catalog = Catalog([
        {"id": "CRYPT", "type": "building", "crafts": [pipe]},
        {"id": "TOWER", "type": "building", "upgrades": [{"materials": [
            {"item": "@PIPE", "count": 5}, {"item": "@IRON", "count": 7}]}]},
    ])  # fmt: skip
    crypt, tower = plot(1, "CRYPT", level=3), plot(2, "TOWER")

    def made(objects, **storage):
        build = Build(make_state(objects, storage=storage), catalog, Config(), None)
        return len(plan_crafts(build))

    assert made([crypt, tower], PIPE=1, IRON=20, GEAR=20) == 4
    assert made([crypt, tower], PIPE=1, IRON=9, GEAR=20) == 2  # 7 железа нужны самому улучшению
    assert made([crypt], IRON=20, GEAR=20) == 0  # улучшать нечего


def test_user_agent_is_browser_compatible_and_recognisable():
    from autozf.auth import new_session

    agent = new_session().headers["User-Agent"]
    assert agent.startswith("Mozilla/5.0 (compatible; autoZF/") and "python" not in agent.lower()
    assert new_session("X").headers["User-Agent"] == "X"  # согласованная строка из config.toml


def test_bot_returns_to_a_full_tree_later(monkeypatch):
    server = FakeServer()
    bot = make_bot(server, visit_friends=True, neighbours=["b1"])
    monkeypatch.setattr("autozf.bot.has_full_tree", lambda *args: True)
    bot.cycle()
    before = len(server.events)
    bot.cycle()
    assert not [e for e in server.events[before:] if e["action"] == "gameState"]  # ещё рано
    bot.memory.data["full"]["1.103.b1"] = 0
    bot.cycle()
    later = server.events[before:]
    assert [e["user"] for e in later if e["action"] == "gameState"] == ["1.103.b1", "1.103.5"]
    assert not [e for e in later if e["action"] == "remoteDig"]


def test_full_tree_is_noticed():
    catalog = Catalog([{"id": "ELKA", "type": "newYearTree", "placesCount": 1}])
    full = {"gameObjects": [plot(1, "ELKA", users=[{"id": "u"}])]}
    assert has_full_tree(full, catalog, "me") and not has_full_tree(full, catalog, "u")
    assert not has_full_tree({"gameObjects": [plot(1, "ELKA")]}, catalog, "me")


def test_run_waits_while_game_is_open_elsewhere_and_renews_login(monkeypatch):
    errors = iter([ProtocolError("SERVER_OTHER_WINDOW"), ProtocolError("нет сессии")])
    waits, logins = [], []

    def cycle():
        raise next(errors)

    bot = make_bot(FakeServer())
    bot.login = lambda: logins.append(1) or GameAuth("1.103.5", "new")
    monkeypatch.setattr(bot, "cycle", cycle)
    monkeypatch.setattr(bot, "rest", waits.append)
    with pytest.raises((StopIteration, RuntimeError)):
        bot.run()
    assert waits == [900, 60] and logins == [1]


def test_guest_table_puts_payers_first():
    from autozf.cli import guest_table

    free = {"name": "Аня", "days": {"1": 1, "2": 1}, "gifts": 2, "paid": 0, "cash": 0}
    paid = {"name": "Боря", "days": {"1": 1}, "gifts": 10, "paid": 1, "cash": 5}
    lines = guest_table({"1.103.7": free, "1.103.8": paid}).splitlines()
    assert "Боря" in lines[1] and lines[1].endswith("/players/8") and "Аня" in lines[2]


PAINT = Catalog(
    [
        {"id": "TOWER", "type": "building", "upgrades": [{"materials": [
            {"item": "@PAINT", "count": 2}, {"item": "@LOG", "count": 30}]}]},
        {"id": "CRYPT", "type": "building", "crafts": [
            {"id": "K", "level": 3, "result": "@PAINT",
             "materials": [{"item": "@TEQUILA", "count": 1}, {"item": "@COINS", "count": 1000}]}]},
        {"id": "PAINT", "type": "storage", "gift": True},
        {"id": "LOG", "type": "storageMaterial", "gift": True},
        {"id": "COOK", "type": "cookGrave"},
        {"id": "R", "type": "recipe", "result": "@TEQUILA",
         "ingridients": [{"item": "@MUSH", "count": 2}, {"item": "@CACTUS", "count": 2}]},
        {"id": "HAND", "type": "collection", "items": [], "prizes": [{"item": "@MUSH", "count": 1}]},
        {"id": "SHOE", "type": "collection", "items": [], "prizes": [{"item": "@XP", "count": 1}]},
        {"id": "FREE_GIFTS", "freeGifts": [{"item": "@CR_44"}]},
    ]
)  # fmt: skip


def test_missing_part_is_traced_to_dish_and_collection():
    needs = Needs(PAINT)
    farm = [plot(1, "TOWER"), plot(2, "CRYPT", level=3), plot(3, "COOK")]
    state = make_state(farm, storage={"PAINT": 1})
    assert part_chain(state, PAINT, needs) == ({"TEQUILA": 1}, {"HAND"})
    assert plan_cooks(state, PAINT, Config(), needs) == []  # продуктов ещё нет
    stocked = make_state(farm, storage={"PAINT": 1, "MUSH": 2, "CACTUS": 2})
    assert plan_cooks(stocked, PAINT, Config(), needs)[0]["itemId"] == "R"
    low = make_state([plot(1, "TOWER"), plot(2, "CRYPT", level=2)], storage={"PAINT": 1})
    assert part_chain(low, PAINT, needs) == ({}, set())  # делать краску пока негде


def test_rare_part_takes_one_wish_slot():
    farm = [plot(1, "TOWER")]
    state = make_state(farm, storage={"PAINT": 1}, wishlist=["CR_44", "CR_44"])
    wish = {"type": "wishlist", "action": "add", "itemId": "PAINT", "index": 0}
    assert plan_wishlist(state, PAINT, Config()) == [wish]  # брёвна не просим
    done = make_state(farm, storage={"PAINT": 2}, wishlist=["PAINT", None])
    assert plan_wishlist(done, PAINT, Config()) == []


def test_example_config_puts_settings_at_the_top_level():
    from pathlib import Path

    from autozf import config

    example = config.load(Path(__file__).parent.parent / "config.example.toml")
    assert example.other_window_wait == 900 and example.keep == {}


def test_reader_shows_only_new_lines():
    pytest.importorskip("cryptography")
    path = Path(__file__).parent.parent / "tools/read_reports.py"
    spec = importlib.util.spec_from_file_location("reader", path)
    reader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reader)
    old = "Отчёт\n\nЖурнал:\nа\nб\nв\n\nПодробности:\n1"
    new = "Отчёт\n\nЖурнал:\nб\nв\nг\n\nСоставлен: х\n\nПодробности:\n1\n2"
    assert reader.news(old, new) == ["г", "2"]
    assert reader.news("", new) == ["б", "в", "г", "1", "2"]
    assert reader.news(new, new) == []
