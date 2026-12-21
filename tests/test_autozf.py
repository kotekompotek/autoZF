import io
import json
import zlib

import pytest

from autozf import agent
from autozf.auth import AuthError, GameAuth, parse_flashvars
from autozf.bot import Bot
from autozf.client import GameClient, RateLimiter
from autozf.config import Config
from autozf.friends import Friends, parse_players
from autozf.memory import Memory
from autozf.planner import next_wakeup, plan, plan_visit
from autozf.protocol import ProtocolError, ServerError, decode, encode, md5, salt
from autozf.state import Catalog, State

ITEMS = [
    {"id": "GROUND", "type": "ground", "buyCoins": 15},
    {"id": "SLAG", "type": "slag"},
    {"id": "P_03R", "type": "seed", "level": 1, "buyCoins": 10, "harvestTime": 3600,
     "storageItem": "@S_03"},
    {"id": "P_14R", "type": "seed", "level": 1, "buyCoins": 40, "harvestTime": 7200,
     "storageItem": "@S_14"},
    {"id": "P_09", "type": "seed", "level": 2, "buyCoins": 65, "harvestTime": 3600,
     "storageItem": "@S_09"},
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
    {"id": "ELKA", "type": "newYearTree", "gifts": ["@PAID", "@FREE"]},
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
        return self.get("https://zombiefarm.top/players?sort=id")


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
