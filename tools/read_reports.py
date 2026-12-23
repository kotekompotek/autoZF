"""Скачать, проверить и расшифровать отчёты autoZF. Нужен закрытый ключ автора, в репозитории его нет.

Запуск: pip install cryptography requests; python tools/read_reports.py autozf-reports-key.pem [папка] [--watch]
Печатает только новые строки. Всё, что приходило, копится рядом в файлах «….history.txt».
--watch: проверять раз в две минуты, пока не остановят.
Подпись говорит, что отчёт прислала та же установка и его не меняли. Подробнее: docs/reports.md.
"""

import base64
import gzip
import hashlib
import io
import json
import re
import sys
import time
from pathlib import Path

from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, utils
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

SITE, INDEX = "https://textdb.dev/api/data/", "autozf-reports-1"
SLOT = re.compile(r"autozf-([0-9a-f]{20})-\d{4}-\d\d-\d\d")
LIMIT = 5_000_000  # отчёт после распаковки: больше настоящий не бывает


def verify(slot: str, sealed: str) -> str:
    """Проверить подпись и вернуть зашифрованное тело; ValueError, если это не отчёт из этой ячейки."""
    try:
        data = json.loads(sealed)
        key, body = base64.b64decode(data["open"], validate=True), data["body"]
        sign = base64.b64decode(data["sign"], validate=True)
        if data["slot"] != slot or hashlib.sha256(key).hexdigest()[:20] != SLOT.fullmatch(slot)[1]:
            raise ValueError("ключ не от этой установки")
        public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), key)
        pair = utils.encode_dss_signature(
            int.from_bytes(sign[:32], "big"), int.from_bytes(sign[32:], "big")
        )
        public.verify(pair, f"{slot}\n{body}".encode(), ec.ECDSA(hashes.SHA256()))
    except InvalidSignature:
        raise ValueError("подпись не сошлась") from None
    except (KeyError, TypeError, AttributeError) as error:
        raise ValueError("это не отчёт") from error
    return body


def decrypt(body: str, secret) -> str:
    wrapped, iv, data = (base64.b64decode(part) for part in body.split("."))
    oaep = padding.OAEP(padding.MGF1(hashes.SHA256()), hashes.SHA256(), None)
    try:
        packed = AESGCM(secret.decrypt(wrapped, oaep)).decrypt(iv, data, None)
    except InvalidTag:
        raise ValueError("не расшифровывается") from None
    with gzip.open(io.BytesIO(packed)) as stream:
        text = stream.read(LIMIT + 1)
    if len(text) > LIMIT:
        raise ValueError("слишком большой")
    return text.decode()


def news(old: str, new: str) -> list[str]:
    """Чего из нового отчёта не было в прошлом: и журнал, и подробности только дописываются."""
    out = []
    for title in ("Журнал:", "Подробности:"):
        was, now = (part(text, title) for text in (old, new))
        same = next((k for k in range(min(len(was), len(now)), 0, -1) if was[-k:] == now[:k]), 0)
        out += now[same:]
    return out


def part(text: str, title: str) -> list[str]:
    """Строки раздела: от заголовка до пустой строки."""
    lines = text.split("\n")
    if title not in lines:
        return []
    rest = lines[lines.index(title) + 1 :]
    return rest[: rest.index("")] if "" in rest else rest


def main() -> int:
    args = [x for x in sys.argv[1:] if x != "--watch"]
    if not args:
        print(__doc__)
        return 1
    secret = serialization.load_pem_private_key(Path(args[0]).read_bytes(), None)
    folder = Path(args[1] if len(args) > 1 else "reports")
    folder.mkdir(exist_ok=True)
    if "--watch" not in sys.argv:
        return fetch(secret, folder)
    while True:
        try:
            fetch(secret, folder, quiet=True)
        except OSError as error:  # сайт временно не отвечает: requests наследует OSError
            print(f"не прочиталось, попробую снова: {error}", flush=True)
        time.sleep(120)


def fetch(secret, folder: Path, quiet: bool = False) -> int:
    import requests

    def get(key):
        answer = requests.get(SITE + key, timeout=30)
        answer.raise_for_status()
        answer.encoding = "utf-8"
        return answer.text

    good = bad = 0
    for slot in dict.fromkeys(get(INDEX).splitlines()):
        if not SLOT.fullmatch(slot):
            continue
        time.sleep(0.3)
        sealed = get(slot)
        if sealed == "deleted":
            continue
        try:
            text = decrypt(verify(slot, sealed), secret)
            good += 1
            file, past = folder / f"{slot}.txt", folder / f"{slot}.history.txt"
            old = file.read_text(encoding="utf-8") if file.exists() else ""
            if old == text:
                continue
            fresh = news(old, text)
            file.write_text(text, encoding="utf-8")
            with past.open("a", encoding="utf-8") as history:
                history.writelines(line + "\n" for line in fresh)
            print(f"\n=== {slot}: {text.splitlines()[0]}, новых строк {len(fresh)}")
            print("\n".join(fresh), flush=True)
        except ValueError as error:
            bad += 1
            print(f"{slot}: отброшен, {error}")
    if not quiet:
        print(f"отчётов: {good}, отброшено: {bad}, папка: {folder}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
