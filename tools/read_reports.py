"""Скачать, проверить и расшифровать отчёты autoZF. Нужен закрытый ключ автора, в репозитории его нет.

Запуск: pip install cryptography requests; python tools/read_reports.py autozf-reports-key.pem [папка]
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


def main() -> int:
    import requests

    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    secret = serialization.load_pem_private_key(Path(sys.argv[1]).read_bytes(), None)
    folder = Path(sys.argv[2] if len(sys.argv) > 2 else "reports")
    folder.mkdir(exist_ok=True)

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
            (folder / f"{slot}.txt").write_text(
                decrypt(verify(slot, sealed), secret), encoding="utf-8"
            )
            good += 1
        except ValueError as error:
            bad += 1
            print(f"{slot}: отброшен, {error}")
    print(f"отчётов: {good}, отброшено: {bad}, папка: {folder}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
