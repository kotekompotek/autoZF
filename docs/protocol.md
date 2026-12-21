# API «Зомби Фермы»

Восстановлено 21.12.2026 по клиенту игры (Flash под Ruffle) и проверено запросами к серверу.

## Авторизация

1. `POST /login`: `login`, `password`, `next`, `fp`, `dev`. Сайт ставит cookie. `fp` и `dev` — отпечаток браузера, бот оставляет их пустыми.
2. `GET /play`: в HTML есть объект `flashvars`. Нужны `channelid`, `siteid`, `UID` и `auth`.
3. Игрок в API: `user = "<channelid>.<siteid>.<UID>"`.

## Запрос

`POST /zombiesp/go`, форма:

| Поле | Значение |
|---|---|
| `data` | JSON сообщения с полями `id` и `user` |
| `crc` | `md5(data + salt(data))` |
| `gz` | `y`: ответ сжат zlib |

`salt(s) = len(s) + md5(s + "stufff...")`

Подпись внутри `data`:

- первый запрос: `auth = md5(a + salt(a))`, где `a = id + flashvars.auth`;
- дальше: `sig = md5(sessionKey + id + flashvars.auth + "local")`.

`sessionKey` приходит в поле `key` ответа. `"local"` возвращает функция соли, которую сервер отдаёт отдельным SWF.

Настоящий клиент добавляет к `salt` ещё одну часть из загрузчика. Она не восстановлена, поэтому `crc` ответа бот не проверяет. Сервер принимает запросы и без неё.

Ответ: `<md5>$<json>`. Ошибка: `cmd = "ERR"`, текст в `msg`.

## Сессия

1. `{"type":"TIME","clientVersion":1464934649}` → `time`, `key`. Дальше `id` растёт на 1, начиная с `time`.
2. `{"type":"START","clientTime":…,"serverTime":…,"lang":"ru"}` → `state` (монеты, склад, подарки, квесты) и `params.event.gameObjects` (объекты на карте).
3. `{"type":"EVT","events":[…],"time":…}` → `events`. У каждого события свой растущий `id`.

Время в `jobFinishTime` и `jobEndTime` дано в миллисекундах по часам клиента, то есть в той же шкале, что и `clientTime`.

**Недопустимые действия сервер молча пропускает**: ответ такой же, как при успехе. Проверить результат можно только новым `START`.

Справочник предметов: `POST /zombiesp/items`, обычный JSON.

## Проверенные действия

Общие поля: `type: "item"`, `action`.

| Действие | Поля | Результат |
|---|---|---|
| `pick` | `objId` | урожай на склад, растение → `@SLAG` |
| `dig` | `objId` | `@SLAG` → `@GROUND`, +1 опыт |
| `buy` | `itemId`, `objId`, `x`, `y` | посадить на `@GROUND` |
| `sell` | `itemId`, `count` | продать со склада |
| `gain` | `objId` работника, `extraId` цели | отправить за деревом или камнем |
| `pick` | `objId` работника, `itemId` | забрать готовый материал |

Подарок: `{"type":"gift","action":"applyGift","gift":{"id":1}}`.

## Найдено в клиенте, но не проверено

`cook`, `craft`, `start`, `stop`, `fertilize`, `speedup`, `chop`, `upgrade`, `placeFromStorage`, `moveToStorage`, `skipTask`, `digOut`, `gameState` (переход между островами), `getMissions`.
