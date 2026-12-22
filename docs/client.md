# Что известно из кода клиента

Клиент — `zombiefarm.swf` (файл из `digests.txt`, сжатый CWS). В нём 20 блоков байткода AS3, основной — 1,29 МБ: 740 классов, 9926 тел методов, 14 043 строки. Имена классов и методов обфусцированы, а строковые константы (типы событий, имена полей, ключи справочника) — нет, поэтому протокол из него читается.

Как разбирали: в странице сайта скачали SWF, распаковали, разобрали пул констант и тела методов, дизассемблировали и нашли все вызовы `sendGameEvent` (160 мест). Для каждого собраны строки, из которых клиент строит событие: `type`, `action` и имена полей. Значения полей, которые клиент берёт из локальных переменных, так не видны; их нужно проверять на сервере.

## Все события, которые отправляет клиент

Поля перечислены так, как их собирает клиент; порядок не важен. «✓» — проверено на живом сервере.

### Ферма: объекты (`type: "item"`)

| action | поля | что делает |
|---|---|---|
| `buy` ✓ | itemId, objId, x, y | покупка (семя на грядку, грядка, украшение, работник) |
| `pick` ✓ | objId [, itemId] | собрать урожай; забрать материал у работника |
| `dig` ✓ | objId | вскопать грядку |
| `sell` ✓ | itemId, count / objId | продать со склада / с поля |
| `gain` ✓ | objId, extraId | отправить работника к дереву или камню |
| `collect` ✓ | itemId, count | обменять коллекцию |
| `cook` ✓ | objId, itemId, extraId, repeat | повар: objId — повара, itemId — рецепт |
| `craft` ✓ | objId, itemId (`id` рецепта из `crafts`) | изготовить в постройке (рецепты в `crafts` постройки) |
| `fertilize` | objId, itemId | удобрить |
| `upgrade` ✓ | objId | улучшить постройку: материалы из `upgrades[уровень]` списываются со склада, у объекта появляется `level` |
| `speedup` | objId, itemId | ускорить |
| `skipWait` | objId | пропустить ожидание |
| `start` ✓ / `stop` | objId | поднять поваров (очередь блюд сама не начинается) / остановить |
| `move` | objId, x, y, locationId, rotate | передвинуть |
| `moveToStorage` | objId | убрать с поля на склад объектов |
| `placeFromStorage` | itemId, objId, x, y | поставить со склада объектов |
| `useStorageItem` | itemId, x, y | применить предмет со склада |
| `useStoragePickups` | objId, itemId, x, y | открыть ящик со склада |
| `give` | itemId, count | отдать (задания «отдать») |
| `transform`, `selfTransform`, `applyTransform` | objId | превращения построек |
| `buyPack` | objId, itemId | купить набор |
| `magic` | objId | волшебство |
| `close`, `cancel`, `capture` | objId | |
| `startDig` | objId | кладоискатель |
| `checkGameLevelMission` | itemId, msg | проверка задания на уровень |
| `checkUserRefProgressMission` | extraId, itemId | |
| `clientAction` | itemId | задания типа «действие в клиенте» |
| `applyMailBonus` | extraId | бонус за почту |
| `applyCompGift` | itemId, objId, x, y, extraId | |
| `atomicBoom` | itemId, x, y | |
| `moveInstrumentToBox` / `moveInstrumentFromBox` | itemId, count | инструменты для рубки |
| `npcAnchor` | objId, itemId, extraId | |
| `sail` | objId | |
| `setMessage` | objId, extraId | доска объявлений |
| `trick` | objId, extraId, itemId | |

### В гостях (`type: "item"`)

| action | поля |
|---|---|
| `remoteDig` ✓ | objId, x, y |
| `remoteNewYear` ✓ | objId, itemId |
| `remoteTrickTreating` ✓ | objId, itemId |
| `remoteThanksgiving` | objId, itemId |
| `remoteValentineCollect` | objId |
| `remoteFertilizeFruitTree` | (поля не видны) |
| `remoteFriendTransform` | objId |
| `remotePirateCheckin`, `remotePirateJoinTeam` | objId |
| `removeThanksgivingUser` | objId, extraId |

### Остальные типы

| type / action | поля |
|---|---|
| `gameState/gameState` ✓ | locationId, user, objId, travelId |
| `pickup/pick` ✓ | pickups |
| `gift/applyGift` ✓ | gift.id |
| `gift/sendGift` ✓ | gift: {item: "@R_02", count, user, msg} — подарок со склада |
| `gift/cancelGift`, `gift/sellGift` | id |
| `gifts/sendFreeGifts` ✓ | itemId, userIds, msg |
| `bury/bury` ✓ | user, slot |
| `bury/digOut` | user, slot (клиент шлёт slot = −1) — достижение «Откопать 50 друзей» |
| `dailyBonus/play` ✓ | — |
| `chop/chop` | instruments, objId |
| `friend/confirm`, `reject`, `cancel`, `delete`, `outgoing` | user |
| `favourites/addToFavourite`, `removeFromFavourite` | objId, userId |
| `favourites/openFavouriteSlot` | objId |
| `game/play` | objId, extraId |
| `game/friendPlay` | itemId, objId, extraId |
| `game/transformGameBuilding` | objId, itemId |
| `npc/hi`, `npc/play`, `npc/apply`, `npc/releaseNpc` | npcId |
| `wishlist/add` | itemId, index |
| `wishlist/remove` | index |
| `trader/change` | objId, give, want, countExchange, user |
| `itemState/set` | item, property, value |
| `itemState/delete` | item, property |
| `newYearTree/applyNewYearGift` | objId, index |
| `thanksgivingTable/applyThanksgivingGift` | objId, index |
| `speedGiftMission/acceptGift`, `speedUp` | missionId |
| `settings/setGameSettings` | gameSettings |
| `settings/setPlayerSettings` | playerSettings |
| `notes/addNote`, `editNote`, `removeNote` | noteText, noteId |
| `news/delete` | newsId |
| `update/confirm` | mainUpdateId, published |
| `pirate/sail`, `pirate/returnFromSail` | — |
| `pirateCapture/capture`, `pirateEnemy/hit` | objId |
| `pirateShip/removeFromTeam` | objId, user |
| `pirateItem/removeFromStorage` | itemId, count |
| `pirateItem/makeOnlineSailingRequest` | itemId |
| `pirateChat/joinChat`, `pingChat`, `sendChatMessage` | knownMessages, messageText |
| `elephantBase/eat`, `find` | elephantBaseId |
| `blackjack` | objId, slotId, bet, featureId |
| `players/getInfo` | — |
| `action/action` | getMissions |

Платёжные события (`facebookPayment`, `makePayment`, история платежей) бот не использует и не будет.

## Что из этого полезно боту

- **Повар** (`cook`): рецепты в справочнике (`type: "recipe"`, `ingridients`, `result`, `cookingTime`). Задания просят сварить блюда, а «Клеверхелл» удваивает цену тыквы и клевера.
- **Изготовление** (`craft`): у построек поле `crafts` (материалы, монеты, нужный уровень постройки, результат). Цемент для задания «Производство» делает Мельница (с 9-го уровня игрока, 20 000 монет), но рецепту нужна постройка 3-го уровня улучшения.
- **Список желаний** (`wishlist/add`, проверено): `{"type":"wishlist","action":"add","itemId":"CR_44","index":0}` поставил «Мир» в первый слот `state.wishlist`. Бот заполняет пустые слоты бесплатными подарками, которые задания просят принять (`applyGift`).
- **Откопать друзей** (`bury/digOut`): достижение на 50 раз за 200 опыта.
- **Ежедневный бонус** (`dailyBonus/play`, проверено 22.12.2026): игра шлёт это событие по кнопке «СТАРТ» в окне бонуса. Сервер отвечает событием `{"dailyBonus":{current, dayItemses, playFrom, prizes}, "pos":<номер выигрыша>}`: приз начисляется сразу (выпали 400 монет), `current` переходит на следующий день из пяти, `playFrom` сдвигается на сутки. Бот играет, как только наступает `playFrom`.
- **NPC** (`npc/hi` и др.): `state.npcs`, ещё не изучено.

## Постройки

У построек есть `upgrades` (уровни: `materials`, `xp`), `crafts` (рецепты: `level` — нужный уровень постройки, `materials`, `result`, `resultCount`, `delayTime`) и `games` (например рулетка Склепа с 4-го уровня, раз в сутки). Проверено на Склепе: `{"type":"item","action":"upgrade","objId":264}` списал 5 брёвен, 5 камней и 500 монет, дал +10 опыта, у объекта появилось `"level":1`.

Склеп: уровень 2 — 5 брёвен, доска, 5 камней; уровень 3 — 5 брёвен, 3 металла, 3 цемента (открывает рецепты: труба из металла и шестерни и др.); уровень 4 — 7 белой краски, 50 «Любви», 20 красной черепицы.

## Адреса сервера в клиенте

`/zombiesp` (сюда идут игровые запросы и справочник), `/zombiesp/story` (запись на стену), `/zombiesp/proxy/`, `/zombiesp/fb.reauth` (повторный вход через Facebook), `/zf/res-sp/` (файлы), `/error` (отчёт клиента об ошибке). Других адресов клиент не собирает.

## Проверено на сервере 22.12.2026

- **Витрина.** Предмет `shop` (разделы `buildings`, `decorations`, `seed`, `graves`, `extensions`, …) перечисляет всё, что продаётся. Чего там нет, сервер молча не продаёт, даже если у предмета есть цена: так не купились «Валентинка» и части снежного замка. Исключение — грядки (`GROUND`): их на витрине нет, а покупаются они всегда.
- **Повара.** `cook` списывает продукты и ставит рецепт в `pendingRecipes`; в очереди помещаются два блюда сверх текущего. Пока `isUp` = false, готовка не идёт: нужен `{"type":"item","action":"start","objId":…}`. Следующее блюдо начинается само. Готовое лежит в `materials`, забирается `pick` с `itemId`. Задание «сварить» засчитывает готовое блюдо.
- **Изготовление.** `{"action":"craft","objId":264,"itemId":"2"}`: в Склепе 3-го уровня металл и шестерня дали трубу сразу.
- **Подарок со склада.** `{"type":"gift","action":"sendGift","gift":{"item":"@R_02","count":1,"user":"1.103.b1","msg":""}}`: засчитан заданию «подарить друзьям», хотя получатель — сосед-бот.
- **Супер-лопаты.** `state.remoteTreasure[].count` — остаток бесплатных копок у друга. Когда бесплатные (5 у друга, 100 в день) кончились, `remoteDig` тратит `SHOVEL_EXTRA` со склада.
- **Сундуки дома.** После вырубки остаётся `pickupBox`; `pick` дал 81 монету, 10 опыта и два предмета коллекций.
- **Список желаний.** `wishlist/add` в занятый слот заменяет его содержимое.
- **Мозги от соседей не вечны:** за ночь все четверо откопались, слоты опустели; закапывать надо снова.
- **Пристани и мосты** улучшаются так же, как постройки (`upgrades`); у пристани `travels` указывает остров и нужный уровень («На остров Любви»: 2-й).
- **Клады.** 99 копок дали 5048 монет, 316 опыта и 57 находок. Больше всего принёс «Идол каменный»: 9 копок, 1468 монет, 83 опыта, 9 находок.

## Стук и друзья, 22.12.2026

- Кто постучал, видно по полю `users` у праздничной постройки (ёлки, дворцы). По нему бот отвечает: заходит к гостю и стучит в его постройки, раз в день. Проверено на чужих постройках; своих на ферме пока нет, поэтому ответ на живом стуке ещё не проверен.
- Обход 86 ферм: все 203 ледяных дворца и новогодних ёлок с бесплатным набором (`B_ICEPALACE_*`, `B_SNOW_ELKA`, `B_ELKA`) простуканы. Из 215 пряничных ёлок (`B_SPRUCE_*`) отмечено 123, под 92 не было места: к ним цикл заходит снова через 3 часа.
- `B_HALLOWEEN`, `B_EMERALD_TOWER`, `B_BULB_TOWER` (5 штук) подарок не приняли, причина не выяснена. Для «Чудо-ели» (`WONDER_TREE`) бесплатного набора нет.
- На шести фермах не-друзей `gameState` вернул пустой список объектов: стучать, похоже, можно только у друзей.
- Заявки в друзья: сайт отвечает «Заявка в друзья отправлена.», игрок переходит в «Мои заявки».

## Проверено 22.12.2026, вторая часть

- **Острова друзей.** В состоянии фермы друга `locationInfos` перечисляет его острова. У всех 73 друзей и 10 соседей есть только `main`; запрос несуществующего острова возвращает пустую ферму. Ходить пока некуда.
- **Сундуки под охраной.** Если у друга стоит «Сторож», `pick` чужого сундука отвечает `{"type":"alert","msg":"SERVER_PICKUPBOX_GUARDED"}`. После утреннего обхода у друзей осталось 143 сундука; на пяти проверенных фермах не открылся ни один.
- **Цепочка к красной краске** (её просит «Знакомство»): Маяк 3-го уровня ← 2 зелёные краски ← грибная текила (2 мухомора + 2 кактуса) ← мухоморы даёт обмен коллекции «Ручная», кактусы — «Знаков» (сами растения с 34-го и 25-го уровня).
- **Качели** (20 000 монет, попросит «Список пожеланий») со 2-го уровня крутят рулетку раз в сутки: 5000 монет, 500 опыта, «Любовь».
- **Торговец** с 10-го уровня за 50 000 монет: +500 опыта и обмен с друзьями на сайте. **Кладоискатель** с 15-го уровня за 300 000 монет и 30 друзей.
- **Опыт с грядки в час:** клевер и тыквахелл 1, черника 0,75, кукуруза 0,5. Пока открыто достижение «Тыквахелл», тыква даёт 2,75.

## Гости у нас и желания друзей, 22.12.2026

- **Принять подарок во дворце:** `{"type":"item","action":"trick","objId":<дворец>,"extraId":<id гостя>,"itemId":<набор>}`. Проверено: пряник ушёл на склад, гость исчез из `users`. Записывать гостя надо до приёма.
- **Принять подарок под ёлкой:** `{"type":"newYearTree","action":"applyNewYearGift","objId":…,"index":<номер в users>}`. Из кода клиента, на живом госте ещё не проверено.
- **Гость дворца** в `users`: `id`, `itemId` (набор), `t` (время). Бесплатный набор `CAKE_PACK_DEFAULT`; `CAKE_PACK_SMALL`, `_MEDIUM`, `_BIG` (3, 10 и 25 пряников) стоят 1, 5 и 10 зомбаксов. У ёлок вместо `itemId` поле `gift: {item, count}`.
- **Уровень дворца:** `upgrade` с `objId`, цена `tts[уровень]` пряников: 15, 50, 100, 500, 1000, 2000. Первый уровень за 15 пряников проверен 22.12.2026.
- **Карточки игроков:** `{"type":"players","action":"getInfo","players":[id,…]}` отдаёт `name`, `level`, `exp`, `liteGameState.wishlist`. Проверено на 114 друзьях: 105 просят хотя бы одну вещь из бесплатных подарков.
- **Книга гостей:** цикл хранит её в `localStorage.zfBook`, смотреть кнопкой «Гости» на плашке; Python-бот в `guests` своей памяти.

## Откуда брать редкие детали, 22.12.2026

- **Подарить можно и редкую деталь.** У зелёной краски (`CR_08`), мухоморов (`S_22`), кактусов (`S_07`) в справочнике `gift: true`, и в желаниях друзей встречаются вещи не из бесплатного списка (гайка, кирпичи). Поэтому один слот желаний занимает деталь, которой не хватает меньше всего.
- **Цепочка своими силами:** недостающая деталь → блюдо → редкие продукты → коллекции, которые их дают (`part_chain`). Под объектами этих коллекций копаем в первую очередь, блюдо варим, как только есть продукты.
- **Торговля на сайте** (`/obmen`, `/trades`): с 10-го уровня, через 3 дня после регистрации и только с Торговцем (50 000 монет). Один Торговец даёт 5 предложений в день и одно активное; принять можно 10 обменов в день; предложение не дороже 35 000 монет с каждой стороны. 22.12 красок, мухоморов и кактусов в предложениях не было.
