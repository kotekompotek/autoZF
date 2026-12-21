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

## В гостях

| Действие | Поля | Результат |
|---|---|---|
| `gameState` (`type: "gameState"`) | `locationId`, `user`, `objId: null`, `travelId: null` | перейти на ферму игрока; в ответе событие `gameState` с `gameObjects`, `haveTreasure`, `isAway` |
| `remoteDig` | `objId`, `x`, `y` | копка клада; в ответе `{"type":"pickup","action":"add","pickups":[…]}` |
| `pick` | `objId` сундука (`pickupBox`) | открыть сундук; в ответе такие же `pickups` |

Добыча (`coins`, `xp`, `collection`, `shovel`) подбирается отдельным событием `{"type":"pickup","action":"pick","pickups":[…]}`: в него кладутся объекты из ответа как есть. После него монеты и опыт выросли, но отдельно, без этого события, не проверялось.

Игроки в API: `<channelid>.<siteid>.<ID с сайта>`, соседи-боты: `1.103.b1`, `1.103.b2` и так далее.

Пределы (по справочнику сайта): 5 бесплатных копок у одного друга и 100 в день всего, у одного игрока гости выкапывают не больше 300 кладов в день, счётчики обнуляются в полночь по Москве.

## Друзья (сайт)

Страница `GET /players?sort=id` (сортировки: `id`, `id-desc`, `name`, `all`), следующая страница по ссылке «Дальше». У каждого игрока форма с полями `csrf` и `id`:

| Форма | Смысл |
|---|---|
| `POST /profile/friends/add` | отправить заявку |
| `POST /profile/friends/answer` + `accept=1` | принять входящую заявку (`accept=0`: отклонить) |
| `POST /profile/friends/cancel` | заявка уже отправлена, отозвать |
| `POST /profile/friends/remove` | уже друг, удалить |

## Найдено в клиенте, но не проверено

`remoteNewYear` (`objId` ёлки, `itemId` набора пряников: положить пряник под ёлку друга), возврат домой через `gameState` со своим `user`, `remoteTrickTreating` (праздничные башни друзей, нужен материал башни).


`cook`, `craft`, `start`, `stop`, `fertilize`, `speedup`, `chop`, `upgrade`, `placeFromStorage`, `moveToStorage`, `skipTask`, `digOut`, `gameState` (переход между островами), `getMissions`.
