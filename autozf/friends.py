"""Друзья через страницу https://zombiefarm.top/players: принять заявки и отправить новые."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from html.parser import HTMLParser
from urllib.parse import urljoin

import requests

from .auth import BASE_URL, AuthError
from .client import RateLimiter

PLAYERS_URL = f"{BASE_URL}/players?sort=id"
NEWEST_URL = f"{BASE_URL}/players?sort=id-desc"  # недавно зарегистрировавшиеся первыми
KINDS = {"add", "answer", "remove", "cancel"}  # remove = уже друг, cancel = заявка отправлена


@dataclass
class Form:
    kind: str
    action: str
    fields: dict[str, str]

    @property
    def player(self) -> str:
        return self.fields.get("id", "")


class _Page(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.forms: list[Form] = []
        self.next_href: str | None = None
        self._form: Form | None = None
        self._href: str | None = None
        self._text = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "form":
            action = values.get("action") or ""
            path = action.split("?")[0].rstrip("/")
            kind = path.rsplit("/", 1)[-1]
            if path.startswith("/profile/friends/") and kind in KINDS:
                self._form = Form(kind, path, {})
        elif tag == "input" and self._form is not None and values.get("name"):
            if values.get("type") != "submit":
                self._form.fields[values["name"]] = values.get("value") or ""
        elif tag == "a":
            self._href, self._text = values.get("href"), ""

    def handle_data(self, data: str) -> None:
        if self._href is not None:
            self._text += data

    def handle_endtag(self, tag: str) -> None:
        if tag == "form" and self._form is not None:
            if self._form.player:
                self.forms.append(self._form)
            self._form = None
        elif tag == "a":
            if self._href and self._text.strip().startswith("Дальше"):
                self.next_href = self._href
            self._href = None


def parse_players(html: str) -> tuple[list[Form], str | None]:
    """Формы дружбы на странице и ссылка «Дальше»."""
    page = _Page()
    page.feed(html)
    return page.forms, page.next_href


SENT = "Заявка в друзья отправлена"  # ответ сайта на принятую заявку


@dataclass
class SyncResult:
    next_url: str | None = None
    friends: set[str] = field(default_factory=set)
    strangers: set[str] = field(default_factory=set)
    asked: set[str] = field(default_factory=set)
    added: int = 0
    accepted: int = 0
    limited: bool = False  # сайт перестал принимать заявки


class Friends:
    def __init__(
        self, http: requests.Session, limiter: RateLimiter, friend_limiter: RateLimiter
    ) -> None:
        self._http, self._limiter, self._friend_limiter = http, limiter, friend_limiter
        self.stopped: Callable[[], bool] = lambda: False  # просят ли прерваться

    def _get(self, url: str) -> str:
        self._limiter.wait()
        response = self._http.get(url, timeout=30)
        response.raise_for_status()
        if "/login" in response.url:
            raise AuthError("страница игроков требует входа")
        return response.text

    def _act(self, form: Form, extra: dict[str, str] | None = None) -> str | None:
        """Отправить форму. None: просят прерваться, поэтому ничего не отправлено."""
        self._friend_limiter.wait()  # не больше friends_per_minute заявок в минуту
        if self.stopped():
            return None
        self._limiter.wait()
        data = {**form.fields, **(extra or {})}
        response = self._http.post(f"{BASE_URL}{form.action}", data=data, timeout=30)
        response.raise_for_status()
        return response.text

    def sync(
        self,
        start_url: str | None,
        max_actions: int,
        max_pages: int,
        asked: frozenset[str] = frozenset(),
    ) -> SyncResult:
        """Пройти несколько страниц списка игроков: принять входящие заявки, отправить новые.

        asked: кого уже звали; второй раз не зовём, человек мог отказать.
        """
        result = SyncResult(asked=set(asked))
        url = start_url if start_url and start_url.startswith(f"{BASE_URL}/players") else None
        url = url or PLAYERS_URL
        for _ in range(max_pages):
            forms, next_href = parse_players(self._get(url))
            for form in forms:
                done = result.added + result.accepted
                if form.kind == "remove":
                    result.friends.add(form.player)
                    continue
                result.strangers.add(form.player)
                if form.kind == "answer" and done < max_actions:
                    if self._act(form, {"accept": "1"}) is None:
                        result.next_url = url
                        return result
                    result.accepted += 1
                    result.strangers.discard(form.player)
                    result.friends.add(form.player)
                elif form.kind == "add" and done < max_actions and form.player not in result.asked:
                    reply = self._act(form)
                    if reply is None or SENT not in reply:
                        result.next_url = url  # сайт не принял: видимо, лимит заявок, ждём
                        result.limited = reply is not None
                        return result
                    result.asked.add(form.player)
                    result.added += 1
            if result.added + result.accepted >= max_actions:
                result.next_url = url  # на этой странице могли остаться игроки
                return result
            next_url = urljoin(url, next_href) if next_href else None
            if not next_url or not next_url.startswith(f"{BASE_URL}/players"):
                result.next_url = None  # список закончился: в следующий раз с начала
                return result
            url = result.next_url = next_url
        return result
