from __future__ import annotations

import logging
import threading
import time
from collections import Counter
from collections.abc import Callable
from typing import Any

import requests

from .auth import AuthError, GameAuth
from .client import GameClient
from .config import Config
from .friends import NEWEST_URL, Friends
from .layout import Layout
from .memory import Memory
from .needs import Needs
from .planner import (
    has_full_tree,
    knockers,
    next_wakeup,
    part_chain,
    plan,
    plan_bury,
    plan_free_gifts,
    plan_host,
    plan_quest_gifts,
    plan_visit,
    record_dig,
)
from .protocol import ProtocolError
from .state import Catalog, State, ref

log = logging.getLogger("autozf")
Event = dict[str, Any]
KNOCK_AGAIN = 3 * 3600  # через сколько секунд вернуться к ёлке, под которой не было места
NEWEST_EVERY = 2 * 3600  # как часто первыми звать недавно зарегистрировавшихся
LIMIT_PAUSE = 30 * 60  # пауза, когда сайт перестал принимать заявки в друзья


class Bot:
    def __init__(
        self,
        client: GameClient,
        catalog: Catalog,
        config: Config,
        friends: Friends | None = None,
        memory: Memory | None = None,
        layout: Layout | None = None,
        login: Callable[[], GameAuth] | None = None,
    ) -> None:
        self.client, self.catalog, self.config = client, catalog, config
        self.layout, self.login = layout, login
        self.needs = Needs(catalog)
        self.friends, self.memory = friends, memory or Memory()
        self.wishes: dict[str, list[str]] = {}
        self.stop = threading.Event()  # просьба остановиться после текущего действия

    def plan(self, state: State) -> list[Event]:
        if self.layout is not None and self.config.expand:
            unknown = self.layout.unknown(state)
            if unknown:
                log.warning("грядки не докупаю: неизвестен размер %s", ", ".join(unknown[:5]))
        prefix = self.client.user.rsplit(".", 1)[0]
        events = plan(state, self.catalog, self.config, self.layout, self.needs)
        names = [*self.config.neighbours, *self.memory.data.get("friends", [])]
        users = [f"{prefix}.{n}" for n in names]
        gifts = plan_free_gifts(state, self.catalog, self.config, users, self.wishes)
        gifts += plan_quest_gifts(state, self.catalog, self.config, self.needs, prefix)
        host = plan_host(state, self.catalog, self.client.user)[0]
        host = host if self.config.accept_guests else []
        return events + host + plan_bury(state, self.config, prefix) + gifts

    def look_at_friends(self) -> None:
        """Списки желаний друзей: что из бесплатного кому дарить."""
        prefix = self.client.user.rsplit(".", 1)[0]
        users = [f"{prefix}.{name}" for name in self.memory.data.get("friends", [])]
        if self.config.free_gifts and users:
            self.wishes = {
                user: [ref(i) for i in card.get("liteGameState", {}).get("wishlist", []) if i]
                for user, card in self.client.players(users).items()
            }

    def write_guests(self, state: State) -> None:
        """Книга гостей: кто, в какие дни и сколько дарил, потратил ли зомбаксы."""
        visits = plan_host(state, self.catalog, self.client.user)[1]
        if not visits or not self.config.accept_guests:
            return
        book, day = self.memory.data.setdefault("guests", {}), self.memory.today()["day"]
        cards = self.client.players(sorted({visit["user"] for visit in visits}))
        for visit in visits:
            page = book.setdefault(visit["user"], {"days": {}, "gifts": 0, "paid": 0, "cash": 0})
            page["name"] = cards.get(visit["user"], {}).get("name", page.get("name", ""))
            page["days"][day] = page["days"].get(day, 0) + 1
            page["gifts"] += visit["count"]
            page["paid"] += bool(visit["cash"])
            page["cash"] += visit["cash"]
        self.memory.save()
        log.info("гости: %s", ", ".join(sorted({book[v["user"]]["name"] for v in visits})))

    def read(self) -> State:
        message = self.client.snapshot()
        return State.parse(message, self.client.now_ms())

    def collect(self, replies: list[Event]) -> Counter[str]:
        """Подобрать выпавшую добычу и вернуть, сколько чего получено."""
        loot: Counter[str] = Counter()
        pickups = [
            pickup
            for event in replies
            if event.get("type") == "pickup" and event.get("action") == "add"
            for pickup in event.get("pickups", [])
        ]
        for event in replies:
            if event.get("type") == "alert":
                log.info("сервер: %s", event.get("msg"))
        if pickups:
            self.client.send([{"type": "pickup", "action": "pick", "pickups": pickups}])
            for pickup in pickups:
                loot[pickup.get("type", "?")] += pickup.get("count", 1)
        return loot

    def cycle(self, dry_run: bool = False) -> State:
        before = self.read()
        self.look_at_friends()
        events = self.plan(before)
        summary = Counter(event["action"] for event in events)
        log.info(
            "ур. %d, монет %d, опыт %d; план: %s",
            before.level,
            before.coins,
            before.xp,
            ", ".join(f"{name}×{count}" for name, count in summary.items()) or "ничего",
        )
        if dry_run:
            return before
        self.write_guests(before)  # до приёма подарков: потом гостя в списке уже нет
        if events:
            self.collect(self.client.send(events))
        try:
            if not self.stop.is_set():
                self.social(before)
        except (requests.RequestException, ProtocolError, AuthError) as exc:
            log.error("друзья и гости: %s", exc)
        after = self.read()  # сервер не сообщает об отказах, поэтому сверяемся
        log.info("итог: монеты %+d, опыт %+d", after.coins - before.coins, after.xp - before.xp)
        if events and len(self.plan(after)) >= len(events):
            log.warning("действия не изменили состояние: сервер их, видимо, отклонил")
        return after

    def social(self, state: State) -> None:
        if self.friends is not None and self.config.add_friends:
            self.sync_friends()
        if self.config.visit_friends and not self.stop.is_set():
            self.visit_all(state)

    def sync_friends(self) -> None:
        data, config, now = self.memory.data, self.config, time.time()
        if now < data.get("friends_after", 0):
            return
        newest = now - data.get("newest_at", 0) > NEWEST_EVERY
        result = self.friends.sync(
            NEWEST_URL if newest else data.get("players_url"),
            config.friend_actions_per_cycle,
            config.friend_pages_per_cycle,
            frozenset(data.get("asked", [])),
        )
        known = (set(data.get("friends", [])) | result.friends) - result.strangers
        data.update(friends=sorted(known), asked=sorted(result.asked))
        if newest:
            data["newest_at"] = now
        else:
            data["players_url"] = result.next_url
        if result.limited:
            data["friends_after"] = now + LIMIT_PAUSE
            log.info("друзья: сайт не принимает заявки, пауза %d мин", LIMIT_PAUSE // 60)
        self.memory.save()
        log.info(
            "друзья: принято %d, отправлено заявок %d, всего друзей известно %d",
            result.accepted,
            result.added,
            len(known),
        )

    def visit_all(self, state: State) -> None:
        """Обойти соседей и друзей, у которых сегодня ещё не были."""
        today, config = self.memory.today(), self.config
        prefix = self.client.user.rsplit(".", 1)[0]
        users = [f"{prefix}.{name}" for name in [*config.neighbours, *today.get("friends", [])]]
        # ответный стук: гость отметился в наших постройках, а мы с тех пор у него не были
        answered = today.setdefault("answered", [])
        came = [user for user in knockers(state, self.client.user) if user not in answered]
        todo = [user for user in users if user not in today["visited"]]
        # под ёлкой не было места: хозяин соберёт пряники, зайдём ещё раз
        full, now = today.setdefault("full", {}), time.time()
        retry = [user for user, after in full.items() if after <= now]
        todo = list(dict.fromkeys([*came, *todo, *retry]))[: config.visits_per_cycle]
        total: Counter[str] = Counter()
        # сверх дневного лимита каждая копка тратит супер-лопату со склада
        shovels = state.storage.get("SHOVEL_EXTRA", 0) if config.use_shovels else 0
        limit = max(config.digs_per_day, today["digs"]) + shovels
        for index, user in enumerate(todo):
            if self.stop.is_set():
                todo = todo[:index]
                break
            if user in came:
                answered.append(user)
            farm = self.client.visit(user)
            again = user in today["visited"]
            if not again:
                today["visited"].append(user)
            full.pop(user, None)
            if farm is not None:
                if has_full_tree(farm, self.catalog, self.client.user):
                    full[user] = now + KNOCK_AGAIN
                digs = 0 if again else min(config.digs_per_friend, limit - today["digs"])
                done = frozenset(
                    str(gift.get("treeId") or gift.get("item", "")).removeprefix("@")
                    for gift in state.gifted
                    if gift.get("user") == user
                )
                fed = user in state.fertilized
                stats = self.memory.data.setdefault("dig_stats", {})
                wanted = frozenset(self.needs.wanted_collection_items(state))
                collections = frozenset(
                    self.needs.wanted_collections(state, only_open=True)
                    | part_chain(state, self.catalog, self.needs)[1]
                )
                events = plan_visit(
                    farm,
                    self.catalog,
                    config,
                    digs,
                    self.client.user,
                    done,
                    fed,
                    stats,
                    wanted,
                    collections,
                )
                if events:
                    replies = self.client.send(events)
                    sent = getattr(self.client, "sent", {})
                    objects = {obj["id"]: obj for obj in farm.get("gameObjects", [])}
                    for reply in replies:
                        event = sent.get(reply.get("id"), {})
                        if event.get("action") == "remoteDig" and reply.get("type") == "pickup":
                            item = ref(objects.get(event["objId"], {}).get("item", "?"))
                            record_dig(stats, item, reply.get("pickups", []))
                    total += self.collect(replies)
                    today["digs"] += sum(e["action"] == "remoteDig" for e in events)
            self.memory.save()
        if todo:
            self.client.visit(self.client.user)  # домой
            log.info(
                "в гостях у %d: монеты +%d, опыт +%d, предметов коллекций +%d",
                len(todo),
                total["coins"],
                total["xp"],
                total["collection"],
            )

    def pause(self, seconds: float) -> None:
        # не stop.wait: на Windows его не прерывает Ctrl+C, а sleep прерывает
        time.sleep(seconds)

    def rest(self, delay: float) -> None:
        """Ждать следующего круга; паузу занимают заявки в друзья, на ферму они не влияют."""
        end = time.monotonic() + delay
        while (left := end - time.monotonic()) > 0 and not self.stop.is_set():
            busy = self.memory.data.get("friends_after", 0) > time.time()
            if self.friends is None or not self.config.add_friends or busy or left < 90:
                self.pause(left)
                return
            try:
                self.sync_friends()
            except (requests.RequestException, AuthError) as exc:
                log.error("друзья: %s", exc)
                self.memory.data["friends_after"] = time.time() + 300
            self.pause(5)

    def run(self) -> None:
        failures = 0
        while not self.stop.is_set():
            try:
                delay = next_wakeup(self.cycle(), self.config)
                failures = 0
            except (requests.RequestException, ProtocolError, AuthError) as exc:
                self.client.reset()
                if "OTHER_WINDOW" in str(exc):
                    delay = self.config.other_window_wait
                    log.info("игра открыта в другом окне, не мешаю %d мин", delay // 60)
                else:
                    failures += 1
                    if failures >= 10:
                        raise
                    delay = min(60 * failures, 1800)
                    log.error("ошибка: %s", exc)
                    self.sign_in_again()
            if self.stop.is_set():
                return
            log.info("следующий круг через %d с", delay)
            self.rest(delay)

    def sign_in_again(self) -> None:
        """Сессия сайта могла истечь: взять свежий ключ или войти заново."""
        if self.login is None:
            return
        try:
            self.client.use(self.login())
        except (requests.RequestException, AuthError) as exc:
            log.error("вход: %s", exc)
