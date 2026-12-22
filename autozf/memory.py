"""Память бота между запусками: кого уже посетили сегодня, где остановились в списке игроков."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

MOSCOW = timezone(timedelta(hours=3))  # клады обновляются в полночь по Москве


def game_day() -> str:
    return datetime.now(MOSCOW).date().isoformat()


class Memory:
    def __init__(self, path: Path | None = None) -> None:
        self.path = path
        self.data: dict[str, Any] = {}
        if path is not None and path.exists():
            self.data = json.loads(path.read_text(encoding="utf-8"))

    def save(self) -> None:
        if self.path is None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(self.data, ensure_ascii=False), encoding="utf-8")

    def today(self, day: str | None = None) -> dict[str, Any]:
        """Счётчики текущего игрового дня; в новый день начинаются заново."""
        day = day or game_day()
        if self.data.get("day") != day:
            self.data.update(day=day, visited=[], answered=[], full={}, digs=0)
        return self.data
