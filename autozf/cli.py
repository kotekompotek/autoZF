from __future__ import annotations

import argparse
import getpass
import logging
import os
import sys
from pathlib import Path

import requests

from . import agent, auth, config
from .bot import Bot
from .client import GameClient, RateLimiter
from .friends import Friends
from .layout import Layout, LayoutError, parse_compositions, parse_world
from .memory import Memory
from .protocol import ProtocolError
from .state import Catalog

HOME = Path.home() / ".autozf"
COOKIES = HOME / "cookies.json"


def sign_in(session: requests.Session, *, interactive: bool) -> auth.GameAuth:
    username, password = os.getenv("ZF_LOGIN"), os.getenv("ZF_PASSWORD")
    if interactive:
        username = username or input("Логин: ")
        password = password or getpass.getpass("Пароль: ")
    if not username or not password:
        raise auth.AuthError("сессии нет: выполните autozf login")
    session.cookies.clear()
    auth.login(session, username, password)
    game = auth.fetch_game_auth(session)
    auth.save_cookies(session, COOKIES)
    return game


def open_game(session: requests.Session) -> auth.GameAuth:
    if auth.load_cookies(session, COOKIES):
        try:
            return auth.fetch_game_auth(session)
        except auth.AuthError:
            pass  # сессия истекла, входим заново
    return sign_in(session, interactive=False)


def guest_table(book: dict[str, dict]) -> str:
    """Сначала потратившие зомбаксы, потом те, кто приходит чаще."""
    order = sorted(book.items(), key=lambda p: (-p[1]["cash"], -len(p[1]["days"]), -p[1]["gifts"]))
    lines = [f"{'Игрок':<28}{'Дней':>6}{'Подарков':>10}{'Платных':>9}{'Зомбаксов':>11}  Профиль"]
    for user, page in order:
        name = page.get("name") or "игрок"
        lines.append(
            f"{name[:27]:<28}{len(page['days']):>6}{page['gifts']:>10}{page['paid']:>9}"
            f"{page['cash']:>11}  {auth.BASE_URL}/players/{user.rsplit('.', 1)[-1]}"
        )
    return "\n".join(lines) if book else "Пока никто не стучал."


def load_layout(client: GameClient, catalog: Catalog) -> Layout | None:
    """Размеры объектов и карта. Без них бот играет, но ничего не строит."""
    try:
        sizes = parse_compositions(client.resource("res/compositions.soc"))
        return Layout(sizes, parse_world(client.resource("world.bin")), catalog)
    except (LayoutError, ProtocolError, requests.RequestException) as exc:
        logging.getLogger("autozf").warning("строить не буду, карта не загрузилась: %s", exc)
        return None


def main() -> int:
    parser = argparse.ArgumentParser(prog="autozf", description="Автоматическая «Зомби Ферма»")
    parser.add_argument("--config", type=Path, default=Path("config.toml"))
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("login", help="войти и сохранить сессию")
    commands.add_parser("plan", help="показать план, ничего не делая")
    commands.add_parser("once", help="один цикл")
    commands.add_parser("run", help="играть непрерывно")
    commands.add_parser("guests", help="книга гостей: кто стучал и кто тратил зомбаксы")
    commands.add_parser("agent", help="JSON-интерфейс для ИИ-агента (stdin/stdout)")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):  # в журнале на Windows иначе портится русский текст
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", stream=sys.stderr)

    try:
        settings = config.load(args.config)
        if args.command == "guests":
            print(guest_table(Memory(HOME / "state.json").data.get("guests", {})))
            return 0
        session = auth.new_session(settings.user_agent)
        if args.command == "login":
            print("Вход выполнен:", sign_in(session, interactive=True).user)
            return 0
        limiter = RateLimiter(settings.max_rps)
        client = GameClient(session, open_game(session), limiter)
        friends = Friends(session, limiter, RateLimiter(settings.friends_per_minute / 60))
        memory = Memory(HOME / "state.json")
        catalog = Catalog(client.items())
        layout = load_layout(client, catalog)
        bot = Bot(client, catalog, settings, friends, memory, layout, lambda: open_game(session))
        if args.command == "run":
            bot.run()
        elif args.command == "agent":
            agent.serve(bot, sys.stdin, sys.stdout)
        else:
            bot.cycle(dry_run=args.command == "plan")
    except KeyboardInterrupt:
        return 130
    except (auth.AuthError, ProtocolError, requests.RequestException, ValueError) as exc:
        print(f"Ошибка: {exc}", file=sys.stderr)
        return 1
    return 0
