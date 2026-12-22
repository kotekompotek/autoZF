"""Вход на сайт и получение параметров игры со страницы /play."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path

import requests

from . import __version__

BASE_URL = "https://zombiefarm.top"
# Поддержка игры (письмо от 22.12.2026) просит формат, совместимый с браузерным, вместо стандартного
# идентификатора Python, и чтобы запросы бота оставались узнаваемыми. Строку согласуем с ними.
USER_AGENT = (
    f"Mozilla/5.0 (compatible; autoZF/{__version__}; +https://github.com/kotekompotek/autoZF)"
)


class AuthError(Exception):
    pass


@dataclass(frozen=True)
class GameAuth:
    user: str
    auth_key: str
    digest_ver: str = ""  # версия списка файлов клиента


def parse_flashvars(html: str) -> GameAuth:
    match = re.search(r"\bflashvars\s*=\s*\{(.*?)\}\s*;", html, re.DOTALL)
    if not match:
        raise AuthError("на странице /play нет параметров игры: вход не выполнен?")
    pairs = re.findall(r'(\w+)\s*:\s*("(?:[^"\\]|\\.)*")', match.group(1))
    values = {key: json.loads(value) for key, value in pairs}
    try:
        user = f"{values['channelid']}.{values['siteid']}.{values['UID']}"
        return GameAuth(user, values["auth"], values.get("digestVer", ""))
    except KeyError as exc:
        raise AuthError(f"в параметрах игры нет поля {exc}") from exc


def new_session() -> requests.Session:
    session = requests.Session()
    session.headers["User-Agent"] = USER_AGENT
    return session


def login(session: requests.Session, username: str, password: str) -> None:
    # fp и dev (отпечаток браузера) остаются пустыми: бот их не подделывает.
    form = {"next": "/play", "fp": "", "dev": "", "login": username, "password": password}
    response = session.post(f"{BASE_URL}/login", data=form, timeout=30)
    response.raise_for_status()


def fetch_game_auth(session: requests.Session) -> GameAuth:
    response = session.get(f"{BASE_URL}/play", timeout=30)
    response.raise_for_status()
    return parse_flashvars(response.text)


def save_cookies(session: requests.Session, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as file:
        json.dump(session.cookies.get_dict(domain="zombiefarm.top"), file)


def load_cookies(session: requests.Session, path: Path) -> bool:
    if not path.exists():
        return False
    for name, value in json.loads(path.read_text(encoding="utf-8")).items():
        session.cookies.set(name, value, domain="zombiefarm.top")
    return True
