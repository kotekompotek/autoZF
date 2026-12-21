from __future__ import annotations

import tomllib
from dataclasses import dataclass, field, fields
from pathlib import Path

RPS_LIMIT = 10.0  # условие разрешения администрации от 21.12.2026


@dataclass
class Config:
    max_rps: float = 2.0
    min_sleep: float = 60
    max_sleep: float = 1800
    accept_gifts: bool = True
    sell_crops: bool = True
    sell_materials: bool = False
    coin_reserve: int = 0
    crop: str | None = None
    keep: dict[str, int] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not 0 < self.max_rps <= RPS_LIMIT:
            raise ValueError(f"max_rps должен быть больше 0 и не больше {RPS_LIMIT:g}")
        if not 0 < self.min_sleep <= self.max_sleep:
            raise ValueError("нужно 0 < min_sleep <= max_sleep")


def load(path: Path) -> Config:
    if not path.exists():
        return Config()
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    unknown = set(data) - {f.name for f in fields(Config)}
    if unknown:
        raise ValueError(f"неизвестные параметры в {path}: {', '.join(sorted(unknown))}")
    return Config(**data)
