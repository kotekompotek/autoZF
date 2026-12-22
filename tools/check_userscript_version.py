"""Проверка для CI: скрипт для Tampermonkey изменён, значит, его версия должна вырасти.

Запуск: python tools/check_userscript_version.py <коммит, с которым сравнить>
"""

import re
import subprocess
import sys
from pathlib import Path

NAME = "userscript/autozf.user.js"


def version(text: str) -> tuple[int, ...]:
    found = re.search(r"^// @version\s+(\d+(?:\.\d+)*)\s*$", text, re.MULTILINE)
    if not found:
        raise SystemExit(f"{NAME}: нет строки @version вида 1.2.3")
    return tuple(map(int, found.group(1).split(".")))


def problem(old: str, new: str) -> str | None:
    """Что не так с новой версией файла; None, если всё в порядке."""
    if old == new or version(new) > version(old):
        return None
    return f"{NAME} изменён, а @version не выросла: Tampermonkey не обновит скрипт у людей"


def main() -> int:
    base = sys.argv[1]
    subprocess.run(["git", "cat-file", "-e", f"{base}^{{commit}}"], check=True)
    old = subprocess.run(["git", "show", f"{base}:{NAME}"], capture_output=True, check=False)
    if old.returncode:
        print("в прежнем коммите скрипта нет, сравнивать не с чем")
        return 0
    new = (Path(__file__).parent.parent / NAME).read_bytes()
    error = problem(old.stdout.decode(), new.decode())
    print(error or "версия скрипта в порядке")
    return bool(error)


if __name__ == "__main__":
    sys.exit(main())
