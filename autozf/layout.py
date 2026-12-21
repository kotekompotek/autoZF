"""Размеры объектов и карта острова из файлов клиента: какие клетки заняты и где можно строить."""

from __future__ import annotations

import struct
import zlib
from typing import Any

from .state import Catalog, State

Rect = tuple[int, int, int, int]  # x, y, ширина, высота в единицах координат объектов

CELL = 2  # одна клетка карты world.bin — это 2×2 единицы координат
BASE_AREA = 1  # значение клеток, открытых с самого начала


class LayoutError(Exception):
    """Файл клиента не разобрался: строить по нему нельзя."""


class _Reader:
    def __init__(self, raw: bytes) -> None:
        try:
            self.data = zlib.decompress(raw) if raw[:1] == b"\x78" else raw
        except zlib.error as exc:
            raise LayoutError(f"файл не распаковался: {exc}") from exc
        self.pos = 0

    def integer(self) -> int:
        if self.pos + 4 > len(self.data):
            raise LayoutError("файл короче, чем ожидалось")
        (value,) = struct.unpack_from(">i", self.data, self.pos)
        self.pos += 4
        return value

    def count(self, limit: int) -> int:
        value = self.integer()
        if not 0 <= value <= limit:
            raise LayoutError(f"неправдоподобное число {value}")
        return value

    def skip(self, size: int) -> None:
        self.pos += size
        if self.pos > len(self.data):
            raise LayoutError("файл короче, чем ожидалось")

    def finish(self) -> None:
        if self.pos != len(self.data):
            raise LayoutError("в конце файла остались лишние данные")


def parse_compositions(raw: bytes) -> dict[str, Rect]:
    """res/compositions.soc: имя анимации объекта -> занимаемый прямоугольник."""
    reader = _Reader(raw)
    sizes: dict[str, Rect] = {}
    for _ in range(reader.count(100_000)):
        length = reader.count(200)
        name = reader.data[reader.pos : reader.pos + length].decode("latin-1")
        reader.skip(length + 1)  # имя и один байт-флаг
        rect = (reader.integer(), reader.integer(), reader.integer(), reader.integer())
        reader.skip(12 * reader.count(1000))  # части картинки: по три числа
        sizes[name] = rect
    reader.finish()
    return sizes


def parse_world(raw: bytes) -> list[list[int]]:
    """world.bin: номер участка для каждой клетки карты, cells[y][x]."""
    reader = _Reader(raw)
    cols, rows = reader.count(4096), reader.count(4096)
    cells = [[reader.integer() for _ in range(cols)] for _ in range(rows)]
    reader.finish()
    return cells


class Layout:
    def __init__(self, sizes: dict[str, Rect], cells: list[list[int]], catalog: Catalog) -> None:
        self.sizes, self.cells, self.catalog = sizes, cells, catalog

    def size(self, item_id: str, rotate: int = 0) -> Rect | None:
        """Прямоугольник предмета относительно его точки привязки."""
        names = self.catalog.get(item_id).get("objAnim") or []
        if not names:
            return None
        rect = self.sizes.get(names[rotate] if rotate < len(names) else names[0])
        return rect if rect and rect[2] > 0 and rect[3] > 0 else None

    def rect(self, obj: dict[str, Any]) -> Rect | None:
        size = self.size(obj["item"], obj.get("rotate") or 0)
        return size and (obj["x"] + size[0], obj["y"] + size[1], size[2], size[3])

    def unknown(self, state: State) -> list[str]:
        """Предметы на ферме, размер которых неизвестен. Пока они есть, строить нельзя."""
        return sorted({obj["item"] for obj in state.objects if self.rect(obj) is None})

    def buildable(self, state: State) -> set[int]:
        values = {BASE_AREA}
        for area in self.catalog.get(state.location).get("areas", []):
            if area.get("name") in state.opened_areas:
                values.update(area.get("cells", []))
        return values

    def free_spots(
        self, state: State, item_id: str, anchor: tuple[int, int], step: int
    ) -> list[tuple[int, int]]:
        """Свободные места под предмет на сетке с шагом step, ближайшие к anchor первыми."""
        size = self.size(item_id)
        if size is None or self.unknown(state):
            return []
        taken = set()
        for obj in state.objects:
            x0, y0, width, height = self.rect(obj)
            taken.update((x, y) for x in range(x0, x0 + width) for y in range(y0, y0 + height))
        values = self.buildable(state)
        rows, cols = len(self.cells), len(self.cells[0]) if self.cells else 0

        def fits(left: int, top: int) -> bool:
            for x in range(left + size[0], left + size[0] + size[2]):
                for y in range(top + size[1], top + size[1] + size[3]):
                    if not (0 <= x < cols * CELL and 0 <= y < rows * CELL):
                        return False
                    if (x, y) in taken or self.cells[y // CELL][x // CELL] not in values:
                        return False
            return True

        spots = [
            (x, y)
            for x in range(anchor[0] % step, cols * CELL, step)
            for y in range(anchor[1] % step, rows * CELL, step)
            if fits(x, y)
        ]
        return sorted(spots, key=lambda s: (abs(s[0] - anchor[0]) + abs(s[1] - anchor[1]), s))
