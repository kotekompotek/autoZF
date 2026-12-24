"""Собирает autozf/data/dig_odds.json: что и с каким шансом копается у друзей.

Источник: открытые страницы коллекций справочника https://zombiefarm.top/wiki/kollekcii, раздел
«Где копать у друзей». Страниц около пятидесяти, между запросами пауза. Шансы на сайте меняют
обновления игры, поэтому таблицу стоит пересобирать: python tools/update_dig_odds.py [папка со страницами]
После этого обновить DIG_ODDS в userscript/autozf.user.js: tests/test_userscript.py сверяет их.
"""

import json
import re
import sys
import time
import urllib.request
from pathlib import Path

SITE = "https://zombiefarm.top/wiki"
OUT = Path(__file__).resolve().parents[1] / "autozf/data/dig_odds.json"
ROW = re.compile(r'href="/wiki/item/(\w+)"(?:(?!href="/wiki/item/).)*?1 из (\d+)', re.DOTALL)


def page(name: str, folder: Path | None) -> str:
    if folder:
        return (folder / f"{name.split('/')[-1]}.html").read_text(encoding="utf-8")
    time.sleep(0.5)
    with urllib.request.urlopen(f"{SITE}/{name}", timeout=30) as reply:
        return reply.read().decode("utf-8")


def odds(html: str) -> tuple[int, dict[str, int]]:
    """Знаменатель «под любым другим объектом» (0, если такого нет) и таблица «объект → 1 из N»."""
    start = html.find("Где копать у друзей")
    if start < 0:
        return 0, {}
    ends = [i for mark in ("<h2", "<h3") if (i := html.find(mark, start)) > 0]
    part = html[start : min(ends, default=len(html))]
    usual = re.search(
        r"Под любым другим объектом у друзей\s*(?:<[^>]+>\s*)*—\s*(?:<[^>]+>\s*)*1 из (\d+)", part
    )
    return int(usual.group(1)) if usual else 0, {i: int(n) for i, n in ROW.findall(part)}


def main() -> None:
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    if folder:
        names = sorted(p.stem for p in folder.glob("*.html"))
    else:
        names = sorted(set(re.findall(r'href="/wiki/item/(C_\w+)"', page("kollekcii", None))))
    usual, places = {}, {}
    for name in names:
        other, found = odds(page(f"item/{name}", folder))
        if other:
            usual.setdefault(str(other), []).append(name)
        for obj, n in found.items():
            places.setdefault(obj, []).append(f"{name}:{n}")
    groups = {}  # у многих объектов набор одинаковый: пишем его один раз
    for obj, row in sorted(places.items()):
        groups.setdefault(" ".join(row), []).append(obj)
    table = {
        "usual": " ".join(f"{name}:{n}" for n, names in usual.items() for name in names),
        "places": {row: " ".join(objects) for row, objects in sorted(groups.items())},
    }
    text = json.dumps(table, ensure_ascii=False, indent=1) + "\n"
    OUT.write_text(text, encoding="utf-8", newline="\n")
    print(f"объектов {len(places)}, наборов {len(groups)}, байт {len(text)}")


if __name__ == "__main__":
    main()
