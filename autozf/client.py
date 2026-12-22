"""Игровая сессия: TIME -> START -> EVT."""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

import requests

from .auth import BASE_URL, GameAuth
from .protocol import CLIENT_VERSION, ProtocolError, decode, encode

Event = dict[str, Any]


class RateLimiter:
    """Не меньше 1/max_rps секунд между любыми двумя запросами."""

    def __init__(
        self,
        max_rps: float,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._interval = 1 / max_rps
        self._clock, self._sleep = clock, sleep
        self._next = 0.0

    def set_rate(self, max_rps: float) -> None:
        self._interval = 1 / max_rps

    def wait(self) -> None:
        delay = self._next - self._clock()
        if delay > 0:
            self._sleep(delay)
        self._next = self._clock() + self._interval


class GameClient:
    BATCH = 20

    def __init__(self, http: requests.Session, auth: GameAuth, limiter: RateLimiter) -> None:
        self._http, self._auth, self._limiter = http, auth, limiter
        self._started = time.monotonic()
        self._session_key: str | None = None
        self._request_id = 1
        self._server_time = 0
        self._digests: dict[str, str] | None = None
        self._event_id = 0

    @property
    def user(self) -> str:
        return self._auth.user

    def now_ms(self) -> int:
        """Часы клиента. Сервер переводит в них все jobFinishTime и jobEndTime."""
        return int((time.monotonic() - self._started) * 1000)

    def _post(self, path: str, form: dict[str, str] | None = None) -> requests.Response:
        self._limiter.wait()
        response = self._http.post(f"{BASE_URL}{path}", data=form, timeout=60)
        response.raise_for_status()
        return response

    def _call(self, payload: dict[str, Any]) -> dict[str, Any]:
        request_id = self._request_id
        self._request_id += 1
        form = encode(
            payload,
            request_id=request_id,
            user=self._auth.user,
            auth_key=self._auth.auth_key,
            session_key=self._session_key,
        )
        message = decode(self._post("/zombiesp/go", form).content)
        if str(message.get("id")) != str(request_id):
            raise ProtocolError("ответ пришёл на другой запрос")
        if message.get("key") is not None:
            self._session_key = message["key"]
        return message

    def items(self) -> list[dict[str, Any]]:
        return self._post("/zombiesp/items").json()

    def _get(self, path: str) -> requests.Response:
        self._limiter.wait()
        response = self._http.get(f"{BASE_URL}{path}", timeout=60)
        response.raise_for_status()
        return response

    def resource(self, path: str) -> bytes:
        """Файл клиента по имени из digests.txt, например res/compositions.soc."""
        root = "/zf/res-sp/"
        if self._digests is None:
            lines = self._get(f"{root}{self._auth.digest_ver}digests.txt").text.splitlines()
            pairs = (line.split("=", 1) for line in lines if "=" in line and line[0] != "!")
            self._digests = dict(pairs)
        if path not in self._digests:
            raise ProtocolError(f"в списке файлов клиента нет {path}")
        folder, _, name = path.rpartition("/")
        return self._get(
            f"{root}{folder + '/' if folder else ''}{self._digests[path]}{name}"
        ).content

    def use(self, auth: GameAuth) -> None:
        """Сменить ключ входа: после нового входа на сайт старый не действует."""
        self._auth = auth
        self.reset()

    def reset(self) -> None:
        """Забыть сессию: следующий snapshot() начнёт её заново."""
        self._session_key = None

    def connect(self) -> None:
        self.reset()
        self._request_id = 1
        reply = self._call({"type": "TIME", "clientVersion": CLIENT_VERSION})
        self._server_time = int(reply["time"])
        self._request_id = self._server_time

    def snapshot(self) -> dict[str, Any]:
        """Полное состояние игры."""
        if self._session_key is None:
            self.connect()
        return self._call(
            {
                "type": "START",
                "clientTime": self.now_ms(),
                "serverTime": self._server_time,
                "lang": "ru",
            }
        )

    def send(self, events: list[Event]) -> list[Event]:
        """Отправить действия. Недопустимые сервер молча пропускает: сверяйте snapshot()."""
        replies: list[Event] = []
        self.sent: dict[int, Event] = {}  # номер события → событие: ответы ссылаются на номер
        for start in range(0, len(events), self.BATCH):
            batch = []
            for event in events[start : start + self.BATCH]:
                self._event_id += 1
                batch.append({**event, "id": self._event_id})
                self.sent[self._event_id] = event
            reply = self._call({"type": "EVT", "events": batch, "time": self.now_ms()})
            replies += [e for e in reply.get("events", []) if set(e) - {"id"}]
        return replies

    def players(self, users: list[str]) -> dict[str, Event]:
        """Карточки игроков: имя, уровень, список желаний (`liteGameState.wishlist`)."""
        found: dict[str, Event] = {}
        for start in range(0, len(users), 100):
            ask = {"type": "players", "action": "getInfo", "players": users[start : start + 100]}
            for reply in self.send([ask]):
                found |= {card["id"]: card for card in reply.get("players", [])}
        return found

    def visit(self, user: str, location: str = "main") -> Event | None:
        """Перейти на ферму игрока (свой id = вернуться домой). Возвращает её состояние."""
        event = {"type": "gameState", "action": "gameState", "locationId": location}
        event |= {"user": user, "objId": None, "travelId": None}
        replies = self.send([event])
        return next((e for e in replies if e.get("type") == "gameState"), None)
