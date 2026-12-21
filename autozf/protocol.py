"""Кодирование запросов и разбор ответов /zombiesp/go. Подробности: docs/protocol.md."""

from __future__ import annotations

import json
import zlib
from hashlib import md5 as _md5
from typing import Any

SALT_SUFFIX = "stufff..."
SESSION_SALT = "local"  # сервер отдаёт функцию соли, которая всегда возвращает эту строку
CLIENT_VERSION = 1464934649


class ProtocolError(Exception):
    """Сервер ответил не так, как ожидает протокол."""


class ServerError(ProtocolError):
    """Сервер вернул cmd=ERR."""


def md5(text: str) -> str:
    return _md5(text.encode()).hexdigest()


def _js_len(text: str) -> int:
    """Длина строки как в ActionScript: в единицах UTF-16."""
    return len(text.encode("utf-16-le")) // 2


def salt(text: str) -> str:
    return f"{_js_len(text)}{md5(text + SALT_SUFFIX)}"


def encode(
    payload: dict[str, Any], *, request_id: int, user: str, auth_key: str, session_key: str | None
) -> dict[str, str]:
    """Собрать поля формы для POST /zombiesp/go."""
    body = {**payload, "id": request_id, "user": user}
    if session_key is None:
        base = f"{request_id}{auth_key}"
        body["auth"] = md5(base + salt(base))
    else:
        body["sig"] = md5(f"{session_key}{request_id}{auth_key}{SESSION_SALT}")
    data = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    return {"data": data, "crc": md5(data + salt(data)), "gz": "y"}


def decode(raw: bytes) -> dict[str, Any]:
    """Разобрать ответ вида [zlib](<md5>$<json>)."""
    if raw[:1] == b"\x78":
        try:
            raw = zlib.decompress(raw)
        except zlib.error as exc:
            raise ProtocolError(f"не удалось распаковать ответ: {exc}") from exc
    try:
        text = raw.decode("utf-8")
        head, sep, tail = text.partition("$")
        message = json.loads(tail if sep and len(head) < 48 else text)
    except ValueError as exc:
        raise ProtocolError("ответ сервера не похож на JSON") from exc
    if not isinstance(message, dict) or "cmd" not in message:
        raise ProtocolError("в ответе сервера нет cmd")
    if message["cmd"] == "ERR":
        raise ServerError(str(message.get("msg", "без описания")))
    return message
