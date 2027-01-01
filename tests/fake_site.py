"""Поддельный zombiefarm.top для проверки скрипта в браузере: те же адреса и тот же протокол."""

import hashlib
import html
import json
import struct
import time
import zlib
from urllib.parse import parse_qs, quote, urlsplit

ME = "1.103.777"
FREE = {"id": "CAKE_PACK_FREE1", "type": "prizeStorageBox", "buyCash": 0, "buyCoins": 0}
ITEMS = [
    {"id": "GROUND", "type": "ground", "name": "Грядка", "buyCoins": 15, "objAnim": ["ground"]},
    {"id": "SLAG", "type": "slag", "objAnim": ["ground"]},
    {"id": "P_1", "type": "seed", "name": "Клевер", "level": 1, "buyCoins": 10, "xp": 0,
     "harvestTime": 3600, "storageItem": "@S_1", "objAnim": ["ground"]},
    {"id": "S_1", "type": "storage", "name": "Клевер", "sellCoins": 22},
    {"id": "FENCE", "type": "decoration", "name": "Забор", "buyCoins": 100, "sellCoins": 10,
     "level": 1, "objAnim": ["small"]},
    {"id": "WG", "type": "woodGrave", "name": "Дровосек", "buyCoins": 1000, "level": 1,
     "objAnim": ["small"]},
    {"id": "TREE", "type": "woodTree", "name": "Дерево", "objAnim": ["small"], "box": "@BOX"},
    {"id": "BAG", "type": "pickupBox", "name": "Мешок с подарками", "buyCash": 7,
     "objAnim": ["small"]},
    {"id": "main", "type": "location", "areas": [{"name": "second", "cells": [4]}]},
    {"id": "BOX", "type": "pickupBox", "name": "Сундук", "objAnim": ["small"]},
    {"id": "ELKA", "type": "newYearTree", "name": "Ёлка", "placesCount": 5,
     "gifts": ["@CAKE_PACK_FREE1"], "objAnim": ["small"]},
    {"id": "PALACE", "type": "halloweenTower", "name": "Дворец", "material": "@CAKE", "tts": [99],
     "objAnim": ["small"]},
    {"id": "PACK_FREE", "type": "bellBox", "item": "@CAKE", "count": 1, "buyCash": 0},
    {"id": "PACK_PAID", "type": "bellBox", "item": "@CAKE", "count": 10, "buyCash": 5},
    {"id": "FREE_GIFTS", "type": "freeGifts", "freeGifts": [{"item": "@CR_44"}]},
    {"id": "CR_44", "type": "storage", "name": "Мир"},
    {"id": "D_IDOL2", "type": "decoration", "name": "Идол", "objAnim": ["small"]},
    FREE,
]  # fmt: skip
EVIL = '<img src=x onerror="window.hacked=1"> Вася'
SENT = "Заявка в друзья отправлена"


def md5(text):
    return hashlib.md5(text.encode()).hexdigest()


def salt(text):
    return f"{len(text)}{md5(text + 'stufff...')}"


def compositions():
    entries = {"ground": (0, 0, 4, 4), "small": (0, 0, 1, 1)}
    entries |= {"single": (0, 0, 8, 8), "pair": (0, 0, 11, 11)}  # рабочие, как в игре
    out = struct.pack(">i", len(entries))
    for name, rect in entries.items():
        out += struct.pack(">i", len(name)) + name.encode() + b"\x00" + struct.pack(">5i", *rect, 0)
    return zlib.compress(out)


FILES = {
    "/zf/res-sp/v1digests.txt": b"!v\nres/compositions.soc=aa\nworld.bin=bb\n",
    "/zf/res-sp/res/aacompositions.soc": compositions(),
    "/zf/res-sp/bbworld.bin": zlib.compress(struct.pack(">2i4096i", 64, 64, *[1] * 4096)),
}


def form(kind, player):
    return (
        f'<form method="post" action="/profile/friends/{kind}"><input type="hidden" name="csrf" '
        f'value="T"><input type="hidden" name="id" value="{player}"><button>да</button></form>'
    )


class FakeSite:
    def __init__(self):
        self.logged_in, self.csp, self.refuse = True, "", False
        self.kicked, self.items_hash = False, None  # играют в другом окне; номер справочника
        self.surprise = None  # что сервер вдруг стал продавать за зомбаксы: номер вещи → цена
        self.key, self.keys, self.events, self.posts, self.paths, self.other = 1, 0, [], [], [], []
        self.dug, self.missions, self.talk, self.news = [], [], [], ""
        self.swaps, self.level, self.wishes = "", 3, {}
        self.lots, self.deal = (
            {},
            "",
        )  # обмены сайта: номер → (отдаём, получаем); deal: чем кончаются
        self.gifts, self.levels = [], {}
        self.album, self.people = [], []  # коллекции в справочнике; кого находит поиск игроков
        self.refusing, self.silent = {}, False  # каким предметам отказ; сервер не пишет sendOk
        self.failing = (
            None  # (адрес, данные игры) → чем ответить вместо обычного; None: ответить как всегда
        )
        self.batches = []  # события, пришедшие одним запросом
        self.lose = []  # «after»: принял, но ответ пропал; «before»: запрос не дошёл
        self.dug_out = {}  # когда соседа откопали
        self.dig_now = False  # откапывает сразу, как на живой ферме 25.12.2026
        self.dig_price = 0  # зомбаксов за то, чтобы откопаться самому
        self.newcomers, self.lists = (
            [13, 14],
            [],
        )  # кого показывает «Игроки» первыми; какие списки читали
        self.everyone = (13, 14)  # кого показывает полный список игроков
        self.bury_slots, self.bury_refusal = [], ""  # места для соседей; чем сервер отказывает
        self.stored, self.brains, self.buffs, self.pits = (
            [],
            0,
            [],
            [],
        )  # склад построек, мозги, бонусы, ямы
        self.pit_owners, self.bare = set(), set()  # у кого яма; у кого стучать некуда
        self.silent = set()  # чью ферму сервер не присылает
        self.pit = {"state": "DIGGING", "users": [{"user": "x", "depth": 7}]}  # яма друга
        self.guarded, self.opened = set(), set()  # у кого сторож; у кого открывали сундуки
        self.orchards, self.ripe, self.watered = set(), set(), []  # сады; созревшие; кого полили
        self.trip = 0
        self.articles, self.entered, self.verdict = {}, "", ""
        self.fest, self.extra = {}, {}  # что ещё стоит у друга; добавка к состоянию игрока
        self.areas, self.islands, self.track_home_brains = (
            [],
            [],
            False,
        )  # участки; острова; мозги дома
        self.world = None  # своя карта, если нужна тесная ферма
        self.cash, self.thief = 7, False  # thief: зомбаксы пропадают сами
        self.stubborn = set()  # какие действия сервер молча не выполняет
        self.broken = 0  # столько раз справочник ответит ошибкой
        self.forest = 1  # сколько обычных ёлок у друга
        self.finished = {}  # друг → постройки, которые подарков больше не берут
        self.by_thing, self.says_limit = (
            False,
            False,
        )  # как сервер с 25.12.2026: в записях предмет, а не набор; о пределе говорит
        self.trees, self.packs, self.limit = [], [], 100  # что уже подарено; предел сервера
        self.cones, self.tables = [], []  # с чьих Чудо-елей собрано; на чьих столах наш подарок
        self.coins, self.xp, self.storage = 1000, 40, {}
        self.abroad = []  # что сделано на других островах
        self.isle, self.isles = "main", {}  # где хозяин; его острова: имя → объекты
        self.klads = {}  # секретные клады: игрок → (объект, сколько копок осталось)
        self.prices, self.crafts = {}, {}  # цены склада; работа: (из чего, монеты, что, сколько)
        self.objects = [
            self.obj(1, "P_1", 0, 0, jobFinishTime=-1),
            self.obj(2, "P_1", 4, 0, jobFinishTime=-1),
            self.obj(3, "GROUND", 8, 0),
            self.obj(4, "FENCE", 20, 20),
            self.obj(5, "TREE", 30, 30, materialCount=9),
            self.obj(6, "WG", 32, 30),
            self.obj(7, "PALACE", 40, 40, users=[
                {"id": "1.103.8", "itemId": "PACK_PAID"}, {"id": "1.103.9", "itemId": "PACK_FREE"},
            ]),
        ]  # fmt: skip
        # Ответы гостю, как у живого сервера 24.12.2026: номер события, потом добыча или отказ без номера
        self.live, self.stolen, self.spent_farms, self.away = False, set(), set(), set()
        self.finds, self.paid = [], []  # чьи клады прячут лопату; за что пришлось бы платить
        self.friends, self.rich, self.here = [20], set(), ME  # rich: у кого лучшие места для копки
        self.names = {"1.103.8": EVIL, "1.103.9": "Аня"}

    @staticmethod
    def obj(number, item, x, y, **extra):
        return {"id": number, "item": f"@{item}", "x": x, "y": y, **extra}

    def did(self, action):
        return [e for e in self.events if e.get("action") == action]

    def steal(self):
        """Игру открыли в другом окне: прежняя сессия больше не действует. Ключ при этом не меняется."""
        self.kicked = True

    # Страницы

    def handle(self, route):
        request, url = route.request, urlsplit(route.request.url)
        if url.hostname != "zombiefarm.top":
            self.other.append(request.url)
            return route.abort()
        self.paths.append(url.path)
        if self.failing:
            sent = parse_qs(request.post_data or "") if url.path == "/zombiesp/go" else {}
            if answer := self.failing(request.url, sent.get("data", [""])[0]):
                return route.fulfill(**answer)
        if url.path.endswith("world.bin") and self.world:
            return route.fulfill(body=self.world)
        if url.path in FILES:
            return route.fulfill(body=FILES[url.path])
        if url.path == "/zombiesp/items" and self.broken:
            self.broken -= 1
            return route.fulfill(status=502, body="")
        if url.path == "/zombiesp/items":
            return route.fulfill(json=ITEMS + self.album)
        if url.path == "/zombiesp/go":
            data = parse_qs(request.post_data)
            if self.lose and '"sendGift"' in data["data"][0]:
                if self.lose.pop(0) == "after":
                    self.game(data["data"][0], data["crc"][0])
                return route.fulfill(status=502, body="")
            return route.fulfill(body=self.game(data["data"][0], data["crc"][0]))
        if request.method == "POST":
            self.posts.append((url.path, parse_qs(request.post_data)))
            if url.path.startswith("/obmen/") and (
                lot := self.lots.pop(url.path.split("/")[2], None)
            ):
                self.trade(*lot)
            if url.path == "/promo" and self.verdict:  # ответ на код: та же страница с карточкой
                body = self.html(url.path, "").replace("<form", self.verdict + "<form", 1)
                return route.fulfill(content_type="text/html; charset=utf-8", body=body)
            return route.fulfill(content_type="text/html", body=self.refuse or SENT)
        headers = {"content-type": "text/html; charset=utf-8"}
        if self.csp:
            headers["content-security-policy"] = self.csp
        if url.path == "/players" and "q" in parse_qs(url.query):
            return route.fulfill(headers=headers, body=self.search(parse_qs(url.query)))
        return route.fulfill(headers=headers, body=self.html(url.path, url.query))

    def search(self, query):
        """Поиск по нику или номеру: разметка как на настоящем сайте, по два игрока на странице."""
        q, number = query["q"][0], int(query.get("page", ["1"])[0])
        rows = [p for p in self.people if q.lower() in p["name"].lower() or q == str(p["id"])]
        body = ""
        for p in rows[number * 2 - 2 : number * 2]:
            action = "remove" if p.get("friend", True) else "add"
            body += (
                f'<li class="person" data-friend-id="{p["id"]}"><img class="ava" src="/ava.png">'
                f'<a href="/players/{p["id"]}"><span class="person-name">{html.escape(p["name"])}'
                f'</span></a><span class="person-login">ID {p["id"]} · Уровень {p["level"]}</span>'
                f"{form(action, p['id'])}</li>"
            )
        if number * 2 < len(rows):
            body += (
                f'<a href="/players?q={quote(q)}&amp;sort=id&amp;page={number + 1}">Дальше →</a>'
            )
        return f"<!doctype html><body><ul>{body}</ul></body>"

    def html(self, path, query=""):
        menu = '<nav><ul><li class="m"><a class="l" href="/players">Игроки</a></li></ul></nav>'
        body = "<h1>Зомби Ферма</h1><p>Новости сайта.</p>"
        if path == "/play" and self.logged_in:
            values = {"channelid": "1", "siteid": "103", "UID": "777", "auth": "SECRET"}
            values |= {"items_hash": self.items_hash} if self.items_hash else {}
            pairs = ",".join(
                f"{k}: {json.dumps(v)}" for k, v in (values | {"digestVer": "v1"}).items()
            )
            body = f'<div id="game">Игра</div><script>var flashvars = {{{pairs}}};</script>'
        elif path == "/profile":
            body = "".join(form("remove", n) for n in self.friends) + form("answer", 25)
        elif path == "/besedka":
            body = "".join(
                f'<article class="bes-post"><span class="bes-login">id{n}</span>'
                f'<p class="bes-text">{text}</p></article>'
                for n, text in self.talk
            ) + form("add", 31).replace("/profile/friends/add", "/besedka/friend")
        elif path == "/obmen":
            body = self.swaps
        elif path == "/news":
            body = f"<main>{self.news}</main>"
            if self.articles:  # как на сайте: длинная новость в списке обрезана
                body = (
                    "<main>"
                    + "".join(
                        f'<article class="card news-full"><h2><a href="/news/{n}">Новость {n}</a></h2>'
                        f'<div class="news-body"><p>{text[:120]}</p></div><p class="news-more">'
                        f'<a href="/news/{n}">Читать полностью →</a></p></article>'
                        for n, text in self.articles.items()
                    )
                    + "</main>"
                )
        elif path.startswith("/news/"):
            body = f"<main><article>{self.articles[int(path[6:])]}</article></main>"
        elif path == "/promo":
            body = f"<main><p>{self.entered}</p>"
            body += '<form method="post" action="/promo"><input name="csrf" value="t">'
            body += '<input name="code"><button>Ок</button></form></main>'
        elif path == "/players":
            newest = parse_qs(query).get("sort") == ["id-desc"]
            body = "".join(form("add", n) for n in (self.newcomers if newest else self.everyone))
            self.lists.append("новички" if newest else "весь")
        style = "<style>* { color: red !important; font-size: 40px }</style>"
        return f"<!doctype html><html><head>{style}</head><body>{menu}{body}</body></html>"

    # Протокол игры

    def game(self, data, crc):
        assert crc == md5(data + salt(data))
        body = json.loads(data)
        reply = {"cmd": body["type"], "id": str(body["id"])}
        if body["type"] == "TIME":
            self.kicked = False  # сам ключ на живом сервере во всех сессиях один и тот же
            start = f"{body['id']}SECRET"
            assert body["auth"] == md5(start + salt(start))
            reply |= {"key": f"zf:{self.key}", "time": 1000}
        elif self.kicked or body["sig"] != md5(f"zf:{self.key}{body['id']}SECRETlocal"):
            reply = {"cmd": "ERR", "msg": "SERVER_OTHER_WINDOW"}
        elif body["type"] == "START":
            infos = list(self.islands)
            if self.track_home_brains and self.isle != "main":
                used = sum(
                    2 if o["item"].endswith(("2", "COOK")) else 1
                    for o in self.objects
                    if o["item"].startswith(("@WG", "@SG", "@COOK"))
                )
                infos = [x for x in infos if x.get("locationId") != "main"] + [
                    {"locationId": "main", "occupiedBrainsCount": used, "maxGameObjectId": 300}
                ]
            reply["state"] = {
                "gameMoney": self.coins, "cashMoney": self.cash, "experience": self.xp, "level": self.level,
                "storageItems": [{"item": f"@{k}", "count": n} for k, n in self.storage.items()],
                "remoteNewYear": self.trees, "remoteTrickTreating": self.packs,
                "remoteValentineCollect": self.cones, "remoteThanksgiving": self.tables,
                "locationInfos": infos, "storageGameObjects": self.stored, "brainsCount": self.brains,
                "burySlots": self.bury_slots, "remoteFertilizeFruitTree": self.watered,
                "buffs": {"list": self.buffs}, "remoteMonsterPit": self.pits, "allMissions": self.missions, "gifts": self.gifts, "collectionItems": {},
            } | self.extra  # fmt: skip
            place = {
                "location": {"id": self.isle, "openedAreas": self.areas},
                "gameObjects": self.isles.get(self.isle, self.objects),
            }
            reply["params"] = {"event": place}
        else:
            self.batches.append(body["events"])
            answers = [answer for e in body["events"] if (answer := self.event(e))]
            reply["events"] = [x for a in answers for x in (a if isinstance(a, list) else [a])]
        text = json.dumps(reply)
        return zlib.compress(f"{md5(text)}${text}".encode())

    def trade(self, give, want):
        """Вещи набора C в поддельном справочнике зовутся C_1. robbed: набор забрали, детали не дали."""
        sets = self.extra.get("collectionItems", {})
        for x in give:
            if (part := x["item"][1:] + "_1") in sets and self.deal != "late":
                sets[part] -= x["count"]
                assert sets[part] >= 0
        for x in want:
            if not self.deal:
                self.storage[x["item"][1:]] = self.storage.get(x["item"][1:], 0) + x["count"]
            if self.deal == "gift":
                self.gifts.append(
                    {"id": 900, "item": x["item"], "count": x["count"], "user": "1.103.20"}
                )

    def visitor(self, event):
        """Гость на чужой ферме. Пределы и отказы как в игре, платное записываем в paid."""
        action, seen = event["action"], {"id": event["id"]}
        no = lambda msg: {"type": "alert", "msg": msg}
        loot = {"type": "pickup", "action": "add", "pickups": [{"type": "coins", "count": 7}]}
        if action == "pick" and event.get("objId"):
            thing = self.field.get(event["objId"])
            assert thing, "забирает то, чего на ферме нет"
            if self.here in self.guarded:
                return [seen, no("SERVER_PICKUPBOX_GUARDED")]
            if event["objId"] in self.stolen:
                return [seen, no("SERVER_PICKUPBOX_STOLEN"), loot]
            left = thing.get("materials", 1)
            assert left > 0, "забирает больше мешков, чем есть"
            thing["materials"] = left - 1
            self.opened.add(self.here)
            return [seen, loot]
        if action == "remoteDig":
            count = self.extra.get("remoteTreasure", [])
            mine = next((x for x in count if x["user"] == self.here), None)
            if (mine and mine["count"] <= 0) or sum(5 - x["count"] for x in count) >= 100:
                self.paid.append(event)
                return [seen | no("SERVER_REMOTE_TREASURE_NO_TRIES")]
            if self.refusing.get("dig"):
                return [seen | no(self.refusing["dig"])]
            if not mine:
                count.append(mine := {"user": self.here, "count": 5})
            mine["count"] -= 1
            place, more = self.klads.get(self.here, (None, 0))
            if place == event["objId"] and more:
                self.dug.append(self.here)
                self.klads[self.here] = (place, more - 1)
                return [seen | no("SERVER_TREASURE_FOUND"), seen | loot]
            if self.here in self.finds:
                self.finds.remove(self.here)
                mine["count"] += 1
                self.dug.append(self.here)
                return [seen | loot | {"pickups": [{"type": "shovel", "remoteUser": self.here}]}]
        if action == "remoteFriendTransform":
            if self.refusing.get("trap"):
                return [seen | no(self.refusing["trap"])]
            if self.extra.get("friendsTransformCount", 0) >= 50:
                self.paid.append(event)
            self.extra["friendsTransformCount"] = self.extra.get("friendsTransformCount", 0) + 1
            return [seen | loot]
        if action == "remoteMonsterPit":
            if sum(u["depth"] for u in self.pit.get("users", [])) >= 100:
                self.paid.append(event)
            self.pits.append({"user": self.here})
            return [seen | no("SERVER_MONSTER_PIT_DIG_OK")]
        return None

    def event(self, event):
        self.events.append(event)
        if self.isle != "main":
            self.abroad.append(event)
        action = event["action"]
        if action in ("buy", "cook", "craft"):
            self.cash -= (self.surprise or {}).get(event.get("itemId"), 0)
        if action in self.stubborn:
            return None
        ground = self.isles.get(self.isle, self.objects)
        target = next((o for o in ground if o["id"] == event.get("objId")), None)
        if action == "getInfo":
            cards = [
                {
                    "id": u,
                    "name": self.names.get(u, "друг"),
                    "level": self.levels.get(u, 1),
                    "liteGameState": {"wishlist": self.wishes.get(u, [])},
                }
                for u in event["players"]
            ]
            return {"type": "players", "players": cards}
        if action == "gameState" and not event["user"]:  # переезд на свой остров
            known = [x["locationId"] for x in self.islands]  # открытый остров выбирают на глобусе
            assert event["locationId"] in self.isles
            assert event["locationId"] in known or target and event["travelId"] == 0
            self.isle, self.here = event["locationId"], ME
            if self.isle not in known:
                self.islands.append({"locationId": self.isle, "maxGameObjectId": 400})
            return {"type": "gameState", "gameObjects": self.isles[self.isle]}
        if action == "gameState":
            if event["user"] in self.silent:
                return {"type": "alert", "msg": "SERVER_ERROR"}
            self.here, self.isle = event["user"], "main"
            guest = [
                self.obj(1, "BOX", 0, 0),
                self.obj(9, "BAG", 5, 5),
                self.obj(2, "FENCE", 1, 1),
                self.obj(3, "ELKA", 2, 2),
            ]
            guest.append(self.obj(4, "PALACE", 3, 3))
            if self.here in self.pit_owners:
                guest.append(self.obj(5, "PIT", 7, 7, **self.pit))
            if self.here in self.bare:
                guest = [self.obj(2, "FENCE", 1, 1)]
            for n in range(1, self.forest):
                guest.append(self.obj(100 + n, "ELKA", 10 + n, 2))
            if self.here in self.guarded:
                guest.append(self.obj(6, "GUARD", 8, 8))
            if self.here in self.orchards | self.ripe:
                end = -1 if self.here in self.ripe else 9_000_000
                guest.append(self.obj(8, "APPLE", 9, 9, fertilized=False, jobFinishTime=end))
            if self.here in self.rich:
                guest += [self.obj(n, "D_IDOL2", n, 9) for n in range(10, 15)]
            guest += self.fest.get(self.here, [])
            reply = {"type": "gameState", "haveTreasure": True, "gameObjects": guest}
            if self.live:
                reply |= {"haveTreasure": self.here not in self.spent_farms}
                reply |= {"isAway": self.here in self.away, "location": {"id": "main"}}
                self.field = {o["id"]: o for o in guest}
            return reply
        if self.live and self.here != ME and (answer := self.visitor(event)):
            return answer
        if action == "remoteDig":
            self.dug.append(self.here)
            self.xp += 2
            loot = [{"type": "coins", "count": 150 if self.here in self.rich else 5}]
            drop = {"id": event["id"], "type": "pickup", "action": "add", "pickups": loot}
            place, left = self.klads.get(self.here, (None, 0))
            if place == event["objId"] and left:  # копка в месте секретного клада
                self.klads[self.here] = (place, left - 1)
                return [{"id": event["id"], "type": "alert", "msg": "SERVER_TREASURE_FOUND"}, drop]
            return drop
        if action == "remoteTrickTreating" and event["objId"] in self.finished.get(self.here, []):
            return [{"id": event["id"]}, {"type": "alert", "msg": "SERVER_NY_TREE_FINISHED"}]
        if action == "remoteTrickTreating":
            pack = {"PACK_FREE": "@CAKE"}.get(event["itemId"]) if self.by_thing else None
            pack = pack or f"@{event['itemId']}"
            if sum(p["item"] == pack for p in self.packs) < self.limit:
                self.packs.append({"item": pack, "user": self.here})
            elif self.says_limit:
                return [{"id": event["id"]}, {"type": "alert", "msg": "CANT_SENT_FREE_BY_LIMIT"}]
        elif action == "remoteNewYear":
            self.trees.append({"treeId": str(event["objId"]), "user": self.here})
        elif action == "remoteValentineCollect":
            self.cones.append({"user": self.here, "count": 0})
        elif action == "remoteThanksgiving":
            self.tables.append({"user": self.here})
        if action == "bury":
            if self.extra.get("buriedBy"):
                return {"id": event["id"], "type": "alert", "msg": "SERVER_CANT_DIG_WHILE_BURIED"}
            if self.bury_refusal:
                return {"id": event["id"], "type": "alert", "msg": self.bury_refusal}
            if (
                self.dug_out.get(event["user"], 0) + 300 > time.time()
            ):  # откопанного пять минут не закопать
                return {"id": event["id"], "type": "alert", "msg": "SERVER_TOO_FAST_BURY"}
            self.bury_slots[event["slot"]]["user"] = event["user"]
        if action == "digOut" and event["user"] == ME:  # откопаться самому
            assert self.extra["buriedBy"] and event["slot"] == -1
            self.cash -= self.dig_price
            if self.dig_now:
                self.extra = {k: v for k, v in self.extra.items() if k != "buriedBy"}
                return {"id": event["id"], "type": "buried", "user": ME, "buriedBy": None}
            self.extra["buriedUntil"] = 9_000_000
            return {"id": event["id"], "type": "alert", "msg": "SERVER_DIG_OUT_BEGIN"}
        if action == "digOut":
            self.dug_out[event["user"]] = time.time()
            next(x for x in self.bury_slots if x["user"] == event["user"])["user"] = None
        if action == "cancelGift":
            self.gifts = [g for g in self.gifts if g["id"] != event["gift"]["id"]]
        if action == "chop":
            n = event["instruments"]["MAGIC_WAND"]
            assert 0 < n <= min(self.storage["MAGIC_WAND"], target["materialCount"])
            self.storage["MAGIC_WAND"] -= n
            target["materialCount"] -= n
            if not target["materialCount"]:
                ground.remove(target)
        if action == "upgrade" and self.isle != "main":
            target["level"] = target.get("level", 0) + 1
        if action == "sell" and self.thief:
            self.cash -= 1
        if action == "placeFromStorage":
            row = next(x for x in self.stored if x["item"] == f"@{event['itemId']}")
            row["count"] -= 1
            self.stored = [x for x in self.stored if x["count"] > 0]
            ground.append(self.obj(event["objId"], event["itemId"], event["x"], event["y"]))
        if action in ("stop", "cancel") and target:  # «домой» и «отменить», как в игре
            for key in ("jobEndTime", "target", "currentRecipe"):
                target.pop(key, None)
            target.update(started=False, isUp=False)
            if action == "cancel":
                target["pendingRecipes"] = []
        if action == "pick" and self.here == ME and target and target.get("materials"):
            goods = target["materials"]  # у рабочих это список, у кладоискателя число
            target["materials"] = goods - 1 if isinstance(goods, int) else goods[1:]
        if action == "gain" and self.here == ME and target and "playerStatus" in self.extra:
            cost = lambda o: 2 if o["item"].endswith("2") else 1
            busy = sum(cost(o) for o in self.objects if o.get("jobEndTime") and o is not target)
            if busy + cost(target) + self.extra["playerStatus"]["useBrain"] > self.brains:
                return {"type": "alert", "msg": "SERVER_NO_BRAINS"}
            target |= {"jobEndTime": 9_000_000, "target": {"id": event["extraId"]}}
            if self.trip:  # ходка заданной длины, как при «Супер-добыче»
                target |= {"jobStartTime": 0, "jobEndTime": self.trip}
        if action == "moveToStorage":
            ground.remove(target)
            row = next((x for x in self.stored if x["item"] == target["item"]), None)
            if row:
                row["count"] += 1
            else:
                self.stored.append({"item": target["item"], "count": 1})
        if action == "remoteExchange":
            if self.deal == "late":
                return {"id": event["id"], "type": "alert", "msg": "SERVER_TRADER_TO_LATE"}
            self.trade(event["give"], event["want"])
            msg = "SERVER_TRADER_EXCHANGE_SUCCESFULL"
            return {"id": event["id"], "type": "alert", "msg": msg}
        if action == "remoteFertilizeFruitTree":
            self.watered.append({"user": self.here})
        if action == "pick" and event.get("objId") and self.here != ME:
            self.opened.add(self.here)
        if action == "remoteMonsterPit":
            self.pits.append({"user": self.here})
        if action == "move":
            target.update(x=event["x"], y=event["y"])
        if action == "applyGift":
            self.gifts = [g for g in self.gifts if g["id"] != event["gift"]["id"]]
        if action == "sendGift" and event["gift"]["item"][1:] in self.extra.get(
            "collectionItems", {}
        ):
            thing, have = event["gift"]["item"][1:], self.extra["collectionItems"]
            if thing in self.refusing:
                return {"id": event["id"], "type": "alert", "msg": self.refusing[thing]}
            assert have[thing] > 0 and event["gift"]["count"] == 1
            have[thing] -= 1
            return None if self.silent else {"id": event["id"], "type": "gift", "action": "sendOk"}
        if action == "sendGift":
            self.storage["GIFT"] -= 1
        if action == "dig":
            target.update(item="@GROUND")
            self.xp += 1
        elif action == "pick" and target and target["item"] == "@P_1":
            target.update(item="@SLAG")
            target.pop("jobFinishTime")
            self.storage["S_1"] = self.storage.get("S_1", 0) + 1
        elif action == "craft":
            parts, coins, result, count = self.crafts[event["itemId"]]
            if self.coins < coins or any(self.storage.get(k, 0) < n for k, n in parts.items()):
                return {"id": event["id"], "type": "alert", "msg": "SERVER_NO_MATERIALS"}
            self.coins -= coins
            for part, n in parts.items():
                self.storage[part] -= n
            if result == "COINS":
                self.coins += count
            else:
                self.storage[result] = self.storage.get(result, 0) + count
        elif action == "sell" and event.get("itemId") in self.prices:
            assert self.storage[event["itemId"]] >= event["count"] > 0
            self.storage[event["itemId"]] -= event["count"]
            self.coins += self.prices[event["itemId"]] * event["count"]
        elif action == "sell" and "itemId" in event:
            self.coins += 22 * event["count"]
            self.storage.pop(event["itemId"])
        elif action == "sell":
            self.objects.remove(target)
        elif action == "buy" and "objId" not in event:  # одежда: на поле не ставят
            pass
        elif action == "buy":
            extra = {"id": event["itemId"], "type": "extra", "buyCoins": 50000}
            item = next((i for i in ITEMS if i["id"] == event["itemId"]), extra)
            self.coins -= item["buyCoins"]
            if target is None:
                target = self.obj(event["objId"], item["id"], event["x"], event["y"])
                ground.append(target)
            target["item"] = f"@{item['id']}"
            if item["type"] == "seed":
                target["jobFinishTime"] = 3_600_000
        elif action == "trick":
            target["users"] = [u for u in target["users"] if u["id"] != event["extraId"]]
        return None
