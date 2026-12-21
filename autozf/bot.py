from __future__ import annotations

import logging
import time
from collections import Counter

import requests

from .client import GameClient
from .config import Config
from .planner import next_wakeup, plan
from .protocol import ProtocolError
from .state import Catalog, State

log = logging.getLogger("autozf")


class Bot:
    def __init__(self, client: GameClient, catalog: Catalog, config: Config) -> None:
        self.client, self.catalog, self.config = client, catalog, config

    def read(self) -> State:
        message = self.client.snapshot()
        return State.parse(message, self.client.now_ms())

    def cycle(self, dry_run: bool = False) -> State:
        before = self.read()
        events = plan(before, self.catalog, self.config)
        summary = Counter(event["action"] for event in events)
        log.info(
            "ур. %d, монет %d, опыт %d; план: %s",
            before.level,
            before.coins,
            before.xp,
            ", ".join(f"{name}×{count}" for name, count in summary.items()) or "ничего",
        )
        if dry_run or not events:
            return before
        self.client.send(events)
        after = self.read()  # сервер не сообщает об отказах, поэтому сверяемся
        log.info("итог: монеты %+d, опыт %+d", after.coins - before.coins, after.xp - before.xp)
        left = plan(after, self.catalog, self.config)
        if len(left) >= len(events):
            log.warning("действия не изменили состояние: сервер их, видимо, отклонил")
        return after

    def run(self) -> None:
        failures = 0
        while True:
            try:
                delay = next_wakeup(self.cycle(), self.config)
                failures = 0
            except (requests.RequestException, ProtocolError) as exc:
                failures += 1
                if failures >= 5:
                    raise
                # Долгая пауза: возможно, игра открыта в браузере, не отбираем сессию.
                delay = min(300 * failures, 1800)
                log.error("ошибка: %s", exc)
                self.client.reset()
            log.info("следующий цикл через %d с", delay)
            time.sleep(delay)
