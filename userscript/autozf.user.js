// ==UserScript==
// @name         autoZF
// @namespace    https://github.com/kotekompotek/autoZF
// @version      1.28.1
// @description  Сам играет в «Зомби Ферму»: урожай, постройки, задания, гости. Кнопка autoZF на сайте игры.
// @author       kotekompotek
// @icon         https://zombiefarm.top/apple-touch-icon.png
// @match        https://zombiefarm.top/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @connect      textdb.dev
// @homepageURL  https://github.com/kotekompotek/autoZF
// @supportURL   https://github.com/kotekompotek/autoZF/issues
// @updateURL    https://raw.githubusercontent.com/kotekompotek/autoZF/main/userscript/autozf.user.js
// @downloadURL  https://raw.githubusercontent.com/kotekompotek/autoZF/main/userscript/autozf.user.js
// ==/UserScript==

// Играет через тот же API, что и сама игра, на zombiefarm.top. Зомбаксы не тратит.
// Единственный другой адрес, textdb.dev: отчёты автору, только если человек сам согласился. См. docs/reports.md.
// Себя не скрывает: если сайт покажет предупреждение о стороннем скрипте, остановится.
// Правила игры — те же, что в tools/browser-loop.js и autozf/planner.py.
// При любом изменении файла поднимайте @version и VERSION: иначе Tampermonkey не обновит скрипт.
(() => {
  'use strict';
  const VERSION = '1.28.1';
  // Внутри страницы сайта скрипт не работает, только называет свою версию: так основная страница узнаёт про обновление, см. checkInstalled().
  if (window.top !== window.self) { document.documentElement.setAttribute('data-autozf-version', VERSION); return; }
  // Скрипт пришёл через загрузчик, autozf-loader.user.js: Tampermonkey проверяет новую версию при каждом открытии страницы сайта.
  const LOADER = typeof GM_info === 'object' && /^\/\/ @require\s/m.test((GM_info && GM_info.scriptMetaStr) || '');
  if (document.getElementById('autozf')) return;

  // ---------------------------------------------------------------- хранилище и настройки

  const store = {
    get(key, usual) { try { const v = localStorage.getItem('autozf.' + key); return v === null ? usual : JSON.parse(v); } catch (e) { return usual; } },
    set(key, value) { try { localStorage.setItem('autozf.' + key, JSON.stringify(value)); } catch (e) { /* хранилище недоступно или переполнено */ } },
  };
  const oldKey = (key) => { try { return localStorage.getItem(key); } catch (e) { return null; } };

  // Настройки: [имя, подпись, пояснение, по умолчанию, особенности]
  // Ради опыта бот ничего не покупает и не сажает: повышение уровня пока не цель.
  const MODES = { coins: 'Монеты', parts: 'Материалы' }, MODE_NAMES = { ...MODES, usual: 'Обычный' };
  const GROUPS = [
    ['Безопасность аккаунта', [
      ['careful', 'Максимально аккуратный режим', 'При включении бот работает с пониженной интенсивностью, без турборежима, параллельных игровых действий и чрезмерной нагрузки на игровой сервер. Приоритет — безопасность аккаунта, а не скорость выполнения задач.', true],
    ]],
    ['Режим', [
      ['mode', 'Что сейчас важнее', 'Автоматически: копит монеты, если их не хватает на нужную покупку, ищет материалы, если стоят улучшения. Ради опыта и уровня ничего не делает.', 'auto', { options: { auto: 'Выбирать автоматически', ...MODES } }],
    ]],
    ['Скорость', [
      ['speed', 'Скорость', 'Реалистичная: после каждого действия пауза на столько, сколько оно занимает в самой игре: дойти до места, поработать, открыть окно. «х2» вдвое быстрее. Скорость «Турбо» лежит в разделе «Опасное».', 'real', { options: { real: 'Реалистичная', x2: 'х2' } }],
    ]],
    ['Цель', [
      ['goal', 'Цель', '', 'helper', { hidden: true, options: { helper: '', none: '', story: '', money: '', clear: '', crops: '', guests: '', treasure: '' } }],
      ['clearFirst', 'Что вырубать сначала', '', 'both', { hidden: true, options: { both: '', wood: '', stone: '' } }],
      ['clearPlots', 'Разрешить удаление грядок, в том числе с растениями', '', false, { hidden: true }],
      ['storyPlots', 'Разрешить убирать пустые грядки под постройки', '', false, { hidden: true }],
      ['questStones', 'Продавать камни и брёвна, если просит задание', 'Для цели «Сюжет». Задание «Бездна» просит продать 100 камней, без этого дальше не пройти. Без галочки скрипт их не продаёт никогда.', false],
    ]],
    ['Грядки и урожай', [
      ['crops', 'Собирать урожай и сажать', 'Сначала то, что просят задания, потом самое прибыльное.', true],
      ['sow', 'Что сажать', '', 'auto', { hidden: true }],
      ['sellCrops', 'Продавать лишний урожай', 'Нужное заданиям остаётся на складе. Если не хватает монет даже на семена, часть этого запаса продаётся.', true],
      ['oldStock', 'Тратить и то, что лежало на складе до бота', 'Урожай, блюда и суперлопаты. Без галочки бот продаёт только то, что вырастил и приготовил сам. Запас, с которым вы его запустили, он бережёт: заданиям и постройкам отдаст, а продаст, только если не хватит монет на семена.', false],
      ['plots', 'Докупать грядки', 'За монеты, рядом с имеющимися.', true],
      ['pack', 'Самому расставлять ферму плотнее', 'Когда не хватает места новым грядкам, работникам или постройкам. Двигает грядки, работников, постройки и украшения: бесплатно, посевы сохраняются.', true],
      ['maxPlots', 'Грядок не больше', '', 200, { min: 1, max: 500 }],
      ['reserve', 'Не тратить последние монеты', 'Столько монет всегда останется.', 0, { min: 0, max: 1e9 }],
    ]],
    ['Работники', [
      ['workers', 'Отправлять за брёвнами и камнями', '', true],
      ['hire', 'Нанимать новых', 'За монеты, пока хватает мозгов.', true],
      ['islands', 'Заходить на другие свои острова', 'Только туда, где вы уже были и куда проезд бесплатный: собрать урожай, посадить заново на готовых грядках, отправить рабочих. Ничего не строит и не покупает, кроме семян. Новое: вживую ещё не проверено.', false],
      ['moreCooks', 'Покупать поваров', '50 000 монет каждый, всего до четырёх, если на них хватает мозгов. Повар окупается меньше чем за сутки, но его два мозга заберёт у рабочих. Трёх поваров просит задание «Шопинг».', false],
      ['bury', 'Закапывать соседей-ботов', 'Каждый даёт мозг для работника. Живых игроков скрипт не трогает.', true],
    ]],
    ['Постройки', [
      ['upgrade', 'Улучшать постройки', 'Когда на складе есть всё нужное.', true],
      ['games', 'Играть в бесплатные игры построек', 'Рулетки и автоматы, за которые не надо платить: Мельница, Склеп, Маяк и другие. Обычно открываются с 4-го уровня постройки.', true],
      ['trader', 'Копить на Торговца', 'Первый стоит 50 000 монет, продаётся с 10-го уровня. Пока копим, деньги идут только на семена.', false],
      ['digger', 'Копить на Кладоискателя', '300 000 монет, с 15-го уровня, нужны 30 друзей и свободный мозг. Раз в полтора часа приносит клад.', false],
      ['land', 'Копить на участок «За забором»', '400 000 монет. Прочие траты, кроме семян, грядок и работников, подождут. Открывать участок пока нужно самому.', false],
      ['build', 'Покупать постройки', 'За монеты и только те, что просят открытые задания.', true],
    ]],
    ['Задания и коллекции', [
      ['cook', 'Варить блюда', 'Для заданий и улучшений.', true],
      ['cookSell', 'Варить блюда на продажу', 'Когда повара свободны. Само растит продукты и продаёт блюда, если это выгоднее урожая.', true],
      ['craftSell', 'Изготавливать на продажу', 'Когда вещь дороже того, из чего она сделана: красная краска из Клеверхелла в Маяке, партии урожая в Бизнес-центре. Монеты на изготовление возвращаются при продаже сразу же.', true],
      ['craft', 'Изготавливать предметы', 'Для заданий и улучшений.', true],
      ['questGifts', 'Дарить со склада, когда просит задание', 'Сначала друзьям, у которых эта вещь в желаниях, иначе соседу-боту.', true],
      ['trades', 'Искать полезные обмены', 'На странице «Торговля»: что нужно вашим заданиям и постройкам и что можно отдать без ущерба. Соглашаетесь вы сами, нужен Торговец.', true],
      ['tradesAuto', 'Соглашаться на них без вас', 'Только когда всё, что просят взамен, лишнее. Отменить обмен нельзя.', false, { danger: true }],
      ['friendTrades', 'Меняться с Торговцами друзей', 'По пути, когда друг отдаёт нужное вашим заданиям и постройкам, а всё, что он просит, лишнее. Отменить обмен нельзя.', false, { danger: true }],
      ['collections', 'Менять собранные коллекции на награду', 'Нужные ближайшим заданиям остаются.', true],
      ['wishlist', 'Заполнять список желаний', 'Тем, что нужно заданиям и постройкам.', true],
    ]],
    ['Подарки', [
      ['takeGifts', 'Принимать подарки', '', true],
      ['bonus', 'Забирать ежедневный бонус', '', true],
      ['freeGifts', 'Раз в сутки дарить друзьям бесплатный подарок', 'Со склада ничего не уходит.', true],
      ['promo', 'Находить промокоды в новостях', 'Код появится на главной вкладке, активируете его вы одной кнопкой.', true],
      ['promoAuto', 'Активировать их без вас', 'Сайт пишет, что коды для живых игроков, а не для ботов. Включайте, только если поддержка письменно разрешила это вашему аккаунту.', false, { danger: true }],
      ['giftMsg', 'Подпись к подарку', 'Можно оставить пустой.', '', { max: 100 }],
    ]],
    ['В гостях у друзей', [
      ['visits', 'Раз в день обходить друзей и соседей', '', true],
      ['boxes', 'Открывать у них сундуки', '', true],
      ['digs', 'Копать клады', 'До 5 у каждого друга, до 100 в день.', true],
      ['shovels', 'Тратить суперлопаты', 'Когда бесплатные копки кончились. Те, что были у вас до бота, он бережёт.', true],
      ['order', 'К кому идти раньше', 'Бесплатных стуков на всех не хватает, поэтому порядок важен. Кого сегодня уже обошли, скрипт помнит.', 'guests', { options: { guests: 'К тем, кто стучит к вам', level: 'По уровню, с самого высокого' } }],
      ['treats', 'Стучать в праздничные постройки и ёлки', 'Весь день, пока сервер принимает бесплатные подарки. Сначала к тем, кто стучит к вам.', true],
      ['besedka', 'Отвечать на просьбы в Беседке', 'Друзьям: постучать, удобрить деревья, подарить то, что просят, если это бесплатно. Записей и комментариев скрипт не пишет.', true],
      ['fertilize', 'Удобрять плодовые деревья', '', true],
      ['festive', 'Праздничные деревья, столы и ловушки', 'Собирать с Дерева Страсти, Сада Бабочек и похожих, класть бесплатный подарок на праздничный стол, помогать с ледяными ловушками и мячами. Всё бесплатно.', true],
    ]],
    ['Гости у вас', [
      ['host', 'Принимать подарки гостей', 'И записывать, кто приходил, на вкладку «Гости».', true],
      ['answer', 'Заходить в ответ', 'К гостям и к тем, кто зовёт в подписи к подарку: «ёлка», «дворец», «стук», «в гости». И класть бесплатный подарок.', true],
      ['palace', 'Улучшать праздничный дворец', 'За подарки гостей.', true],
    ]],
    ['Друзья', [
      ['accept', 'Принимать заявки в друзья', '', true],
      ['invite', 'Самому рассылать заявки', 'Скрипт будет звать в друзья незнакомых игроков со страницы «Игроки»: каждого один раз. Если сайт откажет три раза подряд, сделает паузу на полчаса.', false],
      ['invitePace', 'Заявок в минуту, не больше', 'На 20 сайт отвечает «Слишком часто», на 16 принимает все.', 9, { min: 1, max: 15 }],
    ]],
    ['Опасное', [
      ['turbo', 'Скорость «Турбо»', 'Без пауз на ходьбу и работу: до 20 действий за полсекунды. Человек так играть не может, и сайту это видно. Включайте на свой риск.', false, { danger: true }],
      ['sellExtra', 'Продавать лишние бесплатные подарки', 'Цемент, доски, снежки и другое, что друзья дарят даром. Остаётся запас на улучшения ваших построек и тех, что откроются в ближайшие 6 уровней, и на задания. Брёвна и камни не продаются.', false, { danger: true }],
      ['sellJunk', 'Продавать дешёвые украшения с поля', 'Вернуть их нельзя, а купить заново стоит в десять раз дороже.', false, { danger: true }],
      ['junkPrice', 'Дешёвым считать украшение до, монет', '', 1500, { min: 1, max: 100000 }],
    ]],
  ];
  // Заготовки: что включено, остальное выключается. all: рекомендуемое, а то, что человек включил сам, остаётся.
  const PRESETS = {
    all: ['Всё рекомендуемое', 'Ферма, задания, друзья и подарки.', null],
    knock: ['Только ходить и стучать', 'Принимать подарки, отвечать на стуки и приглашения, обходить друзей по уровню и стучать бесплатными подарками.', ['takeGifts', 'host', 'answer', 'visits', 'treats', 'festive', 'besedka'], { order: 'level' }],
    farm: ['Только своя ферма', 'Урожай, работники, постройки и задания. К друзьям не ходит.', ['crops', 'sellCrops', 'plots', 'pack', 'workers', 'hire', 'bury', 'upgrade', 'build', 'games', 'cook', 'cookSell', 'craftSell', 'craft', 'questGifts', 'collections', 'wishlist', 'takeGifts', 'bonus', 'host', 'palace']],
    loot: ['Только клады и сундуки', 'Обходить друзей ради добычи.', ['visits', 'boxes', 'digs', 'shovels', 'takeGifts', 'bonus']],
    thrift: ['Не тратить монеты', 'Всё рекомендуемое, кроме покупок. Семена сажать продолжит.', ['crops', 'sellCrops', 'workers', 'bury', 'games', 'cook', 'cookSell', 'questGifts', 'collections', 'trades', 'wishlist', 'takeGifts', 'bonus', 'freeGifts', 'promo', 'visits', 'boxes', 'digs', 'shovels', 'treats', 'festive', 'besedka', 'fertilize', 'host', 'answer', 'palace', 'accept']],
  };
  const DEFAULTS = Object.fromEntries(GROUPS.flatMap(([, list]) => list.map(([name, , , usual]) => [name, usual])));
  const LIMITS = Object.fromEntries(GROUPS.flatMap(([, list]) => list.map(([name, , , , extra]) => [name, extra || {}])));
  function cleaned(name, value) { // значение нужного вида и в пределах, иначе обычное
    if (name === 'sow') return /^(auto|wait|[A-Z]\w{0,40})$/.test(value) ? value : 'auto';
    const options = LIMITS[name].options;
    if (options) return Object.hasOwn(options, value) ? value : DEFAULTS[name];
    const usual = DEFAULTS[name], { min, max } = LIMITS[name];
    if (typeof usual === 'boolean') return typeof value === 'boolean' ? value : usual;
    if (typeof usual === 'string') return String(value ?? '').slice(0, max);
    const n = Math.round(Number(value));
    return Number.isFinite(n) && value !== '' ? Math.min(max, Math.max(min, n)) : usual;
  }
  const SCHEMA = 2;
  if (store.get('schema', 0) < SCHEMA) {
    const msg = oldKey('zfGiftMsg'); // от tools/browser-loop.js; его остальные ключи переносит openBooks
    if (msg && !store.get('settings')) store.set('settings', { giftMsg: msg });
    // С 1.23.0 новичок начинает с «Помощника». Кто играл раньше и цель не менял, остаётся на «Обычной игре»: в settings лежат только отличия.
    const own = store.get('settings', {}) || {};
    if (store.get('allowed', false) === true && !('goal' in own)) store.set('settings', { ...own, goal: 'none' });
    store.set('schema', SCHEMA);
  }
  let settings;
  const calm = (s) => { if (s.careful) { s.turbo = false; s.speed = 'real'; } return s; }; // с аккуратным режимом ускорения несовместимы: снимаем их сами
  const readSettings = () => { const saved = store.get('settings', {}) || {}; settings = calm(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, k in saved ? cleaned(k, saved[k]) : DEFAULTS[k]]))); };
  readSettings();
  // храним только отличия: новые версии смогут менять значения по умолчанию
  const saveSettings = () => {
    calm(settings);
    const was = store.get('settings', {}) || {}, changed = Object.keys(DEFAULTS).filter((k) => (k in was ? was[k] : DEFAULTS[k]) !== settings[k]);
    store.set('settings', Object.fromEntries(Object.entries(settings).filter(([k, v]) => v !== DEFAULTS[k])));
    if (changed.length) trace('настройки: ' + changed.map((k) => (k === 'giftMsg' ? 'подпись к подарку изменена' : k + ' ' + (k in was ? was[k] : DEFAULTS[k]) + ' → ' + settings[k])).join(', '), true);
  };
  // Доля игрового времени, которую ждём после действия. 0: «Турбо», не ждём совсем.
  const SPEED = { real: 1, x2: 0.5 };
  const share = () => (settings.careful ? SPEED.real : settings.turbo ? 0 : SPEED[settings.speed]);
  let mask = null; // отдельное действие с кнопки разрешает только своё
  // Цель, которую игрок выбрал на главной вкладке. must работает всегда, may — если включено в настройках, остальное ждёт.
  // usual: true — обычная игра по настройкам, но must включено всегда, а off выключено.
  const GOALS = {
    helper: { title: 'Помощник', hint: 'Только помогает на вашей ферме: собирает урожай, сажает новый, забирает подарки, отправляет рабочих, которые у вас уже есть. Ничего не строит, не варит, не покупает, кроме семян, и к друзьям не ходит. С него начинают все новые игроки: чтобы скрипт делал больше, выберите другую цель.', must: ['crops'], may: ['sellCrops', 'workers', 'takeGifts', 'bonus', 'host'] },
    none: { title: 'Обычная игра', hint: 'Всё, что включено на вкладке «Что делать».' },
    story: { title: 'Сюжет', usual: true, hint: 'Идёт вперёд: выполняет задания, строит то, что для них нужно, улучшает постройки, открывает новые острова, готовит всё, чтобы стать человеком. Начинает с построек, которые делают детали для остальных. Попутно зарабатывает как обычно. Монеты тратит, зомбаксы нет.', must: ['crops', 'plots', 'workers', 'cook', 'craft', 'upgrade', 'build', 'collections', 'questGifts', 'wishlist', 'takeGifts', 'islands'], off: [] },
    money: { title: 'Больше монет', usual: true, hint: 'Растит, варит и изготавливает то, что выгоднее продать. Из построек улучшает только Маяк: в нём Клеверхелл становится краской, а она дороже. Задания выполняет, только если они закрываются сами.', must: ['crops', 'sellCrops', 'plots', 'cook', 'cookSell', 'craft', 'craftSell', 'upgrade', 'takeGifts', 'wishlist'], off: ['build', 'questGifts'] },
    clear: { title: 'Очистка острова', hint: 'Ставит со склада рабочих под выбранный режим, сначала пары, а ненужных отправляет домой, собирает их продукцию и убирает на склад. Собирает материалы и сразу открывает сундуки. Ничего не покупает.', must: ['workers', 'place'], may: ['bury', 'games', 'takeGifts', 'bonus'] },
    crops: { title: 'Растить урожай', hint: 'Собирает и сажает то, что вы выбрали. Урожай остаётся на складе. Подходит для «Супер-урожая»: включаете его вы сами, скрипт бонусы не тратит.', must: ['crops'], may: ['games', 'takeGifts', 'bonus'] },
    guests: { title: 'Ходить в гости', hint: 'Один раз обходит всех друзей от старшего уровня к младшему: оставляет бесплатные подарки в ивентовых постройках и собирает шишки с Чудо-ели. Обычные ёлки, которые стоят круглый год, не трогает. Записывает, кто стучал к вам, и показывает, кому из них достался ваш подарок. Идёт раз в 24 часа, ферму не трогает.', must: ['host', 'treats', 'visits'], may: [] },
    treasure: { title: 'Ходить в гости и копать клады', hint: 'Раз в сутки обходит всех персонажей игры, потом всех друзей от старшего уровня к младшему. Копает клады бесплатными лопатами, забирает сундуки и мешки без сторожа, кладёт бесплатные пряники под обычные ёлки, поливает деревья, помогает копать ямы, собирает шишки с Чудо-ели, кладёт подарки на праздничные столы, трогает ловушки и сугробы. Ничего не покупает и не тратит, ферму не трогает.', must: ['visits', 'digs', 'boxes', 'treats', 'fertilize'], may: [] },
  };
  // «Подробнее» под целью: [заголовок, что именно]. Правишь поведение цели — поправь и здесь.
  const OFTEN = 'Круг начинается, когда что-то созрело или рабочий вернулся. В аккуратном режиме раз в 15–60 минут, без него раз в 1–15 минут.';
  const ABOUT = {
    helper: [['По шагам', ['Собирает созревший урожай и сажает новый: то, что выбрано ниже в «Что сажать».', 'Продаёт лишний урожай, а нужный заданиям оставляет на складе. То, что лежало там до бота, не продаёт.', 'Забирает брёвна и камни у рабочих и отправляет их снова.', 'Принимает подарки, ежедневный бонус и подарки гостей.']],
      ['На что тратит', ['Монеты только на семена.']],
      ['Чего не делает', ['Не строит, не улучшает, не варит, не нанимает рабочих, не докупает грядки, ничего не дарит и не ходит к друзьям.']], ['Как часто', [OFTEN]]],
    none: [['По шагам', ['Своя ферма: урожай, посадка, рабочие, повара, постройки, задания, коллекции.', 'Гости: принимает их подарки и заходит в ответ.', 'Беседка, новости с промокодами, обмены, бесплатный подарок каждому другу раз в день.', 'Обход друзей: праздничные постройки и ёлки, сундуки, клады, удобрения. Каждый друг один раз в день.']],
      ['На что тратит', ['Монеты: сам решает, копить их или вкладывать в материалы, смотря чего не хватает. Это «Что сейчас важнее» на вкладке «Что делать».']],
      ['Чего не делает', ['То, что вы выключили на вкладке «Что делать».']], ['Как часто', [OFTEN, 'Обход друзей долгий: если за это время созрел урожай, сходит домой и потом продолжит.']]],
    story: [['По шагам', ['Выполняет открытые задания: растит, варит, изготавливает, дарит и покупает то, что они просят.', 'Доводит до 3-го уровня Маяк, Ёлку и Пирамиду: в них делаются детали для остальных построек.', 'Покупает и улучшает постройки для заданий, потом улучшает остальные, которые уже стоят. Лишних не покупает.', 'Сам считает, сколько строек вести сразу: столько, сколько прокормят грядки и повара. Урожай для следующих заданий растит заранее, монеты сначала бережёт для заданий.', 'Открывает новые острова, если проезд бесплатный, и делает там то, что просит задание.', 'Готовит всё, чтобы стать человеком.', 'Остальное, что включено в настройках, делает как в обычной игре: друзья, гости, подарки.']],
      ['На что тратит', ['Монеты: семена, грядки, рабочие, постройки, вещи для заданий. На постройку копит, оставляя 5000 на семена.', 'Материалы со склада: на постройки и на то, что просят задания.']],
      ['Чего ждёт от вас', ['Редкие детали дарят только друзья: одну такую он держит в списке желаний.', 'Покупать поваров, убирать пустые грядки под постройки, продавать брёвна и камни для задания он будет, только если вы это разрешите.']], ['Как часто', [OFTEN]]],
    money: [['По шагам', ['Сажает то, что приносит больше монет, и докупает грядки.', 'Варит блюда и изготавливает вещи на продажу, когда это выгоднее самого урожая.', 'Продаёт урожай, блюда и изготовленное.', 'Улучшает только Маяк: в нём Клеверхелл становится краской, а она дороже.', 'Остальное, что включено в настройках, делает как в обычной игре: друзья, гости, подарки.']],
      ['На что тратит', ['Монеты: семена, грядки, рабочие, изготовление и улучшение Маяка.']],
      ['Чего не делает', ['Не покупает постройки, не сажает ради заданий и не дарит вещи со склада. Задания закрываются, только если сошлось само.']], ['Как часто', [OFTEN]]],
    clear: [['По шагам', ['Смотрит, что осталось: деревья, камни или и то и другое, по режиму ниже.', 'Ставит рабочих со склада, сначала пары: они быстрее.', 'Рабочих, которые этому режиму не нужны, отправляет домой, забирает у них готовое и убирает на склад.', 'Повара и других убирает, только если не хватает их мозгов или места. Продукты начатых блюд возвращаются.', 'Собирает брёвна и камни, сразу открывает найденные сундуки и отправляет рабочих снова.']],
      ['На что тратит', ['Ни на что: ничего не покупает и не продаёт брёвна и камни.']],
      ['Чего не делает', ['Не сажает и не собирает урожай, к друзьям не ходит.', 'Ничего не удаляет с поля. Исключение одно: грядки, если вы поставили галочку ниже.']], ['Как часто', [OFTEN, 'Когда рубить больше нечего, напишет «Готово».']]],
    crops: [['По шагам', ['Собирает всё созревшее.', 'Сажает растения из вашего списка: по кругу поровну или каждое до нужного количества.', 'Считает, сколько посажено, и показывает это под целью.']],
      ['На что тратит', ['Монеты только на семена.']],
      ['Чего не делает', ['Не продаёт урожай: он копится на складе.', 'Не докупает грядки, не варит, не отправляет рабочих, к друзьям не ходит.', '«Супер-урожай» не включает: это делаете вы.']], ['Как часто', [OFTEN]]],
    guests: [['По шагам', ['Принимает подарки в ваших праздничных постройках и записывает, кто их оставил.', 'Обходит всех друзей от старшего уровня к младшему, каждого один раз.', 'У каждого друга кладёт бесплатный подарок в ивентовые постройки и на праздничные столы, собирает шишку с Чудо-ели.', 'После каждых 20 подарков (без аккуратного режима 40) сверяется с сервером: засчитан ли подарок.', 'Отмечает ниже, кому из стучавших вы ответили, а кому нет и почему.']],
      ['Что считается ответом', ['Наш подарок у этого игрока за сегодня. Отдельно к стучавшим не ходит: до них доходит очередь по уровню. Собранная шишка ответом не считается.']],
      ['На что тратит', ['Ни на что: только бесплатные подарки. Сервер принимает до 100 каждого вида в день и до 300 сборов с Чудо-ели. Счёт обнуляется в 00:00 по Москве.']],
      ['Чего не делает', ['Ферму не трогает: урожай ждёт вас.', 'Обычные ёлки, сундуки, клады и деревья у друзей не трогает.']],
      ['Как часто', ['Раз в 24 часа, считая от начала обхода. Раньше пойдёт по кнопке «Обойти сейчас».', 'Если часть ферм не открылась или вы сами открыли игру, доделает обход в тот же день.']]],
    treasure: [['По шагам', ['Узнаёт у сервера, сколько сегодня осталось лопат, пряников и поливок.', 'Обходит 12 персонажей игры: Чудо, Юдо, Васю, Зомбину и остальных соседей.', 'Обходит всех друзей от старшего уровня к младшему, каждого один раз.', 'На каждой ферме забирает сундуки и мешки, которые игра разрешает брать гостю, и копает клады там, где добыча лучше.', 'Кладёт по бесплатному прянику под каждую обычную ёлку, поливает дерево, бесплатно копает яму, если она ещё не глубже 100 метров.', 'Собирает шишку с Чудо-ели, кладёт бесплатный подарок на праздничный стол, трогает ловушки, мячи и сугробы.', 'После каждых 20 подарков (без аккуратного режима 40) сверяется с сервером: засчитано ли.']],
      ['Лимиты', ['Лопаты: 5 у одного игрока и 100 в день на всех вместе, персонажи входят в эти 100. Их хватает на 12 персонажей и ещё примерно на 8 друзей.', 'Пряники под обычные ёлки: 150 в день. Полив: 20 в день, у каждого друга один раз. Ямы: один раз у каждого, до 100 в день.', 'Чудо-ель: 300 сборов в день, у каждого один раз. Праздничные столы: 100 в день, у каждого один раз. Ловушки, мячи и сугробы: 50 в день.', 'Кончилось что-то одно, остальное продолжает. Счёт обнуляется в 00:00 по Москве.']],
      ['На что тратит', ['Ни на что: ни монет, ни зомбаксов. Супер-лопаты со склада тоже не трогает.']],
      ['Чего не делает', ['Не берёт то, что охраняет сторож, что открывает только хозяин и что открывается за плату.', 'Не раздаёт подарки в ивентовые постройки и не ходит в ответ на ТУК-ТУК: для этого есть «Ходить в гости».', 'Ферму не трогает: урожай ждёт вас.']],
      ['Как часто', ['Раз в 24 часа, считая от начала обхода. Раньше пойдёт по кнопке «Обойти сейчас».', 'Если обход прервали, доделает его в тот же день, начиная с тех, у кого ещё не был.']]],
  };
  const goal = () => settings.goal;
  const ordinary = () => goal() === 'none' || !!GOALS[goal()].usual; // ферма живёт по обычным правилам
  const story = () => goal() === 'story' || goal() === 'money'; // постройки идут по плану storyPlan()
  const sowWish = () => (['none', 'helper'].includes(goal()) ? settings.sow : 'auto'); // в остальных целях выбор за скриптом
  const on = (name) => { if (mask) return mask(name); const g = GOALS[goal()]; return goal() === 'none' ? settings[name] : g.must.includes(name) || (g.usual ? !g.off.includes(name) : g.may.includes(name)) && settings[name]; };
  const touring = () => goal() === 'guests' && !mask; // идёт сценарий «Ходить в гости», а не отдельная кнопка
  const hunting = () => goal() === 'treasure' && !mask; // «Ходить в гости и копать клады»
  const order = () => (goal() === 'guests' ? 'level' : settings.order);

  // ---------------------------------------------------------------- время

  // Таймеры фоновой вкладки браузер замедляет, таймеры Worker'а нет. Обычный таймер идёт
  // рядом: если сайт запрещает Worker, скрипт работает и без него.
  let worker = null, timerId = 0;
  const timers = new Map();
  try {
    const url = URL.createObjectURL(new Blob(['onmessage = (e) => setTimeout(() => postMessage(e.data[0]), e.data[1]);'], { type: 'text/javascript' }));
    worker = new Worker(url);
    worker.onmessage = (e) => timers.get(e.data)?.();
    worker.onerror = () => { worker = null; draw(); };
  } catch (e) { worker = null; }
  function nap(ms, group = '') { // сон, который можно прервать: wake(group) или wake() для всех
    return new Promise((done) => {
      const id = ++timerId, finish = () => { clearTimeout(slow); timers.delete(id); done(); }, slow = setTimeout(finish, ms);
      finish.group = group;
      timers.set(id, finish);
      if (worker) worker.postMessage([id, ms]);
    });
  }
  const wake = (group) => { for (const f of [...timers.values()]) if (f.group && (!group || f.group === group)) f(); };
  const mskDay = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);

  // ---------------------------------------------------------------- состояние, общее для вкладок

  // Пишет его только та вкладка, где идёт работа; остальные показывают.
  const EMPTY = { active: false, beat: 0, phase: '', nextAt: 0, trouble: '', problem: '', task: '', me: null, base: null, mode: null, cycles: 0, log: [] };
  let shared = { ...EMPTY, ...store.get('state', {}) };
  let mine = false; // эта вкладка сейчас работает
  let publishTimer = 0;
  function publish(now) {
    if (!mine) return;
    const save = () => { publishTimer = 0; shared.beat = Date.now(); store.set('state', shared); };
    if (now) { clearTimeout(publishTimer); save(); } else if (!publishTimer) publishTimer = setTimeout(save, 300);
    draw();
  }
  let lastBad = '';
  const say = (text, bad = false) => { shared.log.push({ t: Date.now(), text, bad }); shared.log.splice(0, shared.log.length - 200); if (bad && text !== lastBad) { lastBad = text; store.set('shareHot', true); } publish(); };
  // Подробности для отчёта. На панель не выводятся. Имён и номеров игроков здесь быть не должно: только названия предметов, действия и числа.
  // hot: важная новость, отчёт уйдёт в ближайшие минуты.
  const trace = (text, hot = false) => { store.set('trace', [...store.get('trace', []), { t: Date.now(), text: String(text).slice(0, 700) }].slice(-400)); if (hot) store.set('shareHot', true); };
  let acts = {}, stages = {}, stageName = '', stageAt = 0; // что сделано в этом круге и сколько длился каждый этап
  function stageMark(name) { if (name === stageName) return; if (stageName) stages[stageName] = (stages[stageName] || 0) + Date.now() - stageAt; stageName = name; stageAt = Date.now(); }
  const doing = (phase) => { stageMark(phase.replace(/[:(].*$/, '').trim()); shared.phase = phase; shared.nextAt = 0; publish(); };
  const working = () => shared.active && (mine || Date.now() - shared.beat < 150e3); // вкладка могла закрыться, не попрощавшись
  const allowed = () => store.get('allowed', false) === true; // человек подтвердил, что поддержка ему разрешила
  const wanted = () => allowed() && store.get('on', false) === true;
  let cancelled = false; // отдельное действие просят прервать
  const alive = () => mine && !cancelled && (shared.task !== '' || wanted());

  class Trouble extends Error { constructor(kind, text) { super(text); this.kind = kind; } }
  const LOGIN = () => new Trouble('login', 'Вы не вошли на сайт.');
  // Полная остановка до решения человека: запрет, ограничение, блокировка, проверка «вы не робот», неизвестный отказ. Действует на все вкладки
  // и переживает перезагрузку: пока её не снимут, request() не отправит ничего. log: что писать в журнал, если в причине чужой текст.
  const halted = () => store.get('halt', null);
  function halt(why, kind = 'halt', log = why) {
    if (!halted()) {
      store.set('halt', { t: Date.now(), why, kind });
      store.set('on', false);
      say('Защита сработала: ' + log + ' Все действия остановлены, сам больше ничего не отправлю. Нужно ваше решение.', true);
      cancelled = true;
      wake();
      if (ready) { if (location.pathname === HOME) show('home'); draw(); }
    }
    return new Trouble('halt', why);
  }

  // ---------------------------------------------------------------- обмен с сервером

  // Запросы со всех вкладок идут по одному: следующий начинается, когда на прошлый пришёл весь ответ. Так же делает сама игра.
  // PACE: от начала до начала. CALM_PACE: в аккуратном режиме, от конца ответа до следующего запроса; секунду между отправками выдерживает и клиент игры.
  const PACE = 500;
  const CALM_PACE = 1000;
  let chain = Promise.resolve();
  function queued(job) {
    const out = chain.then(() => (navigator.locks ? navigator.locks.request('autozf-net', job) : job()));
    chain = out.then(() => {}, () => {});
    return out;
  }
  async function pace() { // вызывать только внутри очереди
    const gap = settings.careful ? CALM_PACE : PACE, wait = Math.min(gap, store.get('last', 0) + gap - Date.now());
    if (wait > 0) await nap(wait);
    store.set('last', Date.now());
  }
  const answered = () => { if (settings.careful) store.set('last', Date.now()); };
  const CAPTCHA = /g-recaptcha|h-captcha|hcaptcha|cf-turnstile|challenge-platform|smart-?captcha/i;
  const robotCheck = () => halt('Сайт просит подтвердить, что вы не робот. Проверку должен пройти человек: откройте сайт сами.');
  function later1(header) { // Retry-After: секунды или дата
    const ms = /^\d+$/.test(header || '') ? header * 1000 : Date.parse(header || '') - Date.now();
    return ms > 0 ? Math.min(ms, 24 * 3600e3) : 0;
  }
  async function request(url, options = {}, limit = 60e3, onStart = null) { // limit: на весь ответ вместе с телом
    const stopped = () => { if (halted()) throw new Trouble('halt', halted().why); };
    return queued(async () => {
      stopped();
      await pace();
      stopped(); // пока ждали очереди, другая вкладка могла получить запрет
      if (onStart) onStart();
      let r, body;
      try {
        r = await fetch(url, { ...options, signal: AbortSignal.timeout(limit) });
        body = await r.arrayBuffer();
      } catch (e) { throw new Trouble('net', e.name === 'TimeoutError' ? 'Сайт игры отвечает слишком медленно.' : 'Сайт игры не отвечает.'); } finally { answered(); }
      if (r.redirected && new URL(r.url).pathname.startsWith('/login')) throw LOGIN();
      if (r.ok) return new Response(body);
      const rest = later1(r.headers.get('retry-after'));
      if (r.status === 401) throw LOGIN();
      if (r.status === 429) throw halt('Сайт ответил, что запросов слишком много (код 429)' + (rest ? ' и просит подождать ' + Math.ceil(rest / MINUTE) + ' мин' : '') + '.');
      if (CAPTCHA.test(new TextDecoder().decode(body))) throw robotCheck();
      if (r.status === 403) throw halt('Сайт запретил доступ (код 403).');
      throw Object.assign(new Trouble('net', 'Сайт игры ответил ошибкой ' + r.status + '.'), { wait: rest });
    });
  }
  const page = async (url) => new DOMParser().parseFromString(await (await request(url)).text(), 'text/html');

  function md5(str) {
    const m = new TextEncoder().encode(str), l = m.length, n = (((l + 8) >> 6) + 1) * 64, b = new Uint8Array(n);
    b.set(m); b[l] = 128;
    const dv = new DataView(b.buffer); dv.setUint32(n - 8, (l * 8) >>> 0, true);
    const s = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0);
    let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
    for (let o = 0; o < n; o += 64) {
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + dv.getUint32(o + g * 4, true)) | 0;
        A = D; D = C; C = B;
        const r = s[(i >> 4) * 4 + (i % 4)];
        B = (B + ((F << r) | (F >>> (32 - r)))) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    return [a0, b0, c0, d0].map((x) => [0, 8, 16, 24].map((k) => ((x >>> k) & 255).toString(16).padStart(2, '0')).join('')).join('');
  }
  const inflate = async (buf) => new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const salt = (s) => s.length + md5(s + 'stufff...');
  const now = () => Math.round(performance.now());

  let FV, user = '', key = null, reqId = 1, evId = 5000, items, IT, SOC = {}, MAP = [], S, G, home = true, place = 'main', filesAt = 0; // place: на каком острове герой
  const sent = new Map(); // копки: номер события → событие, чтобы понять, что где выпало
  let fired = 0; // когда ушёл последний запрос игры
  let fine = 0; // сколько ответов подряд пришло без беды
  async function go(o) {
    const id = reqId++, d = { ...o, id, user };
    if (key !== null) d.sig = md5(key + id + FV.auth + 'local');
    else { const a = id + FV.auth; d.auth = md5(a + salt(a)); }
    const data = JSON.stringify(d);
    const r = await request('/zombiesp/go', { method: 'POST', body: new URLSearchParams({ data, crc: md5(data + salt(data)), gz: 'y' }) }, 60e3, () => { fired = Date.now(); });
    const buf = await r.arrayBuffer(), u = new Uint8Array(buf);
    let js, tx = '';
    try {
      tx = new TextDecoder().decode(u[0] === 0x78 ? await inflate(buf) : u);
      const k = tx.indexOf('$');
      js = JSON.parse(k >= 0 && k < 48 ? tx.slice(k + 1) : tx);
    } catch (e) { throw CAPTCHA.test(tx) ? robotCheck() : new Trouble('odd', 'Сервер игры ответил непонятно.'); }
    if (!js || typeof js !== 'object') throw new Trouble('odd', 'Сервер игры ответил непонятно.');
    // на блокировку, техработы и ERR сама игра тоже перестаёт работать (package_7/class_31, game/class_5)
    const ban = (js.events || []).find((e) => e && e.action === 'ban'), st = js.state || {};
    if (ban || st.banned || st.banMsg) { const text = String((ban || {}).msg || st.banMsg || '').slice(0, 200); throw halt('Игра сообщила, что аккаунт заблокирован' + (text ? ': «' + text + '»' : '') + '.', 'ban', 'Игра сообщила, что аккаунт заблокирован.'); }
    if (js.status === 'maintenance') throw new Trouble('maint', 'На сервере игры технические работы.');
    if (js.cmd === 'REDIRECT') throw halt('Сервер игры направил запрос по другому адресу. Так раньше не бывало.');
    if (js.cmd === 'ERR') throw /OTHER_WINDOW/.test(js.msg) ? new Trouble('other', 'Игра открыта в другом окне.') : settings.careful ? halt('Сервер игры отказал: ' + js.msg + '.') : new Trouble('server', 'Сервер игры отказал: ' + js.msg);
    fine++;
    if (js.key != null) key = js.key;
    return js;
  }
  const isFree = (i) => !!i && !i.buyCash && !i.buyCoins && !i.buyReal && !i.buyItem && !i.originalBuyReal && !i.disabled;
  // Отправляем только это. Пропуска заданий и ожидания за зомбаксы (skipTask, skipWait, speedup) здесь нет и быть не должно.
  const ALLOWED = new Set(['add', 'cancelGift', 'chop', 'fertilize', 'digOut', 'setPlayerSettings', 'applyGift', 'applyNewYearGift', 'applyThanksgivingGift', 'bury', 'buy', 'cancel', 'collect', 'cook', 'craft', 'dig', 'gain', 'gameState', 'getInfo', 'move', 'moveToStorage', 'pick', 'play', 'placeFromStorage', 'remoteDig', 'remoteExchange', 'remoteFertilizeFruitTree', 'remoteFriendTransform', 'remoteMonsterPit', 'remoteNewYear', 'remoteThanksgiving', 'remoteTrickTreating', 'remoteValentineCollect', 'sell', 'sendFreeGifts', 'sendGift', 'start', 'stop', 'trick', 'upgrade']);
  function harmless(e) { // последняя проверка перед отправкой: ничего за зомбаксы
    if (!ALLOWED.has(e.action)) return false;
    if (parcel) return ['gameState', 'getInfo'].includes(e.action) || (e.action === 'sendGift' && e.gift.user === parcel.uid && e.gift.count === 1 && parcel.ids.has(bare(e.gift.item)) && (S.collectionItems[bare(e.gift.item)] || 0) > 0);
    const i = IT[bare(e.itemId || '')];
    if (hunting() && (!HUNT_ONLY.has(e.action) || (e.action === 'remoteDig' && !((digsLeft(huntAt) || {}).now > 0)))) return false; // в этой цели только бесплатные действия гостя, лопаты только бесплатные
    if (e.action === 'remoteMonsterPit') return isFree(i);
    if (e.action === 'buy') return !!i && i.buyCoins > 0 && !i.buyCash && !i.buyReal;
    if (e.action === 'remoteNewYear' || e.action === 'remoteTrickTreating' || e.action === 'remoteThanksgiving') return isFree(i);
    if (e.action === 'remoteExchange') return e.type === 'trader' && e.give.length > 0 && e.give.every((x) => spare(bare(x.item)) >= x.count);
    if (e.type === 'game') return freeGames(G.find((o) => o.id === e.objId)).some((g) => g.id === e.extraId);
    if (['stop', 'cancel', 'moveToStorage'].includes(e.action)) { const o = scene.get(e.objId); return e.type === 'item' && clearing() && homeward.has(e.objId) && (e.action === 'moveToStorage' ? canStore(o) : movable(o)); }
    if (e.action === 'sell' && e.objId !== undefined && (clearing() || goal() === 'story' && !isJunk(e.objId))) return mayDestroy(e.objId); // в «Очистке» и «Сюжете» с поля уходят только грядки
    if (e.action === 'sendFreeGifts') return ((IT.FREE_GIFTS || {}).freeGifts || []).some((g) => bare(g.item) === e.itemId);
    return true;
  }
  // Отказы сервера приходят событием alert, а не ошибкой. Раньше они терялись, и было не понять, почему действие не сработало.
  // Аккуратный режим: три одинаковых отказа за круг, и действие больше не шлём до следующего круга. У сундуков и лопат свой счёт: там отказ относится к одной ферме.
  const STRIKES = 3, OWN_COUNT = new Set(['gameState', 'getInfo', 'pick', 'remoteDig']);
  let muted = new Set(), hits = {}, shut = 0; // shut: сколько ферм подряд не открылось
  const went = new WeakSet(); // события, которые действительно ушли
  const freshRound = () => { muted = new Set(); hits = {}; shut = 0; };
  function strike(e, code) {
    if (!settings.careful || !e || parcel || OWN_COUNT.has(e.action) || muted.has(e.action)) return;
    const key = e.action + ' ' + code;
    hits[key] = (hits[key] || 0) + 1;
    if (hits[key] < STRIKES && !/_TOO_FAST_/.test(code)) return;
    muted.add(e.action);
    say('повтор отменён: сервер отказал в действии ' + e.action + ' (' + code + (hits[key] > 1 ? ', раз: ' + hits[key] : '') + '). До следующего круга его не отправляю', true);
    if (muted.size >= STRIKES) throw halt('Сервер за один круг несколько раз отказал в трёх разных действиях: ' + [...muted].join(', ') + '.');
  }
  let refusals = {}, denied = {}; // denied: то же, но с действием, на которое сервер ответил отказом
  function deedName(e) { // «gain Дровосек к Ель»: только названия из справочника игры
    const named = (id) => { const o = id !== undefined && scene.get(id); return o && o.item ? nm(o.item) : ''; }, what = typeof e.itemId === 'string' && e.itemId ? nm(e.itemId) : named(e.objId), to = named(e.extraId);
    return e.action + (what ? ' ' + what : '') + (to ? ' к ' + to : '');
  }
  function refusalNote() {
    const list = Object.entries(refusals);
    refusals = {};
    for (const [key, n] of Object.entries(denied)) if (n > 1) trace('отказов за круг: ' + n + ', ' + key);
    denied = {};
    if (list.length) say('сервер отказал: ' + list.map(([code, n]) => code + (n > 1 ? ' (' + n + ')' : '')).join(', '));
  }
  // Сколько действие занимает в самой игре, мс. Числа из кода клиента, откуда какое: docs/client.md, «Скорость».
  const GAME = { walk: 120 / 1000, job: 1500, menu: 900, wheel: 4000, gifts: 5000, loot: 1150 }; // walk: точек экрана за мс
  const COST = {
    buy: GAME.job, dig: GAME.job, pick: GAME.job, remoteDig: GAME.job, remoteFriendTransform: GAME.job, // герой идёт к месту и работает
    applyGift: GAME.menu, applyNewYearGift: GAME.menu, applyThanksgivingGift: GAME.menu, trick: GAME.menu, // выезжает окно; подарки в нём принимают одной кнопкой
    add: GAME.menu, bury: GAME.menu, digOut: GAME.menu, setPlayerSettings: GAME.menu, cancelGift: GAME.menu, chop: GAME.job, fertilize: GAME.job, collect: GAME.menu, cook: GAME.menu, craft: GAME.menu, gain: GAME.menu, sell: GAME.menu, sendGift: GAME.menu, start: GAME.menu, upgrade: GAME.menu,
    remoteFertilizeFruitTree: GAME.menu, remoteMonsterPit: GAME.menu, remoteExchange: GAME.menu, remoteNewYear: GAME.menu, remoteThanksgiving: GAME.menu, remoteTrickTreating: GAME.menu, remoteValentineCollect: GAME.menu,
    move: GAME.menu, moveToStorage: GAME.menu, stop: GAME.menu, cancel: GAME.menu, placeFromStorage: GAME.menu, // сам перенос в игре мгновенный, считаем окно
    gameState: GAME.menu, getInfo: GAME.menu, // карточка друга, список друзей; загрузку фермы ждём по-настоящему
    play: GAME.menu + GAME.wheel, sendFreeGifts: GAME.gifts,
  };
  const AFOOT = new Set(['buy', 'dig', 'pick', 'remoteDig', 'remoteFriendTransform']);
  const ONCE = { applyGift: () => 'окно подарков', applyNewYearGift: (e) => e.objId, trick: (e) => e.objId }; // «Принять все»: одно окно на всю пачку
  let scene = new Map(), hero = null; // что стоит на открытой ферме и где на ней герой
  const onScreen = (i, j) => [(i + j) * 16, (i - j) * 8]; // клетка → точка экрана, как в игре
  const born = () => onScreen((IT.main || {}).playerI ?? 64, (IT.main || {}).playerJ ?? 52);
  function look(objects, fresh) { scene = new Map((objects || []).map((o) => [o.id, o])); if (fresh || !hero) hero = born(); }
  function feet(o) { const [x, y, w] = rectOf(o) || [o.x, o.y, 1]; return onScreen(y, x + w / 2); } // у верхнего края предмета, посередине
  const steps = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function cost(e) { // и ведёт героя к месту действия
    if (e.type === 'pickup') return GAME.loot;
    let walk = 0;
    const o = AFOOT.has(e.action) && (e.action === 'buy' ? { item: '@' + e.itemId, x: e.x, y: e.y } : scene.get(e.objId));
    if (o) { const to = feet(o); walk = steps(hero || born(), to) / GAME.walk; hero = to; }
    return (Number.isFinite(walk) ? walk : 0) + (COST[e.action] ?? GAME.job);
  }
  function route(list) { // пешком обходим от ближайшего к ближайшему, как сделал бы человек; в «Турбо» порядок неважен
    if (!share()) return list;
    const rest = list.map((o) => ({ o, at: feet(scene.get(o.id) || o) })), out = [];
    for (let at = hero || born(); rest.length;) {
      let k = 0;
      for (let i = 1; i < rest.length; i++) if (steps(at, rest[i].at) < steps(at, rest[k].at)) k = i;
      const [next] = rest.splice(k, 1);
      at = next.at; out.push(next.o);
    }
    return out;
  }
  const taken = new WeakSet(); // добыча, которую подобрали по ходу дела
  async function act(evs) {
    return share() ? walkThrough(evs.filter(harmless)) : rush(evs);
  }
  // По одному действию, после каждого пауза на его время в игре.
  async function walkThrough(list) {
    const out = [], phase = shared.phase, began = Date.now(), long = list.length > 5;
    let drops = [], since = 0;
    for (let i = 0; i < list.length;) {
      if (i && !alive()) break; // остановили: остальное подождёт следующего запуска
      const e = list[i], group = ONCE[e.action];
      if (muted.has(e.action)) { i++; continue; }
      let n = 1;
      if (group) while (n < 20 && i + n < list.length && list[i + n].action === e.action && group(list[i + n]) === group(e)) n++;
      if (long) doing(phase + ' (' + (i + 1) + ' из ' + list.length + (Date.now() - began > 10e3 ? ', ещё ' + left((Date.now() - began) / i * (list.length - i)) : '') + ')');
      const part = list.slice(i, i + n);
      if (drops.length && Date.now() - since > 10e3) { part.unshift({ type: 'pickup', action: 'pick', pickups: drops.flatMap((d) => d.pickups) }); drops.forEach((d) => taken.add(d)); drops = []; } // в игре добыча сама улетает на склад через 10 секунд
      const busy = cost(e), got = await send(part), start = settings.careful ? Date.now() : fired; // аккуратный режим ждёт ответа и только потом отсчитывает время действия
      for (const d of got) if (d && d.type === 'pickup' && d.action === 'add') { if (!drops.length) since = Date.now(); drops.push(d); }
      const here = got.find((x) => x && x.type === 'gameState' && x.gameObjects);
      if (here) look(here.gameObjects, true);
      out.push(...got);
      i += n;
      for (let wait; alive() && (wait = start + busy * share() - Date.now()) > 0;) await nap(Math.min(wait, 5000), 'hero');
    }
    if (long) doing(phase);
    return out;
  }
  async function send(events) {
    const r = await go({ type: 'EVT', events: events.map((e) => { if (e.action === 'remoteDig' || hunting()) sent.set(evId + 1, e); if (e.type === 'game') playedGame(e); return { ...e, id: ++evId }; }), time: now() });
    for (const e of r.events || []) if (e && e.type === 'alert' && /^SERVER_[A-Z_]+$/.test(e.msg) && !/_(OK|BEGIN|SUCCESFULL|TREASURE_FOUND)$/.test(e.msg)) { // только код: текста игроков в нём нет
      refusals[e.msg] = (refusals[e.msg] || 0) + 1;
      const key = e.msg + ' ← ' + [...new Set(events.map(deedName))].slice(0, 6).join(', ');
      if (!denied[key]) trace('отказ сервера: ' + key, !/STOLEN|GUARDED|NO_TRIES|TREASURE|_PIT_/.test(e.msg)); // чужой сундук и дневной предел — обычное дело, не новость
      denied[key] = (denied[key] || 0) + 1;
      strike(events.at(-1), e.msg);
    }
    for (const e of events) { acts[e.action] = (acts[e.action] || 0) + 1; went.add(e); }
    if (settings.careful) {
      const note = (r.events || []).find((e) => e && e.type === 'alert' && typeof e.msg === 'string' && /[а-яё]{3}/i.test(e.msg)); // обычные ответы — коды вида SERVER_…, а это слова для человека
      if (note) throw halt('Игра показала сообщение: «' + note.msg.slice(0, 300) + '».', 'halt', 'Игра показала сообщение, которого autoZF не знает.');
      if (events.some((e) => e.action === 'gameState')) shut = (r.events || []).some((e) => e && e.type === 'gameState') ? 0 : shut + 1;
      if (shut >= 5) { shut = 0; throw new Trouble('odd', 'Сервер пять раз подряд не открыл ферму.'); }
    }
    return r.events || [];
  }
  async function rush(evs) { // «Турбо»: пачками по 20
    const out = [], list = evs.filter(harmless);
    for (let i = 0; i < list.length; i += 20) {
      const got = await send(list.slice(i, i + 20)), here = got.find((x) => x && x.type === 'gameState' && x.gameObjects);
      if (here) look(here.gameObjects, true); // скорость могут сменить на ходу
      out.push(...got);
    }
    return out;
  }
  const goTo = (u) => act([{ type: 'gameState', action: 'gameState', locationId: 'main', user: u, objId: null, travelId: null }]);
  let cashKey = null; // в какой сессии последний раз считали зомбаксы
  async function restart(stay = false) { // stay: остаться на острове, где мы сейчас
    const start = async () => {
      const r = await go({ type: 'START', clientTime: now(), serverTime: Date.now(), lang: 'ru' });
      if (!r.state) throw new Trouble('server', 'Сервер не прислал состояние игры.');
      S = { storageItems: [], collectionItems: {}, allMissions: [], ...r.state }; G = r.params.event.gameObjects;
      place = (r.params.event.location || {}).id || 'main'; home = place === 'main';
      readAreas(r.params.event.location); look(G);
    };
    const was = S ? knockCount() : {};
    const cash = S && S.cashMoney;
    await start();
    if (key === cashKey && S.cashMoney < cash) { // та же сессия, человек в игру не заходил: значит, потратил скрипт
      halt('Зомбаксов стало меньше: было ' + cash + ', стало ' + S.cashMoney + '. Такого быть не должно, напишите автору.');
    }
    cashKey = key;
    if (!home && !stay) { await goTo(user); await start(); } // игру закрыли на другом острове
    const me = { level: S.level, xp: S.experience, coins: S.gameMoney };
    if (!shared.base || shared.base.user !== user) shared.base = { ...me, user, at: Date.now() };
    shared.me = me; shared.trouble = shared.problem = '';
    spent = {}; checkKnocks(was); knockNews(); questNews();
    publish();
  }

  // ---------------------------------------------------------------- сводка за день и задания

  // Прирост считаем по шагам круга: состояние до шага и после. Что человек наиграл сам, сюда не попадает.
  const STEPS = { crops: 'Урожай', works: 'Работники, кухня, бонусы', islands: 'Другие острова', spend: 'Посадка и постройки', guests: 'Гости', gifts: 'Подарки друзьям', knocks: 'Стук и просьбы друзей', visits: 'Обход друзей', digs: 'Клады' };
  let before = null, step = ''; // шаг, который ещё не записан: после сбоя связи его допишет open()
  function dayRow(change) { // строка сегодняшних игровых суток; храним две недели
    const list = store.get('days.' + user, []), day = mskDay();
    if (!list.length || list.at(-1).day !== day) list.push({ day, by: {}, quests: 0 });
    change(list.at(-1));
    keep('days', list.slice(-14));
  }
  function tally(name) { // вызывать сразу после restart(): S должно быть свежим
    const xp = S.experience - before.xp, coins = S.gameMoney - before.coins;
    if (xp || coins) dayRow((row) => { const c = (row.by[name] = row.by[name] || [0, 0]); c[0] += xp; c[1] += coins; });
    before = { user, xp: S.experience, coins: S.gameMoney };
  }
  async function stage(name, run) { step = name; const result = await run(); tally(name); step = ''; return result; }
  let finished = null; // какие задания уже закончены: { user, ids }
  function questNews() {
    const all = (S.allMissions || []).filter((q) => q.type === 'gameMission' && needs().missions[bare(q.item)]);
    const ids = new Set(all.filter((q) => q.finished).map((q) => bare(q.item)));
    const fresh = finished && finished.user === user ? [...ids].filter((id) => !finished.ids.has(id)) : [];
    finished = { user, ids };
    if (fresh.length) { dayRow((row) => { row.quests += fresh.length; }); for (const id of fresh) say('задание выполнено: ' + nm(id)); }
    const have = stock(), open = activeMissions().map((q) => ({ q, m: needs().missions[bare(q.item)] })).filter(({ m }) => !m.endDate || +m.endDate > Date.now());
    keep('quests', open.map(({ q, m }) => ({ id: m.id, name: m.name, tasks: m.tasks.map((t) => {
      const d = (q.tasks || {})[t.id] || {}, need = t.count || 1, done = d.finished ? need : Math.min(d.count || 0, need), ask = (t.item || []).map(bare);
      const lack = t.type === 'giveItems' && ask.length === 1 && !d.finished ? Math.max(0, need - done - (have[ask[0]] || 0)) : 0;
      return { text: t.description || '', done, need, lack: lack ? nm(ask[0]) + ': ' + lack : '' };
    }) })));
  }

  // ---------------------------------------------------------------- правила игры

  async function take(replies) { // подобрать выпавшую добычу
    const p = replies.filter((e) => e.type === 'pickup' && e.action === 'add' && !taken.has(e)).flatMap((e) => e.pickups);
    if (p.length) await act([{ type: 'pickup', action: 'pick', pickups: p }]);
  }
  let types = { of: null, map: new Map() }; // вид предмета спрашивают десятки тысяч раз за круг
  const T = (o) => { if (types.of !== IT) types = { of: IT, map: new Map() }; let t = types.map.get(o.item); if (t === undefined) { t = (IT[o.item.slice(1)] || {}).type; types.map.set(o.item, t); } return t; };
  const item = (action, f) => ({ type: 'item', action, ...f });
  // Что пригодится в заданиях (то же, что autozf/needs.py): «купить» считает покупки, а не предмет
  // на поле; все остальные задания считают действие, только пока открыты.
  const bare = (id) => { const s = String(id); return s.charCodeAt(0) === 64 ? s.slice(1) : s; }; // без «@» в начале
  const INPUT_KEYS = new Set(['materials', 'ingridients', 'buyItem', 'playCost', 'required', 'requirements', 'source']);
  const refs = (v, out) => { if (typeof v === 'string') { if (v[0] === '@') out.add(v.slice(1)); } else if (Array.isArray(v)) v.forEach((x) => refs(x, out)); else if (v && typeof v === 'object') Object.values(v).forEach((x) => refs(x, out)); return out; };
  const inputs = (v, out) => { if (Array.isArray(v)) v.forEach((x) => inputs(x, out)); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (INPUT_KEYS.has(k) ? refs : inputs)(x, out); return out; };
  let N = null;
  function needs() {
    if (!N) {
      N = { missions: {}, byMission: {}, fixed: new Set(), recipe: {} };
      for (const i of items) {
        if (Array.isArray(i.tasks)) { N.missions[i.id] = i; N.byMission[i.id] = refs(i.tasks.filter((t) => t.type !== 'buy'), new Set()); }
        else inputs(i, N.fixed);
        if (i.type === 'recipe' && i.result) N.recipe[bare(i.result)] = i;
      }
    }
    return N;
  }
  const activeMissions = () => (S.allMissions || []).filter((q) => q.type === 'gameMission' && !q.finished && !q.disabled && needs().missions[bare(q.item)]);
  function later() { // всё, что упомянуто в незавершённых заданиях (кроме «купить») и расходуется вне заданий
    const n = needs(), done = new Set((S.allMissions || []).filter((q) => q.finished).map((q) => bare(q.item))), out = new Set(n.fixed);
    for (const [id, set] of Object.entries(n.byMission)) if (!done.has(id)) for (const x of set) out.add(x);
    return out;
  }
  // Что и с каким шансом копается у друзей: справочник сайта, раздел «Где копать у друзей». Копия autozf/data/dig_odds.json, собирает tools/update_dig_odds.py.
  // places: { 'коллекция:в скольких случаях один …': 'объекты' }; usual: то же под любым объектом вне таблицы.
  const DIG_ODDS = {"usual":"C_1:368 C_10:368 C_11:368 C_12:368 C_13:368 C_14:368 C_15:368 C_16:368 C_17:368 C_18:368 C_2:368 C_20:368 C_21:368 C_22:368 C_24:368 C_25:368 C_3:368 C_31:368 C_4:368 C_5:368 C_6:368 C_7:368 C_8:368 C_9:368 C_19:735","places":{"C_10:12 C_12:12 C_13:12 C_17:12":"D_VASE D_VASE01 D_VASE02","C_10:12 C_17:12 C_8:12 C_9:12":"B_TELESCOPE","C_10:6 C_12:6":"B_BIATHLON_FINISH B_POLYGON_FINISH_BRONZE B_POLYGON_FINISH_GOLD B_POLYGON_FINISH_SILVER B_RIO_FINISH D_OLYMP_SIGN_15 D_OLYMP_SIGN_25 D_OLYMP_SIGN_35 D_OLYMP_SIGN_40 D_OLYMP_SIGN_5 D_OLYMP_SIGN_FINISH D_POLYGON_FINISH D_POLYGON_START D_RIO_START D_ROAD_SIGN_FINISH D_ROAD_SIGN_START D_STARTLINE","C_10:6 C_9:6":"B_MOONWALKER B_SLOT_APPLE B_SLOT_CHERRY B_SLOT_LEMON B_SLOT_MANDARIN","C_10:9 C_12:9 C_17:9":"B_RABBIT D_OLYMP_SIGN_START D_POST1 D_POST2 D_RABBIT","C_11:15 C_19:15 C_21:15 C_3:15 C_4:15":"B_HEART B_VILLA D_VILLA","C_11:15 C_3:15 C_4:15 C_5:15 C_6:15":"B_FLAG_EMERALD B_FLAG_RU B_FLAG_UKR D_FENCE1 D_FENCE1A D_FENCE1A_TR D_FENCE1_TR D_FENCE3 D_FENCE3A D_FENCE4 D_FENCE4A D_FENCE5 D_FENCE5A D_FENCE_POLYGON_1 D_FENCE_POLYGON_2 D_TRACK_1_1 D_TRACK_1_2 D_TRACK_1_2F D_TRACK_1_3 D_TRACK_1_4 D_TRACK_1_5 D_TRACK_1_6 D_TRACK_2_1 D_TRACK_2_10 D_TRACK_2_11 D_TRACK_2_2 D_TRACK_2_3 D_TRACK_2_4 D_TRACK_2_5 D_TRACK_2_6 D_TRACK_2_7 D_TRACK_2_8 D_TRACK_2_9 D_TRACK_3_1 D_TRACK_4_1 D_TRACK_4_10 D_TRACK_4_11 D_TRACK_4_2 D_TRACK_4_3 D_TRACK_4_4 D_TRACK_4_5 D_TRACK_4_6 D_TRACK_4_7 D_TRACK_4_8 D_TRACK_4_9 D_TRACK_PIRATE_1 D_TRACK_PIRATE_2 D_TRACK_SNOW_ACROSS D_TRACK_SNOW_CROSS D_TRACK_SNOW_FORWARD D_TRACK_SNOW_TURN1 D_TRACK_SNOW_TURN2 D_TRACK_SNOW_TURN3 D_TRACK_SNOW_TURN4 D_TRACK_WW_01","C_11:18 C_17:18 C_3:18 C_4:18 C_5:18 C_6:18":"D_FENCE_BIG_B","C_11:18 C_19:18 C_21:18 C_3:18 C_4:18 C_9:18":"B_LEADER D_LEADER","C_11:3":"D_WINNER_MM D_WINNER_OK","C_11:6 C_43:6":"SCASTLE_BRANCH1 SCASTLE_CUBE SCASTLE_STONE1 SCASTLE_STRAW1","C_11:6 C_4:6":"B_SCHOOL D_SCHOOL","C_11:9 C_20:9 C_3:9":"B_BUSINESS D_BUSINESS","C_11:9 C_3:9 C_4:9":"B_EYE B_FLOWER B_LIBERTY_CASH B_OIL B_OSTANKINO B_OSTANKINO_CASH B_SLEEPZOMB B_THEATER B_WELL D_BEE_01 D_BEE_01_BIG D_BEE_02 D_BEE_02_BIG D_BEE_03 D_CAR D_EYE D_FENCE_BIG_A D_FLAG_EMERALD D_FLOWER D_LIBERTY_CASH D_OIL","C_12:12 C_13:12 C_14:12 C_7:12":"B_CASTLE B_CASTLE_TR D_BEAR D_BEAR1 D_BEAR3 D_CASTLE D_DETIDAY D_GARGOY D_GARGOYA D_HAND2 D_ZOMB_HAND","C_12:12 C_13:12 C_20:12 C_3:12":"D_IDOL2","C_12:15 C_13:15 C_14:15 C_22:15 C_7:15":"D_CLOWN","C_12:15 C_13:15 C_19:15 C_2:15 C_7:15":"B_PYRAMID D_PYRAMID","C_12:24 C_13:24 C_14:24 C_15:24 C_16:24 C_22:24 C_5:24 C_7:24":"SC_TEAM_GRAVE_WITH_BRAINS","C_12:6 C_13:6":"B_TVSET B_UNIVERCITY D_ELK_RIGHT_TR D_IDOL1 D_IDOL3 D_IDOL3A D_TVSET D_UNIVERCITY D_UNIVERCITY2","C_13:3":"CUPID_TREE D_BER_IDOL3 D_BER_IDOL3A D_GHOST_PINK D_VALENTINES_SHEEP D_WHIRLIGIG","C_13:6 C_14:6":"B_DOVE B_ONLINE_SANI B_SANI_SNOW D_BONE_HEADS D_NY_SLEDGE D_PIGEONS D_STORM D_VANILLA_PIGEONS","C_13:6 C_7:6":"D_CHEBURASHKA D_HEDGEHOG","C_13:9 C_14:9 C_7:9":"BQ_TENT B_BIG_CIRCUS B_CINEMA B_COLLIDER B_OBSERVATORY B_TREE_PEACE D_BIG_CIRCUS D_CINEMA D_COLLIDER D_CUP_BRONZE D_CUP_BRONZE_PRIZE D_CUP_GOLD D_CUP_GOLD_PRIZE D_CUP_SILVER D_CUP_SILVER_PRIZE D_EASTER_RABBIT D_HAND3 D_HEADSTONE3 D_INDIAN_ELEPHANT D_NY2016_DEAR D_NY_DEAR D_NY_DEAR_F D_OBSERVATORY D_SNOWMONSTR D_TENT D_TREE_PEACE SC_AIRPLANE","C_13:9 C_17:9 C_19:9":"D_PLATFORM D_PLATFORM_2","C_14:3":"D_BONE_HANDS SC_AIRPLANE_CASH","C_15:12 C_16:12 C_17:12 C_25:12":"B_NYTREE D_NYTREE","C_15:12 C_16:12 C_18:12 C_4:12":"SC_TEAM_GRAVE SC_TEAM_GRAVE2","C_15:12 C_16:12 C_19:12 C_21:12":"D_FOUNTAIN D_POOL D_VANILLA_POOL","C_15:15 C_16:15 C_19:15 C_5:15 C_7:15":"D_CLOCKTOWER","C_15:18 C_16:18 C_19:18 C_40:18 C_5:18 C_7:18":"D_HAND1","C_15:9 C_16:9 C_18:9":"B_SNOWMAN D_SNOWMAN","C_15:9 C_16:9 C_26:9":"B_MAYA","C_16:15 C_3:15 C_4:15 C_5:15 C_6:15":"B_FLAG_SPAIN","C_16:18 C_18:18 C_3:18 C_4:18 C_5:18 C_6:18":"B_FLAG_BRAZIL B_FLAG_BRAZIL_RIO B_FLAG_ENGLAND B_FLAG_FRANCE B_FLAG_GERMANY B_FLAG_ITALY B_FLAG_KAZAKSTAN B_FLAG_UZBEKISTAN D_NY_SANTACROW D_SANTACROW","C_16:9 C_18:9 C_3:9":"D_BENCH","C_16:9 C_18:9 C_4:9":"D_OWL","C_17:12 C_19:12 C_22:12 C_37:12":"D_BALLOON_BLUE1 D_BALLOON_BLUE2 D_BALLOON_RED1 D_BALLOON_RED2 D_UMBRELLA2_1 D_UMBRELLA2_2","C_17:12 C_19:12 C_25:12 C_31:12":"D_BUSH2_BLUE_POL D_BUSH2_WHITE_POL","C_17:15 C_3:15 C_4:15 C_5:15 C_6:15":"D_BESEDKA D_BESEDKA_F D_VANILLA_BESEDKA","C_17:18 C_19:18 C_3:18 C_4:18 C_5:18 C_6:18":"D_FENCE2A","C_17:21 C_19:21 C_22:21 C_3:21 C_4:21 C_5:21 C_6:21":"B_FLAG_BARSA B_FLAG_BR B_FLAG_CHELSYA B_FLAG_DINAMOKIEV B_FLAG_DNEPRO B_FLAG_MANCHESTERUN B_FLAG_METALLIST B_FLAG_REALMADRID B_FLAG_RUBIN B_FLAG_SHAHTER B_FLAG_USSR B_FLAG_VIZOR_B_2016_REAL","C_17:3":"B_23FEB D_BUSH1_DARKGREEN D_BUSH1_GREEN D_BUSH1_RED D_BUSH1_YELLOW D_BUSH3 D_BUSH4_BLUE D_BUSH4_RED D_BUSH4_WHITE D_BUSH5_BLUE D_BUSH5_RED D_BUSH5_VIOLET D_BUSH5_WHITE D_BUSH5_YELLOW D_BUSH_BLACK D_BUSH_NY_01 D_BUSH_NY_02 D_BUSH_NY_03 SC_COOK_GRAVE_BRAINER SC_OAK8","C_17:3 C_26:9":"SC_PALM1 SC_PALM2","C_17:6 C_22:6":"SC_COOK_GRAVE","C_17:6 C_24:6":"CH_BUSH2_BLUE CH_BUSH2_ORANGE CH_BUSH2_RED CH_BUSH2_VIOLET CH_BUSH2_WHITE CH_PALMBUSH_01 CH_PALMBUSH_02","C_17:6 C_25:6":"D_FERN","C_17:6 C_4:6":"D_BUSHBIG D_BUSHSMALL","C_17:9 C_19:9 C_22:9":"B_GAME_STAR B_JAPAN B_SKLAD_CASH B_SKLAD_COINS B_TREE_HOUSE B_UN_SKLAD_CASH D_BALLOONS D_BALLOONS_F","C_17:9 C_25:9 C_31:9":"D_BUSH2_DARKGREEN D_BUSH2_GREEN D_BUSH2_GREEN_POL D_BUSH2_RED D_BUSH2_RED_POL D_BUSH2_YELLOW","C_17:9 C_3:9 C_4:9":"D_BUSHBIG3 D_BUSHMEDIUM3 D_BUSHSMALL3","C_17:9 C_8:9 C_9:9":"B_PISA B_TOWER_SNOW D_FIREWORKS_BOX4 D_PART_CHANNEL_CHANNTOWER_W D_PISA D_PLUSH_STAR_LARGE_1 D_PLUSH_STAR_LARGE_2 PATH_CHANNEL_START PATH_SNOW_START","C_18:15 C_3:15 C_4:15 C_5:15 C_6:15":"B_CATAPULT","C_18:3":"D_PLUSH_STAR_SMALL_1 D_PLUSH_STAR_SMALL_2","C_18:6 C_30:6":"B_BONFIRE B_BONFIRE_2 B_ELEFANT_HOUSE B_FURNANCE B_PHONE B_SIGNAL_BONFIRE D_ARC_1 D_ARC_2 D_KRATER_1 D_KRATER_2 D_MAGIC_SNOWBUSH_2 D_NY_WREATH_1 D_NY_WREATH_2 D_SNOWBUSH2 D_SNOWFENCE D_SNOWFENCE_A D_SNOWFLAKE D_SNOWFLAKE2 D_SNOWLIGHT_BALL_A D_SNOWLIGHT_BALL_B D_SNOW_BALL_BIG D_SNOW_BALL_SMALL D_STALOGMIT_MEDIUM D_STALOGMIT_SMALL D_WALL_BALL_1 D_WALL_BALL_2 D_WREATH_1 D_WREATH_2 SC_SPACE_CRATER1 SC_SPACE_CRATER2 SC_SPACE_CRATER3 SC_SPACE_CRATER4 SC_SPACE_CRATER5 SC_SPACE_CRATER6","C_18:9 C_30:9 C_31:9":"SC_WISTERIA1 SC_WISTERIA2 SC_WISTERIA_HAPPY5","C_18:9 C_30:9 C_4:9":"D_STALOGMIT_LARGE","C_19:15 C_20:15 C_3:15 C_4:15 C_5:15":"B_POOL D_POOL2","C_19:15 C_3:15 C_4:15 C_5:15 C_6:15":"DS_SYMBOL_S DS_SYMBOL_V D_COLUMN1 D_COLUMN2 D_SYMBOL_S D_SYMBOL_V","C_19:18 C_3:18 C_36:18 C_4:18 C_5:18 C_6:18":"DS_SYMBOL_E","C_19:21 C_24:21 C_25:21 C_3:21 C_4:21 C_5:21 C_6:21":"DS_SYMBOL_A","C_19:3":"DS_SYMBOL_N D_BUSH2_BLUE D_BUSH2_WHITE D_SYMBOL_N G_FENCE5 G_FENCE5A RUS_SNOW_S RUS_SNOW_V","C_19:6 C_21:6":"B_BAVARIA B_GLOBE B_GUILDHALL B_LIBRARY B_MANSION D_GLOBE D_GUILDHALL SC_GUARD_GRAVE_WITH_BRAINS SC_HERMIT_GRAVE SC_HERMIT_GRAVE_WITH_BRAINS","C_19:6 C_22:6":"D_BALLOON_YELLOW1 D_BALLOON_YELLOW2 D_EURO_BALL D_EURO_FLOWERBED D_EURO_GATE_1 D_EURO_GATE_2 D_SUNUMBRELLA D_TRIBUNE_BLUE_1 D_TRIBUNE_BLUE_2 D_TRIBUNE_B_BLUE_1 D_TRIBUNE_B_BLUE_2 D_TRIBUNE_B_RED_1 D_TRIBUNE_B_RED_2 D_TRIBUNE_RED_1 D_TRIBUNE_RED_2 TRACK_EURO_CROSS_1","C_19:6 C_31:6":"B_BUS B_COLIZEUM D_COLIZEUM D_ELEPHANT D_KING D_LIGHT_SPHERE_BIG D_LIGHT_SPHERE_SMALL D_MAGIC_SNOWBUSH_1 D_NY_ELEPHANT D_SNOWBUSH1 D_SNOWBUSH1F D_SNOWTOWER D_SNOWWALL_A D_SNOWWALL_B D_SNOW_CACTUS D_SNOW_CACTUS_DARK D_TOOTH_1 D_TOOTH_1B D_TOOTH_2 D_TOOTH_2B D_TOOTH_3 D_TOOTH_3B D_WW_SNOW_CACTUS","C_19:6 C_37:6":"D_UMBRELLA1_1 D_UMBRELLA1_2","C_19:9 C_2:9 C_7:9":"CAPTURE_PYRAMIDE","C_19:9 C_30:9 C_31:9":"B_WHEEL D_NY_SNOWBENCH_A2 D_NY_SNOWBENCH_B2 D_SNOWBENCH_A D_SNOWBENCH_A2 D_SNOWBENCH_B D_SNOWBENCH_B2 D_SNOWBENCH_F1 D_SNOWBENCH_F2","C_19:9 C_3:9 C_4:9":"D_FENCE2","C_1:117 C_10:117 C_11:117 C_12:117 C_13:117 C_14:117 C_15:117 C_16:117 C_17:117 C_18:117 C_19:117 C_2:117 C_20:117 C_21:117 C_22:117 C_23:117 C_24:117 C_25:117 C_26:117 C_27:117 C_28:117 C_3:117 C_30:117 C_31:117 C_32:117 C_34:117 C_35:117 C_36:117 C_37:117 C_38:117 C_39:117 C_4:117 C_40:117 C_41:117 C_5:117 C_6:117 C_7:117 C_8:117 C_9:117":"B_FLAG_OLIMPIADA D_FLAG_OLIMPIADA D_OLYMPIAD_STATUE","C_1:12 C_10:12":"SC_MW1","C_1:12 C_10:12 C_15:12 C_5:12":"D_LIGHT","C_1:12 C_10:12 C_19:12 C_21:12":"SC_GUARD_GRAVE","C_1:12 C_10:12 C_26:9":"SC_MW2 SC_MW3","C_1:15 C_10:15 C_12:15 C_17:15 C_21:15":"D_FLOWER3_RED D_FLOWER3_SKYBLUE D_FLOWER3_VIOLET D_FLOWER3_WHITE D_FLOWER3_YELLOW D_FLOWER4_BLUE D_FLOWER4_ORANGE D_FLOWER4_RED D_FLOWER4_SKYBLUE D_FLOWER4_VIOLET","C_1:15 C_10:15 C_15:15 C_19:15 C_5:15":"D_LANTERN_BIG_A","C_1:15 C_10:15 C_16:15 C_3:15 C_4:15":"D_LIGHTA","C_1:18 C_10:18 C_12:18 C_17:18 C_19:18 C_21:18":"D_FLOWER1","C_1:18 C_10:18 C_12:18 C_17:18 C_20:18 C_21:18":"D_FLOWER4_WHITE D_FLOWER4_YELLOW","C_1:18 C_10:18 C_16:18 C_18:18 C_3:18 C_4:18":"D_LANTERN_BIG_C","C_1:18 C_26:9 C_27:18 C_28:18 C_32:18 C_34:18 C_35:18":"SC_MG1 SC_MG3","C_1:18 C_27:18 C_28:18 C_32:18 C_34:18 C_35:18":"SC_MB1 SC_MG2","C_1:21 C_10:21 C_12:21 C_14:21 C_17:21 C_19:21 C_21:21":"D_FLOWER2_RED D_FLOWER2_SKYBLUE D_FLOWER2_VIOLET D_FLOWER2_WHITE D_FLOWER2_YELLOW","C_1:21 C_10:21 C_27:21 C_28:21 C_32:21 C_34:21 C_35:21":"SC_MB2 SC_MB3","C_1:3":"SC_STONE_GRAVE2_WITH_BRAINS SC_WOOD_GRAVE2_WITH_BRAINS","C_1:6 C_10:6":"B_DUMMY_RED B_EGG_4 B_EGG_5 B_PEAR B_SKLEP B_SLOT_A B_SLOT_B B_TAVERNA D_PEAR D_SKLEP SC_STONE_GRAVE_WITH_BRAINS SC_WOOD_GRAVE_WITH_BRAINS UN_CRYPT UN_CRYPTA","C_1:6 C_10:6 C_26:9":"SC_STONEL1 SC_STONEL2","C_1:9 C_10:9 C_8:9":"SC_WOOD_GRAVE","C_1:9 C_10:9 C_9:9":"SC_STONE_GRAVE SC_STONE_GRAVE2 SC_WOOD_GRAVE2","C_1:9 C_26:9 C_28:9":"D_L_LANTERN2 D_NECRO_LATERN1 D_NECRO_LATERN2 D_SLANTERN_5","C_20:15 C_3:15 C_4:15 C_5:15 C_6:15":"DS_SYMBOL_I_BEL DS_SYMBOL_U_NESKL D_SYMBOL_I_BEL D_SYMBOL_U_NESKL","C_20:3":"B_VAN_ICE_CREAM_CASH D_GOTHIC_CRYPT","C_20:6 C_3:6":"B_CLOCKTOWER B_CRYPT B_CUPOLA B_CUPOLA_CASH B_HYPER_SHERE_REAL B_PEARL_TOWER B_PEARL_TOWER_CASH B_SHIP B_VAN_ICE_CREAM B_WHITEHOUSE D_SHIP D_WHITEHOUSE","C_20:6 C_43:6":"B_HUT_CH_LEGS B_RUSALKA B_YACHT B_ZAPOROZHETS B_ZAPOROZHETS_OLD SCASTLE_TOWER","C_21:15 C_23:15 C_26:15 C_28:15 C_35:15":"B_ELEPHANT_CASH D_ELEPHANT_GOLD D_MONEYBOX_ELEPHANT","C_21:15 C_3:15 C_4:15 C_5:15 C_6:15":"SC_DIGGER_GRAVE SC_DIGGER_GRAVE2","C_21:6 C_23:6":"D_BER_IDOL_M","C_21:9 C_23:9 C_35:9":"D_BER_IDOL D_BER_IDOL_SM D_CLOUDS D_CLOUDS1 D_CLOUDS2 D_IDOL D_IDOL_M D_IDOL_SM","C_22:3":"D_TRIBUNE_RED_B_POL D_TRIBUNE_RED_POL M_VANILLA_BALLOONS TRACK_EURO_CROSS_2 TRACK_EURO_CROSS_3 TRACK_EURO_CROSS_4 TRACK_EURO_LARGE TRACK_EURO_TURN_1 TRACK_EURO_TURN_2 TRACK_EURO_TURN_3 TRACK_EURO_TURN_4","C_23:21 C_3:21 C_32:21 C_37:21 C_4:21 C_5:21 C_6:21":"B_ELEPHANT_GIRL_GOLD","C_23:6 C_35:6":"B_RAKETA_BLU B_UFO","C_24:18 C_25:18 C_3:18 C_4:18 C_5:18 C_6:18":"DS_SYMBOL_JU DS_SYMBOL_R D_SYMBOL_A D_SYMBOL_JU D_SYMBOL_R","C_24:6 C_25:6":"B_ROCKET D_RAINBOW_A D_RAINBOW_B D_ROCKET RUS_SNOW_A RUS_SNOW_R RUS_SNOW_YU","C_25:3":"CH_FERN_01 CH_FERN_02 CH_FERN_POL02","C_26:3":"CH_PALM_03 CH_SIMPLESTONE_01 D_CAMERA_GOLD D_CAMERA_PLATIN","C_26:6 C_28:6":"B_ELEPHANT B_PEAR1 D_LIGHTA_TR D_L_LANTERN2_A D_PINKHEART1 D_PINKHEART2 D_STONEHEART1 D_STONEHEART2 D_TURKEY_1 SC_OAK7 SC_PALM3 SC_STONEL3","C_26:9":"SC_STONE11","C_26:9 C_27:6 C_28:6":"SC_OAK6","C_26:9 C_4:3":"SC_STONE23 SC_STONE31 SC_STONE33","C_27:18 C_28:18 C_3:18 C_4:18 C_5:18 C_6:18":"D_TRACK_5","C_27:6 C_28:6":"D_BONE_RIBS SC_OAK5 SC_SEQ1 SC_SEQ1_A SC_SEQ1_B SC_SEQ2","C_28:3":"CH_BONES1 CH_BONES2 CH_BONES3 CH_BONES4 CH_SPIRATE_BONES1 CH_SPIRATE_BONES2 CH_SPIRATE_BONES3","C_2:18 C_3:18 C_4:18 C_5:18 C_6:18 C_7:18":"B_FLAG_BATE B_FLAG_CSKA B_FLAG_SPARTAK","C_2:21 C_21:21 C_3:21 C_4:21 C_5:21 C_6:21 C_7:21":"B_FLAG_ZENIT","C_2:3":"B_CRYPT_TR B_MILL_A B_MILL_EMERALD B_MILL_EMERALD2 B_MILL_TR D_VALLEFT","C_2:6 C_7:6":"B_MILL B_VALTOWER D_VALBEAR D_VALENTINES_FENCE1 D_VALENTINES_FENCE1A D_VALENTINES_HEART D_VALTOWER","C_2:9 C_7:9 C_8:9":"B_LIGHTHOUSE D_LIGHTHOUSE","C_30:3":"CH_NY_SNOWBUSH2 D_HAND FLAG_SILVER_1 FLAG_SILVER_2 FLAG_SILVER_3","C_30:6 C_31:6":"B_CARPET B_FROG_HUE B_GNOME_3 B_GNOME_HOUSE_R B_GNOME_SUMMER B_GNOME_SUMMER_R D_BASKET_RABBIT_B D_BASKET_RABBIT_W D_DIEGO_BEAR D_DIEGO_CANNON D_DRAGON D_DRAGON_GREEN D_FROG_GREEN D_GNOM_HOUSE D_PENGUIN D_SLED D_SNOWHEAD2 D_SNOWLEGS D_SNOWTRAIN D_WHITE_BEAR1 D_WHITE_BEAR2 D_WW_SNOWZOMB","C_30:9 C_31:9 C_4:9":"B_DISCOVERY B_FURNANCE2 B_GNOME_HOUSE B_LOUVRE D_SNOWTREE","C_31:3":"CH_CACTUS_01 CH_CACTUS_02 CH_CACTUS_03 CH_CACTUS_04 CH_NY_SNOWBUSH1","C_32:15 C_37:15 C_4:15 C_5:15 C_6:15":"D_GOLD_BILLION","C_32:6 C_37:6":"D_BALLOON_HEART D_BALLOON_HEART_2 RUS_SNOW_M RUS_SNOW_SH RUS_SNOW_YA","C_32:9 C_34:9 C_35:9":"D_CHERY_SNOW_1 D_CHERY_SNOW_2 D_CHERY_SNOW_3 SC_MB_UN1 SC_MB_UN2 SC_MB_UN3 SC_MG_UN1 SC_MG_UN2 SC_MG_UN3 SC_MW_UN1 SC_MW_UN2 SC_MW_UN3","C_36:3":"D_ARBOR D_JAPAN_ARBOR D_SAKURA_SWING_A D_SAKURA_SWING_B","C_37:3":"EN_SNOW_D EN_SNOW_N EN_SNOW_U RUS_SNOW_N","C_3:12 C_30:12 C_31:12 C_4:12":"B_HUT D_HUT D_HUT2 D_ICEMAN D_IGLOO D_SNOWZOMB","C_3:12 C_32:12 C_37:12 C_6:12":"RUS_SNOW_O","C_3:12 C_4:12 C_5:12 C_6:12":"B_FAVOURITES B_FAVOURITES_REAL B_FLAG_AJAX B_FLAG_ARGENTINA B_FLAG_AUSTRALIA B_FLAG_BAYERN B_FLAG_BUHARA B_FLAG_CANADA B_FLAG_EURO B_FLAG_GREENPEACE B_FLAG_KOREA B_FLAG_KRASNODAR B_FLAG_MEXICO B_FLAG_NETHERLANDS B_FLAG_OLYMPICMARSELL B_FLAG_PACIFIC B_FLAG_PERM B_FLAG_PIRATES B_FLAG_POLAND B_FLAG_USA B_FLAG_VIZOR_B_2016 B_FLAG_VIZOR_W_2016 B_FLAG_VIZOR_W_2016_REAL B_JOKER B_POSEIDON B_STONE_GARDEN B_TOWER B_TREE_STORK B_WALL_F DS_SYMBOL_B DS_SYMBOL_C DS_SYMBOL_CH DS_SYMBOL_D DS_SYMBOL_E_1 DS_SYMBOL_E_2 DS_SYMBOL_F DS_SYMBOL_G_1 DS_SYMBOL_G_2 DS_SYMBOL_H DS_SYMBOL_I DS_SYMBOL_I_UKR DS_SYMBOL_J DS_SYMBOL_JA DS_SYMBOL_JO DS_SYMBOL_K DS_SYMBOL_L DS_SYMBOL_M DS_SYMBOL_M_ZNAK DS_SYMBOL_P DS_SYMBOL_SCH DS_SYMBOL_SH DS_SYMBOL_T DS_SYMBOL_TV_ZNAK DS_SYMBOL_U DS_SYMBOL_Y DS_SYMBOL_Z DS_SYMBOL_ZH D_FENCE1_A D_FENCE_1 D_FENCE_PIRATE_1_1 D_FENCE_PIRATE_1_2 D_FENCE_PIRATE_2_1 D_FENCE_PIRATE_2_2 D_FENCE_ROSES_1 D_FENCE_ROSES_2 D_FENCE_SNOW_1 D_FENCE_SNOW_1F D_FENCE_SNOW_2 D_FENCE_SNOW_2F D_FENCE_SNOW_3 D_FENCE_SNOW_3F D_FENCE_SNOW_4 D_FENCE_SNOW_4F D_LAMP D_STONE_GARDEN D_SYMBOL_B D_SYMBOL_C D_SYMBOL_CH D_SYMBOL_D D_SYMBOL_E_1 D_SYMBOL_E_2 D_SYMBOL_F D_SYMBOL_G_1 D_SYMBOL_G_2 D_SYMBOL_H D_SYMBOL_I D_SYMBOL_I_UKR D_SYMBOL_J D_SYMBOL_JA D_SYMBOL_JO D_SYMBOL_K D_SYMBOL_L D_SYMBOL_M D_SYMBOL_M_ZNAK D_SYMBOL_P D_SYMBOL_SCH D_SYMBOL_SH D_SYMBOL_T D_SYMBOL_TV_ZNAK D_SYMBOL_U D_SYMBOL_Y D_SYMBOL_Z D_SYMBOL_ZH D_TRACK_3_1F D_TRACK_3_2 D_TRACK_3_2F D_TRACK_BAMBOO_1 D_TRACK_BAMBOO_2 D_TRACK_PIRATE_1F D_TRACK_PIRATE_2F D_TRACK_VANILLA_01 D_TRACK_VANILLA_02 D_TRACK_WW_02 D_TRACK_WW_03 D_TRACK_WW_TURN1 D_TRACK_WW_TURN2 D_TRACK_WW_TURN3 D_TRACK_WW_TURN4 D_TREE_STORK SC_DIGGER_GRAVE_BRAINER SC_FISHER_GRAVE SC_FISHER_GRAVE_BRAINER SC_FISHER_GRAVE_CASH","C_3:15 C_36:15 C_4:15 C_5:15 C_6:15":"D_SYMBOL_E","C_3:15 C_4:15 C_41:15 C_5:15 C_6:15":"B_FLAG_MILAN","C_3:18 C_32:18 C_37:18 C_4:18 C_5:18 C_6:18":"DS_SYMBOL_O D_SYMBOL_O","C_3:6 C_4:6":"B_THEMIS_DAY D_STONEBIG D_STONESMALL SC_OAK1","C_3:9 C_5:9 C_6:9":"B_WALL","C_40:3":"B_BIKER B_SOLDIER D_BIKER D_BONE_SKELETON D_SOLDIER D_TANK","C_41:3":"D_BOOT_SEREBRO","C_43:3":"B_BUCKET B_CHICKEN_COURT_END B_HELLGATE B_SANDBOX B_TEMPLE CH_BOX D_BER_TEMPLE D_DUCK_PINK D_EGG_10 D_EGG_11 D_EGG_12 D_EGG_13 D_EGG_14 D_EGG_7 D_EGG_8 D_EGG_9 D_LILAC1 D_LILAC2 D_RAIL_1 D_RAIL_2 D_RAIL_3 D_RAIL_4 D_RAIL_5 D_RAIL_6 D_SEMAPHORE D_SEMAPHORE_2 D_SNOWMAN3 D_SNOWMAN4 D_TEMPLE D_TIN_BOX_1 D_TIN_BOX_2 D_TIN_SOLDIER1 D_TIN_SOLDIER2 D_TRAIN_1 D_TRAIN_1_2 D_TRAIN_2 D_TRAIN_2_2 D_TRAIN_3 D_TRAIN_3_2 D_TRAIN_4 D_TRAIN_4_2 D_TRAIN_5 D_TRAIN_5_2 PIRATE_CAPTURE_TINBOX SCASTLE_BLACKBOX SCASTLE_BRANCH2 SCASTLE_BRANCH4 SCASTLE_BRANCH6 SCASTLE_BRANCH_F1 SCASTLE_BRANCH_F2 SCASTLE_BRANCH_F3 SCASTLE_BRANCH_F4 SCASTLE_BRANCH_F5 SCASTLE_BRANCH_F6 SCASTLE_BRANCH_F7 SCASTLE_BRANCH_R SCASTLE_COL_1 SCASTLE_COL_2 SCASTLE_COL_3 SCASTLE_COL_4 SCASTLE_COL_5 SCASTLE_COL_A2 SCASTLE_COL_B2 SCASTLE_COL_C1 SCASTLE_COL_D2 SCASTLE_CUBE_TOP SCASTLE_CUBE_TOP1 SCASTLE_CUBE_TOP2 SCASTLE_DIAMOND1 SCASTLE_DIAMOND2 SCASTLE_DIAMOND3 SCASTLE_DIAMOND4 SCASTLE_DIAMOND5 SCASTLE_DIAMOND6 SCASTLE_DIAMOND7 SCASTLE_DOOR SCASTLE_DOOR_L SCASTLE_DOOR_R SCASTLE_DOOR_ROOF1 SCASTLE_DOOR_ROOF2 SCASTLE_DOOR_TOP SCASTLE_DOOR_TOP1 SCASTLE_DOOR_TOP2 SCASTLE_DOOR_TOWER SCASTLE_DOOR_TOWER1 SCASTLE_DOOR_TOWER2 SCASTLE_DOOR_WIND_TOP SCASTLE_DOOR_WIND_TOP1 SCASTLE_DOOR_WIND_TOP2 SCASTLE_DOOR_WIND_TOWER SCASTLE_DOOR_WIND_TOWER1 SCASTLE_DOOR_WIND_TOWER2 SCASTLE_DOOR_WIND_W1 SCASTLE_FENCE SCASTLE_GIRL SCASTLE_GRASS SCASTLE_HOUSE1 SCASTLE_PATH1 SCASTLE_PATH3 SCASTLE_POOL SCASTLE_POOL_DUCK SCASTLE_ROAD1 SCASTLE_ROAD3 SCASTLE_ROOF SCASTLE_ROOF_B SCASTLE_ROOF_B_BLUE SCASTLE_ROOF_CL SCASTLE_ROOF_CL_BLUE SCASTLE_ROOF_FR SCASTLE_ROOF_FR_BLUE SCASTLE_ROOF_W SCASTLE_STAIRS SCASTLE_STAIRS03 SCASTLE_STAIRS04 SCASTLE_STAIRS5 SCASTLE_STAIRS6 SCASTLE_STONE2 SCASTLE_STONE4 SCASTLE_STONE6 SCASTLE_STONE_F1 SCASTLE_STONE_F2 SCASTLE_STONE_F3 SCASTLE_STONE_F4 SCASTLE_STONE_F5 SCASTLE_STONE_F6 SCASTLE_STONE_F7 SCASTLE_STONE_R SCASTLE_STRAW2 SCASTLE_STRAW4 SCASTLE_STRAW6 SCASTLE_STRAW_F1 SCASTLE_STRAW_F2 SCASTLE_STRAW_F3 SCASTLE_STRAW_F4 SCASTLE_STRAW_F5 SCASTLE_STRAW_F6 SCASTLE_STRAW_F7 SCASTLE_STRAW_R SCASTLE_TOP SCASTLE_TOWER_BLUE SCASTLE_TOWER_PINK_2 SCASTLE_UMB SCASTLE_UMB_C SCASTLE_WIND SCASTLE_WIND2_ROOF_CL SCASTLE_WIND2_TOP1 SCASTLE_WIND2_TOWER1 SCASTLE_WIND_L SCASTLE_WIND_R SCASTLE_WIND_ROOF1 SCASTLE_WIND_ROOF2 SCASTLE_WIND_ROOF_CL SCASTLE_WIND_ROOF_W1 SCASTLE_WIND_ROOF_W3 SCASTLE_WIND_TOP SCASTLE_WIND_TOP1 SCASTLE_WIND_TOP2 SCASTLE_WIND_TOWER SCASTLE_WIND_TOWER1 SCASTLE_WIND_TOWER2 SCASTLE_WIND_WIND_ROOF1 SCASTLE_WIND_WIND_ROOF2 TO_PAPERMAN UN_BOX_1 UN_GRASS_BLUE","C_43:6 C_6:6":"SCASTLE_BRIDGE_B SCASTLE_BRIDGE_FR","C_4:3":"CH_CRYSTALSTONE_01 CH_CRYSTALSTONE_02 CH_CRYSTALSTONE_03 D_WINNER_VK SC_OAK2 SC_OAK3 SC_OAK4 SC_SPRUCE1 SC_SPRUCE2 SC_SPRUCE3 SC_SPRUCE_SNOW1 SC_SPRUCE_SNOW2 SC_SPRUCE_SNOW3 SC_STONE13 SC_STONE32 SC_STONE_SNOW1 SC_STONE_SNOW2 SC_STONE_SNOW3","C_4:9 C_5:9 C_6:9":"D_LITTLE_SAKURA D_SAKURA","C_52:3":"D_GLOW_TREE","C_6:3":"B_BRIDGE B_SEASTATUE D_BEET_01 D_BEET_02 D_BRIDGE D_CABBAGE_BIG D_CABBAGE_SMALL D_CARROT_01 D_CARROT_02 D_CORN_BIG D_PUMPKIN_BIG_01 D_PUMPKIN_BIG_02","C_7:6 C_8:6":"B_BLACK_HOLD B_BOLD_SKIER B_BUNGALOW B_BUNGALOW2 B_COOL_SWEEPER B_HOTDOG_CART B_LAKE B_NECRO_COACH B_NECRO_COACH2 B_NECRO_EXIT B_NECRO_EXIT2 D_GRAVE"}};
  let oddsBook = null;
  function digOdds(id) { // шансы под объектом: { коллекция: доля }
    if (!oddsBook) {
      const row = (t) => Object.fromEntries(t.split(' ').filter(Boolean).map((x) => { const [c, n] = x.split(':'); return [c, 1 / n]; }));
      oddsBook = { places: Object.fromEntries(Object.entries(DIG_ODDS.places).flatMap(([t, list]) => { const r = row(t); return list.split(' ').map((o) => [o, r]); })), usual: row(DIG_ODDS.usual) };
    }
    return oddsBook.places[id] || oddsBook.usual;
  }
  const norm = (t) => String(t).toLowerCase().replace(/ё/g, 'е').replace('коллекция', '').split(/\s+/).filter(Boolean).join(' ');
  function digUrgent() { // коллекция → сколько наборов ждут открытые задания и улучшения
    const sets = { ...partChain().sets };
    for (const t of openTasks('collect')) for (const c of t.items) sets[c] = (sets[c] || 0) + t.left;
    return sets;
  }
  function digLater() { // то же для всех незавершённых заданий, и будущих
    const done = new Set((S.allMissions || []).filter((q) => q.finished).map((q) => bare(q.item))), sets = {};
    for (const [id, m] of Object.entries(needs().missions)) if (!done.has(id)) for (const t of m.tasks) if (t.type === 'collect') for (const c of t.item || []) sets[bare(c)] = (sets[bare(c)] || 0) + (t.count || 1);
    return sets;
  }
  function wantedItems() { // предметы коллекций, которые попросят незавершённые задания (wanted_collection_items)
    const done = new Set((S.allMissions || []).filter((q) => q.finished).map((q) => bare(q.item))), out = new Set();
    for (const [id, m] of Object.entries(needs().missions)) if (!done.has(id)) for (const t of m.tasks) if (t.type === 'collect') for (const c of t.item || []) for (const x of (IT[bare(c)] || {}).items || []) out.add(bare(x));
    return out;
  }
  function soon() { // что просят открытые задания и те, что откроются сразу за ними (Needs.soon)
    const n = needs(), out = new Set();
    for (const q of activeMissions()) for (const id of [bare(q.item), ...(n.missions[bare(q.item)].open || [])]) for (const x of n.byMission[id] || []) out.add(x);
    return out;
  }
  function plotSets() { // сколько каких коллекций попросят ещё не открытые задания сюжета; «любая из двух» — пополам
    const open = new Map((S.allMissions || []).filter((q) => q.finished || !q.disabled).map((q) => [bare(q.item), q])), sets = {};
    for (const [id, m] of Object.entries(needs().missions)) if (!open.has(id) && PLOT.includes(bare(m.chapter || ''))) for (const t of m.tasks) if (t.type === 'collect') for (const c of t.item || []) sets[bare(c)] = (sets[bare(c)] || 0) + Math.ceil((t.count || 1) / t.item.length);
    return sets;
  }
  function collectionPlan() { // сколько раз какую коллекцию можно обменять без потерь для заданий
    const cols = items.filter((i) => i.type === 'collection'), have = {}, plan = {};
    for (const c of cols) have[c.id] = Math.min(...(c.items || [0]).map((x) => S.collectionItems[bare(x)] || 0));
    for (const q of activeMissions()) for (const t of needs().missions[bare(q.item)].tasks) {
      const d = (q.tasks || {})[t.id] || {};
      let left = (t.count || 0) - (d.count || 0);
      if (t.type !== 'collect' || d.finished) continue;
      for (const x of t.item || []) { const id = bare(x), n = Math.min(left, (have[id] || 0) - (plan[id] || 0)); if (n > 0) { plan[id] = (plan[id] || 0) + n; left -= n; } }
    }
    if (goal() === 'story') { // обмен засчитывается, только пока задание открыто: наборы для сюжета ждут своего задания, если их не просит стройка
      const later = plotSets(), build = storyPlan().sets;
      for (const c of cols) { const n = have[c.id] - (plan[c.id] || 0) - Math.max(0, (later[c.id] || 0) - (build[c.id] || 0)); if (n > 0) plan[c.id] = (plan[c.id] || 0) + n; }
      return plan;
    }
    const keep = soon(); // под далёкие задания не копим: опыт и награды обмена нужны сейчас
    for (const c of cols) if (have[c.id] > 0 && !keep.has(c.id) && !(c.items || []).some((x) => keep.has(bare(x)))) plan[c.id] = have[c.id];
    return plan;
  }
  function reserve(plan = true, later = true) { // сколько чего держать на складе для открытых заданий и тех, что откроются следом; plan: и для построек по сюжету; later: и для ещё не открытых заданий
    const keep = {}, hold = (x, n) => { keep[bare(x)] = Math.max(keep[bare(x)] || 0, n); }, next = new Set(), stuck = later ? new Set() : stuckMissions();
    const scan = (m, prog, open) => { for (const t of m.tasks) {
      const d = prog[t.id] || {}, left = (t.count || 0) - (d.count || 0), list = t.item || [];
      if (d.finished || left <= 0 || !list.length) continue;
      if (t.type === 'cook') for (const g of (needs().recipe[bare(list[0])] || {}).ingridients || []) hold(g.item, (g.count || 1) * left);
      else if (['giveItems', 'sendGift', 'removeStorageItems'].includes(t.type) && list.length === 1) hold(list[0], left);
      else if (t.type === 'sell' && !open && list.length <= 5) for (const x of list) hold(x, left);
    } };
    for (const q of activeMissions()) { const m = needs().missions[bare(q.item)]; if (stuck.has(bare(q.item))) continue; scan(m, q.tasks || {}, true); for (const id of m.open || []) next.add(id); }
    if (later) for (const id of next) if (needs().missions[id]) scan(needs().missions[id], {}, false);
    if (plan && story()) for (const [id, n] of Object.entries(storyPlan().hold)) keep[id] = (keep[id] || 0) + n;
    return keep;
  }
  // Запас, с которым игрок впервые запустил бота. 24.12.2026 на копии бот в первый же круг продал всё, что игрок накопил.
  // У тех, кто играл с ботом раньше, лишнее давно продано: им запоминать нечего.
  function firstStock() { // раз за круг, до урожая: что потратили задания, того больше не ждём
    const have = stock(), was = store.get('before.' + user) || (store.get('seeds.' + user) ? {} : have);
    if (!store.get('before.' + user) && !settings.oldStock && Object.keys(was).some((id) => (IT[id] || {}).sellCoins > 0)) say('урожай и блюда, которые лежали на складе до меня, продавать не буду, и ваши суперлопаты не трону. Разрешить можно в настройках, раздел «Грядки и урожай»');
    keep('before', Object.fromEntries(Object.entries(was).map(([id, n]) => [id, Math.min(n, have[id] || 0)]).filter(([, n]) => n > 0)));
  }
  function unsold() { // чего не продавать: запас для заданий и то, что было у игрока до бота
    const out = reserve();
    if (!settings.oldStock) for (const [id, n] of Object.entries(store.get('before.' + user, {}))) out[id] = Math.max(out[id] || 0, n);
    return out;
  }
  const profit = (i) => (((IT[bare(i.storageItem)] || {}).sellCoins || 0) - i.buyCoins) * 3600 / i.harvestTime;
  let seedMemo = { of: null, list: [] };
  const seeds = () => { if (seedMemo.of !== items) seedMemo = { of: items, list: [...new Map(items.filter((i) => i.type === 'seed').map((i) => [i.id, i])).values()] }; return seedMemo.list.slice(); };
  // Открытые задания, которые сейчас не закрыть: продукт для блюда ещё не по уровню (stuck_missions) или его неоткуда взять, как Вишню без своего дерева.
  // Под них ничего не откладываем: 24.12.2026 «День 3» с джемом забирал весь Бамбук, и Ёлка не росла.
  let waysMemo = { S: null, n: 0, from: null }; // «откуда берётся» дорого считать, а внутри одного состояния фермы ответ тот же
  const waysNow = () => { if (waysMemo.S !== S || waysMemo.n !== G.length) waysMemo = { S, n: G.length, from: ways() }; return waysMemo.from; };
  function stuckMissions() {
    const out = new Set(), have = stock(); let from = null;
    const nowhere = (id) => !(from = from || waysNow()).has(id) && !G.some((o) => T(o) === 'fruitTree' && bare((IT[bare(o.item)] || {}).storageItem) === id);
    for (const q of activeMissions()) for (const t of needs().missions[bare(q.item)].tasks) {
      const d = (q.tasks || {})[t.id] || {};
      if (t.type !== 'cook' || d.finished) continue;
      for (const g of (needs().recipe[bare((t.item || [])[0])] || {}).ingridients || []) {
        const s = seeds().filter((i) => bare(i.storageItem) === bare(g.item));
        if ((have[bare(g.item)] || 0) < (g.count || 1) * ((t.count || 0) - (d.count || 0)) && ((s.length && s.every((i) => (i.level || 0) > S.level)) || nowhere(bare(g.item)))) out.add(bare(q.item));
      }
    }
    return out;
  }
  function questCrops() { // [{ seeds, left }]: какой урожай ещё посадить для заданий
    const out = [], stuck = stuckMissions();
    if (goal() === 'money') return out; // поле целиком под то, что продаём
    for (const q of activeMissions()) if (!stuck.has(bare(q.item))) for (const t of needs().missions[bare(q.item)].tasks) {
      const d = (q.tasks || {})[t.id] || {}, left = (t.count || 0) - (d.count || 0), want = new Set((t.item || []).map(bare));
      if (t.type === 'buy' && story() && !d.finished && left > 0) { const sow = new Set(seeds().filter((i) => want.has(i.id) && canSow(i)).map((i) => i.id)); if (sow.size) out.push({ seeds: sow, left }); }
      if (t.type !== 'pick' || d.finished || left <= 0) continue;
      const ids = new Set(seeds().filter((i) => want.has(bare(i.storageItem))).map((i) => i.id));
      const up = growing(ids);
      if (ids.size && left > up) out.push({ seeds: ids, left: left - up });
    }
    // продукты для блюд, которые просят задания; блюдо пропускаем, если чего-то пока не посадить (recipe_tasks)
    const have = stock();
    for (const t of openTasks('cook')) {
      const found = [];
      let ok = true;
      for (const g of (needs().recipe[t.items[0]] || {}).ingridients || []) {
        const ids = new Set(seeds().filter((i) => bare(i.storageItem) === bare(g.item)).map((i) => i.id));
        const lack = (g.count || 1) * t.left - (have[bare(g.item)] || 0) - G.filter((o) => ids.has(bare(o.item))).length;
        if (lack <= 0) continue;
        if (![...ids].some((x) => canBuy(IT[x], Infinity))) { ok = false; break; }
        found.push({ seeds: ids, left: lack });
      }
      if (ok) out.push(...found);
    }
    if (story()) for (const [id, n] of Object.entries(storyPlan().crops)) { // продукты для деталей к постройкам
      const ids = new Set(seeds().filter((i) => bare(i.storageItem) === id && canSow(i)).map((i) => i.id)), left = n - growing(ids);
      if (ids.size && left > 0) out.push({ seeds: ids, left, plot: true, of: left });
    }
    return out;
  }
  function pickTasks() {
    const out = questCrops(), have = stock();
    const dish = saleDish(), need = pantry(dish), hold = dish ? unsold() : {};
    if (dish) for (const x of dish.parts) { // продукты для блюда на продажу: их доля поля, остальное заданиям
      const ids = new Set(seeds().filter((i) => bare(i.storageItem) === x.id).map((i) => i.id));
      const { beds, keep } = need[x.id], left = (have[x.id] || 0) - (hold[x.id] || 0) >= keep ? 0 : beds - G.filter((o) => ids.has(bare(o.item))).length;
      if (left > 0) out.push({ seeds: new Set([x.seed.id]), left, of: beds, food: true });
    }
    const lot = saleLot(), spare = lot && !dish ? unsold() : hold;
    if (lot) for (const x of lot.parts) {
      const left = x.count + (spare[x.id] || 0) + (need[x.id] || { keep: 0 }).keep - (have[x.id] || 0) - G.filter((o) => (IT[bare(o.item)] || {}).type === 'seed' && bare(IT[bare(o.item)].storageItem) === x.id).length;
      if (left > 0) out.push({ seeds: new Set([x.seed.id]), left, of: x.count, lot: true });
    }
    return out;
  }
  let lean = null; // монет не хватает засеять всё поле: { beds, sale, quest } — сколько грядок пусто и сколько уже засеяно на продажу и под задания
  function chooseSeed(budget, tasks) {
    if (goal() === 'crops') return plannedSeed(budget);
    if (sowWish() === 'wait') return null; // игрок хочет выбрать сам
    const ok = seeds().filter((i) => canBuy(i, budget) && i.harvestTime > 0);
    if (sowWish() !== 'auto') return ok.find((i) => i.id === settings.sow) || null; // выбранное игроком и ничего другого
    const wanted = new Set(tasks.filter((t) => t.left > 0 && !t.food && !t.lot).flatMap((t) => [...t.seeds]));
    const best = (list, key) => list.reduce((a, b) => { if (!a) return b; const x = key(b), y = key(a); return x[0] > y[0] || (x[0] === y[0] && x[1] > y[1]) ? b : a; }, null);
    if (lean && lean.sale <= lean.quest) { // монет меньше, чем на одно поле: не меньше половины грядок под то, что сразу продадим
      const gain = ok.filter((i) => profit(i) > 0), each = budget / Math.max(1, lean.beds - lean.sale - lean.quest);
      const pick = best(gain.filter((i) => i.buyCoins <= each), (i) => [profit(i), -i.buyCoins]) || best(gain, (i) => [profit(i) / i.buyCoins, -i.buyCoins]);
      if (pick) { lean.sale++; return pick; }
    }
    if (lean) lean.quest++;
    const quest = ok.filter((i) => wanted.has(i.id));
    // сначала задание, которому осталось меньше всего: короткие закрываются и открывают следующие
    const left = (i) => Math.min(...tasks.filter((t) => t.left > 0 && !t.food && !t.lot && t.seeds.has(i.id)).map((t) => t.left));
    const lacking = (kind) => tasks.filter((t) => t[kind] && t.left > 0).sort((a, b) => b.left / b.of - a.left / a.of).map((t) => ok.find((i) => t.seeds.has(i.id))).find(Boolean); // чего не хватает сильнее
    // «Сюжет», монет хватает: постройку держит самый долгий урожай, он раньше продуктов для блюд на продажу. Но не больше половины поля, чтобы повара не встали
    if (goal() === 'story' && (shared.mode || {}).name !== 'coins') {
      const parts = tasks.filter((t) => t.plot), sown = growing(new Set(parts.flatMap((t) => [...t.seeds]))) + parts.reduce((a, t) => a + t.of - Math.max(0, t.left), 0); // уже растёт и посажено сейчас
      const plot = sown * 2 < G.filter(isPlot).length && best(ok.filter((i) => parts.some((t) => t.left > 0 && t.seeds.has(i.id))), (i) => [-parts.findIndex((t) => t.left > 0 && t.seeds.has(i.id)), i.harvestTime]);
      if (plot) return plot;
    }
    const food = lacking('food') || (quest.length ? null : lacking('lot'));
    if (food) return food;
    if (quest.length) return best(quest, (i) => [-left(i), profit(i)]);
    return best(ok.filter((i) => profit(i) > 0), (i) => [profit(i), profit(i) / i.buyCoins]); // заданиям ничего не нужно: самое прибыльное в час
  }
  // витрина магазина: чего в ней нет, сервер не продаёт (Catalog.sold); грядки продаются и без неё
  let onSale = null;
  const sold = (id) => { if (!onSale) onSale = new Set(Object.values(IT.shop || {}).filter(Array.isArray).flat().filter((x) => typeof x === 'string').map(bare)); return !onSale.size || onSale.has(id); };
  const allows = (i, loc) => { const l = (IT[loc] || {}).allowCompositionIds; return (!i.locations || i.locations.includes(loc)) && (!l || !l.length || l.includes(i.id)); };
  const canBuy = (i, budget) => i && (sold(i.id) || !!i.locations) && !i.buyCash && !i.buyReal && i.buyCoins > 0 && i.buyCoins <= budget && (i.level || 0) <= S.level && !i.startSellingDate && !i.endSellingDate && allows(i, place);
  const rectOf = (o) => { const it = IT[o.item.slice(1)], c = it && it.objAnim && SOC[it.objAnim[o.rotate || 0] || it.objAnim[0]]; return c && c[2] > 0 ? [o.x + c[0], o.y + c[1], c[2], c[3]] : null; };
  // Участок карты под точкой: 1 открыт с начала, остальные нужно купить. На закрытом игра не даёт ни строить, ни рубить, и бот туда не ходит.
  let openCells = new Set([1]);
  function readAreas(location) {
    const names = new Set(((location || {}).openedAreas || []).map((a) => (a && a.name) || a));
    openCells = new Set([1, ...((IT.main || {}).areas || []).filter((a) => names.has(a.name)).flatMap((a) => a.cells || [])]);
  }
  const lands = {}; // остров → его карта
  const cellAt = (x, y) => ((home ? MAP : lands[place] || [])[y >> 1] || [])[x >> 1];
  const isOpen = (x, y) => openCells.has(cellAt(x, y)) && [1, 2, 4].includes(cellAt(x, y)); // строят только на суше: 3 и 8 — берег, 5 и 7 — вода
  const reachable = (o) => { if (!home) return true; const [x, y] = rectOf(o) || [o.x, o.y]; return openCells.has(cellAt(x, y)); }; // как в игре: клетка под левым верхним углом
  // Другие острова игрока: мозги на всех общие, а номера новых объектов должны быть больше всех имеющихся.
  const otherIslands = () => (S.locationInfos || []).filter((l) => l && l.locationId !== place);
  const topId = () => Math.max(0, ...G.map((o) => o.id), ...otherIslands().map((l) => l.maxGameObjectId || 0));
  function farSpot() { // свободная клетка 1×1 на основном участке, самая дальняя от грядок
    if (!home || G.some((o) => !rectOf(o))) return null;
    const occ = new Set();
    for (const o of G) { const r = rectOf(o); for (let x = r[0]; x < r[0] + r[2]; x++) for (let y = r[1]; y < r[1] + r[3]; y++) occ.add(x + ',' + y); }
    const plot = G.find((o) => ['seed', 'slag', 'ground'].includes(T(o)));
    let best = null;
    for (let x = 0; x < 128; x++) for (let y = 0; y < 128; y++) {
      if (!isOpen(x, y) || occ.has(x + ',' + y)) continue;
      const d = Math.abs(x - plot.x) + Math.abs(y - plot.y);
      if (!best || d > best[2]) best = [x, y, d];
    }
    return best;
  }

  // Места, которые перестановка фермы отвела под будущие постройки и работников. Без этого мелкая постройка занимала место крупной. Держим сутки.
  const seats = () => { const s = store.get('seats.' + user, null); return s && Date.now() - s.at < 24 * 36e5 && s.goal === goal() ? s.list : []; };
  function nearSpot(itemId, ax, ay, placed = [], step = 1) { // ближайшее к точке место, куда предмет встаёт целиком
    const c = SOC[((IT[itemId] || {}).objAnim || [])[0]];
    if (!(home || lands[place]) || !c || !(c[2] > 0) || G.some((o) => !rectOf(o))) return null;
    const occ = new Set();
    for (const o of [...G, ...placed]) { const r = rectOf(o); for (let x = r[0]; x < r[0] + r[2]; x++) for (let y = r[1]; y < r[1] + r[3]; y++) occ.add(x + ',' + y); }
    const whole = (r) => { for (let x = r[0]; x < r[0] + r[2]; x++) for (let y = r[1]; y < r[1] + r[3]; y++) if (!isOpen(x, y) || occ.has(x + ',' + y)) return false; return true; };
    for (const s of seats()) { // место, отведённое при перестановке: своё занимаем, чужое обходим
      const r = rectOf({ item: '@' + s.id, x: s.x, y: s.y });
      if (!r || !whole(r)) continue;
      if (s.id === itemId) return [s.x, s.y, Math.abs(s.x - ax) + Math.abs(s.y - ay)];
      for (let x = r[0]; x < r[0] + r[2]; x++) for (let y = r[1]; y < r[1] + r[3]; y++) occ.add(x + ',' + y);
    }
    let best = null;
    for (let x = ((ax % step) + step) % step; x < 128; x += step) for (let y = ((ay % step) + step) % step; y < 128; y += step) {
      const d = Math.abs(x - ax) + Math.abs(y - ay);
      if (best && d >= best[2]) continue;
      let fits = true;
      for (let i = x + c[0]; fits && i < x + c[0] + c[2]; i++) for (let j = y + c[1]; j < y + c[1] + c[3]; j++) if (!isOpen(i, j) || occ.has(i + ',' + j)) { fits = false; break; }
      if (fits) best = [x, y, d];
    }
    return best;
  }
  const brainCost = (o) => { const it = IT[bare(o.item)] || {}; return !/Grave/.test(it.type || '') || it.haveBrains ? 0 : it.brainsCount || (/Double$/.test(it.type) ? 2 : 1); };
  // have: постоянные мозги (свои и закопанные соседи); temporary: купленные на время, под наём не считаются
  const selfBrain = () => (S.playerStatus && S.playerStatus.useBrain === true ? 1 : 0); // персонаж-зомби и сам занимает мозг, человек нет
  const brains = () => ({ have: (S.brainsCount || 0) + (S.burySlots || []).filter((b) => b.user).length, temporary: (S.buyedBrains || []).filter((b) => b.endTime > now()).reduce((a, b) => a + (b.count || 1), 0), used: G.reduce((a, o) => a + brainCost(o), 0) + otherIslands().reduce((a, l) => a + (l.occupiedBrainsCount || 0), 0) + selfBrain() });
  // Кому сейчас хватит мозга. Держит его только тот, кто не дома, поэтому считаем занятые прямо сейчас, а не всех, кто стоит на поле.
  function brainDesk() {
    const b = brains(), total = b.have + b.temporary, known = S.brainsCount != null && total > 0;
    const held = (o) => (/^cook/.test(T(o)) && !o.isUp ? 0 : holds(o)); // повар с заказами, которого сервер остановил, мозга не держит
    let busy = G.reduce((a, o) => a + held(o), 0) + otherIslands().reduce((a, l) => a + (l.occupiedBrainsCount || 0), 0) + selfBrain(), waiting = 0;
    return {
      // Работающих бывает больше, чем мозгов: купленный кончился или сосед откопался. Тогда лишних сервер отзывает сам, и снова их не отправить.
      take(o) { const was = held(o), after = busy - was + brainCost(o); if (known && after > total) { waiting++; busy -= was; return false; } busy = after; return true; },
      get waiting() { return waiting; },
    };
  }
  // «Шопинг» просит купить пять дровосеков, даже если мозги заняты: лишние подождут дома. Покупаем, только если и остальное в задании нам по силам.
  function questWorker(budget) {
    if (goal() !== 'story' || !on('hire')) return '';
    for (const q of activeMissions()) {
      const open = needs().missions[bare(q.item)].tasks.filter((t) => t.type === 'buy' && !((q.tasks || {})[t.id] || {}).finished).map((t) => (t.item || []).map(bare));
      if (open.some((ids) => ids.includes('SC_COOK_GRAVE')) && !on('moreCooks')) continue;
      for (const ids of open) { const id = ids.find((x) => /^(wood|stone)Grave$/.test((IT[x] || {}).type || '') && canBuy(IT[x], budget)); if (id) return id; }
    }
    return '';
  }
  function hirePlan(budget, placed = [], objId = topId() + 1) { // один работник за цикл: свободный мозг, монеты и цель без работника
    const b = brains(), taken = new Set(G.map((o) => o.target && o.target.id).filter(Boolean)), options = [];
    const asked = questWorker(budget);
    if (asked) {
      const plot = G.find(isPlot), spot = plot && nearSpot(asked, plot.x, plot.y, placed);
      if (spot) return item('buy', { objId, itemId: asked, x: spot[0], y: spot[1] });
    }
    if (b.have - b.used < 1) return null;
    for (const [w, k] of [['woodGrave', 'woodTree'], ['stoneGrave', 'stone']]) {
      const offer = items.filter((i) => i.type === w && !i.buyCash && !i.buyReal && i.buyCoins > 0 && (i.level || 0) <= S.level).sort((x, y) => x.buyCoins - y.buyCoins)[0];
      const team = G.filter((o) => T(o) === w), targets = G.filter((o) => T(o) === k && o.materialCount > 0 && reachable(o) && !taken.has(o.id));
      if (offer && targets.length > team.filter((o) => !(o.target && o.target.id)).length) options.push([team.length, offer, targets[0]]);
    }
    for (const [, offer, target] of options.sort((x, y) => x[0] - y[0])) {
      const spot = budget >= offer.buyCoins && nearSpot(offer.id, target.x, target.y, placed);
      if (spot) return item('buy', { objId, itemId: offer.id, x: spot[0], y: spot[1] });
    }
    return null;
  }

  const TILL = 5000; // на семена и заготовки: краска требует по тысяче монет вперёд
  // Сколько монет не трогаем покупками, кроме семян и грядок: хватит один раз засеять всё поле самым выгодным, но не больше TILL.
  function seedPrice() { // почём засеять грядку: самое дешёвое из почти самых прибыльных. Самое прибыльное бывает по 550 монет ради 50
    const own = sowWish() !== 'auto' && IT[settings.sow], list = own ? [own] : seeds().filter((i) => canBuy(i, Infinity) && i.harvestTime > 0 && profit(i) > 0), top = Math.max(0, ...list.map(profit));
    return Math.min(...list.filter((i) => own || profit(i) >= top * 0.8).map((i) => i.buyCoins), TILL);
  }
  const seedMoney = () => Math.min(TILL, G.filter(isPlot).length * seedPrice());
  // Грядки пусты, а монет на семена нет. Тогда запас для заданий и поваров не бережём: без семян не будет ни монет, ни запаса.
  // На копии фермы новичка 24.12.2026 бот отложил весь урожай, остался с нулём монет и стоял так сутки.
  function rescueCrops(sell, crops) { // продать из отложенного столько, чтобы хватило засеять пустые грядки
    const idle = G.filter((o) => ['ground', 'slag'].includes(T(o))).length, money = S.gameMoney - settings.reserve, gone = {};
    if (!on('crops') || !on('sellCrops') || !idle || money < 0 || ['wait'].includes(sowWish())) return [];
    for (const e of sell) gone[e.itemId] = (gone[e.itemId] || 0) + e.count;
    let short = idle * seedPrice() - money - sell.reduce((a, e) => a + (e.itemId ? ((IT[e.itemId] || {}).sellCoins || 0) * e.count : 0), 0);
    const out = [], grow = (id) => Math.min(...seeds().filter((i) => bare(i.storageItem) === id && canBuy(i, Infinity)).map((i) => i.harvestTime)); // быстрее вырастет заново — раньше продаём
    for (const { id, n } of S.storageItems.filter((x) => crops.has(x.item)).map((x) => ({ id: bare(x.item), n: x.count - (gone[bare(x.item)] || 0) })).filter((x) => x.n > 0 && Number.isFinite(grow(x.id)) && !HUMAN_KEEP[x.id]).sort((a, b) => grow(a.id) - grow(b.id))) {
      const each = (IT[id] || {}).sellCoins || 0, count = short > 0 && each > 0 ? Math.min(n, Math.ceil(short / each)) : 0;
      if (count) { out.push(item('sell', { itemId: id, count })); short -= count * each; }
    }
    return out;
  }
  function wantsCook(budget) { // повара за монеты: только с разрешения игрока
    const offer = IT.SC_COOK_GRAVE;
    if (!on('moreCooks') || !offer || !canBuy(offer, budget) || G.filter(isCook).length >= 4) return false;
    const asked = openTasks('buy').some((t) => t.items.includes(offer.id) && t.left > 0), team = G.filter(isCook).reduce((a, o) => a + brainCost(o), 0) + brainCost({ item: '@' + offer.id });
    // повар зарабатывает за час больше, чем все рабочие, поэтому мозг достаётся ему, а рабочим остаётся один; в «Сюжете» три: ему нужны брёвна и камни
    return brains().have - selfBrain() - (goal() === 'story' ? 3 : 1) >= team || asked;
  }
  function cookPlan(budget, placed, objId) {
    const id = 'SC_COOK_GRAVE', plot = G.find(isPlot);
    if (!plot || !wantsCook(budget)) return null;
    const spot = nearSpot(id, plot.x, plot.y, placed);
    if (spot) return item('buy', { objId, itemId: id, x: spot[0], y: spot[1] });
    if (allowedNow('room' + id)) { banned.set('room' + id, Date.now() + 6 * 36e5); say('на повара монет хватает, но для него нет места на ферме', true); }
    return null;
  }

  // Цель «Очистка острова». Только рабочие, которые у игрока уже есть: на поле или на складе. Правила: docs/client.md, «Очистка острова».
  const TARGET = { wood: 'woodTree', stone: 'stone' }, CUTS = { both: 'Гибридный', wood: 'Вырубка лесов', stone: 'Добыча камней' };
  const clearing = () => goal() === 'clear' && !mask;
  const isWorker = (o) => /^(wood|stone)Grave(Double)?$/.test(T(o));
  const targets = (kind) => G.filter((o) => T(o) === TARGET[kind] && o.materialCount > 0 && reachable(o));
  const onJob = (o) => o.jobEndTime > now();
  // Остальные рабочие: повар, кузнец, кладоискатель, рыбак, звездочёт, бригада, сторож, отшельник, Торговец. Аэроплан и аэродром — транспорт, их не трогаем.
  const isStaff = (o) => /^(cook|digger|team|guard|support|trader)Grave/.test(T(o) || '') && !/^SC_AIR/.test(bare(o.item)) && IT[bare(o.item)].sellCoins > 0;
  const orders = (o) => [o.currentRecipe, ...(o.pendingRecipes || [])].filter(Boolean);
  // Дома ли рабочий, то есть отпустил ли мозг. У каждого вида свой признак, как в клиенте.
  function atHome(o) {
    if (isWorker(o)) return !onJob(o) && !(o.target && o.target.id);
    if (/^cook/.test(T(o))) return !orders(o).length && !o.isUp;
    return !o.started && o.gainTime == null && !(o.countExchange > 0);
  }
  function loot(o) { // готовое, что лежит у рабочего: материалы, блюда, мешки, вёдра, коробки
    const n = /^trader/.test(T(o)) ? o.countCompleted : o.materials;
    return Array.isArray(n) ? n.filter(Boolean).map((m) => item('pick', { objId: o.id, itemId: bare(m) })) : Array.from({ length: n || 0 }, () => item('pick', { objId: o.id }));
  }
  const goHome = (o) => (atHome(o) ? [] : [item(/^cook/.test(T(o)) && orders(o).length ? 'cancel' : 'stop', { objId: o.id })]); // отмена у повара возвращает продукты, «домой» оставила бы заказы
  // Не трогаем то, за что могли заплатить зомбаксами (авторежим, ускорение), и Торговца с выставленным обменом: на него рассчитывают друзья.
  const paid = (o) => o.automatizeUntil > now() || (!!o.speeduped && !!o.currentRecipe);
  const movable = (o) => !!o && (isWorker(o) || isStaff(o)) && !paid(o) && !(/^trader/.test(T(o)) && o.countExchange > 0) && allowedNow('home' + o.id);
  const canStore = (o) => movable(o) && atHome(o) && !loot(o).length;
  let homeward = new Set(); // кого сейчас убираем: только им можно послать «домой», «отменить» и «на склад»
  function holds(o) { // сколько мозгов рабочий держит прямо сейчас
    const it = IT[bare(o.item)] || {}, t = it.type || '';
    if (!isWorker(o) && !isStaff(o)) return brainCost(o);
    if (atHome(o) || it.haveBrains || /WithBrains$/.test(t)) return 0;
    return t === 'teamGrave' ? 4 : t === 'supportGrave' ? it.brainsCount || 0 : brainCost(o);
  }
  // Грядка ли это. Не уверены (нет в справочнике, другой тип, нет цены продажи, номер не один) — значит, нет.
  function isBed(o) {
    const it = o && typeof o.item === 'string' && IT[bare(o.item)];
    return !!it && ['ground', 'slag', 'seed'].includes(it.type) && it.sellCoins > 0 && Number.isInteger(o.id) && G.filter((x) => x.id === o.id).length === 1 && !!rectOf(o);
  }
  let doomed = new Map(); // грядки, которые решено удалить: номер → какой она была при решении
  const mayDestroy = (id) => { const o = scene.get(id), was = doomed.get(id); return (clearing() ? settings.clearPlots === true : yardAllowed() && T(o) === 'ground') && isBed(o) && !!was && was.item === o.item && was.x === o.x && was.y === o.y; };
  const isJunk = (id) => on('sellJunk') && T(scene.get(id) || { item: '' }) === 'decoration'; // украшения продаёт своя настройка
  // «Сюжет»: место под постройку из плана. Выбираем участок, где грядок меньше и урожай ближе, новое там не сажаем,
  // а когда все его грядки опустеют, убираем их. Растения не трогаем никогда.
  const YARD = { most: 12, leave: 100 }; // грядок под одну постройку; сколько грядок останется на ферме в любом случае
  const yardAllowed = () => goal() === 'story' && !mask && settings.storyPlots === true && allowedNow('beds');
  let yard = null; // { id, beds: номер → где стояла, done: место уже свободно и ждёт покупки }
  function findYard(id) {
    const c = SOC[((IT[id] || {}).objAnim || [])[0]], N = 128, beds = G.filter(isBed);
    if (!home || !c || !(c[2] > 0) || G.some((o) => !rectOf(o))) return null;
    const cells = new Array(N * N).fill(null), of = new Set(beds), wait = new Map(beds.map((o) => [o, T(o) === 'seed' ? Math.max(0, o.jobFinishTime - now()) / 36e5 : 0]));
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (!isOpen(i, j)) cells[i * N + j] = 'wall';
    for (const o of G) { const [x, y, w, h] = rectOf(o); for (let i = Math.max(0, x); i < Math.min(N, x + w); i++) for (let j = Math.max(0, y); j < Math.min(N, y + h); j++) cells[i * N + j] = of.has(o) && !cells[i * N + j] ? o : 'wall'; }
    let best = null;
    for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) {
      const inWay = new Set();
      let ok = x + c[0] >= 0 && y + c[1] >= 0 && x + c[0] + c[2] <= N && y + c[1] + c[3] <= N;
      for (let i = x + c[0]; ok && i < x + c[0] + c[2]; i++) for (let j = y + c[1]; ok && j < y + c[1] + c[3]; j++) { const cell = cells[i * N + j]; if (cell === 'wall') ok = false; else if (cell) inWay.add(cell); }
      if (!ok || !inWay.size || inWay.size > YARD.most || beds.length - inWay.size < YARD.leave) continue;
      const price = inWay.size * 4 + Math.max(...[...inWay].map((o) => wait.get(o))); // лишняя грядка дороже четырёх часов ожидания
      if (!best || price < best.price) best = { id, price, beds: new Map([...inWay].map((o) => [o.id, o.x + ':' + o.y])) };
    }
    return best;
  }
  async function makeYard() { // раз за круг, перед посадкой; возвращает постройку, под которую место держим
    const money = S.gameMoney - settings.reserve - TILL;
    if (!yardAllowed() || !on('build') || !home) { yard = null; return ''; }
    const list = [...storyPlan().tight, ...storyPlan().buy], at = G.find(isPlot);
    if (!at) return '';
    if (yard && (!list.includes(yard.id) || yard.done && !nearSpot(yard.id, at.x, at.y))) yard = null;
    if (yard && yard.done) return yard.id;
    if (yard && nearSpot(yard.id, at.x, at.y)) { banned.delete('room' + yard.id); storyMemo = null; yard = null; return ''; } // место нашлось и без этого: дерево срубили или ферму переставили
    if (yard && (!canBuy(IT[yard.id], money) || [...yard.beds].some(([id, was]) => { const o = G.find((x) => x.id === id); return !isBed(o) || o.x + ':' + o.y !== was; }))) yard = null; // постройка больше не нужна, денег не хватает или ферму переставили
    if (!yard) {
      const id = list.find((x) => canBuy(IT[x], money) && allowedNow('yard' + x) && !nearSpot(x, at.x, at.y));
      if (!id) return '';
      yard = findYard(id);
      if (!yard) { banned.set('yard' + id, Date.now() + 6 * 36e5); return ''; }
      say('освобождаю место под «' + nm(id) + '»: грядок ' + yard.beds.size + ', уберу их, когда опустеют');
    }
    const beds = G.filter((o) => yard.beds.has(o.id));
    if (beds.some((o) => T(o) !== 'ground')) return ''; // ещё растёт
    const id = yard.id;
    if (!(await removeBeds(beds, id))) { yard = null; return ''; }
    banned.delete('room' + id); storyMemo = null;
    yard = { id, beds: new Map(), done: true };
    return id;
  }
  // Место под предмет: где меньше всего придётся убрать. Сначала свободное, потом из-под других рабочих (сначала отдыхающих), потом грядки: пустые, созревшие, растущие.
  // Если и этого мало, пара встаёт на место одиночных своего вида, но только если работает быстрее, чем они вместе.
  const speed = (id) => 1 / ((IT[id] || {}).gainTime || Infinity);
  function roomFor(itemId, kind, gone, placed, beds) {
    const c = SOC[((IT[itemId] || {}).objAnim || [])[0]], N = 128, near = targets(kind)[0] || { x: 64, y: 64 };
    if (!home || !c || !(c[2] > 0) || G.some((o) => !rectOf(o))) return null;
    const cells = new Array(N * N).fill(null), wall = { price: Infinity };
    const mark = (o, value) => { const [x, y, w, h] = rectOf(o); for (let i = Math.max(0, x); i < Math.min(N, x + w); i++) for (let j = Math.max(0, y); j < Math.min(N, y + h); j++) cells[i * N + j] = cells[i * N + j] ? wall : value; };
    const pair = /Double$/.test(IT[itemId].type), yields = (o) => pair && T(o) === kind + 'Grave' && movable(o);
    const price = (o) => (yields(o) ? 1e8 : !isWorker(o) && movable(o) ? (atHome(o) ? 1 : 10) : !beds || !isBed(o) ? Infinity : T(o) !== 'seed' ? 1e2 : o.jobFinishTime <= now() ? 1e4 : 1e6);
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (!isOpen(i, j)) cells[i * N + j] = wall;
    for (const o of G) if (!gone.has(o.id)) mark(o, { o, price: price(o) });
    for (const o of placed) mark(o, wall);
    let best = null;
    for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) {
      let sum = (Math.abs(x - near.x) + Math.abs(y - near.y)) / 1000;
      const inWay = new Set();
      for (let i = x + c[0]; i < x + c[0] + c[2] && sum < (best ? best.sum : Infinity); i++) for (let j = y + c[1]; j < y + c[1] + c[3]; j++) {
        const cell = i < 0 || j < 0 || i >= N || j >= N ? wall : cells[i * N + j];
        if (cell && !inWay.has(cell)) { inWay.add(cell); sum += cell.price; }
      }
      if (!(sum < (best ? best.sum : Infinity))) continue;
      const list = [...inWay].map((k) => k.o);
      if (list.filter(yields).reduce((a, o) => a + speed(bare(o.item)), 0) < speed(itemId) || !list.some(yields)) best = { x, y, sum, inWay: list };
    }
    return best;
  }
  // Кто работает: по очереди виду, у которого пока меньше сил, внутри вида сначала пары. Мозгов больше, чем есть, не занимаем.
  function chooseCrew(units, limit, room) {
    const kinds = Object.keys(room).filter((k) => room[k] > 0), force = { wood: 0, stone: 0 }, count = { wood: 0, stone: 0 }, crew = [];
    const rest = [...units].sort((a, b) => b.pair - a.pair || a.cost - b.cost || a.rank - b.rank);
    const next = (k) => count[k] < room[k] && rest.find((u) => u.kind === k && u.cost <= limit);
    for (;;) {
      const k = kinds.filter(next).sort((a, b) => force[a] - force[b] || (next(a).rank > 1) - (next(b).rank > 1) || room[b] - room[a])[0];
      if (!k) return { crew, spare: limit, count };
      const u = next(k);
      rest.splice(rest.indexOf(u), 1); crew.push(u);
      limit -= u.cost; force[k] += u.pair ? 2 : 1; count[k]++;
    }
  }
  const banned = new Map(); // чего сервер не принял: час не повторяем
  const allowedNow = (what) => !(banned.get(what) > Date.now());
  const mayDig = () => settings.clearPlots === true && allowedNow('beds');
  function clearPlan() { // null: рубить в этом режиме нечего
    const kinds = settings.clearFirst === 'both' ? ['wood', 'stone'] : [settings.clearFirst], room = Object.fromEntries(kinds.map((k) => [k, targets(k).length]));
    if (!kinds.some((k) => room[k] > 0)) return null;
    const unit = (id, more) => ({ item: id, kind: /^wood/.test(IT[id].type) ? 'wood' : 'stone', pair: /Double$/.test(IT[id].type), cost: brainCost({ item: '@' + id }), ...more });
    const field = G.filter(isWorker).map((o) => unit(bare(o.item), { o, rank: onJob(o) ? 0 : 1 })), shelf = [];
    for (const x of (S.storageGameObjects || []).concat(S.storageObjects || [])) {
      const id = bare((x || {}).item || '');
      if (id && IT[id] && isWorker({ item: '@' + id })) for (let i = 0; i < Math.min(x.count || 1, 99); i++) shelf.push(unit(id, { rank: 2 }));
    }
    // Мозг держит тот, кто не дома. fixed: кого трогать нельзя; soft: кого можно отправить домой, если мозги понадобятся.
    const b = brains(), total = b.have + b.temporary, islands = b.used - G.reduce((a, o) => a + brainCost(o), 0), sum = (list) => list.reduce((a, o) => a + holds(o), 0);
    const crowd = G.filter((o) => !isWorker(o)), soft = crowd.filter((o) => movable(o) && holds(o) > 0), fixed = islands + sum(crowd.filter((o) => !movable(o)));
    const pinned = field.filter((u) => !movable(u.o)), ours = field.filter((u) => !pinned.includes(u));
    for (const u of pinned) if (room[u.kind] > 0) room[u.kind]--;
    const limit = Math.max(0, total - fixed - pinned.reduce((a, u) => a + holds(u.o), 0));
    const noRoom = new Map();
    let stock = shelf.filter((u) => allowedNow(u.item)), picked, fresh, leaving, evict;
    for (;;) { // ставим мысленно; что не помещается, вычёркиваем и считаем заново
      picked = chooseCrew(ours.concat(stock), limit, room);
      fresh = picked.crew.filter((u) => u.rank === 2);
      const stay = new Set(picked.crew.map((u) => u.o));
      leaving = ours.filter((u) => !stay.has(u.o) && (!(room[u.kind] > 0) || fresh.length || (u.cost > picked.spare && !onJob(u.o)))); // последнее: мозга на него нет, а ходку он не ведёт
      evict = [];
      for (let need = limit - picked.spare - (limit - sum(soft)); need > 0;) { // кого отправить домой ради мозгов: как можно меньше
        const rest = soft.filter((o) => !evict.includes(o)).sort((x, y) => holds(x) - holds(y)), o = rest.find((x) => holds(x) >= need) || rest[rest.length - 1];
        if (!o) break;
        evict.push(o); need -= holds(o);
      }
      const gone = new Set([...leaving.map((u) => u.o.id), ...evict.map((o) => o.id)]), placed = [], fits = {};
      const bad = fresh.find((u) => {
        const spot = roomFor(u.item, u.kind, gone, placed, mayDig());
        if (!spot) return true;
        for (const o of spot.inWay) gone.add(o.id);
        placed.push({ item: '@' + u.item, x: spot.x, y: spot.y }); fits[u.item] = (fits[u.item] || 0) + 1;
        return false;
      });
      if (!bad) break;
      let keepN = fits[bad.item] || 0;
      noRoom.set(bad.item, keepN);
      stock = stock.filter((u) => u.item !== bad.item || keepN-- > 0);
    }
    return { room, field, shelf, limit, total, temporary: b.temporary, others: fixed + sum(soft) - selfBrain(), soft, pinned, evict, ...picked, fresh, leaving, noRoom };
  }
  const tallyUp = (list) => Object.entries(list.reduce((a, id) => ({ ...a, [id]: (a[id] || 0) + 1 }), {})).map(([id, n]) => nm(id) + ' (' + n + ')').join(', ') || 'нет';
  const teams = (list) => ['wood', 'stone'].map((k) => { const n = (pair) => list.filter((u) => u.kind === k && u.pair === pair).length; return (k === 'wood' ? 'дровосеки' : 'камнетёсы') + ': пар ' + n(true) + ', одиночных ' + n(false); }).join('; ');
  function planText(p) {
    return 'очистка: режим «' + CUTS[settings.clearFirst] + '», удаление грядок ' + (settings.clearPlots ? 'разрешено' : 'запрещено') + '. Мозги: всего ' + p.total + (p.temporary ? ' (временных ' + p.temporary + ')' : '') + (selfBrain() ? ', занят персонажем 1' : '') + ', у других рабочих ' + p.others + ', очистке можно отдать до ' + p.limit + '. На поле ' + teams(p.field) + '. На складе ' + teams(p.shelf);
  }
  function whyNoMore(p) { // только то, что бот посчитал сам
    const why = [], left = p.shelf.filter((u) => p.room[u.kind] > 0), n = {};
    for (const u of p.fresh) n[u.item] = (n[u.item] || 0) + 1;
    const rest = left.filter((u) => !(n[u.item]-- > 0));
    if (!rest.length) why.push('на складе больше нет подходящих рабочих');
    const odd = [...new Set(G.filter((o) => !rectOf(o)).map((o) => nm(o.item)))];
    if (rest.length && odd.length) why.push('место не посчитать, неизвестны размеры: ' + odd.join(', '));
    for (const id of new Set(rest.map((u) => u.item))) {
      const u = rest.find((x) => x.item === id);
      if (!allowedNow(id)) why.push(nm(id) + ': сервер не поставил, повтор через час');
      else if (p.noRoom.has(id)) why.push(nm(id) + ': нет места' + (!settings.clearPlots ? ', удаление грядок запрещено' : mayDig() ? ' даже с удалением грядок' : ''));
      else if (u.cost > p.spare) why.push(nm(id) + ': нужно мозгов ' + u.cost + ', свободно ' + p.spare);
      else if (p.count[u.kind] >= p.room[u.kind]) why.push(nm(id) + ': ' + (u.kind === 'wood' ? 'деревьев' : 'камней') + ' не больше, чем рабочих');
    }
    const idle = p.field.filter((u) => p.room[u.kind] > 0 && !p.crew.includes(u) && !p.leaving.includes(u) && !p.pinned.includes(u));
    if (idle.length) why.push('стоят без работы: ' + tallyUp(idle.map((u) => u.item)) + (idle.every((u) => u.cost > p.spare) ? ', мозгов свободно ' + p.spare : ''));
    return why.join('; ');
  }
  let crewNow = null, toldPlan = '', toldSum = '', roomNote = ''; // crewNow: кому давать работу; null: всем, это не «Очистка»
  // Как это делает игрок: собрать готовое, отправить домой, забрать то, что осталось, и пустого убрать на склад.
  async function storeAway(list, why) { // list: объекты с поля; вернёт, все ли ушли
    const ids = list.map((o) => o.id), here = () => ids.map((id) => G.find((o) => o.id === id)).filter(Boolean), sent = [], dropped = [];
    let got = 0;
    homeward = new Set(ids);
    try {
      for (let turn = 0; turn < 3 && alive(); turn++) {
        const ev = here().flatMap((o) => (isWorker(o) ? [...goHome(o), ...loot(o)] : [...loot(o), ...goHome(o)]));
        if (!ev.length) break;
        if (!turn) for (const o of here()) if (!atHome(o)) { sent.push(bare(o.item)); dropped.push(...orders(o).map(bare)); }
        got += ev.filter((e) => e.action === 'pick').length;
        await take(await act(ev)); await restart();
      }
      if (sent.length) say('отправил домой: ' + tallyUp(sent) + (dropped.length ? '. Отменил заказы: ' + tallyUp(dropped) : ''));
      if (got) say('собрал готовое у тех, кто уходит: ' + got);
      const ready = here().filter(canStore);
      if (ready.length && alive()) { await act(ready.map((o) => item('moveToStorage', { objId: o.id }))); await restart(); }
    } finally { homeward = new Set(); }
    const left = here(), done = list.filter((o) => !left.some((x) => x.id === o.id));
    if (done.length) say('убрал на склад: ' + tallyUp(done.map((o) => bare(o.item))) + '. Причина: ' + why);
    if (left.length && alive()) {
      for (const o of left) banned.set('home' + o.id, Date.now() + 36e5);
      say('не удалось убрать на склад: ' + left.map((o) => nm(o.item) + (!atHome(o) ? ' (не ушёл домой)' : loot(o).length ? ' (продукция не собралась)' : ' (сервер оставил на поле)')).join(', ') + '. Час не пробую', true);
    }
    return !left.length;
  }
  async function removeBeds(list, forWhom) { // единственное место, где скрипт удаляет грядки
    await restart(); readSettings(); // состояние и настройка могли измениться, пока решали
    const now1 = list.map((o) => G.find((x) => x.id === o.id));
    if (!(clearing() ? mayDig() : yardAllowed()) || now1.some((o, i) => !isBed(o) || o.item !== list[i].item || o.x !== list[i].x || o.y !== list[i].y)) { say('грядки не трогаю: ферма или настройка изменились'); return false; }
    doomed = new Map(now1.map((o) => [o.id, { item: o.item, x: o.x, y: o.y }]));
    const ripe1 = (o) => T(o) === 'seed' && o.jobFinishTime <= now(), full1 = now1.filter((o) => T(o) === 'seed');
    try { await take(await act(now1.flatMap((o) => [...(ripe1(o) ? [item('pick', { objId: o.id })] : []), item('sell', { objId: o.id })]))); } finally { doomed = new Map(); }
    await restart();
    const left = now1.filter((o) => G.some((x) => x.id === o.id)), done = now1.length - left.length;
    if (done) say('удалил грядок: ' + done + ' (решено удалить пустых ' + (now1.length - full1.length) + ', с растениями ' + full1.length + (full1.length ? ': ' + tallyUp(full1.map((o) => bare(o.item))) : '') + '), места ' + now1.filter((o) => !left.includes(o)).map((o) => o.x + ':' + o.y).join(', ') + '. Причина: место для «' + nm(forWhom) + '»');
    if (left.length) { banned.set('beds', Date.now() + 36e5); say('грядки остались на месте: ' + left.length + ', сервер их не удалил. Час не пробую', true); }
    return !left.length;
  }
  async function placeWorkers() {
    crewNow = null; const toldRoom = roomNote; roomNote = '';
    if (!on('place') || !clearing()) return;
    let p = clearPlan();
    crewNow = new Set();
    if (!p) return;
    const text = planText(p);
    if (text !== toldPlan) { toldPlan = text; say(text); }
    // 1. Лишние: домой, собрать, на склад.
    const wrong = (u) => !(p.room[u.kind] > 0), useless = p.leaving.filter(wrong), replaced = p.leaving.filter((u) => !wrong(u)), mode = settings.clearFirst;
    if (useless.length) await storeAway(useless.map((u) => u.o), mode === 'both' || useless.some((u) => u.kind === mode) ? 'для них не осталось ресурсов' : 'не нужны в режиме «' + CUTS[mode] + '»');
    if (replaced.length && alive()) await storeAway(replaced.map((u) => u.o), p.fresh.length ? 'мозги и место нужны тем, кого ставлю со склада: ' + tallyUp(p.fresh.map((u) => u.item)) : 'на них не хватает мозгов');
    if (p.evict.length && alive()) await storeAway(p.evict, 'держат мозги, нужные для очистки');
    // 2. Новые. Каждого проверяем сразу: если сервер откажет, грядки под следующего уже не пострадают.
    const late = G.filter((o) => p.leaving.some((u) => u.o.id === o.id) || p.evict.some((x) => x.id === o.id)), softIds = new Set(p.soft.map((o) => o.id)), stay = p.crew.filter((u) => u.o), put = [];
    let spare = p.limit - stay.reduce((a, u) => a + u.cost, 0) - G.filter((o) => softIds.has(o.id) || (isWorker(o) && late.includes(o))).reduce((a, o) => a + holds(o), 0), id = topId() + 1;
    for (const u of p.fresh) {
      if (!alive()) break;
      const spot = u.cost <= spare && allowedNow(u.item) && roomFor(u.item, u.kind, new Set(), [], mayDig() && !late.length); // кто-то не ушёл: грядки не трогаем, в следующем круге посчитаем заново
      if (!spot) continue;
      const people = spot.inWay.filter((o) => !isBed(o)), beds = spot.inWay.filter(isBed);
      const freed = people.reduce((a, o) => a + (stay.some((v) => v.o.id === o.id) ? brainCost(o) : holds(o)), 0);
      if (people.length && !(await storeAway(people, 'занимает место, нужное для «' + nm(u.item) + '»'))) continue;
      spare += freed;
      if (beds.length && !(await removeBeds(beds, u.item))) continue;
      id = Math.max(id, topId() + 1);
      const me = id++;
      await act([item('placeFromStorage', { itemId: u.item, objId: me, x: spot.x, y: spot.y })]); await restart();
      if (G.some((o) => o.id === me || (bare(o.item) === u.item && o.x === spot.x && o.y === spot.y))) { put.push(u); spare -= u.cost; }
      else { banned.set(u.item, Date.now() + 36e5); say('не удалось поставить «' + nm(u.item) + '»: сервер его не поставил. Час не пробую', true); }
    }
    if (put.length) say('поставил со склада: ' + tallyUp(put.map((u) => u.item)) + '. Причина: ' + [...new Set(put.map((u) => u.item))].map((x) => nm(x) + ' делает ходку за ' + Math.round((IT[x].gainTime || 0) / 60) + ' мин, занимает мозгов ' + brainCost({ item: '@' + x })).join('; '));
    if (!alive()) return say('расстановка рабочих прервана, продолжу её при следующем запуске', true);
    // 3. Итог по тому, что получилось.
    p = clearPlan();
    if (!p) return;
    const leave = new Set(p.leaving.map((u) => u.o.id)), team = p.field.filter((u) => (p.crew.includes(u) && !leave.has(u.o.id)) || (p.pinned.includes(u) && targets(u.kind).length > 0 && (mode === 'both' || u.kind === mode)));
    crewNow = new Set(team.map((u) => u.o.id));
    const sum = 'на очистке ' + teams(team) + '. Больше не ставлю: ' + (p.fresh.length ? 'продолжу в следующем круге' : whyNoMore(p) || 'мозги заняты');
    if (sum !== toldSum) { toldSum = sum; say(sum); }
    toldPlan = planText(p);
    if (!settings.clearPlots) { // место нашлось бы под грядками, но это решает только игрок
      const wait = [...p.noRoom.keys()].map((id) => [id, roomFor(id, IT[id].type.startsWith('wood') ? 'wood' : 'stone', new Set(), [], true)]).filter(([, spot]) => spot && spot.inWay.some(isBed));
      if (wait.length) roomNote = 'На складе ждёт: ' + wait.map(([id, spot]) => nm(id) + ' (мешают грядки: ' + spot.inWay.filter(isBed).length + ')').join(', ') + '. Чтобы поставить, включите под целью «Разрешить удаление грядок» или освободите место сами.';
      if (roomNote && roomNote !== toldRoom) say(roomNote, true);
    }
  }
  const boost = () => Math.max(0, ...((S.buffs || {}).list || []).filter((x) => (IT[bare(typeof x.item === 'string' ? x.item : (x.item || {}).id)] || {}).type === 'fixHarvestTimeBuff').map((x) => ((x.expire || {}).endDate || 0) - now()));
  // Цель «Растить урожай»: { mode: 'cycle' | 'count', list: [{ id, n }], then }. По кругу поровну; или сначала нужное число, потом then.
  function cropPlan(who = store.get('user', '')) {
    const p = store.get('plan.' + who, null) || {}, good = (x) => typeof x === 'string' && /^[A-Z]\w{0,40}$/.test(x);
    return { mode: p.mode === 'count' ? 'count' : 'cycle', list: (Array.isArray(p.list) ? p.list : []).filter((x) => x && good(x.id)).slice(0, 20).map((x) => ({ id: x.id, n: Math.min(100000, Math.max(0, Math.round(+x.n) || 0)) })), then: good(p.then) ? p.then : '' };
  }
  let sowing = {}; // посажено в этом круге
  function plannedSeed(budget) {
    const p = cropPlan(user), done = store.get('grown.' + user, {}), n = (id) => (done[id] || 0) + (sowing[id] || 0), ok = (id) => canBuy(IT[id], budget) && IT[id].harvestTime > 0;
    const id = p.mode === 'cycle' ? p.list.map((x) => x.id).filter(ok).sort((a, b) => n(a) - n(b))[0] : (p.list.find((x) => n(x.id) < x.n && ok(x.id)) || { id: p.list.every((x) => n(x.id) >= x.n) && ok(p.then) ? p.then : '' }).id;
    if (!id) return null;
    sowing[id] = (sowing[id] || 0) + 1;
    return IT[id];
  }
  function goalNote() { // что показать под целью
    if (goal() === 'none') return;
    const out = { goal: goal(), room: goal() === 'clear' ? roomNote : '', wood: targets('wood').length, stone: targets('stone').length, workers: G.filter(isWorker).length, busy: G.filter((o) => isWorker(o) && o.jobEndTime > now()).length, boost: boost() ? Date.now() + boost() : 0, growing: G.filter((o) => T(o) === 'seed').length,
      event: (S.remoteTrickTreating || []).length + (S.remoteThanksgiving || []).length + Object.entries(spent).reduce((a, [k, n]) => a + (k === 'tree' ? 0 : n), 0), kinds: goal() === 'guests' ? [...eventKinds().map((k) => [nm(k), givenOf(k) + (spent[k] || 0), LIMIT.kind]), ['сборы с Чудо-ели', cones().length, FEST.trees]] : [] };
    const was = store.get('goalNow.' + user, {}), done = (x, k) => (k === 'both' ? !x.wood && !x.stone : !x[k]), mode = settings.clearFirst;
    if (goal() === 'clear' && done(out, mode) && was.goal === 'clear' && !done(was, mode)) say(mode === 'both' ? 'остров очищен: на открытой земле не осталось ни деревьев, ни камней' : 'режим «' + CUTS[mode] + '» закончен: на открытой земле не осталось ' + (mode === 'wood' ? 'деревьев' : 'камней'));
    if (story()) out.story = storyNote();
    keep('goalNow', out);
  }

  // Книги бота свои у каждого игрока: на одном компьютере могут играть двое.
  let guestDay, guestBook, digStats, asked, playersUrl;
  // пока своих копок нет, начинаем с замеров 22.12.2026 (предмет: копок, монет, опыта): где копать лучше, видно сразу
  const DIG_START = { D_IDOL2: [16, 2692, 114], D_TRACK_1_1: [16, 408, 46], D_TRACK_1_4: [13, 261, 30], D_TRACK_1_6: [11, 325, 23], D_POST1: [6, 105, 15], B_MILL: [6, 185, 18], B_LIGHTHOUSE: [6, 114, 18], B_PHONE: [4, 91, 6], B_NYTREE: [4, 109, 12], B_CASTLE: [4, 153, 12], B_ELEFANT_HOUSE: [3, 1664, 9], D_BALLOONS: [3, 72, 7] };
  const firstDigs = () => Object.fromEntries(Object.entries(DIG_START).map(([k, [tries, coins, xp]]) => [k, { tries, coins, xp, items: {} }]));
  function openBooks() {
    const own = (name, old, usual) => {
      const saved = store.get(name + '.' + user);
      if (saved !== undefined) return saved;
      if (store.get('adopted', user) !== user) return usual; // прежние записи уже достались другому игроку
      try { return JSON.parse(oldKey(old)) ?? usual; } catch (e) { return usual; }
    };
    guestDay = own('guests', 'zfGuests', null); guestBook = own('book', 'zfBook', {}); digStats = own('digs', 'zfDigStats', firstDigs());
    asked = new Set(own('asked', 'zfAsked', []));
    playersUrl = store.get('players.' + user) ?? ((store.get('adopted', user) === user && oldKey('zfPlayers')) || FIRST_PAGE);
    store.set('adopted', store.get('adopted', user));
    store.set('user', user);
    saveBook(); saveGuests(); keep('digs', digStats); keep('asked', [...asked]);
  }
  const keep = (name, value) => store.set(name + '.' + user, value);
  const saveBook = () => keep('book', guestBook), saveGuests = () => keep('guests', guests());
  // у кого сегодня уже были и сколько раз копали; новые игровые сутки начинают счёт заново
  const guests = () => { if (!guestDay || guestDay.day !== mskDay()) {
    const owed = guestDay ? (guestDay.came || []).filter((u) => !(guestDay.answered || []).includes(u)) : []; // кому вчера не ответили: лимит кончился
    guestDay = { day: mskDay(), users: [], digs: 0, ...(owed.length ? { came: owed.slice(-100) } : {}) };
  }
  return guestDay; };

  function noGame(html) { // страница открылась, а игры на ней нет: не вошли или сайт что-то сообщает
    const d = new DOMParser().parseFromString(html, 'text/html'), text = ((d.querySelector('main') || d.body).textContent || '').replace(/\s+/g, ' ');
    if (CAPTCHA.test(html)) return robotCheck();
    if (/аккаунт[^.]{0,60}заблокирован|заблокирован[^.]{0,60}аккаунт|вы заблокированы/i.test(text)) return halt('Похоже, сайт заблокировал аккаунт: вместо игры он показывает сообщение о блокировке. Срок и причина написаны на странице игры.', 'ban');
    if (d.querySelector(WARNING)) return halt('Сайт сообщил о стороннем скрипте.');
    return LOGIN();
  }
  async function connect() { // свежий ключ со страницы игры и новая сессия
    const html = await (await request('/play')).text();
    const m = html.match(/\bflashvars\s*=\s*\{([\s\S]*?)\}\s*;/);
    if (!m) throw noGame(html);
    FV = Object.fromEntries([...m[1].matchAll(/(\w+)\s*:\s*("(?:[^"\\]|\\.)*")/g)].map((x) => [x[1], JSON.parse(x[2])]));
    if (!FV.UID || !FV.auth) throw LOGIN();
    const who = FV.channelid + '.' + FV.siteid + '.' + FV.UID;
    if (who !== user) { user = who; friends = null; openBooks(); }
    if (Date.now() - filesAt > 12 * 3600e3) await loadFiles();
    key = null; reqId = 1;
    const t = await go({ type: 'TIME', clientVersion: 1464934649 });
    reqId = t.time;
  }
  // Справочник весит 5 МБ, а сайт бывает медленным: держим копию в браузере, чтобы не качать её после каждого обновления страницы.
  async function catalog() {
    const place = '/autozf-catalog', shelf = await caches.open('autozf').catch(() => null);
    const copy = shelf && (await shelf.match(place).catch(() => null)), age = copy ? Date.now() - Number(copy.headers.get('x-saved')) : Infinity;
    const list = (x) => { if (!Array.isArray(x) || !x.length) throw new Trouble('server', 'Сайт прислал пустой справочник игры.'); return x; };
    if (age < 12 * 36e5) try { return list(await copy.json()); } catch (e) { /* копия испорчена: скачаем заново */ }
    const text = await (await request('/zombiesp/items', { method: 'POST' }, 5 * 60e3)).text(), fresh = list(JSON.parse(text));
    if (shelf) await shelf.put(place, new Response(text, { headers: { 'x-saved': String(Date.now()) } })).catch(() => {});
    return fresh;
  }
  let landOf = async () => {};
  async function loadFiles() { // справочник, размеры объектов, карта
    doing('Загружает справочник игры');
    items = await catalog();
    IT = Object.fromEntries(items.map((i) => [i.id, i])); N = null; onSale = null;
    const R = '/zf/res-sp/', dg = await (await request(R + FV.digestVer + 'digests.txt')).text();
    const DG = Object.fromEntries(dg.split('\n').filter((l) => l && l[0] !== '!').map((l) => l.trim().split('=')));
    const res = async (p) => { const i = p.lastIndexOf('/') + 1, buf = await (await request(R + p.slice(0, i) + DG[p] + p.slice(i))).arrayBuffer(); return new Uint8Array(buf)[0] === 0x78 ? inflate(buf) : new Uint8Array(buf); };
    const soc = await res('res/compositions.soc'), dv = new DataView(soc.buffer), sizes = {};
    let p = 0;
    const ri = () => { const v = dv.getInt32(p); p += 4; return v; };
    for (let i = 0, n = ri(); i < n; i++) { let l = ri(), s = ''; while (l-- > 0) s += String.fromCharCode(soc[p++]); p++; const rect = [ri(), ri(), ri(), ri()]; const k = ri(); p += 12 * k; sizes[s] = rect; }
    const world = async (name) => { const w8 = await res(name + '.bin'), wd = new DataView(w8.buffer), cols = wd.getInt32(0), rows = wd.getInt32(4), map = []; for (let y = 0, q = 8; y < rows; y++) { const row = []; for (let x = 0; x < cols; x++, q += 4) row.push(wd.getInt32(q)); map.push(row); } return map; };
    MAP = await world('world'); SOC = sizes; filesAt = Date.now();
    landOf = async (loc) => { const f = (IT[loc] || {}).mapFile; if (lands[loc] || !f || !DG[f + '.bin']) return; try { lands[loc] = await world(f); } catch (e) { if (e.kind === 'stop') throw e; } }; // без карты на острове только собираем и сажаем
  }

  const openTasks = (type) => activeMissions().flatMap((q) => needs().missions[bare(q.item)].tasks.filter((t) => t.type === type).map((t) => { const d = (q.tasks || {})[t.id] || {}; return { items: (t.item || []).map(bare), left: d.finished ? 0 : (t.count || 0) - (d.count || 0) }; })).filter((t) => t.left > 0);
  const stock = () => Object.fromEntries(S.storageItems.map((x) => [bare(x.item), x.count]));
  function partsWanted() { // сколько чего просят следующие улучшения
    const need = {};
    if (story()) return storyPlan().parts;
    for (const o of G) for (const m of (((IT[bare(o.item)] || {}).upgrades || [])[o.level || 0] || {}).materials || []) if (m.item !== '@COINS' && m.item !== '@CASH') need[bare(m.item)] = (need[bare(m.item)] || 0) + m.count;
    return need;
  }
  function missingParts() { // чего на них не хватает (missing_parts)
    const st = stock();
    if (story()) return storyPlan().lack;
    return Object.fromEntries(Object.entries(partsWanted()).map(([i, n]) => [i, n - (st[i] || 0)]).filter(([, n]) => n > 0));
  }
  function partChain() { // деталь → блюдо → редкие продукты → коллекции, которые их дают (part_chain)
    if (story()) return storyPlan();
    const st = stock(), lack = missingParts(), seen = new Set(Object.keys(lack)), queue = Object.entries(lack), dishes = {}, short = { ...lack };
    while (queue.length) {
      const [it, n] = queue.pop(), r = needs().recipe[it], from = r ? r.ingridients.map((x) => [x.item, x.count || 1]) : [];
      if (r) dishes[it] = n;
      for (const o of G) for (const c of (IT[bare(o.item)] || {}).crafts || []) if (bare(c.result) === it && (o.level || 0) >= (c.level || 0) && !c.delayTime) from.push(...(c.materials || []).map((m) => [m.item, m.count]));
      for (const [p, each] of from) { const id = bare(p), left = each * n - (st[id] || 0); if (left > 0 && !seen.has(id) && id !== 'COINS' && id !== 'CASH') { seen.add(id); short[id] = left; queue.push([id, left]); } }
    }
    const sets = {}; // коллекция → сколько раз её надо обменять, чтобы хватило деталей
    for (const i of items) if (i.type === 'collection') for (const p of i.prizes || []) { const id = bare(p.item || ''); if (short[id]) sets[i.id] = Math.max(sets[i.id] || 0, Math.ceil(short[id] / (p.count || 1))); }
    return { dishes, sets, collections: Object.keys(sets) };
  }
  // Цель «Сюжет». Порядок найден на модели всего прохождения: сначала Маяк, Ёлка и Пирамида (они делают проволоку,
  // супер-клей, скотч и гвозди для остальных), потом то, что ждут задания, и прочие стоящие постройки. Сколько строек вести сразу, считается по грядкам, поварам и монетам.
  // Если детали самим не добыть, постройку пропускаем и просим деталь у друзей.
  const HUBS = [['B_LIGHTHOUSE', 3], ['B_NYTREE', 3], ['B_PYRAMID', 3]], AHEAD = 48, DEPTH = 3, POOR = 0.12, TIGHT = 0.05;
  // Числа подобраны на копии фермы 24.12.2026 (docs/client.md, «Сколько строек сразу»): AHEAD на сколько часов вперёд занимаем грядки и поваров, DEPTH на сколько заданий сюжета смотрим вперёд,
  // POOR и TIGHT какую долю этого запаса даём урожаю впрок и постройкам, которых задание не просит, пока не хватает монет.
  // Зомбиум варят из Сонхелла, а Гипносон для него растёт только с 50-го уровня. Задания дают их раньше: «Фанат» 5 Гипносонов, «Агроном» Сонхелл. Их бережём.
  const HUMAN = 'R_20', HUMAN_KEEP = { R_11: 3, R_16: 3, R_17: 3, R_20: 1 };
  const isHuman = () => !!S.playerStatus && S.playerStatus.id === 'PS_HUMAN';
  function ways() { // откуда вещь берётся сейчас: { id → { kind, from, n } }. Из чего сделана, всегда известно раньше неё самой, поэтому кругов не бывает
    const w = new Map(), add = (id, way) => { if (!w.has(id)) w.set(id, way); }, recipes = Object.values(needs().recipe).filter((r) => r.cookingTime > 0 && !(r.requirements || []).length);
    w.set('COINS', { kind: 'coins' });
    for (const g of (IT.FREE_GIFTS || {}).freeGifts || []) if (!g.startDate && !g.endDate && !g.limit && !g.mission) add(bare(g.item), { kind: 'gift' });
    const crew = { woodTree: G.some((x) => T(x).startsWith('woodGrave')), stone: G.some((x) => T(x).startsWith('stoneGrave')) };
    for (const o of G) if (crew[T(o)] === true && (IT[bare(o.item)] || {}).material) add(bare(IT[bare(o.item)].material), { kind: 'work' });
    for (const i of seeds()) if (canSow(i) && i.harvestTime > 0 && i.storageItem) add(bare(i.storageItem), { kind: 'crop' });
    const benches = [...G, ...far()].flatMap((o) => ((IT[bare(o.item)] || {}).crafts || []).filter((c) => (o.level || 0) >= (c.level || 0) && !c.delayTime && !c.mission && !c.playerStatus && !(c.actions || []).length && c.result).map((c) => ({ id: bare(c.result), way: { kind: 'craft', o, c, n: c.resultCount || 1, from: inputsOf(c.materials) } }))).sort((a, b) => a.way.n - b.way.n);
    const dishes = G.some(isCook) ? recipes.map((r) => ({ id: bare(r.result), way: { kind: 'dish', r, n: 1, from: inputsOf(r.ingridients) } })) : [];
    const grow = () => { for (let more = true; more;) { more = false; for (const { id, way } of [...benches, ...dishes]) if (!w.has(id) && !('CASH' in way.from) && Object.keys(way.from).every((x) => w.has(x))) { w.set(id, way); more = true; } } };
    grow();
    const dug = new Set((DIG_ODDS.usual.match(/C_\d+/g) || []));
    for (const c of items) if (c.type === 'collection' && dug.has(c.id)) for (const p of c.prizes || []) if (!['CASH', 'COINS'].includes(bare(p.item || ''))) add(bare(p.item || ''), { kind: 'set', c });
    grow();
    w.shut = new Map(dishes.filter(({ id }) => !w.has(id)).map(({ id, way }) => [id, way.from])); // рецепт есть, продуктов взять негде
    return w;
  }
  const inputsOf = (list) => (list || []).reduce((a, m) => { a[bare(m.item)] = (a[bare(m.item)] || 0) + (m.count || 1); return a; }, {});
  function unfold(need, st, w) { // разобрать до того, что можно вырастить, сварить, изготовить или получить; st уменьшается на занятое
    const out = { lack: {}, crops: {}, dishes: {}, crafts: [], sets: {}, hard: {}, hold: {} }, plus = (o, id, n) => { o[id] = (o[id] || 0) + n; };
    const pull = (id, n, seen = []) => {
      if (id === 'COINS' || id === 'CASH') return;
      const had = Math.min(n, Math.max(0, st[id] || 0));
      if (had) { st[id] -= had; plus(out.hold, id, had); }
      n -= had;
      if (n <= 0) return;
      plus(out.lack, id, n);
      const way = w.get(id);
      const shut = !way && !seen.includes(id) && w.shut.get(id); // называем сам недостающий продукт, а не блюдо из него
      if (shut) { plus(out.dishes, id, n); for (const [x, k] of Object.entries(shut)) pull(x, k * n, [...seen, id]); return; }
      if (!way) return plus(out.hard, id, n);
      if (way.kind === 'crop') plus(out.crops, id, n);
      if (way.kind === 'dish') plus(out.dishes, id, n);
      if (way.kind === 'set') { const p = way.c.prizes.find((x) => bare(x.item || '') === id); plus(out.sets, way.c.id, Math.ceil(n / (p.count || 1))); }
      if (way.from) for (const [x, k] of Object.entries(way.from)) pull(x, k * Math.ceil(n / way.n), seen);
      if (way.kind === 'craft') out.crafts.push({ id, n, way }); // после составных частей
    };
    for (const [id, n] of Object.entries(need)) pull(id, n);
    return out;
  }
  // Главный сюжет игры: «Любовь Зомби» (кончается заданием «Крылья домой») и «Первые шаги». Их задания идут раньше праздничных.
  const PLOT = ['chapter_love', 'chapter_help'], plotRank = (q) => { const n = PLOT.indexOf(bare(needs().missions[bare(q.item)].chapter || '')); return n < 0 ? PLOT.length : n; };
  const plotQuests = () => activeMissions().slice().sort((a, b) => plotRank(a) - plotRank(b));
  const undone = (q) => needs().missions[bare(q.item)].tasks.map((t) => { const d = (q.tasks || {})[t.id] || {}; return { t, ids: (t.item || []).map(bare), left: d.finished ? 0 : (t.count || 1) - (d.count || 0) }; }).filter((x) => x.left > 0);
  function benchFor(id, best, open) { // постройка, которая это изготовит: [что, до какого уровня]; своя раньше новой, дешёвая раньше дорогой
    const list = [];
    for (const i of items) if (i.type === 'building') for (const c of i.crafts || []) if (bare(c.result || '') === id && !c.mission && !c.playerStatus && !(c.actions || []).length && !(c.materials || []).some((m) => m.item === '@CASH') && open(i.id, Math.max(1, c.level || 0))) list.push([i.id, Math.max(1, c.level || 0)]);
    return list.sort((a, b) => !!best[b[0]] - !!best[a[0]] || (IT[a[0]].buyCoins || 0) - (IT[b[0]].buyCoins || 0) || a[1] - b[1])[0];
  }
  function questParts(w, best, open, have) { // что просят открытые задания: { asked: постройки, units: [разобранные потребности], crafts }
    const asked = [], units = [], stuck = stuckMissions();
    for (const q of plotQuests()) for (const { t, ids, left } of undone(q)) {
      const id = ids[0];
      if (t.type === 'cook' && stuck.has(bare(q.item))) continue; // не закрыть: ни материалов, ни желаний на него не занимаем
      if (t.type === 'upgradeBuilding') { const x = ids.find((y) => open(y, t.level || 1)); if (x) asked.push([x, t.level || 1]); }
      if (t.type === 'craftItem' && ids.length) {
        const ready = [...G, ...far()].flatMap((o) => ((IT[bare(o.item)] || {}).crafts || []).filter((c) => ids.includes(bare(c.result || '')) && (o.level || 0) >= (c.level || 0) && !c.delayTime && !(c.materials || []).some((m) => m.item === '@CASH')).map((c) => ({ kind: 'craft', o, c, n: c.resultCount || 1, from: inputsOf(c.materials) }))).filter((x) => x.n <= left || x.n === 1);
        const way = ready.find((x) => Object.keys(x.from).every((y) => w.has(y))) || ready[0];
        if (way) { const times = Math.ceil(left / way.n), u = unfold(Object.fromEntries(Object.entries(way.from).map(([x, n]) => [x, n * times])), have, w); u.crafts.push({ id: bare(way.c.result), n: left, way, quest: true }); units.push(u); } else { const b = benchFor(id, best, open); if (b) asked.push(b); }
      }
      if (t.type === 'travelToLocation') { const w1 = wayTo(id); if (w1 && w1.gate && (w1.gate.o.level || 0) < w1.gate.need) asked.push([bare(w1.gate.o.item), w1.gate.need]); }
      if (t.type === 'destroy' || (t.type === 'removeStorageItems' && id === 'MAGIC_WAND')) { // подземные ресурсы рубят палочками: одна на каждую единицу
        const wood = Object.values(isleBook()).flatMap((x) => x.wood || []).filter(([x]) => ids.includes(x)).map(([, n]) => n).sort((a, b) => a - b).slice(0, left);
        const n = t.type === 'destroy' ? wood.reduce((a, b) => a + b, 0) : left;
        if (n) units.push(unfold({ MAGIC_WAND: Math.min(n, 60) }, have, w));
      }
      if (t.type === 'cook' && needs().recipe[id]) { // грядки под само блюдо считает questCrops, здесь только то, что варят и изготавливают
        const from = inputsOf(needs().recipe[id].ingridients), u = unfold(Object.fromEntries(Object.entries(from).map(([x, n]) => [x, n * left])), have, w);
        for (const x of Object.keys(from)) delete u.crops[x];
        units.push(u);
      }
      if (t.type === 'addStorageItems' && ids.length === 1 && ![...G, ...far()].some((o) => ((IT[bare(o.item)] || {}).crafts || []).some((c) => bare(c.result || '') === id && (o.level || 0) >= (c.level || 0) && !(c.materials || []).some((m) => m.item === '@CASH')))) { const b = benchFor(id, best, open); if (b) asked.push(b); }
      if (t.type === 'addStorageItems' && ids.length === 1) { const had = have[id]; have[id] = 0; units.push(unfold({ [id]: left }, have, w)); have[id] = had; } // считается только новое
      if (['sell', 'sendGift', 'sendNonFreeGift', 'removeStorageItems', 'giveItems'].includes(t.type) && ids.length && ids.length <= 5) units.push(unfold({ [ids.find((x) => (have[x] || 0) >= left) || ids.find((x) => w.has(x)) || id]: left }, have, w));
    }
    return { asked, units };
  }
  // Острова сюжета. С какого на какой ведёт спуск, сказано в подсказках игры («Построй Колодец…», «…пристань на острове Любви»).
  const UPSTREAM = { un_01: 'main', un_02: 'un_01', un_03: 'un_02', un_04: 'un_03', un_05: 'un_04', un_06: 'un_05', un_07: 'un_06', isle_03: 'main', isle_02: 'isle_03' };
  const isleBook = () => store.get('isles.' + user, {}); // что мы видели на других островах: { остров: { at, objs, ripe, beds } }
  function noteIsle() {
    const objs = G.filter((o) => { const i = IT[bare(o.item)] || {}; return (i.upgrades || []).length || (i.crafts || []).length || (i.travels || []).length; }).map((o) => ({ id: o.id, item: o.item, level: o.level || 0 }));
    const beds = G.filter(isPlot), ripe = beds.filter((o) => T(o) === 'seed').map((o) => o.jobFinishTime || 0), grow = {};
    for (const o of beds) if (T(o) === 'seed') grow[bare(o.item)] = (grow[bare(o.item)] || 0) + 1;
    const wood = G.filter((o) => T(o) === 'woodTree' && o.materialCount > 0).map((o) => [bare(o.item), o.materialCount]);
    keep('isles', { ...isleBook(), [place]: { at: Date.now(), objs, beds: beds.length, free: beds.length - ripe.length, ripe: ripe.length ? Math.min(...ripe) : 0, grow, wood } });
  }
  const far = () => (goal() === 'story' ? Object.entries(isleBook()).flatMap(([loc, x]) => (loc === place ? [] : x.objs.map((o) => ({ ...o, loc })))) : []);
  const WILD = { CR_41: 'isle_03' }; // чего дома нет: «Брёвна пальмы можно добыть на острове Любви» (подсказка в справочнике)
  const wild = () => plotQuests().flatMap(undone).filter((x) => x.t.type === 'gain').flatMap((x) => x.ids).filter((i) => WILD[i]);
  const opened = (loc) => loc === 'main' || (S.locationInfos || []).some((l) => l && l.locationId === loc);
  const grows = (i) => (i.locations || []).find((l) => UPSTREAM[l] && opened(l) && (isleBook()[l] || { beds: 0 }).beds > 0); // остров, где это семя растёт
  const canSow = (i) => canBuy(i, Infinity) || goal() === 'story' && !!i.locations && !!grows(i) && !i.buyCash && i.buyCoins > 0 && (i.level || 0) <= S.level && !i.startSellingDate && !i.endSellingDate;
  const growing = (ids) => G.filter((o) => ids.has(bare(o.item))).length + (goal() === 'story' ? Object.entries(isleBook()).reduce((a, [loc, x]) => a + (loc === place ? 0 : Object.entries(x.grow || {}).reduce((b, [id, n]) => b + (ids.has(id) ? n : 0), 0)), 0) : 0);
  function gateTo(loc) { // { o, n, need }: чем попасть на остров с соседнего и какой нужен уровень
    for (const o of [...G, ...far()]) { const n = ((IT[bare(o.item)] || {}).travels || []).findIndex((x) => x.location === loc); if (n >= 0) return { o, n, need: IT[bare(o.item)].travels[n].level || 0 }; }
    return null;
  }
  function wayTo(loc) { // первый ещё не открытый остров на пути: { loc, from, gate }; null — путь открыт
    const chain = []; for (let l = loc; l && l !== 'main'; l = UPSTREAM[l]) chain.unshift(l);
    for (const l of chain) if (!opened(l)) return { loc: l, from: UPSTREAM[l], gate: gateTo(l) };
    return null;
  }
  // Можно ли закрыть задание тем, что есть: детали откуда-то берутся, покупка разрешена. Находки коллекций от нас не зависят, поэтому за таким заданием наперёд не готовимся.
  function doable(m, w, tasks = {}) {
    return m.tasks.every((t) => {
      const d = tasks[t.id] || {}, ids = (t.item || []).map(bare);
      if (d.finished || !ids.length) return true;
      if (t.type === 'collect') return false;
      if (t.type === 'cook') return !!needs().recipe[ids[0]] && Object.keys(inputsOf(needs().recipe[ids[0]].ingridients)).every((x) => w.has(x));
      if (['addStorageItems', 'giveItems', 'sendGift', 'removeStorageItems'].includes(t.type)) return ids.some((x) => w.has(x));
      if (t.type === 'buy') return ids.some((x) => canBuy(IT[x], Infinity) && !(IT[x].type || '').includes('Grave'));
      if (t.type === 'upgradeBuilding') return ids.some((x) => { const o = G.filter((g) => bare(g.item) === x).sort((a, b) => (b.level || 0) - (a.level || 0))[0]; return ((IT[x] || {}).upgrades || []).slice(o ? o.level || 0 : 0, t.level || 1).every((u) => Object.keys(inputsOf(u.materials)).every((y) => y !== 'CASH' && w.has(y))); });
      return true;
    });
  }
  function aheadQuests(depth, w) { // [{ m, tasks, now }]: открытые задания сюжета, которые можно закрыть, и те, что откроются за ними, ближние первыми
    const known = new Set((S.allMissions || []).filter((q) => q.finished).map((q) => bare(q.item))), out = [], plot = (id) => needs().missions[id] && PLOT.includes(bare(needs().missions[id].chapter || ''));
    let row = plotQuests().filter((q) => plot(bare(q.item))).map((q) => { known.add(bare(q.item)); return { m: needs().missions[bare(q.item)], tasks: q.tasks || {}, now: true }; }).filter((x) => doable(x.m, w, x.tasks));
    for (let d = 0; row.length; d++) {
      out.push(...row);
      if (d >= depth) break;
      row = row.flatMap((x) => (x.m.open || []).map(bare)).filter((id) => plot(id) && !known.has(id) && known.add(id)).map((id) => ({ m: needs().missions[id], tasks: {} })).filter((x) => doable(x.m, w));
    }
    return out;
  }
  function questCoins(list) { // сколько монет попросят эти задания: покупки построек и изготовление
    const price = {}; for (const i of items) if (i.type === 'building') for (const c of i.crafts || []) { const id = bare(c.result || ''), n = (inputsOf(c.materials).COINS || 0) / (c.resultCount || 1); price[id] = Math.min(price[id] ?? Infinity, n); }
    let sum = 0;
    for (const { m, tasks } of list) for (const t of m.tasks) {
      const d = tasks[t.id] || {}, left = d.finished ? 0 : (t.count || 1) - (d.count || 0), ids = (t.item || []).map(bare);
      if (left <= 0) continue;
      const each = t.type === 'buy' ? ids.filter((x) => (IT[x] || {}).type === 'building').map((x) => IT[x].buyCoins || Infinity) : t.type === 'craftItem' ? ids.filter((x) => x in price).map((x) => price[x]) : [];
      if (each.length && ids.length <= 5) sum += left * Math.min(...each);
    }
    return Number.isFinite(sum) ? sum : 0;
  }
  let storyMemo = null; // план считаем один раз на каждое состояние фермы
  function storyPlan() {
    if (storyMemo && storyMemo.S === S && storyMemo.goal === goal()) return storyMemo.plan;
    const w = ways(), plan = { focus: [], stuck: [], buy: [], parts: {}, lack: {}, crops: {}, dishes: {}, crafts: [], sets: {}, hard: {}, hold: {}, tight: [], human: '' };
    storyMemo = { S, goal: goal(), plan };
    const best = {}; // лучшая из одинаковых построек
    for (const o of [...G, ...far()]) { const id = bare(o.item); if (((IT[id] || {}).upgrades || []).length && (!best[id] || (o.level || 0) > (best[id].level || 0))) best[id] = o; }
    const top = (id) => ((IT[id] || {}).upgrades || []).length, paid = (id, from, to) => ((IT[id] || {}).upgrades || []).slice(from, to).some((u) => (u.materials || []).some((m) => m.item === '@CASH'));
    const open = (id, to) => (best[id] ? (best[id].level || 0) < Math.min(to, top(id)) && !paid(id, best[id].level || 0, to) : canBuy(IT[id], Infinity) && !paid(id, 0));
    const hubs = HUBS.filter(([id, to]) => IT[id] && (goal() === 'story' || id === 'B_LIGHTHOUSE') && open(id, to)), rest = [];
    if (goal() === 'story') {
      rest.push(...items.filter((i) => ['building', 'pier', 'bridge'].includes(i.type) && !(best[i.id] || {}).loc && (best[i.id] || (i.type === 'building' && i.buyCoins > 0 && !i.buyCash)) && open(i.id, best[i.id] ? top(i.id) : 1)).sort((a, b) => a.buyCoins - b.buyCoins).map((i) => [i.id, top(i.id)]));
    }
    const st = stock(), zombie = goal() === 'story' && !isHuman();
    const kept = {}; // это ждут задания
    for (const [id, n] of Object.entries(reserve(false, false))) if (st[id]) { kept[id] = Math.min(st[id], n); st[id] -= kept[id]; }
    if (zombie) for (const [id, n] of Object.entries(HUMAN_KEEP)) { const k = Math.min(n, st[id] || 0); if (k) { st[id] -= k; plan.hold[id] = k; } } // на Зомбиум
    const seen = new Set(), merge = (u) => { for (const k of ['lack', 'crops', 'dishes', 'sets', 'hold']) for (const [id, n] of Object.entries(u[k])) plan[k][id] = (plan[k][id] || 0) + n; plan.crafts.push(...u.crafts.map((c) => ({ ...c, unit: u }))); };
    // Загрузка: сколько часов грядок и поваров уже обещано стройкам. По ней и получается, сколько строек вести сразу.
    const load = { beds: 0, cook: 0 }, room = { beds: G.filter(isPlot).length / 2 * AHEAD, cook: G.filter(isCook).length * AHEAD };
    const cost = (u) => ({ beds: Object.entries(u.crops).reduce((a, [x, n]) => a + n * Math.min(...seeds().filter((i) => bare(i.storageItem) === x && canSow(i)).map((i) => i.harvestTime / 3600), 99), 0),
      cook: Object.entries(u.dishes).reduce((a, [x, n]) => a + n * ((needs().recipe[x] || {}).cookingTime || 0) / 3600, 0) });
    const fits = (c, part = 1) => ['beds', 'cook'].every((k) => !c[k] || load[k] < room[k] * part), carry = (c) => { for (const k of Object.keys(c)) load[k] += c[k]; };
    const next = goal() === 'story' ? aheadQuests(DEPTH, w) : [], due = plan.due = questCoins(next), broke = S.gameMoney - settings.reserve - TILL < due; // сюжет упирается в монеты: грядки нужнее урожаю на продажу
    const sprout = (need) => { // только урожай: остальное для далёкого уровня не занимаем
      for (const [x, n] of Object.entries(need)) {
        const way = w.get(x); if (!way || way.kind !== 'crop') continue;
        const had = Math.min(n, Math.max(0, st[x] || 0)), c = cost({ crops: { [x]: n - had }, dishes: {} });
        if (n > had && (!fits(c) || broke && load.beds + c.beds > room.beds * POOR)) continue;
        if (had) { st[x] -= had; plan.hold[x] = (plan.hold[x] || 0) + had; }
        if (n > had) { carry(c); plan.crops[x] = (plan.crops[x] || 0) + n - had; }
      }
    };
    let first = '', quest = null; const asked = new Set(); // quest: стройки, которых просят открытые задания; asked: всё, чего просит сюжет
    const consider = (list) => { // взять в работу, пока хватает грядок и поваров; те, которым не хватает недобываемого, отложить
      for (const [id, to] of list) {
        if (seen.has(id)) continue;
        seen.add(id);
        const o = best[id];
        if (!o && first) continue; // последнее место бережём для узловой постройки, которой его не хватило
        if (!o && !allowedNow('room' + id)) { plan.tight.push(id); if (list === hubs && yardAllowed() && allowedNow('yard' + id)) first = id; continue; } // не поместилась
        if (!o && list !== hubs && !asked.has(id)) continue; // нового, чего сюжет не просит, не покупаем: на копии это не ускоряло, а монеты уходили в ноль
        if (!o) { plan.focus.push({ id, to, level: 0, buy: IT[id].buyCoins }); plan.buy.push(id); continue; }
        const need = inputsOf(IT[id].upgrades[o.level || 0].materials), left = { ...st }, u = unfold(need, left, w), row = { id, o, to, level: (o.level || 0) + 1, need, hard: u.hard, lack: u.lack };
        if (Object.keys(u.hard).length) { plan.stuck.push(row); continue; }
        const c = cost(u);
        if (!fits(c, broke && list !== quest ? TIGHT : 1)) { Object.assign(st, left); continue; } // свои детали отложенная стройка бережёт от тех, кто дальше в очереди
        carry(c);
        u.asked = row.asked = list === quest;
        Object.assign(st, left); merge(u); plan.focus.push(row);
        if (list === hubs || asked.has(id)) for (let l = (o.level || 0) + 1; l < Math.min(to, top(id)); l++) sprout(inputsOf(IT[id].upgrades[l].materials)); // следующие уровни тоже понадобятся: урожай для них растим сразу
        for (const [x, n] of Object.entries(need)) if (x !== 'COINS') plan.parts[x] = (plan.parts[x] || 0) + n;
      }
    };
    if (goal() === 'story') { // постройка, без которой не закрыть открытое задание: дефицитная деталь сначала ей, иначе её съедят узловые
      const pool = { ...st }; for (const [id, n] of Object.entries(kept)) pool[id] = (pool[id] || 0) + n;
      quest = questParts(w, best, open, pool).asked.filter(([id]) => best[id]); quest.forEach(([id]) => asked.add(id)); consider(quest);
    }
    consider(hubs); plan.first = { ...plan.hold }; // они делают детали для всего остального, поэтому материалы сначала им
    if (goal() === 'story') { // потом то, что просят открытые задания, и только потом прочие постройки
      const pool = { ...st }; for (const [id, n] of Object.entries(kept)) pool[id] = (pool[id] || 0) + n;
      const quests = questParts(w, best, open, pool);
      for (const id of Object.keys(st)) st[id] = Math.min(st[id], Math.max(0, pool[id] || 0));
      for (const u of quests.units) { merge(u); for (const [id, n] of Object.entries(u.hard)) { plan.hard[id] = Math.max(plan.hard[id] || 0, n); plan.lack[id] = Math.max(plan.lack[id] || 0, n); } }
      quests.asked.forEach(([id]) => asked.add(id)); consider(quests.asked);
    }
    for (const { m, now } of next) if (!now) for (const t of m.tasks) { // урожай для следующих заданий сюжета
      const id = bare((t.item || [])[0] || '');
      if (t.type === 'upgradeBuilding' && IT[id] && !seen.has(id)) {
        for (let l = best[id] ? (best[id].level || 0) + 1 : 0; l < Math.min(t.level || 1, top(id)); l++) sprout(inputsOf(IT[id].upgrades[l].materials)); // у стоящей ближайший уровень посчитает общий список ниже
      }
      if (t.type === 'cook' && needs().recipe[id]) sprout(Object.fromEntries(Object.entries(inputsOf(needs().recipe[id].ingridients)).map(([x, n]) => [x, n * (t.count || 1)])));
    }
    consider(rest);
    if (zombie && IT[HUMAN]) {
      const left = { ...st };
      for (const id of Object.keys(HUMAN_KEEP)) left[id] = (left[id] || 0) + (plan.hold[id] || 0);
      const u = unfold({ [HUMAN]: 1 }, left, w), lacks = Object.keys(u.hard);
      plan.human = !Object.keys(u.lack).length ? 'Зомбиум готов' : lacks.includes(HUMAN) ? 'для Зомбиума нужен повар' : lacks.length ? 'для Зомбиума пока не добыть: ' + lacks.map((i) => { const s = items.find((x) => x.type === 'seed' && bare(x.storageItem || '') === i && x.level > S.level); return nm(i) + (s ? ' (с ' + s.level + '-го уровня)' : ''); }).join(', ') : 'готовлю Зомбиум';
      if (!lacks.length && Object.keys(u.lack).length) merge(u);
    }
    // отложенным помогают только друзья: просим то, чего меньше всего не хватает ближайшей постройке
    for (const row of plan.stuck.slice(0, 6)) for (const [id, n] of Object.entries(row.hard)) if (!plan.hard[id]) { plan.hard[id] = n; plan.lack[id] = Math.max(plan.lack[id] || 0, n); }
    plan.collections = Object.keys(plan.sets);
    const all = goal() === 'story' ? items.filter((i) => i.type === 'building' && i.buyCoins > 0 && !i.buyCash && sold(i.id)) : [];
    plan.count = [all.filter((i) => best[i.id] && (best[i.id].level || 0) >= top(i.id) || !top(i.id) && G.some((o) => bare(o.item) === i.id)).length, all.length];
    return plan;
  }
  function storyNote() { // для панели: только названия из справочника игры
    const p = storyPlan(), how = { gift: 'подарят друзья', work: 'добудут рабочие', crop: 'выращу', dish: 'сварю', craft: 'изготовлю', set: 'обменяю коллекцию' }, w = ways();
    const list = (o) => Object.entries(o).filter(([id]) => id !== 'COINS').map(([id, n]) => nm(id) + ' ' + n).join(', ');
    return { now: p.focus.map((x) => (x.o ? nm(x.id) + ' до ' + x.level + '-го уровня' : 'купить: ' + nm(x.id) + ' за ' + x.buy.toLocaleString('ru') + ' монет') + (x.o && Object.keys(x.lack).length ? '. Не хватает: ' + Object.entries(x.lack).filter(([id]) => x.need[id]).map(([id, n]) => nm(id) + ' ' + n + (how[(w.get(id) || {}).kind] ? ' (' + how[w.get(id).kind] + ')' : '')).join(', ') : '')),
      tight: p.tight.slice(0, 5).map(nm), wait: p.stuck.slice(0, 3).map((x) => nm(x.id) + ': ' + list(x.hard)), built: p.count, human: p.human, left: p.stuck.length, done: (S.allMissions || []).filter((q) => q.type === 'gameMission' && q.finished).length, open: activeMissions().length };
  }
  // Готовка на продажу. Узкое место — время поваров, поэтому сравниваем прибыль за час их работы, вычитая то,
  // что те же грядки дали бы без кухни. На 14-м уровне выходит Клеверхелл: 60 монет семян, 5 минут, продажа за 210.
  const isCook = (o) => ['cookGrave', 'cookGraveWithBrains'].includes(T(o)) && !(IT[bare(o.item)] || {}).recipesGroup; // кузнец варит не еду
  // Что умеют мастерские, которые уже стоят и доросли: без пауз и зомбаксов. from: { предмет: штук }, coins: сколько монет стоит сама работа.
  // Постройка почти готова к следующему уровню: не хватает не больше трёх деталей.
  function almostUp(o) {
    const st = stock(), up = ((IT[bare(o.item)] || {}).upgrades || [])[o.level || 0], list = (up && up.materials) || [];
    return list.length > 0 && !list.some((m) => m.item === '@CASH') && list.filter((m) => m.item !== '@COINS').reduce((a, m) => a + Math.max(0, (m.count || 1) - (st[bare(m.item)] || 0)), 0) <= 3;
  }
  function workshops(next = false) { // next: и то, что откроет ближайшее улучшение
    return G.flatMap((o) => ((IT[bare(o.item)] || {}).crafts || []).filter((c) => (o.level || 0) + (next && almostUp(o) ? 1 : 0) >= (c.level || 0) && !c.delayTime && !c.mission && !c.playerStatus && !(c.actions || []).length && c.result && (c.materials || []).length && allowedNow('craft' + o.id + c.id)).map((c) => {
      const from = Object.fromEntries(c.materials.map((m) => [bare(m.item), m.count || 1])), coins = from.COINS || 0, id = bare(c.result), n = c.resultCount || 1;
      delete from.COINS;
      return { o, c, from, coins, id, n, pays: id === 'COINS' ? n : (IT[id] || {}).type === 'storage' ? n * (IT[id].sellCoins || 0) : 0 };
    })).filter((w) => !w.from.CASH && w.id !== 'CASH' && w.pays > w.coins);
  }
  // Во что переделать блюдо, чтобы продать дороже: краска из Клеверхелла стоит 1800, а он сам 210 и ещё 1000 монет за работу.
  function resale(id, next = false) {
    if (!on('craftSell')) return null;
    const each = (w) => (w.pays - w.coins) / w.from[id];
    const best = workshops(next).filter((w) => w.id !== 'COINS' && Object.keys(w.from).length === 1 && w.from[id] > 0).sort((a, b) => each(b) - each(a))[0];
    return best && each(best) > ((IT[id] || {}).sellCoins || 0) ? { ...best, each: each(best) } : null;
  }
  // Партия урожая, которую мастерская берёт дороже склада (Бизнес-центр: 150 семечек и 50 гипносолнухов за 100 000). Растим по одной партии за раз.
  function saleLot() { // { w, parts: [{ id, seed, count }] } или null
    if (!on('craftSell') || !on('crops') || !on('sellCrops') || !ordinary() || sowWish() !== 'auto') return null;
    const beds = G.filter(isPlot).length, ready = seeds().filter((i) => canBuy(i, Infinity) && i.harvestTime > 0 && i.storageItem), usual = Math.max(0, ...ready.map(profit));
    let best = null;
    for (const w of workshops()) {
      const parts = Object.entries(w.from).map(([id, count]) => ({ id, count, seed: ready.filter((i) => bare(i.storageItem) === id).sort((a, b) => a.buyCoins - b.buyCoins)[0] }));
      if (w.id !== 'COINS' || !parts.length || !parts.every((x) => x.seed)) continue;
      const size = parts.reduce((a, x) => a + x.count, 0), hours = parts.reduce((a, x) => a + x.count * x.seed.harvestTime / 3600, 0);
      const gain = (w.pays - w.coins - parts.reduce((a, x) => a + x.count * x.seed.buyCoins, 0)) / hours; // монет с грядки в час
      if (gain > usual && beds * 4 >= size && (!best || gain > best.gain)) best = { w, parts, gain }; // на совсем малой ферме партия росла бы слишком долго
    }
    return best;
  }
  const SAVE = 300; // сколько блюд копить: столько повара варят за сутки
  let hoarded = ''; // о каком блюде уже сказали, что копим
  let craftSure = new Set(); // что уже изготовили и продали: сервер это принимает
  // Изготовить и сразу продать. Первую вещь каждого вида пробуем одну: если сервер откажет, потеряем не больше одной.
  async function craftForSale(w, times) {
    let made = 0, earned = 0;
    while (times > 0 && alive()) {
      const purse = Math.max(0, S.gameMoney - settings.reserve), sure = craftSure.has(w.id + w.c.id), n = Math.min(times, sure ? 20 : 1, w.coins ? Math.floor(purse / w.coins) : Infinity);
      if (n < 1) break;
      const money = S.gameMoney, had = stock()[w.id] || 0;
      await act(Array.from({ length: n }, () => item('craft', { objId: w.o.id, itemId: w.c.id }))); await restart();
      const got = w.id === 'COINS' ? Math.round((S.gameMoney - money) / w.n) : Math.floor(((stock()[w.id] || 0) - had) / w.n);
      const keepN = w.id === 'COINS' ? 0 : Math.max(0, (reserve()[w.id] || 0) + (partsWanted()[w.id] || 0) - had), extra = w.id === 'COINS' ? 0 : Math.max(0, got * w.n - keepN); // ждут задания и улучшения: оставляем себе
      if (extra) { await act([item('sell', { itemId: w.id, count: extra })]); await restart(); }
      made += Math.max(0, got); earned += S.gameMoney - money; times -= n;
      if (got < n || (S.gameMoney <= money && (extra || w.id === 'COINS'))) {
        banned.set('craft' + w.o.id + w.c.id, Date.now() + 6 * 36e5);
        say('изготовить на продажу «' + (w.c.name || nm(w.id)) + '» не вышло: сделано ' + Math.max(0, got) + ' из ' + n + ', монет ' + (S.gameMoney >= money ? '+' : '') + (S.gameMoney - money) + '. 6 часов не пробую', true);
        break;
      }
      if (extra || w.id === 'COINS') craftSure.add(w.id + w.c.id);
    }
    if (made) say((earned < 0 ? 'изготовил про запас, для построек и заданий: ' : 'изготовил и продал: ') + (w.c.name || nm(w.id)) + ' (' + made + '), ' + (earned < 0 ? 'потрачено ' : 'прибавилось ') + Math.abs(earned).toLocaleString('ru') + ' монет');
    return made;
  }
  function saleDish() { // { r, parts: [{ id, seed, count }], gain, into } или null; into: во что переделать готовое
    if (!on('cook') || !on('cookSell') || !on('sellCrops') || !G.some(isCook)) return null;
    const grown = {}, price = (i) => i.buyCoins + 12 * i.harvestTime / 3600; // бывают и мгновенные семена за 9 миллионов
    for (const i of seeds()) if (canBuy(i, Infinity) && i.harvestTime > 0 && i.storageItem) { const id = bare(i.storageItem); if (!grown[id] || price(i) < price(grown[id])) grown[id] = i; }
    const usual = Math.max(0, ...Object.values(grown).map(profit));
    let best = null;
    for (const r of Object.values(needs().recipe)) {
      const out = IT[bare(r.result)] || {}, parts = (r.ingridients || []).map((x) => ({ id: bare(x.item), seed: grown[bare(x.item)], count: x.count || 1 }));
      if (!(r.cookingTime > 0) || (r.requirements || []).length || out.type !== 'storage' || !(out.sellCoins > 0) || !parts.length || !parts.every((x) => x.seed)) continue;
      const cost = parts.reduce((a, x) => a + x.count * (x.seed.buyCoins + usual * x.seed.harvestTime / 3600), 0), into = resale(out.id), gain = ((into ? into.each : out.sellCoins) - cost) * 3600 / r.cookingTime;
      if (gain > 0 && (!best || gain > best.gain)) best = { r, parts, gain, into };
    }
    return best;
  }
  // Продукты для блюда: { id: { beds, keep } }. beds: сколько грядок держать под ними постоянно, чтобы урожай поспевал за поварами.
  // Запас на складе грядок не заменяет: пока его едят, поле займёт долгий урожай, и повара встанут. Поэтому сажать перестаём,
  // только когда на складе уже keep: этого хватит, пока созреет самое долгое из того, что посадим вместо продуктов, и сами продукты.
  function pantry(dish) {
    if (!dish) return {};
    const rate = G.filter(isCook).length * 3600 / dish.r.cookingTime, all = dish.parts.map((x) => ({ id: x.id, eaten: x.count * rate, hours: x.seed.harvestTime / 3600 }));
    const quests = questCrops().flatMap((t) => [...t.seeds]).map((id) => IT[id]).filter((i) => canBuy(i, Infinity)); // их урожай просят задания: им не меньше половины поля
    const usual = seeds().filter((i) => canBuy(i, Infinity) && i.harvestTime > 0).reduce((a, i) => (!a || profit(i) > profit(a) ? i : a), null);
    const longest = Math.max(...[usual, ...quests].filter(Boolean).map((i) => i.harvestTime / 3600));
    const share = Math.min(1, G.filter(isPlot).length * (quests.length ? 0.5 : 1) / all.reduce((a, x) => a + x.eaten * (x.hours + 0.25), 0));
    return Object.fromEntries(all.map((x) => [x.id, { beds: Math.ceil(x.eaten * (x.hours + 0.25) * share), keep: Math.ceil(x.eaten * (x.hours + longest) * share) }]));
  }
  function cooks() { // забрать блюда и поставить в очередь те, что просят задания (plan_cooks)
    const ev = [], have = stock(), graves = G.filter(isCook), coming = {};
    for (const g of graves) for (const r of [g.currentRecipe, ...(g.pendingRecipes || [])]) if (r) coming[bare(r)] = (coming[bare(r)] || 0) + 1;
    const orders = openTasks('cook').map((t) => { const r = needs().recipe[t.items[0]]; return r && { r, left: t.left - (coming[r.id] || 0) }; }).filter(Boolean);
    for (const [d, n] of Object.entries(partChain().dishes)) { const r = needs().recipe[d]; orders.push({ r, left: n - (coming[r.id] || 0) }); }
    const dish = saleDish(), hold = dish ? unsold() : {};
    if (dish) orders.push({ r: dish.r, left: Infinity, hold }); // последним: сначала задания, и их продукты не трогаем
    for (const g of graves) {
      for (const m of g.materials || []) ev.push(item('pick', { objId: g.id, itemId: bare(m) }));
      let queued = (g.pendingRecipes || []).length;
      for (const o of orders) while (o.left > 0 && queued < 2 && o.r.ingridients.every((x) => (have[bare(x.item)] || 0) - ((o.hold || {})[bare(x.item)] || 0) >= (x.count || 1))) {
        for (const x of o.r.ingridients) have[bare(x.item)] -= x.count || 1;
        ev.push(item('cook', { objId: g.id, itemId: o.r.id, extraId: null, repeat: false }));
        o.left--; queued++;
      }
      if (!g.isUp && queued) ev.push(item('start', { objId: g.id })); // очередь сама не начинается
    }
    return ev;
  }
  function crafts(budget) { // изготовить в своих постройках то, что просят задания (plan_crafts)
    const ev = [], have = stock(), mine = {}, byPlan = {};
    if (story()) { // детали по плану раньше заданий: сначала то, из чего делают остальное
      const held = reserve(false, false);
      const shares = new Map(); // что план отвёл каждой стройке: чужое, даже только что сделанное, она не берёт
      Object.assign(mine, storyPlan().hold);
      for (const { id, n, way, quest, unit } of storyPlan().crafts) {
        if (!shares.has(unit)) shares.set(unit, { ...unit.hold });
        const own = shares.get(unit);
        if ((way.o.loc || 'main') !== place) continue; // мастерская на другом острове
        const need = { ...way.from }, coins = need.COINS || 0;
        delete need.COINS;
        for (let left = n; left > 0 && coins <= budget - (coins && !quest && !unit.asked ? storyPlan().due : 0) && Object.entries(need).every(([i, k]) => (own[i] || 0) >= k && (have[i] || 0) - (held[i] || 0) - (quest ? storyPlan().first[i] || 0 : 0) >= k); left -= way.n) {
          for (const [i, k] of Object.entries(need)) { have[i] -= k; own[i] -= k; mine[i] = Math.max(0, (mine[i] || 0) - k); }
          have[id] = (have[id] || 0) + way.n; own[id] = (own[id] || 0) + way.n; mine[id] = (mine[id] || 0) + way.n; budget -= coins; if (quest) byPlan[id] = (byPlan[id] || 0) + way.n;
          ev.push(item('craft', { objId: way.o.id, itemId: way.c.id }));
        }
      }
    }
    if (goal() !== 'money') for (const t of openTasks('craftItem')) for (const o of G) for (const c of (IT[bare(o.item)] || {}).crafts || []) {
      if (!t.items.includes(bare(c.result)) || (o.level || 0) < (c.level || 0) || c.delayTime) continue;
      if (byPlan[bare(c.result)]) { t.left -= byPlan[bare(c.result)]; byPlan[bare(c.result)] = 0; }
      const need = Object.fromEntries((c.materials || []).map((m) => [bare(m.item), m.count])), coins = need.COINS || 0;
      delete need.COINS;
      while (t.left > 0 && !need.CASH && coins <= budget && Object.entries(need).every(([i, n]) => (have[i] || 0) - (mine[i] || 0) >= n)) {
        for (const [i, n] of Object.entries(need)) have[i] -= n;
        budget -= coins; t.left -= c.resultCount || 1;
        ev.push(item('craft', { objId: o.id, itemId: c.id }));
      }
    }
    if (story()) return [ev, budget];
    // детали для следующих улучшений, только из лишнего (upgrade_parts)
    const keep = reserve(), miss = {};
    for (const o of G) for (const m of (((IT[bare(o.item)] || {}).upgrades || [])[o.level || 0] || {}).materials || []) if (m.item !== '@COINS') miss[bare(m.item)] = (miss[bare(m.item)] || 0) + m.count;
    for (const [i, n] of Object.entries(miss)) keep[i] = (keep[i] || 0) + n;
    for (const o of G) for (const c of (IT[bare(o.item)] || {}).crafts || []) {
      const res = bare(c.result);
      if (!miss[res] || (o.level || 0) < (c.level || 0) || c.delayTime) continue;
      const need = Object.fromEntries((c.materials || []).map((m) => [bare(m.item), m.count])), coins = need.COINS || 0;
      delete need.COINS;
      while ((have[res] || 0) < miss[res] && !need.CASH && coins <= budget && Object.entries(need).every(([i, n]) => (have[i] || 0) - (keep[i] || 0) >= n)) {
        for (const [i, n] of Object.entries(need)) have[i] -= n;
        have[res] = (have[res] || 0) + (c.resultCount || 1); budget -= coins;
        ev.push(item('craft', { objId: o.id, itemId: c.id }));
      }
    }
    return [ev, budget];
  }
  // «Установи 50 декораций», «Напиши слово Любовь»: самое дешёвое из списка задания, до 20 за круг.
  function questDecor(budget, placed, objId, plot = G.find(isPlot)) {
    const ev = [];
    if (goal() !== 'story' || !on('build') || !plot) return ev;
    for (const q of plotQuests()) for (const { t, ids, left } of undone(q)) {
      if (t.type !== 'buy') continue;
      const area = (x) => { const s = SOC[(IT[x].objAnim || [])[0]]; return s ? s[2] * s[3] : 99; };
      const list = ids.filter((x) => ['decoration', 'woodTree'].includes((IT[x] || {}).type) && canBuy(IT[x], Infinity)).sort((a, b) => IT[a].buyCoins - IT[b].buyCoins || area(a) - area(b));
      if (!list.length || ids.some((x) => ['building', 'cookGrave'].includes((IT[x] || {}).type))) continue;
      for (let n = Math.min(left, 20); n > 0 && IT[list[0]].buyCoins <= budget; n--) {
        const spot = nearSpot(list[0], plot.x, plot.y, placed);
        if (!spot) { if (allowedNow('room' + list[0])) { banned.set('room' + list[0], Date.now() + 6 * 36e5); say('для задания «' + nm(q.item) + '» не хватает места на ферме', true); } break; }
        placed.push({ item: '@' + list[0], x: spot[0], y: spot[1] }); budget -= IT[list[0]].buyCoins;
        ev.push(item('buy', { objId: objId + ev.length, itemId: list[0], x: spot[0], y: spot[1] }));
      }
    }
    if (ev.length) say('ставлю украшения для задания: ' + ev.length);
    return ev;
  }
  // «Переоденься в Каску», «Закопай друзей в Противогазе»: купить за монеты, надеть, потом вернуть прежний наряд.
  function dress(budget) {
    const ev = [], now1 = S.playerSettings || {}, was = store.get('look.' + user, null), own = new Set((S.buyedClothing || []).map((x) => bare((x && (x.item || x.id)) || x)));
    const put = (id) => ({ type: 'settings', action: 'setPlayerSettings', playerSettings: { ...now1, [IT[id].hat ? 'hatId' : 'dressId']: id } });
    if (goal() === 'story') for (const q of plotQuests()) for (const { t, ids } of undone(q)) {
      const list = ids.filter((x) => (IT[x] || {}).type === 'clothes').sort((a, b) => own.has(b) - own.has(a) || IT[a].buyCoins - IT[b].buyCoins), id = list.find((x) => own.has(x) || isClothes(IT[x], budget));
      if (!['setClothes', 'bury'].includes(t.type) || !id) continue;
      if (now1.hatId === id || now1.dressId === id) { if (t.type === 'bury') return ev; continue; }
      if (!own.has(id)) ev.push(item('buy', { itemId: id }));
      if (!was) keep('look', { hatId: now1.hatId ?? null, dressId: now1.dressId ?? null });
      say('надеваю для задания: ' + nm(id));
      return [...ev, put(id)];
    }
    if (was) { keep('look', null); if (was.hatId !== now1.hatId || was.dressId !== now1.dressId) ev.push({ type: 'settings', action: 'setPlayerSettings', playerSettings: { ...now1, ...was } }); }
    return ev;
  }
  const isClothes = (i, budget) => i.type === 'clothes' && !i.buyCash && i.buyCoins > 0 && i.buyCoins <= budget && (i.level || 0) <= S.level && !i.startSellingDate && !i.endSellingDate && sold(i.id);
  // одна постройка за цикл: только то, что просит купить открытое задание.
  // Покупка засчитывается, только пока задание открыто, поэтому нужное будущим заданиям заранее не берём.
  function buildingPlan(budget, placed, objId, look = false) { // look: только назвать постройку, не покупать
    const house = (x) => (IT[x] || {}).type === 'building';
    const asked = (x) => house(x) || (IT[x] || {}).type === 'decoration' && x !== 'D_FLOWER1'; // «купи Шалаш» тоже задание
    // «Купи 5 дровосеков, 3 поваров и Купидона»: постройку берём последней, иначе деньги уйдут, а задание не закончится
    const waits = new Set(activeMissions().filter((q) => needs().missions[bare(q.item)].tasks.some((t) => t.type === 'buy' && !((q.tasks || {})[t.id] || {}).finished && !(t.item || []).some((x) => asked(bare(x))))).flatMap((q) => needs().missions[bare(q.item)].tasks.filter((t) => t.type === 'buy').flatMap((t) => (t.item || []).map(bare))));
    const quest = openTasks('buy').filter((t) => t.items.length <= 5 && t.left > 0 && !t.items.some((x) => waits.has(x))).flatMap((t) => t.items.filter(asked)), plot = G.find((o) => ['seed', 'slag', 'ground'].includes(T(o))) || { x: 60, y: 60 };
    quest.sort((a, b) => (IT[a].buyCoins || 0) - (IT[b].buyCoins || 0));
    const next = story() ? storyPlan().buy : [], first = next[0];
    if (first) { // копим на постройку по плану: на остальное, пока её нет, не больше десятой доли
      if (IT[first].buyCoins > budget) quest.splice(0, quest.length, ...quest.filter((x) => IT[x].buyCoins <= budget / 10));
      quest.unshift(...next.filter((x) => !quest.includes(x)));
    }
    if (yard && yard.done && !look) quest.splice(0, quest.length, yard.id);
    for (const id of quest) {
      const spot = canBuy(IT[id], budget) && nearSpot(id, plot.x, plot.y, placed);
      if (!spot && next.includes(id) && canBuy(IT[id], budget) && allowedNow('room' + id)) { banned.set('room' + id, Date.now() + 6 * 36e5); say('для постройки «' + nm(id) + '» нет места на ферме, 6 часов беру другие', true); }
      if (spot && look) return id;
      if (spot) { say('строю ' + nm(id)); return item('buy', { objId, itemId: id, x: spot[0], y: spot[1] }); }
    }
    return null;
  }

  // Бесплатные подарки копятся быстрее, чем нужны. Лишнее — сверх всех оставшихся улучшений своих построек, заданий
  // (до 200 штук на вещь: остальное успеют подарить снова) и запаса в 20.
  // Запас держим и на постройки, которые можно купить сейчас или через несколько уровней: материалы для них долго собирать.
  // «Ящик» в игре — и сундук от срубленного дерева, и купленный «Мешок с подарками», который игрок бережёт на потом.
  // У себя открываем только то, что оставляют деревья и камни, у друзей не трогаем ничего купленного.
  let treeBoxes = null;
  const fromTree = (o) => {
    if (!treeBoxes || treeBoxes.of !== items) treeBoxes = { of: items, ids: new Set(items.filter((i) => ['woodTree', 'stone', 'fruitTree'].includes(i.type) && i.box).map((i) => bare(i.box))) };
    return T(o) === 'pickupBox' && treeBoxes.ids.has(bare(o.item)) && isFree(IT[bare(o.item)]);
  };
  // Полив плодовых деревьев у друзей: как в игре, до 20 в сутки, у каждого раз, у соседей-ботов нельзя, созревшее не поливают.
  const WATER = 20, watered = () => S.remoteFertilizeFruitTree || [];
  function water(u, objects) {
    if (!on('fertilize') || /\.b\d+$/.test(u) || watered().length >= WATER || watered().some((e) => e.user === u)) return [];
    if (!objects.some((x) => T(x) === 'fruitTree' && x.fertilized === false && !(x.jobFinishTime <= now()))) return [];
    S.remoteFertilizeFruitTree = [...watered(), { user: u }];
    return [{ type: 'item', action: 'remoteFertilizeFruitTree' }];
  }
  const guarded = (objects) => objects.some((o) => T(o) === 'guardGrave'); // сторож не даёт открыть ни одного сундука
  const looseBox = (o) => T(o) === 'pickupBox' && isFree(IT[bare(o.item)]) && !(IT[bare(o.item)].openingPrice || []).length; // openingPrice: открыть стоит зомбаксов
  function spareGifts() {
    const free = new Set(((IT.FREE_GIFTS || {}).freeGifts || []).filter((g) => !g.limit && !g.startDate && !g.endDate && !g.mission).map((g) => bare(g.item)));
    const done = new Set((S.allMissions || []).filter((q) => q.finished).map((q) => bare(q.item))), hold = reserve(), out = [];
    for (const { item: ref, count } of S.storageItems) {
      const id = bare(ref), it = IT[id] || {};
      if (!free.has(id) || it.type !== 'storage' || !(it.sellCoins > 0)) continue;
      let build = 0, quests = 0;
      for (const o of G) for (const u of ((IT[bare(o.item)] || {}).upgrades || []).slice(o.level || 0)) for (const m of u.materials || []) if (bare(m.item) === id) build += m.count;
      for (const [q, m] of Object.entries(needs().missions)) if (!done.has(q) && !(m.endDate && +m.endDate < Date.now())) for (const t of m.tasks) if (['giveItems', 'removeStorageItems', 'sendGift'].includes(t.type) && (t.item || []).length === 1 && bare(t.item[0]) === id) quests += t.count || 0;
      for (const b of Object.values(IT)) if (b.type === 'building' && sold(b.id) && b.buyCoins > 0 && b.buyCoins <= 100000 && !b.buyCash && (b.level || 0) <= S.level + 6 && !(b.endSellingDate && +b.endSellingDate < Date.now()) && !G.some((o) => bare(o.item) === b.id)) for (const u of b.upgrades || []) for (const m of u.materials || []) if (bare(m.item) === id) build += m.count;
      const n = count - Math.max(hold[id] || 0, build + Math.min(quests, 200)) - 20;
      if (n > 0) out.push({ id, n, coins: n * it.sellCoins });
    }
    return out;
  }
  // Бесплатные игры в своих постройках. Платные (playCost) и те, что в конце меняют саму постройку (actions), не трогаем.
  const GAMES = ['roulette', 'oneHandBandit', 'fillToLimit'];
  const freeGames = (o) => (o ? (IT[bare(o.item)] || {}).games || [] : []).filter((g) => GAMES.includes(g.type) && !g.playCost && !(g.actions || []).length && !(g.requirements || []).length && (o.level || 0) >= (g.level || 0));
  // Срок даёт сервер (nextPlayTimes); свою запись держим, чтобы после отказа не повторять каждый круг.
  function playedGame(e) {
    const g = freeGames(G.find((o) => o.id === e.objId)).find((x) => x.id === e.extraId), list = store.get('played.' + user, {});
    for (const k of Object.keys(list)) if (list[k] < Date.now()) delete list[k];
    list[e.objId + ':' + e.extraId] = Date.now() + Math.max(60, (g || {}).delayTime || 0) * 1000;
    keep('played', list);
  }
  function games() {
    if (!on('games') || G.some((o) => ['pirateEnemy', 'missionEnemyObject'].includes(T(o)))) return []; // рядом с врагом игра постройки закрыта
    const list = store.get('played.' + user, {}), have = stock(), ev = [];
    for (const o of G) for (const g of freeGames(o)) {
      if ((o.nextPlayTimes || {})[g.id] > now() || list[o.id + ':' + g.id] > Date.now()) continue;
      if (g.playsCount && ((o.playsCounts || {})[g.id] || 0) >= g.playsCount) continue;
      if (g.type === 'fillToLimit' && (have[bare(g.item)] || 0) >= g.limit) continue;
      ev.push({ type: 'game', action: 'play', objId: o.id, extraId: g.id });
    }
    return ev;
  }
  // Кладоискатель, Звездочёт, Рыбак: забрать мешки (materials здесь число) и отправить искать, если отдыхает.
  const isDigger = (o) => /^diggerGrave/.test(T(o));
  let wasUnder = false; // был ли игрок закопан в прошлом круге
  let waitingBrains = 0; // скольким не хватило мозга в прошлом круге
  function diggers(desk) {
    return G.filter(isDigger).flatMap((o) => [
      ...Array.from({ length: Array.isArray(o.materials) ? o.materials.length : o.materials || 0 }, () => item('pick', { objId: o.id })),
      ...(!o.started && desk.take(o) ? [item('start', { objId: o.id })] : []),
    ]);
  }
  // У друзей: деревья Дня влюблённых и похожие, праздничные столы, ловушки и мячи. Условия и пределы как в игре.
  const FEST = { trees: 300, traps: 50 };
  let fest = { trees: 0, tables: 0, traps: 0 };
  function festive(u, objects) {
    if (!on('festive') || /\.b\d+$/.test(u)) return [];
    const ev = [], trees = (S.remoteValentineCollect = S.remoteValentineCollect || []), tables = (S.remoteThanksgiving = S.remoteThanksgiving || []);
    for (const o of objects) {
      const it = IT[bare(o.item)] || {};
      if (it.type === 'valentineTower' && o.count > 0 && trees.length < FEST.trees) {
        const was = trees.find((e) => e.user === u);
        if (was && !(was.count > 0)) continue;
        if (was) was.count--; else trees.push({ user: u, count: 0 });
        fest.trees++; ev.push(item('remoteValentineCollect', { objId: o.id }));
      } else if (it.type === 'thanksgivingTable') {
        const box = (it.gifts || []).map(bare).find((id) => isFree(IT[id]));
        if (tables.length >= ((IT.thanksgivingDay || {}).dayLimit || 100) || tables.some((e) => e.user === u) || !box || (o.usedPlatesCount || 0) >= (o.platesCount || it.platesCount || 0) || +it.endEventDate < Date.now()) continue;
        tables.push({ user: u });
        fest.tables++; ev.push(item('remoteThanksgiving', { objId: o.id, itemId: box }));
      } else if (it.type === 'friendTransformObject' && !o.transformed && (S.friendsTransformCount || 0) < FEST.traps) {
        S.friendsTransformCount = (S.friendsTransformCount || 0) + 1;
        fest.traps++; ev.push(item('remoteFriendTransform', { objId: o.id }));
      }
    }
    return ev;
  }
  const LAND_PRICE = 400000;
  const DIGGER = 'SC_DIGGER_GRAVE', DIGGER_PRICE = 300000;
  let diggerWait = 0;
  const hasDigger = () => G.some(isDigger) || (S.storageObjects || []).concat(S.storageGameObjects || []).some((o) => /^diggerGrave/.test((IT[bare((o || {}).item || '')] || {}).type || ''));
  function wantsDigger() { // после Торговца: он дешевле
    const it = IT[DIGGER], b = brains();
    return on('digger') && !wantsTrader() && !!it && S.level >= (it.level || 15) && it.buyCoins === DIGGER_PRICE && !it.buyCash && !hasDigger() && [...(friends || [])].length >= (it.needFriends || 30) && b.have - b.used >= 1;
  }
  const TRADER = 'SC_TRADER_GRAVE_FIRST', TRADER_PRICE = 50000; // отдельный предмет для первой покупки; обычный за монеты стоит миллион
  let traderWait = 0;
  const hasTrader = () => G.some((o) => T(o) === 'traderGrave') || (S.storageObjects || []).concat(S.storageGameObjects || []).some((o) => (IT[bare((o || {}).item || '')] || {}).type === 'traderGrave');
  const wantsTrader = () => on('trader') && S.level >= 10 && !hasTrader() && IT[TRADER] && IT[TRADER].buyCoins === TRADER_PRICE && !IT[TRADER].buyCash;

  // Режим: что сейчас держит развитие. Монеты — не хватает на покупку, для которой остальное готово; материалы — стоят
  // улучшения; иначе обычный. Подробности в docs/client.md, раздел «Режимы».
  function coinGoal() { // на что копить: { name, lack, hours }
    const money = S.gameMoney - settings.reserve, have = stock(), hold = reserve(), goals = [];
    const plots = G.filter((o) => ['seed', 'slag', 'ground'].includes(T(o))), at = plots[0];
    const rate = 0.7 * plots.length * Math.max(0, ...seeds().filter((i) => canBuy(i, Infinity) && i.harvestTime > 0).map(profit)); // часть времени грядки ждут
    const add = (name, price, first) => { const cost = price + (first ? 0 : seedMoney()); if (cost > money && rate > 0) goals.push({ name, lack: cost - money, hours: (cost - money) / rate, first }); };
    if (wantsTrader()) add(nm(TRADER), TRADER_PRICE, true);
    if (wantsDigger()) add(nm(DIGGER), DIGGER_PRICE, true);
    if (on('land')) add('участок «За забором»', LAND_PRICE, true);
    if (on('upgrade')) for (const o of G) {
      const next = ((IT[bare(o.item)] || {}).upgrades || [])[o.level || 0], need = Object.fromEntries(((next || {}).materials || []).map((m) => [bare(m.item), m.count])), coins = need.COINS || 0;
      delete need.COINS;
      if (next && coins && !need.CASH && Object.entries(need).every(([i, n]) => (have[i] || 0) - (hold[i] || 0) >= n)) add(nm(o.item) + ', уровень ' + ((o.level || 0) + 1), coins);
    }
    if (on('build') && at) {
      const plan = buildingPlan(Infinity, [], 0, true);
      if (plan) add(nm(plan), IT[plan].buyCoins);
    }
    return goals.filter((g) => g.first || g.hours <= 48).sort((a, b) => !!b.first - !!a.first || a.lack - b.lack)[0]; // ради далёкой цели всё остальное не бросаем
  }
  function pickMode() {
    if (!ordinary()) { shared.mode = null; return; }
    if (settings.mode === 'auto' && !['crops', 'plots', 'hire', 'upgrade', 'build', 'trader', 'digger', 'digs'].some((k) => settings[k])) { shared.mode = null; return; } // выбирать не из чего
    let name = settings.mode, why = 'выбран вами';
    if (name === 'auto') {
      const goal = coinGoal(), lack = Object.entries(missingParts()).sort((a, b) => a[1] - b[1]);
      if (goal) { name = 'coins'; why = 'копим на покупку: ' + goal.name + '. Не хватает ' + Math.ceil(goal.lack).toLocaleString('ru') + ' монет, это примерно ' + Math.max(1, Math.round(goal.hours)) + ' ч'; }
      else if (lack.length) { name = 'parts'; why = 'монет хватает, а улучшения ждут: ' + lack.slice(0, 3).map(([i, n]) => nm(i) + ' (' + n + ')').join(', '); }
      else { name = 'usual'; why = 'на всё нужное хватает и монет, и материалов'; }
    }
    if ((shared.mode || {}).name !== name) say('режим «' + MODE_NAMES[name] + '»: ' + why);
    shared.mode = { name, why };
    publish();
  }
  // Уплотнение. Деревья и камни в игре не двигаются, остальное двигается бесплатно. Свободные клетки пропадают в щелях,
  // поэтому подбираем места всему подвижному сразу: сначала крупному, потом заполняем остаток грядками.
  const isPlot = (o) => ['seed', 'slag', 'ground'].includes(T(o));
  function roomless() { // чему сейчас не хватает места: предметы, на которые есть деньги
    const list = [], money = S.gameMoney - settings.reserve, at = G.find(isPlot);
    if (!at) return list;
    if (wantsTrader() && money >= TRADER_PRICE) list.push(TRADER);
    if (wantsDigger() && money >= DIGGER_PRICE) list.push(DIGGER);
    if (on('hire')) {
      const b = brains(), free = Math.min(2, b.have - b.used);
      for (const [w, k] of [['woodGrave', 'woodTree'], ['stoneGrave', 'stone']].slice(0, Math.max(0, free))) {
        const offer = items.filter((i) => i.type === w && !i.buyCash && !i.buyReal && i.buyCoins > 0 && (i.level || 0) <= S.level).sort((x, y) => x.buyCoins - y.buyCoins)[0];
        if (offer && money >= offer.buyCoins && G.some((o) => T(o) === k && o.materialCount > 0 && reachable(o))) list.push(offer.id);
      }
    }
    const many = (id, top) => Array(Math.max(1, Math.min(top, ...openTasks('buy').filter((t) => t.items.includes(id) && t.left > 0).map((t) => t.left)))).fill(id), hand = questWorker(money); // «купи пять дровосеков»: место сразу под всех, перестановка бывает редко
    if (wantsCook(money)) list.push(...(goal() === 'story' && openTasks('buy').some((t) => t.items.includes('SC_COOK_GRAVE') && t.left > 0) ? many('SC_COOK_GRAVE', 4 - G.filter(isCook).length) : ['SC_COOK_GRAVE']));
    if (hand) list.push(...many(hand, 5));
    if (on('build') && story()) list.push(...[...storyPlan().tight.slice(0, 1), ...storyPlan().buy].filter((x) => canBuy(IT[x], money))); // и та, что в прошлый раз не поместилась
    if (on('build')) for (const t of openTasks('buy')) if (t.items.length <= 5) for (const x of t.items) if (['building', 'decoration'].includes((IT[x] || {}).type) && x !== 'D_FLOWER1' && canBuy(IT[x], money)) { list.push(x); break; }
    return list.slice(0, hand ? 9 : 4);
  }
  // Планировщик места. land: клетки N×N, 1 — можно ставить (деревья, камни и чужие участки уже вычтены, всё подвижное нет).
  // things: { id, x, y, w, h } в клетках; wants: { w, h }, чему освободить место. Возвращает ходы, каждый на свободное место.
  async function planLayout({ N, land, things, wants, P, Q, time, rest }) {
    const every = (a, x, y, w, h) => { if (x < 0 || y < 0 || x + w > N || y + h > N) return false; for (let i = x; i < x + w; i++) for (let j = y, k = i * N + y; j < y + h; j++, k++) if (!a[k]) return false; return true; };
    const paint = (a, x, y, w, h, v) => { for (let i = x; i < x + w; i++) for (let j = y; j < y + h; j++) a[i * N + j] = v; };
    const lists = {}, list = (w, h) => lists[w + 'x' + h] || (lists[w + 'x' + h] = (() => { const l = []; for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) if (every(land, x, y, w, h)) l.push([x, y]); return l; })());
    const plots = things.filter((t) => t.plot), big = things.filter((t) => !t.plot), pick = (l) => l[Math.floor(Math.random() * l.length)];
    const orders = Array.from({ length: 8 }, (_, i) => { const a = i * Math.PI / 4 + 0.1; return list(P, Q).slice().sort((p, q) => Math.cos(a) * (p[0] - q[0]) + Math.sin(a) * (p[1] - q[1])); });
    const cells = orders.map((l) => Int32Array.from(l, (p) => p[0] * N + p[1])), bed = Int32Array.from({ length: P * Q }, (_, n) => Math.floor(n / Q) * N + n % Q); // те же места номерами клеток: перебираем их миллионы раз
    const fill = (at, k) => { // сколько грядок влезет вокруг такой расстановки крупного
      const f = land.slice(), out = [], from = cells[k], size = bed.length;
      for (const b of at) paint(f, b.x, b.y, b.w, b.h, 0);
      next: for (let n = 0; n < from.length; n++) {
        const c = from[n];
        for (let j = 0; j < size; j++) if (!f[c + bed[j]]) continue next;
        for (let j = 0; j < size; j++) f[c + bed[j]] = 0;
        out.push(orders[k][n]);
      }
      return out;
    };
    const clash = (at, i) => at.some((b, j) => j !== i && at[i].x < b.x + b.w && b.x < at[i].x + at[i].w && at[i].y < b.y + b.h && b.y < at[i].y + at[i].h);
    // 1. Укладка: отжиг по местам крупного, грядки заполняют остальное
    const start = big.map((b) => ({ ...b }));
    let fits = 0;
    for (const w of wants) { const l = list(w.w, w.h); for (let t = 0; t < 400 && l.length; t++) { const p = pick(l); start.push({ id: null, x: p[0], y: p[1], w: w.w, h: w.h }); if (!clash(start, start.length - 1)) { fits++; break; } start.pop(); } }
    const cost = (at) => at.reduce((a, b, i) => a + (i < big.length && (b.x !== big[i].x || b.y !== big[i].y) ? 0.15 : 0), 0); // без нужды крупное не трогаем
    const rate = (at) => { let top = null; for (let k = 0; k < 2; k++) { const o = fill(at, Math.floor(Math.random() * 8)); if (!top || o.length > top.length) top = o; } return { at, spots: top, v: top.length - cost(at) }; };
    let cur = rate(start);
    const good = [cur], t0 = Date.now();
    for (let n = 0; Date.now() - t0 < time && start.length; n++) {
      if (n % 25 === 24) await rest();
      const at = cur.at.map((b) => ({ ...b })), i = Math.floor(Math.random() * at.length), b = at[i];
      if (Math.random() < 0.5) { b.x += Math.floor(Math.random() * 7) - 3; b.y += Math.floor(Math.random() * 7) - 3; } else { const p = pick(list(b.w, b.h)); if (!p) continue; b.x = p[0]; b.y = p[1]; }
      if (!every(land, b.x, b.y, b.w, b.h) || clash(at, i)) continue;
      const next = rate(at), heat = 1.5 * (1 - (Date.now() - t0) / time) + 0.05;
      if (next.v >= cur.v || Math.random() < Math.exp((next.v - cur.v) / heat)) { cur = next; if (cur.v > good[good.length - 1].v) good.push(cur); }
    }
    // 2. Ходы: от лучшей укладки к худшей, пока для какой-нибудь не найдётся цепочка
    const route = (goal) => {
      const free = land.slice(), own = new Int32Array(N * N), items = things.map((t) => ({ ...t })), byId = new Map(items.map((t) => [t.id, t])), moves = [];
      for (const t of items) { paint(free, t.x, t.y, t.w, t.h, 0); paint(own, t.x, t.y, t.w, t.h, t.id); }
      const lift = (t) => { paint(free, t.x, t.y, t.w, t.h, 1); paint(own, t.x, t.y, t.w, t.h, 0); }, drop = (t) => { paint(free, t.x, t.y, t.w, t.h, 0); paint(own, t.x, t.y, t.w, t.h, t.id); };
      const fitsAt = (t, x, y) => { if (x < 0 || y < 0 || x + t.w > N || y + t.h > N) return false; for (let i = x; i < x + t.w; i++) for (let j = 0, k = i * N + y; j < t.h; j++, k++) if (!free[k] && own[k] !== t.id) return false; return true; }; // свои клетки не мешают
      const go = (t, x, y) => { if (!fitsAt(t, x, y)) return false; lift(t); t.x = x; t.y = y; moves.push([t.id, x, y]); drop(t); return true; };
      const aim = new Map();
      goal.at.forEach((b) => { if (b.id !== null) aim.set(b.id, [b.x, b.y]); });
      const pairs = [], small = items.filter((t) => t.plot), taken = new Set();
      small.forEach((t) => goal.spots.forEach((s, j) => pairs.push([Math.abs(t.x - s[0]) + Math.abs(t.y - s[1]), t.id, j])));
      pairs.sort((a, b) => a[0] - b[0]);
      for (const [, id, j] of pairs) if (!aim.has(id) && !taken.has(j)) { aim.set(id, goal.spots[j]); taken.add(j); }
      if (aim.size < items.length) return null; // грядок стало бы меньше
      const waiting = () => items.filter((t) => aim.get(t.id)[0] !== t.x || aim.get(t.id)[1] !== t.y);
      const inside = (x, y, a) => x < a[0] + a[2] && a[0] < x + P && y < a[1] + a[3] && a[1] < y + Q;
      const park = (t, zone) => { const g = aim.get(t.id); if (!inside(g[0], g[1], zone) && go(t, g[0], g[1])) return true; for (let k = goal.spots.length - 1; k >= 0; k--) { const s = goal.spots[k]; if (!inside(s[0], s[1], zone) && go(t, s[0], s[1])) return true; } for (const s of list(P, Q)) if (!inside(s[0], s[1], zone) && go(t, s[0], s[1])) return true; return false; };
      const clear = (t) => { // убрать с дороги грядки, которые стоят на месте цели
        const g = aim.get(t.id), zone = [g[0], g[1], t.w, t.h], ids = new Set();
        for (let i = zone[0]; i < zone[0] + t.w; i++) for (let j = zone[1]; j < zone[1] + t.h; j++) { const o = own[i * N + j]; if (o && o !== t.id) ids.add(o); }
        let all = true;
        for (const id of ids) { const o = byId.get(id); if (!o.plot || !park(o, zone)) all = false; }
        return all && go(t, g[0], g[1]);
      };
      for (let turn = 0; turn < 60 && moves.length < 700; turn++) {
        let did = false;
        for (const t of waiting().sort((a, b) => b.w * b.h - a.w * a.h)) if (go(t, ...aim.get(t.id))) did = true;
        const left = waiting();
        if (!left.length) break;
        if (did) continue;
        const heavy = left.filter((t) => !t.plot), queue = heavy.length ? heavy.sort(() => Math.random() - 0.5) : left.slice().sort(() => Math.random() - 0.5);
        if (!queue.some(clear) && turn > 40) break;
      }
      if (waiting().some((t) => !t.plot)) return null; // постройка застряла на полдороге: такой план не годится
      for (const b of goal.at) if (b.id === null) { if (!every(free, b.x, b.y, b.w, b.h)) return null; paint(free, b.x, b.y, b.w, b.h, 0); }
      let holes = 0;
      for (const s of [...goal.spots, ...list(P, Q)]) if (every(free, s[0], s[1], P, Q)) { paint(free, s[0], s[1], P, Q, 0); holes++; }
      const last = new Map(); moves.forEach((m, i) => last.set(m[0], i));
      return { moves, holes, fits, left: waiting().length, moved: last.size, seats: goal.at.filter((b) => b.id === null).map((b) => [b.x, b.y]) };
    };
    let best = null;
    for (const goal of good.reverse().slice(0, 40)) {
      if (best && goal.spots.length - plots.length <= best.holes) break;
      for (let t = 0; t < 4; t++) { await rest(); const r = route(goal); if (r && (!best || r.holes > best.holes)) best = r; }
      if (Date.now() - t0 > time * 2) break;
    }
    return best && { ...best, dream: good.reduce((a, g) => Math.max(a, g.spots.length), 0) - plots.length };
  }
  const PACK_TIME = 20000; // сколько искать укладку, мс
  const FIXED = ['bridge', 'pier', 'metroEnter', 'metroExit']; // к дорогам между участками не притрагиваемся
  const canMove = (o) => isPlot(o) || ((IT[bare(o.item)] || {}).moved === true && !FIXED.includes(T(o)));
  async function repack() { // возвращает то, под что освобождено место
    const plots = G.filter(isPlot), N = 128, size = IT.GROUND && SOC[IT.GROUND.objAnim[0]];
    if (!on('pack') || !home || !size || plots.length < 4 || G.some((o) => !rectOf(o))) return [];
    const misses = store.get('misses.' + user, {}), want1 = roomless().filter((id) => !(misses[id] > Date.now())), tight = [], at = plots[0], sizeOf = (id) => SOC[((IT[id] || {}).objAnim || [])[0]];
    let ids = want1;
    for (const id of ids) { const s = nearSpot(id, at.x, at.y, tight); if (s) tight.push({ item: '@' + id, x: s[0], y: s[1] }); }
    const crowded = tight.length < ids.length, full = on('plots') && plots.length < settings.maxPlots && !nearSpot('GROUND', at.x, at.y, tight);
    if (!crowded && !full) return [];
    // повторяем, когда место понадобилось чему-то новому, а просто ради грядок не чаще раза в 12 часов: деревья рубят понемногу
    const last = store.get('packed.' + user, { at: 0, ids: '' }), hours = (Date.now() - last.at) / 36e5;
    if (hours < (!crowded ? 12 : ids.join() !== last.ids ? 0.5 : 1)) return [];
    keep('packed', { at: Date.now(), ids: ids.join() });
    doing('Ищет, как расставить ферму плотнее');
    const land = new Uint8Array(N * N), things = [], home1 = (o) => { const [x, y, w, h] = rectOf(o); for (let i = x; i < x + w; i++) for (let j = y; j < y + h; j++) if (!isOpen(i, j)) return false; return true; };
    for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) land[x * N + y] = isOpen(x, y) ? 1 : 0;
    for (const o of G) {
      const [x, y, w, h] = rectOf(o);
      if (canMove(o) && home1(o)) things.push({ id: o.id, x, y, w, h, plot: isPlot(o) });
      else for (let i = Math.max(0, x); i < Math.min(N, x + w); i++) for (let j = Math.max(0, y); j < Math.min(N, y + h); j++) land[i * N + j] = 0;
    }
    let plan = null;
    for (let turn = 0, tries = new Set(ids).size < ids.length ? 5 : 3; turn < tries && alive(); turn++) { // поиск случайный: берём лучший из трёх
      const wants = ids.filter(sizeOf).map((id) => ({ w: sizeOf(id)[2], h: sizeOf(id)[3] }));
      const p = await planLayout({ N, land, things, wants, P: size[2], Q: size[3], time: PACK_TIME, rest: () => nap(0) });
      if (p && (!plan || p.fits > plan.fits || (p.fits === plan.fits && p.holes > plan.holes))) plan = { ...p, ids };
      if (new Set(ids).size < ids.length) { // просили место под нескольких одинаковых: под всех сразу не вышло, просим вдвое меньше лишних
        if (p && p.fits === ids.length) break;
        const seen = new Set(), extra = []; ids.forEach((id, i) => { if (seen.has(id)) extra.push(i); seen.add(id); });
        const drop = new Set(extra.slice(Math.floor(extra.length / 2))); ids = ids.filter((_, i) => !drop.has(i));
      }
    }
    if (plan) ids = plan.ids;
    if (alive() && (!plan || plan.fits <= tight.length)) keep('misses', { ...misses, ...Object.fromEntries(ids.map((id) => [id, Date.now() + 6 * 36e5])) }); // поиск долгий, а ферма за час не меняется
    if (!plan || !alive() || (plan.fits <= tight.length && plan.holes < 3)) return []; // выигрыша нет
    const shift = new Map(G.map((o) => { const c = rectOf(o); return [o.id, [c[0] - o.x, c[1] - o.y, o.rotate || 0]]; }));
    const moves = plan.moves.map(([id, x, y]) => [id, x - shift.get(id)[0], y - shift.get(id)[1], shift.get(id)[2]]);
    if (!store.get('layout.' + user)) keep('layout', { at: Date.now(), all: G.filter(canMove).map((o) => [o.id, o.x, o.y]) }); // первая расстановка, чтобы можно было вернуть
    doing('Переставляет ферму');
    await act(moves.map(([objId, x, y, rotate]) => item('move', { objId, x, y, locationId: 'main', rotate })));
    await restart();
    const sent1 = new Map(moves.map((m) => [m[0], m])), done = G.filter((o) => sent1.has(o.id) && o.x === sent1.get(o.id)[1] && o.y === sent1.get(o.id)[2]).length;
    say('расставил ферму плотнее: передвинуто ' + done + ' из ' + sent1.size + ', появилось мест под грядки: ' + plan.holes + (ids.length && plan.fits === ids.length ? ', отведено место: ' + ids.map(nm).join(', ') : ''), done < sent1.size);
    const named = ids.filter(sizeOf);
    keep('seats', { at: Date.now(), goal: goal(), list: plan.seats.length === named.length ? named.map((id, i) => ({ id, x: plan.seats[i][0] - sizeOf(id)[0], y: plan.seats[i][1] - sizeOf(id)[1] })) : [] });
    if (plan.fits === ids.length) for (const id of ids) banned.delete('room' + id);
    return plan.fits === ids.length ? ids : [];
  }
  let idle = 0; // о скольких пустых грядках уже сказали
  function farmNote() { // состав фермы для отчёта: только количества, без имён и номеров
    const kinds = {};
    for (const o of G) { const t = T(o) || '?'; if (['woodTree', 'stone', 'seed', 'ground', 'slag', 'decoration'].includes(t)) kinds[t] = (kinds[t] || 0) + 1; else { const k = nm(o.item) + (o.level ? ' ур. ' + o.level : ''); kinds[k] = (kinds[k] || 0) + 1; } }
    const b = brains();
    keep('farm', { objects: kinds, brains: { всего: b.have, временных: b.temporary, занято: b.used }, islands: (S.locationInfos || []).map((l) => l.id || l.locationId || '').filter(Boolean), quests: activeMissions().map((q) => bare(q.item)) });
  }
  let toldCrew = '';
  function farmDetail() { // снимок фермы для подробного отчёта: рабочие, мозги, склад, грядки. Сбой здесь не должен мешать игре
    try {
      const t = now(), count = (list) => list.reduce((a, k) => ({ ...a, [k]: (a[k] || 0) + 1 }), {}), seeds = G.filter((o) => T(o) === 'seed'), wait = seeds.map((o) => o.jobFinishTime).filter((x) => x > t);
      const crew = count(G.filter((o) => isWorker(o) || isStaff(o)).map((o) => nm(o.item) + ': ' + (atHome(o) ? 'дома' : isWorker(o) ? (onJob(o) ? 'в пути' : 'вернулся') : 'занят') + (loot(o).length ? ', готового ' + loot(o).length : '')));
      const left1 = (kind) => ({ доступно: targets(kind).length, всего: G.filter((o) => T(o) === TARGET[kind]).length });
      keep('snap', {
        рабочие: crew,
        мозги: { постоянных: S.brainsCount || 0, соседей: (S.burySlots || []).filter((b) => b.user).length, мест_для_соседей: (S.burySlots || []).filter((b) => b.enabled).length, временных_часов_осталось: (S.buyedBrains || []).filter((b) => b.endTime > t).map((b) => (b.count || 1) + ' на ' + Math.round((b.endTime - t) / 36e4) / 10), персонаж: selfBrain(), держат_рабочие: G.reduce((a, o) => a + holds(o), 0) },
        на_складе: Object.fromEntries((S.storageGameObjects || []).filter((x) => x && x.item).map((x) => [nm(x.item), x.count || 1])),
        деревья: left1('wood'), камни: left1('stone'), грядки: { ...count(seeds.map((o) => nm(o.item))), пустых: G.filter((o) => ['ground', 'slag'].includes(T(o))).length, созрело: seeds.length - wait.length, минут_до_урожая: wait.length ? Math.round((Math.min(...wait) - t) / 6e4) : null },
        план_посадок: cropPlan(user),
      });
      const text = Object.entries(crew).map(([k, n]) => k + ' (' + n + ')').join('; ');
      if (text !== toldCrew) { toldCrew = text; trace('рабочие: ' + (text || 'нет')); }
    } catch (e) { trace('снимок фермы не собрался: ' + e.message, true); }
  }
  function roundDetail(ms, wait) { // чем был занят круг
    const time = (x) => (x < 6e4 ? Math.round(x / 1000) + ' с' : Math.round(x / 6e3) / 10 + ' мин'), list = (o, f) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, n]) => k + ' ' + f(n)).join(', ') || 'нет';
    trace('круг ' + shared.cycles + ': ' + time(ms) + '. Действия: ' + list(acts, String) + '. Этапы: ' + list(stages, time) + '. Следующий через ' + time(wait) + '. Скорость ' + (settings.turbo ? 'turbo' : settings.speed) + (document.hidden ? ', вкладка в фоне' : ''));
  }
  // Другие свои острова: урожай, посадка на готовые грядки, рабочие. Платный проезд, разовые порталы и экспедиции не трогаем: они тратят вещи или ломают переход.
  function crossing(loc) { // { objId, travelId } или null
    if ((IT[loc] || {}).type !== 'location' || IT[loc].paid) return null;
    const none = (x) => !(Array.isArray(x) ? x.length : x);
    for (const o of G) {
      const n = ((IT[bare(o.item)] || {}).travels || []).findIndex((t) => t.location === loc && (o.level || 0) >= (t.level || 0) && none(t.materials) && none(t.actions) && none(t.requirements) && !t.probability && !t.dontOpenLocation);
      if (n >= 0) return { objId: o.id, travelId: n };
    }
    return null;
  }
  const newIslands = () => [...new Set(G.flatMap((o) => (IT[bare(o.item)] || {}).travels || []).map((x) => x.location))].filter((l) => l && l !== 'main' && l !== place && crossing(l)); // пристань достроена, проезд бесплатный, а там ещё не были
  const isleDue = new Map(); // остров → когда там будет что делать
  const staying = (q) => undone(q).every((x) => x.t.type === 'stayOnLocation'); // ждём на острове, только когда остальное в задании готово: дома в это время никто не работает
  function errands() { // куда по сюжету идти сейчас: { остров: зачем }
    const out = {}, plan = storyPlan(), st = stock(), book = isleBook(), add = (loc, why) => { if (loc && loc !== 'main' && !out[loc]) out[loc] = why; };
    const reach = (loc, why) => { const w = wayTo(loc); if (!w) return add(loc, why); if (w.gate) { if ((w.gate.o.level || 0) >= w.gate.need) add(w.loc, w.loc === loc ? why : 'открыть'); } else if (w.from !== 'main' && !book[w.from]) add(w.from, 'осмотреть'); };
    for (const q of plotQuests()) for (const { t, ids } of undone(q)) {
      if (t.type === 'travelToLocation') reach(ids[0], 'задание');
      if (t.type === 'gain' && WILD[ids[0]] && (isleDue.get(WILD[ids[0]]) || 0) <= Date.now()) reach(WILD[ids[0]], 'рабочие');
      if (t.type === 'stayOnLocation' && staying(q)) reach(bare(t.location), 'ожидание');
      if (t.type === 'destroy' && st.MAGIC_WAND) { const loc = Object.keys(book).find((l) => opened(l) && (book[l].wood || []).some(([x, n]) => ids.includes(x) && n <= st.MAGIC_WAND)); if (loc) add(loc, 'рубка'); }
      if (t.type === 'removeStorageItems' && ids.includes('MAGIC_WAND') && st.MAGIC_WAND) { const loc = Object.keys(book).find((l) => opened(l) && (book[l].wood || []).length); if (loc) add(loc, 'рубка'); }
      if (t.type === 'buy' && !ids.some((x) => canBuy(IT[x], Infinity))) { const loc = Object.keys(UPSTREAM).find((l) => l !== place && opened(l) && ids.some((x) => IT[x] && IT[x].type === 'woodTree' && IT[x].buyCoins > 0 && IT[x].buyCoins <= S.gameMoney && allows(IT[x], l))); if (loc) add(loc, 'покупка'); }
    }
    for (const x of plan.focus) if (x.o && x.o.loc && !Object.keys(x.lack).length) add(x.o.loc, 'улучшение');
    for (const x of plan.crafts) if (x.way.o.loc && Object.entries(x.way.from).every(([i, n]) => i === 'COINS' || (st[i] || 0) >= n)) add(x.way.o.loc, 'изготовление');
    for (const loc of Object.keys(UPSTREAM)) if (opened(loc) && !book[loc]) add(loc, 'осмотреть'); // были там без скрипта
    const sow = questCrops().flatMap((x) => [...x.seeds]).map((id) => grows(IT[id])).filter(Boolean);
    for (const loc of sow) if (book[loc].free > 0) add(loc, 'посадка');
    for (const [loc, x] of Object.entries(book)) if (opened(loc) && x.ripe && x.ripe <= now()) add(loc, 'урожай');
    return out;
  }
  async function reachIsle(loc) { // true, если мы на острове
    const hop = async (e) => { await act([{ type: 'gameState', action: 'gameState', user: null, objId: null, travelId: null, ...e }]); await restart(true); };
    const near = crossing(loc);
    if (near) await hop({ locationId: loc, ...near });
    else if (opened(loc) && !(IT[loc] || {}).paid) await hop({ locationId: loc }); // открытый остров выбирают на глобусе, это бесплатно
    else {
      if (UPSTREAM[loc] !== place && UPSTREAM[loc] !== 'main') await hop({ locationId: UPSTREAM[loc] });
      const way = crossing(loc);
      if (way) await hop({ locationId: loc, ...way });
    }
    if (place === loc) { await landOf(loc); noteIsle(); return true; }
    return false;
  }
  async function storyTrip(loc, why) { // всё, что сюжету нужно на этом острове
    const has = () => stock(), mine = () => plotQuests().flatMap(undone);
    if (on('upgrade')) for (let n = 0; n < 4 && alive(); n++) { // спуск, батут, Алтарь: то, что просят задания
      const st = has(), asks = new Set(mine().flatMap((x) => (x.t.type === 'upgradeBuilding' ? x.ids : x.t.type === 'travelToLocation' ? [((gateTo(x.ids[0]) || {}).o || {}).item || ''].map(bare) : x.t.type === 'craftItem' ? G.filter((o) => ((IT[bare(o.item)] || {}).crafts || []).some((c) => x.ids.includes(bare(c.result || '')) && (o.level || 0) < (c.level || 0))).map((o) => bare(o.item)) : [])));
      const o = G.find((x) => asks.has(bare(x.item)) && ((IT[bare(x.item)] || {}).upgrades || [])[x.level || 0] && !IT[bare(x.item)].upgrades[x.level || 0].materials.some((m) => m.item === '@CASH' || (m.item === '@COINS' ? S.gameMoney : st[bare(m.item)] || 0) < m.count));
      if (!o) break;
      await act([item('upgrade', { objId: o.id })]); say('улучшаю ' + nm(o.item) + ' до ' + ((o.level || 0) + 1) + '-го уровня'); await restart(true);
    }
    if (on('craft') && alive()) for (const x of mine()) if (x.t.type === 'craftItem') for (const o of G) for (const c of (IT[bare(o.item)] || {}).crafts || []) {
      const st = has(), need = inputsOf(c.materials);
      if (!x.ids.includes(bare(c.result || '')) || (o.level || 0) < (c.level || 0) || c.delayTime || need.CASH || !Object.entries(need).every(([i, n]) => (i === 'COINS' ? S.gameMoney : st[i] || 0) >= n)) continue;
      await act([item('craft', { objId: o.id, itemId: c.id })]); say('изготовил: ' + nm(c.result)); await restart(true);
    }
    const ev = [], spots = [];
    let wands = has().MAGIC_WAND || 0;
    for (const x of mine()) if (x.t.type === 'destroy' || (x.t.type === 'removeStorageItems' && x.ids.includes('MAGIC_WAND'))) { // рубим то, что кончится быстрее
      let left = x.left;
      for (const o of G.filter((y) => T(y) === 'woodTree' && y.materialCount > 0 && (x.t.type !== 'destroy' || x.ids.includes(bare(y.item)))).sort((a, b) => a.materialCount - b.materialCount)) {
        const n = x.t.type === 'destroy' ? o.materialCount : Math.min(o.materialCount, left, wands);
        if (left <= 0 || n <= 0 || n > wands) break;
        wands -= n; left -= x.t.type === 'destroy' ? 1 : n; o.materialCount -= n; if (!o.materialCount) spots.push(o);
        ev.push({ type: 'chop', action: 'chop', instruments: { MAGIC_WAND: n }, objId: o.id });
      }
    }
    if (ev.length) { await take(await act(ev)); say('срубил палочками подземных ресурсов: ' + spots.length); await restart(true); }
    const plot = G.find(isPlot) || { x: (IT[place] || {}).playerI || 20, y: (IT[place] || {}).playerJ || 20 }, buy = questDecor(S.gameMoney - settings.reserve, [], topId() + 1, plot);
    if (buy.length) { await act(buy); await restart(true); }
    const q = why === 'ожидание' && plotQuests().find((x) => staying(x) && undone(x).some((y) => bare(y.t.location) === place));
    if (q) {
      const name = nm(q.item), hours = Math.ceil(Math.max(...undone(q).map((x) => x.t.time || 0)) / 3600), until = Date.now() + (hours + 1) * 36e5;
      say('по заданию «' + name + '» остаюсь здесь на ' + hours + ' ч. Дома в это время никто не работает');
      while (alive() && Date.now() < until && plotQuests().some((x) => x.item === q.item)) { doing('Ждёт на острове «' + nm(place) + '» по заданию «' + name + '»'); await nap(10 * MINUTE); if (alive()) await restart(true); if (place !== loc) break; }
    }
  }
  async function islands() {
    if (!on('islands') || !ordinary()) return;
    const known = otherIslands().map((l) => l.locationId).filter(Boolean), fresh = goal() === 'story' ? newIslands().filter((l) => !known.includes(l)) : [], plot = goal() === 'story' ? errands() : {};
    for (const loc of [...new Set([...Object.keys(plot), ...known, ...fresh])]) {
      const way = plot[loc] || crossing(loc);
      if (!alive() || !way || !allowedNow('isle' + loc) || (!plot[loc] && (isleDue.get(loc) || 0) > Date.now())) continue;
      doing('Заходит на остров «' + nm(loc) + '»');
      if (goal() === 'story') await reachIsle(loc);
      else { await act([{ type: 'gameState', action: 'gameState', locationId: loc, user: null, ...way }]); await restart(true); }
      if (place !== loc) { banned.set('isle' + loc, Date.now() + 6 * 36e5); say('на остров «' + nm(loc) + '» попасть не вышло. 6 часов не пробую', true); await restart(); continue; }
      if (goal() === 'story' && on('hire')) for (const m of wild().filter((x) => WILD[x] === loc)) { // свой дровосек на острове: первый сразу, ещё двое, пока есть свободный мозг
        const goalTree = G.find((o) => ['woodTree', 'stone'].includes(T(o)) && o.materialCount > 0 && bare((IT[bare(o.item)] || {}).material || '') === m), kind = goalTree && (T(goalTree) === 'woodTree' ? 'woodGrave' : 'stoneGrave'), b = brains();
        const team = G.filter((o) => T(o) === kind).length, offer = kind && items.filter((i) => i.type === kind && canBuy(i, S.gameMoney - settings.reserve)).sort((x, y) => x.buyCoins - y.buyCoins)[0];
        if (!offer || team >= 3 || (team && b.have + b.temporary - b.used < 1)) continue;
        const spot = nearSpot(offer.id, goalTree.x, goalTree.y, []);
        if (spot) { await act([item('buy', { objId: topId() + 1, itemId: offer.id, x: spot[0], y: spot[1] })]); await restart(true); say('нанял на острове: ' + nm(offer.id)); }
      }
      const t = now(), reap = [], ev = [], spots = G.length;
      let picked = 0, planted = 0, sentOut = 0;
      if (on('crops')) for (const o of route(G.filter((x) => T(x) === 'slag' || (T(x) === 'seed' && x.jobFinishTime <= t)))) { if (T(o) === 'seed') { picked++; reap.push(item('pick', { objId: o.id })); } reap.push(item('dig', { objId: o.id })); }
      if (on('workers')) {
        const desk = brainDesk(), busy = new Set(G.map((o) => o.target && o.target.id).filter(Boolean));
        for (const o of route(G.filter(fromTree))) ev.push(item('pick', { objId: o.id }));
        for (const g of route(G.filter(isWorker))) {
          for (const mat of g.materials || []) ev.push(item('pick', { objId: g.id, itemId: bare(mat) }));
          if (g.jobEndTime > t) continue;
          const own = g.target && g.target.id, c = G.filter((o) => T(o) === (T(g).startsWith('wood') ? 'woodTree' : 'stone') && o.materialCount > 0 && (o.id === own || !busy.has(o.id))).sort((a, b) => (a.id !== own) - (b.id !== own) || a.materialCount - b.materialCount)[0];
          if (c && desk.take(g)) { busy.add(c.id); sentOut++; ev.push(item('gain', { objId: g.id, extraId: c.id })); }
        }
      }
      if (reap.length || ev.length) { await take(await act([...reap, ...ev])); await restart(true); }
      if (on('crops') && alive()) {
        let budget = S.gameMoney - settings.reserve;
        const buy = [];
        const tasks = goal() === 'story' ? questCrops() : [];
        for (const o of route(G.filter((x) => T(x) === 'ground'))) { const seed = chooseSeed(budget, tasks); if (!seed) break; for (const x of tasks) if (x.seeds.has(seed.id)) x.left--; budget -= seed.buyCoins; planted++; buy.push(item('buy', { itemId: seed.id, objId: o.id, x: o.x, y: o.y })); }
        if (buy.length) { await act(buy); await restart(true); }
      }
      if (goal() === 'story' && alive()) { await storyTrip(loc, plot[loc]); if (place === loc) noteIsle(); }
      const next = G.map((o) => o.jobFinishTime || o.jobEndTime).filter((x) => x > now()), wait = next.length ? Math.min(...next) - now() : goal() === 'story' ? 12 * 36e5 : 36e5;
      isleDue.set(loc, Date.now() + Math.max(wait, 15 * MINUTE));
      if (fresh.includes(loc)) say('открыт новый остров: ' + nm(loc));
      say('остров «' + nm(loc) + '»: собрано грядок ' + picked + ', посажено ' + planted + ', рабочих отправлено ' + sentOut + (spots ? '' : ', на нём пусто'));
      await goTo(user); await restart();
    }
  }
  const BURY_REST = 315e3; // живой замер 24.12.2026: через 295 с сервер ещё отказал, через 306 с принял
  async function field() { // своя ферма: всё, что включено в настройках
    await restart();
    firstStock();
    if (on('digger')) await friendIds(); // покупка требует 30 друзей
    const t = now(), ev = [], reap = [];
    step = 'crops';
    let picked = 0;
    let refuse = goal() === 'story' ? openTasks('cancelGift').reduce((a, x) => a + x.left, 0) : 0; // «Откажись от подарков»: только от бесплатных
    if (on('takeGifts')) for (const g of S.gifts || []) ev.push({ type: 'gift', action: refuse > 0 && g.free && refuse-- ? 'cancelGift' : 'applyGift', gift: { id: g.id } });
    // ежедневный бонус: рулетка раз в сутки, когда наступило dailyBonus.playFrom (plan_daily_bonus)
    if (on('bonus') && S.dailyBonus && S.dailyBonus.playFrom != null && S.dailyBonus.playFrom <= t) { ev.push({ type: 'dailyBonus', action: 'play' }); say('ежедневный бонус'); }
    if (on('crops')) for (const o of route(G.filter((x) => T(x) === 'slag' || (T(x) === 'seed' && x.jobFinishTime <= t)))) {
      if (T(o) === 'seed') picked += reap.push(item('pick', { objId: o.id }), item('dig', { objId: o.id })) && 1;
      else reap.push(item('dig', { objId: o.id }));
    }
    if (on('crops')) for (const o of route(G.filter((x) => T(x) === 'fruitTree' && x.jobFinishTime <= t))) reap.push(item('pick', { objId: o.id })); // своё плодовое дерево: один плод за раз
    if (on('workers')) for (const o of route(G.filter(fromTree))) ev.push(item('pick', { objId: o.id })); // сундуки от срубленных деревьев и камней
    // закопать соседей-ботов в свободные слоты: каждый даёт мозг (настоящих игроков не трогаем)
    // Откопанного соседа сервер пять минут не даёт закопать снова (SERVER_TOO_FAST_BURY), поэтому на его место идёт другой
    const buried = new Set((S.burySlots || []).map((x) => x.user).filter(Boolean)), was = store.get('bury.' + user, {}), rest = Object.fromEntries(Object.entries(was.rest || {}).filter(([, until]) => until > t)), sentNow = {};
    for (const [u, at] of Object.entries(was.sent || {})) if (!buried.has(u) && at + BURY_REST > t) rest[u] = Math.max(rest[u] || 0, at + BURY_REST); // прошлый раз не лёг: сервер отказал
    const bots = Array.from({ length: 10 }, (_, i) => FV.channelid + '.' + FV.siteid + '.b' + (i + 1)).filter((u) => !buried.has(u) && !rest[u]);
    const bury = (slot) => { const u = bots.shift(); sentNow[u] = t; ev.push({ type: 'bury', action: 'bury', user: u, slot }); };
    const under = !!S.buriedBy; // игрока самого закопали: закапывать соседей сервер не даёт (SERVER_CANT_DIG_WHILE_BURIED), и лишних мозгов не будет
    if (on('bury') && under !== wasUnder) { wasUnder = under; if (under) say('вас закопал другой игрок: пока вы не откопаетесь в игре, соседей закапывать нельзя, и мозгов для рабочих меньше'); }
    if (on('bury') && !under) (S.burySlots || []).forEach((x, slot) => { if (x.enabled && !x.user && bots.length) bury(slot); });
    if (on('bury') && !under && goal() === 'story' && (S.playerStatus || {}).canBury !== false) { // места заняты своими же соседями-ботами: меняем их на отдохнувших
      const mine = (S.burySlots || []).map((x, slot) => ({ ...x, slot })).filter((x) => /\.b\d+$/.test(x.user || '')), n = Math.max(0, ...plotQuests().flatMap(undone).filter((x) => ['bury', 'digOut'].includes(x.t.type)).map((x) => x.left));
      let swapped = 0;
      for (const x of mine.slice(0, n)) {
        if (!bots.length) break; // сменить некем: пустое место отняло бы мозг у рабочих
        ev.push({ type: 'bury', action: 'digOut', user: x.user, slot: -1 }); rest[x.user] = t + BURY_REST; bury(x.slot); swapped++;
      }
      if (swapped) say('откапываю соседей и закапываю других для задания: ' + swapped);
    }
    if (on('bury')) keep('bury', { rest, sent: sentNow });
    await placeWorkers();
    const desk = brainDesk(), kitchen = on('cook') ? cooks().filter((e) => e.action !== 'start' || desk.take(G.find((o) => o.id === e.objId))) : []; // повару мозг нужнее: он зарабатывает больше
    const busy = new Set(G.map((o) => o.target && o.target.id).filter(Boolean));
    const crew = on('workers') ? route(G.filter(isWorker)) : [];
    for (const g of crew) for (const mat of g.materials || []) ev.push(item('pick', { objId: g.id, itemId: mat.slice(1) })); // сначала у всех: пока добыча не забрана, рабочий держит мозг
    for (const g of crew) {
      if (g.jobEndTime > t || (crewNow && !crewNow.has(g.id))) continue; // в «Очистке» работают только те, кто в плане
      const kind = T(g).startsWith('wood') ? 'woodTree' : 'stone', own = g.target && g.target.id;
      const c = G.filter((o) => T(o) === kind && o.materialCount > 0 && reachable(o) && (o.id === own || !busy.has(o.id)))
        .sort((a, b) => a.materialCount - b.materialCount || (a.id !== own) - (b.id !== own) || Math.hypot(a.x - g.x, a.y - g.y) - Math.hypot(b.x - g.x, b.y - g.y))[0];
      if (c && desk.take(g)) { busy.add(c.id); ev.push(item('gain', { objId: g.id, extraId: c.id })); }
    }
    if (on('workers')) ev.push(...diggers(desk));
    if (desk.waiting !== waitingBrains) { waitingBrains = desk.waiting; if (waitingBrains) say('ждут свободного мозга: ' + waitingBrains + ' (рабочие и повара остаются дома, пока мозг не освободится)'); }
    const play = games();
    if (play.length) { ev.push(...play); say('играю в бесплатные игры построек: ' + [...new Set(play.map((e) => nm(G.find((o) => o.id === e.objId).item)))].join(', ')); }
    ev.push(...kitchen);
    if (goal() === 'story') for (const x of openTasks('removeStorageItems')) { // «Используй удобрения»: на то, что ещё растёт
      const beds = G.filter((o) => T(o) === 'seed' && !o.fertilized && o.jobFinishTime > t + MINUTE), have = stock();
      for (const id of x.items) if ((IT[id] || {}).type === 'fertilizer') for (; (have[id] || 0) > 0 && x.left > 0 && beds.length; have[id]--, x.left--) ev.push(item('fertilize', { objId: beds.shift().id, itemId: id }));
    }
    if (on('collections')) for (const [id, n] of Object.entries(collectionPlan())) ev.push(item('collect', { itemId: id, count: n }));
    if (on('answer')) invited(S.gifts || []);
    if ((S.gifts || []).length && on('takeGifts')) {
      const thanks = S.gifts.filter((g) => /спасибо/i.test(g.msg || '')).length; // такие шлёт сама игра, когда хозяин забирает наш пряник
      say('принял подарков из окна подарков: ' + S.gifts.length + (thanks ? ', из них в благодарность за наш стук ' + thanks : ''));
    }
    if (reap.length) { await take(await act(reap)); await restart(); }
    tally('crops'); step = 'works';
    if (ev.length) { await take(await act(ev)); await restart(); }
    const boxes = on('workers') ? G.filter(fromTree) : []; // дерево или камень кончились только что: сундук открываем сразу
    if (boxes.length) { await take(await act(route(boxes).map((o) => item('pick', { objId: o.id })))); await restart(); }
    tally('works'); step = 'crops';

    // урожай, который сами ещё не вырастим (мухоморы, кактусы из коллекций), не продаём: он редкий и нужен для рецептов
    const crops = new Set(items.filter((i) => ((i.type === 'seed' && (i.level || 0) <= S.level) || (i.type === 'fruitTree' && G.some((o) => bare(o.item) === i.id))) && i.storageItem).map((i) => i.storageItem));
    const hold = unsold(), late = reserve(); // запас под задания: продукты для блюд, то, что попросят отдать или продать
    const dish = saleDish();
    for (const [id, n] of Object.entries(pantry(dish))) for (const h of [hold, late]) h[id] = (h[id] || 0) + n.keep;
    const lot = saleLot();
    if (lot) {
      const have = stock(), n = Math.min(...lot.parts.map((x) => Math.floor(((have[x.id] || 0) - (hold[x.id] || 0)) / x.count)));
      if (n > 0) await craftForSale(lot.w, n);
      for (const x of lot.parts) for (const h of [hold, late]) h[x.id] = (h[x.id] || 0) + x.count; // остальное копим на следующую партию
    }
    const sell = !on('sellCrops') ? [] : S.storageItems.filter((s) => crops.has(s.item) && s.count > (hold[bare(s.item)] || 0))
      .map((s) => item('sell', { itemId: bare(s.item), count: s.count - (hold[bare(s.item)] || 0) }));
    if (goal() === 'story') for (const x of openTasks('sell')) { // «Продай 30 гвоздей»; брёвна и камни только с разрешения
      const have = stock();
      for (const id of x.items) {
        const it = IT[id] || {}, n = sell.some((e) => e.itemId === id) ? 0 : Math.min(x.left, have[id] || 0);
        if (n > 0 && it.sellCoins > 0 && (on('questStones') || !['S_19', 'S_26'].includes(id))) { x.left -= n; sell.push(item('sell', { itemId: id, count: n })); say('продаю по заданию: ' + nm(id) + ' (' + n + ')'); }
      }
    }
    if (dish) { // блюдо продаём, если его не ждут задания и улучшения
      const id = bare(dish.r.result), later = !dish.into && (settings.mode === 'auto' ? (shared.mode || {}).name : settings.mode) !== 'coins' && resale(id, true); // мастерская вот-вот дорастёт: сейчас 210, а потом 800
      const n = (stock()[id] || 0) - Math.max(hold[id] || 0, partChain().dishes[id] || 0) - (later ? SAVE : 0);
      if (later && hoarded !== id) { hoarded = id; say('коплю блюдо «' + nm(id) + '»: после улучшения «' + nm(later.o.item) + '» из него выйдет «' + nm(later.id) + '», это дороже'); }
      if (n > 0 && dish.into && S.gameMoney - settings.reserve >= dish.into.coins && Math.floor(n / dish.into.from[id]) > 0) await craftForSale(dish.into, Math.floor(n / dish.into.from[id])); // остаток уйдёт в следующем круге
      else if (n > 0 && !(dish.into && n < dish.into.from[id])) { sell.push(item('sell', { itemId: id, count: n })); say('продал блюда: ' + nm(id) + ' (' + n + '), на ' + (n * IT[id].sellCoins).toLocaleString('ru') + ' монет'); }
    }
    const rescue = rescueCrops(sell, crops);
    if (rescue.length) { sell.push(...rescue); say('монет не хватает даже на семена: продаю из запаса ' + rescue.map((e) => nm(e.itemId) + ' (' + e.count + ')').join(', ')); }
    if (on('sellJunk')) {
      const old = junk();
      if (old.length) say('продаю украшения с поля: ' + old.map((o) => nm(o.item)).join(', '));
      sell.push(...old.map((o) => item('sell', { objId: o.id })));
    }
    const extra = on('sellExtra') ? spareGifts() : [];
    sell.push(...extra.map((x) => item('sell', { itemId: x.id, count: x.n })));
    if (sell.length) { await act(sell); await restart(); }
    if (extra.length) say('продал лишние подарки: ' + extra.map((x) => nm(x.id) + ' (' + x.n + ')').join(', ') + ', на ' + extra.reduce((a, x) => a + x.coins, 0).toLocaleString('ru') + ' монет');
    tally('crops'); step = 'spend';

    const packed = await repack(), freed = await makeYard(), next1 = story() && on('build') ? storyPlan().buy.filter((x) => canBuy(IT[x], S.gameMoney - settings.reserve - TILL)).slice(0, 1) : [];
    const wants = [...new Set([...(freed ? [freed] : []), ...next1, ...packed])]; // ближайшая постройка «Сюжета» тоже: новые грядки не займут её место
    let budget = S.gameMoney - settings.reserve, planted = 0;
    pickMode();
    const saving = !!shared.mode && shared.mode.name === 'coins';
    const tasks = pickTasks(), buy = [], sownNow = {};
    sowing = {};
    lean = budget < seedMoney() ? { beds: G.filter((o) => T(o) === 'ground').length, sale: 0, quest: 0 } : null;
    if (on('crops')) for (const o of route(G.filter((x) => x.item === '@GROUND' && !(yard && yard.beds.has(x.id))))) {
      const seed = chooseSeed(budget, tasks);
      if (!seed) break;
      for (const t of tasks) if (t.seeds.has(seed.id)) t.left--;
      budget -= seed.buyCoins; planted++; sownNow[seed.id] = (sownNow[seed.id] || 0) + 1;
      buy.push(item('buy', { itemId: seed.id, objId: o.id, x: o.x, y: o.y }));
    }
    const quest = activeMissions().find((q) => q.item === '@Q1_1'); // закрытое задание покупок не считает: брали бы по букету каждый круг
    const flowers = quest && on('build') && IT.D_FLOWER1 ? 3 - (((quest.tasks || {}).Q1_1_T3 || {}).count || 0) : 0;
    if (flowers > 0 && budget >= IT.D_FLOWER1.buyCoins + Math.max(300, seedMoney()) && S.level >= IT.D_FLOWER1.level) { // по одному цветку за цикл
      const spot = farSpot();
      if (spot) buy.push(item('buy', { objId: topId() + 1, itemId: 'D_FLOWER1', x: spot[0], y: spot[1] }));
    }
    let nextId = topId() + 1 + buy.filter((e) => e.itemId === 'D_FLOWER1').length;
    const placed = [], plots = G.filter((o) => ['seed', 'slag', 'ground'].includes(T(o))), size = SOC[IT.GROUND.objAnim[0]];
    // место под постройки, которых ещё нет: грядки его не занимают
    const held = [];
    for (const id of wants) { const s = plots.length && nearSpot(id, plots[0].x, plots[0].y, held); if (s) held.push({ item: '@' + id, x: s[0], y: s[1] }); } // место только что освободили под них
    const kept = freed ? held.filter((x) => bare(x.item) === freed) : [];
    placed.push(...kept); // расчищенное место никому, кроме своей постройки, не отдаём
    // новые грядки на сетке имеющихся, потом в любом свободном месте, ближайшие первыми; не больше 20 за цикл и MAX_PLOTS всего
    if (on('plots') && size) for (let n = Math.min(settings.maxPlots - plots.length, 20); n > 0 && plots.length && !buy.some((e) => e.itemId === 'D_FLOWER1'); n--) {
      const seed = chooseSeed(budget - IT.GROUND.buyCoins, tasks), at = [plots[0].x, plots[0].y, [...held, ...placed]], spot = seed && (nearSpot('GROUND', ...at, size[2]) || nearSpot('GROUND', ...at, 1));
      if (!spot) break;
      for (const t of tasks) if (t.seeds.has(seed.id)) t.left--;
      budget -= IT.GROUND.buyCoins + seed.buyCoins;
      placed.push({ item: '@GROUND', x: spot[0], y: spot[1] });
      buy.push(item('buy', { objId: nextId, itemId: 'GROUND', x: spot[0], y: spot[1] }), item('buy', { itemId: seed.id, objId: nextId++, x: spot[0], y: spot[1] }));
    }
    if (wantsTrader() && budget >= TRADER_PRICE && plots.length) {
      const spot = traderWait < Date.now() && nearSpot(TRADER, plots[0].x, plots[0].y, placed);
      if (spot) { buy.push(item('buy', { objId: nextId++, itemId: TRADER, x: spot[0], y: spot[1] })); placed.push({ item: '@' + TRADER, x: spot[0], y: spot[1] }); }
      else if (traderWait < Date.now()) { traderWait = Date.now() + 36e5; say('На Торговца монет хватает, но для него нет места 9×8 клеток: уберите что-нибудь с поля. Монеты придержу.', true); }
      budget -= TRADER_PRICE; // пока места нет, эти деньги не трогаем
    }
    if (wantsDigger() && budget >= DIGGER_PRICE && plots.length) {
      const spot = diggerWait < Date.now() && nearSpot(DIGGER, plots[0].x, plots[0].y, placed);
      if (spot) { buy.push(item('buy', { objId: nextId++, itemId: DIGGER, x: spot[0], y: spot[1] })); placed.push({ item: '@' + DIGGER, x: spot[0], y: spot[1] }); }
      else if (diggerWait < Date.now()) { diggerWait = Date.now() + 36e5; say('На Кладоискателя монет хватает, но для него нет места: уберите что-нибудь с поля. Монеты придержу.', true); }
      budget -= DIGGER_PRICE;
    }
    const purse = budget; // работник стоит тысячу, а без его брёвен и камней стоит вся стройка: нанимаем и в режиме «Монеты»
    if (saving) budget = 0; // грядки и семена окупаются за часы, остальное подождёт
    const hire = !on('hire') || buy.some((e) => e.itemId === 'D_FLOWER1') ? null : hirePlan(purse, placed, nextId);
    if (hire && !saving) budget -= IT[hire.itemId].buyCoins;
    if (hire) buy.push(hire);
    const chef = saving ? null : cookPlan(budget, hire ? [...placed, { item: '@' + hire.itemId, x: hire.x, y: hire.y }] : placed, nextId + (hire ? 1 : 0));
    if (chef) { budget -= IT[chef.itemId].buyCoins; buy.push(chef); }
    const till = seedMoney(), spare = (story() ? TILL : till) + (!chef && !saving && wantsCook(Infinity) && allowedNow('roomSC_COOK_GRAVE') ? IT.SC_COOK_GRAVE.buyCoins : 0); // повар окупается быстрее постройки: сначала копим на него
    // одно улучшение постройки за цикл, если всё есть на складе и запас под задания цел (plan_upgrade)
    const have = Object.fromEntries(S.storageItems.map((x) => [bare(x.item), x.count]));
    const asks = new Set(story() ? storyPlan().focus.filter((x) => x.asked).map((x) => x.o) : []);
    const aim = story() ? storyPlan().focus.filter((x) => x.o && !x.o.loc && !Object.keys(x.lack).length).map((x) => x.o) : [], base = aim.length ? reserve(false, false) : late; // то, что строим сейчас, берёт детали первым
    if (on('upgrade')) for (const o of [...aim, ...G.filter((x) => goal() !== 'money' && !aim.includes(x))]) { // постройки, пристани и мосты
      const hold = aim.includes(o) ? base : late, ups = (IT[bare(o.item)] || {}).upgrades || [], next = ups[o.level || 0];
      if (!next) continue;
      const need = Object.fromEntries((next.materials || []).map((m) => [bare(m.item), m.count])), coins = need.COINS || 0;
      delete need.COINS;
      if (need.CASH || coins > budget - (coins ? till : 0) - (coins && story() && !asks.has(o) ? storyPlan().due : 0) || !Object.entries(need).every(([i, n]) => (have[i] || 0) - (hold[i] || 0) >= n)) continue;
      budget -= coins;
      buy.push(item('upgrade', { objId: o.id }));
      say('улучшаю ' + nm(o.item) + ' до ' + ((o.level || 0) + 1) + '-го уровня');
      break;
    }
    const [made, left] = on('craft') ? crafts(Math.max(0, budget - till)) : [[], Math.max(0, budget - till)];
    buy.push(...made); budget = Math.min(budget, left + till);
    const taken = [hire, chef].filter(Boolean), house = !on('build') || buy.some((e) => e.itemId === 'D_FLOWER1') ? null : buildingPlan(budget - spare, [...placed.filter((x) => !kept.includes(x)), ...taken.map((e) => ({ item: '@' + e.itemId, x: e.x, y: e.y }))], nextId + taken.length);
    if (house) buy.push(house);
    if (!saving) { buy.push(...questDecor(budget - spare - (house ? IT[house.itemId].buyCoins : 0), [...placed, ...[house, hire, chef].filter(Boolean).map((e) => ({ item: '@' + e.itemId, x: e.x, y: e.y }))], nextId + taken.length + 1)); buy.push(...dress(budget - spare)); }
    // подарить со склада то, что просят задания; получатель — сосед-бот (plan_quest_gifts)
    const inStock = stock(), given = [];
    if (on('questGifts')) for (const t of [...openTasks('sendGift'), ...(goal() === 'story' ? openTasks('sendNonFreeGift') : [])]) if (t.items.length === 1) {
      const n = Math.min(t.left, inStock[t.items[0]] || 0), who = n > 0 ? await wishers(t.items[0]) : [];
      for (let k = 0; k < n; k++) buy.push({ type: 'gift', action: 'sendGift', gift: { item: '@' + t.items[0], count: 1, user: who[k] || FV.channelid + '.' + FV.siteid + '.b1', msg: '' } });
      if (n > 0) given.push([t.items[0], inStock[t.items[0]], n, who.length]);
    }
    if (on('questGifts') && goal() === 'story') for (const t of openTasks('sendGift')) if (!t.items.length) {
      const hold = reserve(false), crops = [...new Set(seeds().map((i) => bare(i.storageItem || '')))].filter((i) => (IT[i] || {}).gift && IT[i].sellCoins > 0 && !HUMAN_KEEP[i]).sort((a, b) => IT[a].sellCoins - IT[b].sellCoins);
      let left = t.left;
      for (const id of crops) {
        const n = Math.min(left, (inStock[id] || 0) - (hold[id] || 0) - given.filter((g) => g[0] === id).reduce((a, g) => a + g[2], 0));
        if (n <= 0) continue;
        const who = await wishers(id);
        for (let k = 0; k < n; k++) buy.push({ type: 'gift', action: 'sendGift', gift: { item: '@' + id, count: 1, user: who[k] || FV.channelid + '.' + FV.siteid + '.b1', msg: '' } });
        given.push([id, inStock[id], n, who.length]); left -= n;
        if (!left) break;
      }
    }
    if (buy.length) { await act(buy); await restart(); }
    tally('spend'); step = '';
    for (const [id, had, n, friendly] of given) { // друзья подарка не получили (сервер отказал) — дальше только соседу-боту
      if (friendly && (stock()[id] || 0) >= had) giftsRefused = true; else say('подарил по заданию: ' + nm(id) + ' (' + n + ')' + (friendly ? ', тем, кто просил' : ''));
    }
    if (picked) say('собрано грядок: ' + picked);
    const empty = G.filter((o) => o.item === '@GROUND').length;
    keep('seeds', seeds().filter((i) => canBuy(i, Infinity) && i.harvestTime > 0).sort((a, b) => a.harvestTime - b.harvestTime).map((i) => ({ id: i.id, name: i.name, hours: i.harvestTime / 3600, coins: i.buyCoins, gain: ((IT[bare(i.storageItem)] || {}).sellCoins || 0) - i.buyCoins, xp: (i.xp || 0) + 1 })));
    if (sowWish() !== 'auto' && on('crops')) {
      if (empty && empty !== idle) say(settings.sow === 'wait' ? 'свободных грядок: ' + empty + ', жду, что вы выберете посадить' : 'осталось незасеянных грядок: ' + empty + ', на «' + nm(settings.sow) + '» не хватает монет');
      idle = empty;
    }
    keep('empty', empty);
    if (goal() === 'crops') {
      if (empty && empty !== idle) say('свободных грядок: ' + empty + ', ' + (!cropPlan(user).list.length ? 'выберите растения под целью на главной вкладке' : 'план выполнен или на семена не хватает монет'));
      idle = empty;
    }
    refusalNote(); farmNote(); goalNote();
    if (goal() === 'crops' && planted) { const done = store.get('grown.' + user, {}); for (const [id, n] of Object.entries(sownNow)) done[id] = (done[id] || 0) + n; keep('grown', done); }
    if (planted) say('посажено: ' + Object.entries(sownNow).map(([id, n]) => nm(id) + ' (' + n + ')').join(', '));
    if (buy.some((e) => e.itemId === TRADER)) {
      if (hasTrader()) say('куплен Торговец'); else { traderWait = Date.now() + 6 * 36e5; say('Торговца купить не удалось: сервер не принял покупку. Попробую через 6 часов.', true); }
    }
    if (buy.some((e) => e.itemId === DIGGER)) {
      if (hasDigger()) say('куплен Кладоискатель'); else { diggerWait = Date.now() + 6 * 36e5; say('Кладоискателя купить не удалось: сервер не принял покупку. Попробую через 6 часов.', true); }
    }
    const beds = placed.filter((o) => o.item === '@GROUND').length;
    if (beds) say('новых грядок: ' + beds);
    if (hire) say('нанял: ' + nm(hire.itemId));
    if (chef) say('купил поваров за ' + IT[chef.itemId].buyCoins.toLocaleString('ru') + ' монет');
    if (on('wishlist')) await wishlist();
  }

  let friends = null, friendsDay = '';
  async function friendIds() { // друзья со страницы профиля: у каждого форма «Удалить»; раз в игровые сутки
    if (friends && friendsDay === mskDay()) return friends;
    const d = await page('/profile?tab=friends');
    const had = store.get('friendCount.' + user, 0);
    friends = [...new Set([...d.querySelectorAll('form[action^="/profile/friends/remove"] input[name=id]')].map((f) => f.value))];
    if (had && friends.length > had) say('новых друзей: ' + (friends.length - had) + ', всего ' + friends.length);
    if (friends.length !== had) keep('friendCount', friends.length);
    friendsDay = mskDay();
    return friends;
  }
  // Дружба идёт своим потоком, не дожидаясь игровых кругов. Время следующей заявки хранится в браузере,
  // поэтому предел (настройка invitePace, обычно 9 в минуту) общий для вкладок и переживает перезагрузку.
  const FIRST_PAGE = '/players?sort=id';
  // Аккуратный режим не занимается друзьями одновременно с игрой: только в паузе между кругами и если с сайтом всё в порядке.
  const calmTurn = async () => { while (alive() && settings.careful && (!shared.nextAt || shared.trouble)) await nap(1000, 'friends'); };
  let sending = false; // заявка уходит прямо сейчас: страницу не обновлять
  async function sendForm(f) { // null: просят остановиться, ничего не отправлено
    while (alive() && store.get('friendNext', 0) > Date.now()) await nap(Math.min(store.get('friendNext', 0) - Date.now(), 18e5) + 20, 'friends');
    if (!alive()) return null;
    await calmTurn();
    if (!alive()) return null;
    store.set('friendNext', Date.now() + Math.ceil(60e3 / (settings.careful ? Math.min(settings.invitePace, 8) : settings.invitePace)));
    const body = new URLSearchParams(), answer = f.getAttribute('action').includes('/answer');
    for (const i of f.querySelectorAll('input[name]')) body.append(i.name, i.value);
    if (answer) body.set('accept', '1');
    let text;
    sending = true;
    try { text = await (await request(f.getAttribute('action'), { method: 'POST', body })).text(); } finally { sending = false; }
    if (/Слишком часто/i.test(text)) { // просьба сайта: ждём с запасом и не торопимся
      store.set('friendNext', Date.now() + (settings.careful ? 60 : 2) * MINUTE);
      say('друзья: сайт просит реже, жду ' + (settings.careful ? 'час' : 'две минуты'));
      return null;
    }
    return answer || text.includes('Заявка в друзья отправлена');
  }
  async function friendFlow() {
    const idOf = (f) => (f.querySelector('input[name=id]') || {}).value;
    const total = { asked: 0, accepted: 0 };
    let flops = 0, refused = 0, fresh = 0; // flops: ошибки подряд; refused: отказы сайта подряд; когда последний раз смотрели новичков
    while (alive()) {
      let pause = 6e4;
      const before = total.asked + total.accepted;
      try {
        if (shared.trouble === 'login' || !user) { await nap(5000, 'friends'); continue; } // сначала должна открыться игра
        await calmTurn();
        if (!alive()) break;
        if (settings.accept) {
          for (const f of (await page('/profile?tab=friends')).querySelectorAll('form[action^="/profile/friends/answer"]')) if (settings.accept && (await sendForm(f))) { total.accepted++; friendsDay = ''; }
          pause = 3e5;
        }
        if (settings.invite && alive() && store.get('friendPause', 0) < Date.now()) {
          friendsDay = ''; // кто-то мог принять нашу заявку: перечитать друзей к следующему кругу
          pause = 5000;
          const news = Date.now() - fresh > 2 * 36e5; // раз в два часа первыми зовём только что зарегистрировавшихся
          if (news) fresh = Date.now();
          const d = await page(news ? '/players?sort=id-desc' : playersUrl);
          // раз в два часа ещё и те, кто пишет в Беседку: это активные игроки
          const lively = news ? [...(await page('/besedka')).querySelectorAll('form[action^="/besedka/friend"]')] : [];
          for (const f of [...lively, ...d.querySelectorAll('form[action^="/profile/friends/add"]')]) {
            if (!alive() || !settings.invite || refused >= 3) break;
            if (asked.has(idOf(f))) continue; // второй раз не зовём: человек мог отказать
            const ok = await sendForm(f);
            if (ok === null) break;
            if (!ok) { refused++; continue; }
            asked.add(idOf(f)); keep('asked', [...asked]); refused = 0; total.asked++;
          }
          if (refused >= 3) { // похоже на предел сайта
            refused = 0; pause = 6e4;
            store.set('friendPause', Date.now() + 18e5);
            say('друзья: сайт не принимает заявки, пауза 30 минут');
          } else if (!news && alive() && settings.invite) {
            const next = [...d.querySelectorAll('a')].find((a) => a.textContent.trim().startsWith('Дальше')), href = next ? next.getAttribute('href') : '';
            playersUrl = href.startsWith('/players') ? href : FIRST_PAGE;
            keep('players', playersUrl);
            if (!next) pause = 9e5; // список пройден: новички появятся позже
          }
        }
        if (total.asked + total.accepted > before) say('друзья: за сеанс отправлено заявок ' + total.asked + (total.accepted ? ', одобрено входящих ' + total.accepted : '') + (friends ? '; друзей сейчас ' + friends.length : ''));
      flops = 0;
      } catch (e) {
        if (e.kind === 'halt') break;
        flops++;
        say('друзья: ' + e.message, true);
        pause = settings.careful ? Math.min(flops, 8) * 18e5 : 3e5;
      }
      if (alive()) await nap(pause, 'friends');
    }
  }
  // Книга гостей: кто, когда и чем стучал в наши постройки. Хранится в браузере.
  // имена и желания игроков: players/getInfo отдаёт карточки пачкой
  const cards = async (ids) => { const out = []; for (let i = 0; i < ids.length; i += 100) out.push(...(await act([{ type: 'players', action: 'getInfo', players: ids.slice(i, i + 100) }])).flatMap((e) => e.players || [])); return new Map(out.map((p) => [p.id, p])); };
  let giftsRefused = false, wishes = { at: 0, by: new Map() };
  async function wishers(id) { // друзья, у которых эта вещь в списке желаний
    if (giftsRefused || !(IT[id] || {}).gift) return [];
    if (Date.now() - wishes.at > 36e5) {
      const prefix = FV.channelid + '.' + FV.siteid + '.', who = await cards((await friendIds()).map((u) => prefix + u));
      wishes = { at: Date.now(), by: new Map([...who].map(([u, p]) => [u, ((p.liteGameState || {}).wishlist || []).filter(Boolean).map(bare)])) };
    }
    return [...wishes.by].filter(([, list]) => list.includes(id)).map(([u]) => u).sort((a, b) => ((guestBook[b] || {}).last || 0) - ((guestBook[a] || {}).last || 0)); // сначала те, кто ходит к нам
  }
  // Гости у нас: записать в книгу, принять подарки (дворцы: trick, ёлки: applyNewYearGift), улучшить дворец.
  async function hostGuests() {
    if (!on('host')) return;
    const g = guests(), came = (g.came = g.came || []), b = guestBook, ev = [], met = [];
    const mates = G.some((o) => T(o) === 'thanksgivingTable' && (o.users || []).length) ? new Set(await friendIds()) : null;
    for (const o of G) {
      const type = T(o), list = (o.users || []).filter((u) => u.id && u.id !== user);
      if (!['halloweenTower', 'newYearTree', 'thanksgivingTable'].includes(type)) continue;
      if (type === 'thanksgivingTable' && !list.every((u) => mates.has(u.id.split('.').pop()))) continue; // бывших друзей игра из списка убирает сама, номера сдвигаются
      for (const u of list) {
        const pack = IT[bare(u.itemId || '')] || {}, count = (u.gift || {}).count || pack.count || 1, paid = (pack.buyCash || 0) > 0 || count > 1;
        const r = (b[u.id] = b[u.id] || { name: '', days: {}, free: 0, paid: 0, gifts: 0, cash: 0 });
        r.days[g.day] = (r.days[g.day] || 0) + 1; r[paid ? 'paid' : 'free']++; r.gifts += count; r.cash += pack.buyCash || 0;
        r.last = Date.now(); r.where = nm(o.item);
        // под ёлкой виден только подарок, а не набор: цену узнаём по набору с тем же числом
        const set = pack.id ? pack : (IT[bare(o.item)].gifts || []).map((x) => IT[bare(x)] || {}).find((x) => count > 1 && x.count === count && x.item === (u.gift || {}).item) || {};
        if (!pack.id) r.cash += set.buyCash || 0;
        r.log = [...(r.log || []), { t: Date.now(), at: nm(o.item), id: o.id, gift: set.name || nm((u.gift || {}).item || u.itemId || ''), n: count, cash: set.buyCash || 0 }].slice(-10); // куда и что оставил
        met.push(u.id);
        if (!came.includes(u.id)) came.push(u.id);
        ev.push(type === 'halloweenTower' ? item('trick', { objId: o.id, extraId: u.id, itemId: u.itemId }) : { type, action: type === 'newYearTree' ? 'applyNewYearGift' : 'applyThanksgivingGift', objId: o.id, index: 0 }); // после приёма список сдвигается, поэтому всегда первый
      }
    }
    if (ev.length) {
      saveBook(); saveGuests(); // сначала запись: после приёма гость из списка пропадает
      const who = await cards([...new Set(met)]);
      for (const [id, p] of who) if (b[id]) { b[id].name = p.name || p.short_name || b[id].name; b[id].level = p.level; }
      saveBook();
      await take(await act(ev));
      await restart();
      say('гости: ' + [...new Set(met)].map((u) => b[u].name || 'игрок').join(', ') + '; принято подарков ' + ev.length);
    }
    // уровень дворца стоит tts[уровень] пряников со склада
    if (on('palace')) for (const o of G.filter((x) => T(x) === 'halloweenTower')) {
      const it = IT[bare(o.item)], price = (it.tts || [])[o.level || 0], has = (S.storageItems.find((x) => x.item === it.material) || {}).count || 0;
      if (!price || has < price) continue;
      await take(await act([item('upgrade', { objId: o.id })]));
      await restart();
      const later = G.find((x) => x.id === o.id) || {};
      say((later.level || 0) > (o.level || 0) ? nm(o.item) + ': уровень ' + later.level : nm(o.item) + ': сервер не принял улучшение');
    }
  }
  function streak(days) { // сколько игровых дней подряд ходит: до сегодня или до вчера
    const day = (n) => new Date(Date.now() + 3 * 36e5 - n * 864e5).toISOString().slice(0, 10);
    let n = 0;
    for (let i = days[day(0)] ? 0 : 1; days[day(i)]; i++) n++;
    return n;
  }
  // книга гостей по важности: сначала потратившие зомбаксы, потом те, кто ходит чаще
  const bookRows = (book) => Object.entries(book).map(([id, r]) => ({ id: id.split('.').pop(), ...r, visits: r.free + r.paid, dayCount: Object.keys(r.days).length, streak: streak(r.days) })).sort((x, y) => y.cash - x.cash || y.paid - x.paid || y.dayCount - x.dayCount || y.gifts - x.gifts);
  // Бесплатный подарок каждому другу раз в сутки: то, что он сам просит в желаниях, иначе «Мир».
  async function wishGifts() {
    if (!on('freeGifts')) return 0;
    await friendIds();
    const all = ((IT.FREE_GIFTS || {}).freeGifts || []), t = Date.now(), prefix = user.split('.').slice(0, 2).join('.') + '.';
    const ok = all.filter((g) => (g.level || 0) <= S.level && !g.mission && (!g.startDate || +g.startDate < t) && (!g.endDate || +g.endDate > t));
    const sent = (S.freeGiftUsers || []).filter((g) => g.blockedUntil > now()), blocked = new Set(sent.map((g) => g.user));
    const left = Object.fromEntries(ok.map((g) => [bare(g.item), (g.limit || 1e9) - sent.filter((x) => x.item === g.item).length]));
    const plain = ok.filter((g) => !g.limit && !g.startDate && !g.endDate).map((g) => bare(g.item)), usual = plain.includes('CR_44') ? 'CR_44' : plain[0];
    const todo = [...new Set([...Array.from({ length: 10 }, (_, i) => 'b' + (i + 1)), ...friends].map((u) => prefix + u))].filter((u) => !blocked.has(u));
    if (!usual || !todo.length) return 0;
    const who = await cards(todo.filter((u) => !/\.b\d+$/.test(u))), packs = {};
    let pleased = 0;
    for (const u of todo) {
      const wish = [...(requests.gifts[u.split('.').pop()] || []), ...(((who.get(u) || {}).liteGameState || {}).wishlist || []).filter(Boolean).map((x) => bare(x))];
      const hit = wish.filter((x) => left[x] > 0).sort((x, y) => left[x] - left[y])[0]; // редкое (шишки по лимиту) первым
      if (hit) { left[hit]--; pleased++; }
      (packs[hit || usual] = packs[hit || usual] || []).push(u);
    }
    const msg = settings.giftMsg;
    const ev = [];
    for (const [itemId, users] of Object.entries(packs)) for (let i = 0; i < users.length; i += 20) ev.push({ type: 'gifts', action: 'sendFreeGifts', itemId, userIds: users.slice(i, i + 20), msg });
    await act(ev);
    await restart();
    say('подарки: ' + todo.length + ', по желаниям ' + pleased);
    return todo.length;
  }
  // Стук. Сервер принимает в сутки не больше 100 бесплатных наборов каждого вида и 150 пряников под ёлки (newYear.dayLimit), а что уже
  // подарено, перечисляет в состоянии. Запись пропала из списка — туда снова можно стучать.
  const LIMIT = { kind: 100, tree: 150 }, PIT = 'MONSTER_PIT_1_INSTRUMENT_PACK_DEFAULT'; // бесплатная лопатка для ямы, раз в день у каждого
  // Запас для ответа тем, кто постучит к нам позже: столько, сколько гостей бывает за день (по книге гостей), но не меньше 15.
  function reserved() {
    if (!on('answer')) return 0; // в ответ не ходим — и беречь подарки не для кого
    const days = {};
    for (const r of Object.values(guestBook)) for (const d of Object.keys(r.days || {})) days[d] = (days[d] || 0) + 1;
    const usual = Math.max(0, ...Object.entries(days).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, 3).map(([, n]) => n));
    return Math.min(70, Math.max(15, usual - (guests().came || []).length));
  }
  let spent = {}, posts = null; // подарено после последнего restart(); праздничные постройки друзей
  let accepted = 0; // сколько подарков сервер засчитал между двумя последними restart()
  const refused = () => store.get('refused.' + user, {}); // вид подарка → до какого времени сервер его не принимает; переживает обновление страницы
  const packOf = (it) => (items.find((i) => i.type === 'bellBox' && i.item && i.item === it.material && isFree(i)) || {}).id;
  const givenOf = (kind) => (kind === 'pit' ? (S.remoteMonsterPit || []).length : kind === 'tree' ? (S.remoteNewYear || []).length : (S.remoteTrickTreating || []).filter((e) => bare(e.item) === kind).length);
  const quota = (kind, spare = 0) => ((refused()[kind] || 0) > Date.now() ? 0 : (kind === 'tree' ? LIMIT.tree : LIMIT.kind) - givenOf(kind) - (spent[kind] || 0) - spare);
  const gave = (u, kind, id) => (kind === 'pit' ? (S.remoteMonsterPit || []).some((e) => e.user === u) : kind === 'tree' ? (S.remoteNewYear || []).some((e) => e.user === u && String(e.treeId) === String(id)) : (S.remoteTrickTreating || []).some((e) => e.user === u && bare(e.item) === kind));
  // Праздник кончился — постройка закрыта: так решает и клиент (class_122, transformationDate).
  const closedAt = (it) => (+it.transformationDate > 0 && +it.transformationDate <= Date.now() ? +it.transformationDate : 0);
  const date = (t) => new Date(t).toLocaleDateString('ru');
  // Точная причина, почему quota() не даёт места. Сама ничего не решает.
  function whyNot(kind, spare = 0) {
    const max = kind === 'tree' ? LIMIT.tree : LIMIT.kind, had = givenOf(kind), sentNow = spent[kind] || 0, until = refused()[kind] || 0;
    if (had + sentNow >= max) return 'суточный лимит исчерпан, сервер засчитал ' + had + ' из ' + max + (sentNow ? ', ещё ' + sentNow + ' отправлено' : '');
    if (until > Date.now()) {
      const ends = items.filter((i) => i.type === 'halloweenTower' && packOf(i) === kind).map(closedAt);
      if (ends.length && ends.every(Boolean)) return 'праздник кончился ' + date(Math.max(...ends)) + ', постройка закрыта';
      return 'это не лимит (засчитано ' + had + ' из ' + max + '): сервер не засчитал прошлый подарок, повтор после ' + new Date(until).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
    }
    return spare && had + sentNow + spare >= max ? 'последние ' + (max - had - sentNow) + ' берегу для ответа гостям' : '';
  }
  const kindName = (kind) => (kind === 'tree' ? 'Пряник под обычную ёлку' : kind === 'pit' ? 'Лопатка для ямы' : nm(kind));
  // Что мешает оставить подарок у этого друга: список [вид, причина]. Пусто — подарок уже там или ничто не мешает.
  function obstacles(u) {
    if (goal() === 'guests') return ((tourLog().by[u] || {}).rows || []).filter((r) => r.res === 'skip' || r.res === 'no').map((r) => [r.gift || r.at, r.why]);
    const p = postBook()[u] || { k: [], t: [], again: 0 }, out = [], spare = (guestBook[u] || {}).last > Date.now() - 7 * 864e5 ? 0 : reserved();
    for (const kind of p.k) if (!gave(u, kind) && quota(kind, spare) <= 0) out.push([kindName(kind), whyNot(kind, spare)]);
    const left = p.t.filter((id) => !gave(u, 'tree', id));
    if (left.length && quota('tree') <= 0) out.push([kindName('tree'), whyNot('tree')]);
    else if (left.length && p.again > Date.now()) out.push([kindName('tree'), p.full && p.ours ? 'мест нет или прежний подарок ещё не забрали' : p.ours ? 'прежний подарок ещё не забрали' : 'под ёлкой нет свободных мест']);
    return out;
  }
  const treatedToday = (u) => [S.remoteTrickTreating, S.remoteNewYear, S.remoteMonsterPit, S.remoteThanksgiving].some((l) => (l || []).some((e) => e.user === u));
  const told = {}; // что уже сказано в журнале: одно и то же не повторяем

  // ---------------------------------------------------------------- цель «Ходить в гости»

  // Один проход по всем друзьям, от старшего уровня к младшему, только ивентовые постройки. Обычные ёлки (newYearTree) здесь не
  // участвуют совсем: ни в отборе друзей, ни в лимитах. У каждого подарка свой лимит: кончился один, остальные раздаём дальше.
  const spruces = () => goal() !== 'guests';
  const tableMax = () => (IT.thanksgivingDay || {}).dayLimit || 100, cones = () => (S.remoteValentineCollect = S.remoteValentineCollect || []);
  let kindsMemo = {};
  const eventKinds = () => { // бесплатные наборы для башен, у которых праздник ещё идёт
    if (kindsMemo.of !== items || kindsMemo.day !== mskDay()) kindsMemo = { of: items, day: mskDay(), list: [...new Set(items.filter((i) => i.type === 'halloweenTower' && !closedAt(i)).map(packOf).filter(Boolean))] };
    return kindsMemo.list;
  };
  const tableOpen = (it) => it.type === 'thanksgivingTable' && !(+it.endEventDate < Date.now());
  const room = { // сколько ещё можно по данным сервера
    tower: (pack) => (muted.has('remoteTrickTreating') ? 0 : quota(pack)),
    cone: () => (muted.has('remoteValentineCollect') ? 0 : FEST.trees - cones().length),
    table: () => (muted.has('remoteThanksgiving') ? 0 : tableMax() - (S.remoteThanksgiving || []).length),
  };
  const anyRoom = () => eventKinds().some((k) => room.tower(k) > 0) || (items.some((i) => i.type === 'valentineTower') && room.cone() > 0) || (items.some(tableOpen) && room.table() > 0);
  let tourMemo = null; // журнал обхода за игровые сутки: { day, at, by: { друг: { n: ник, l: уровень, t, rows, err, fail } } }. Только в этом браузере, в отчёты не входит: там ники
  const tourLog = () => {
    if (!tourMemo || tourMemo.user !== user || tourMemo.day !== mskDay()) { const old = store.get('tour.' + user, null); tourMemo = old && old.day === mskDay() ? { ...old, user } : { user, day: mskDay(), at: 0, by: {} }; }
    return tourMemo;
  };
  function saveTour() {
    const t = tourLog(), all = Object.values(t.by), has = (...res) => all.filter((e) => e.rows.some((r) => res.includes(r.res))).length;
    t.at = Date.now(); keep('tour', t);
    keep('tourSum', { day: t.day, at: t.at, all: all.length, got: has('ok', 'have'), none: all.filter((e) => !e.err && !e.rows.length).length }); // для панели: журнал большой, читать его при каждой перерисовке незачем
  }

  // Что сделать на этой ферме и что записать. res: sent — отправлено, ok — сервер засчитал, no — не засчитал, have — уже было, skip — нельзя.
  function eventGifts(u, objects) {
    const ev = [], rows = [], used = new Set();
    for (const o of objects) {
      const it = IT[bare(o.item)] || {}, row = { at: nm(o.item), id: bare(o.item), obj: o.id };
      const put = (res, why, extra) => { rows.push({ ...row, ...extra, res, why }); return res === 'sent'; };
      if (it.type === 'halloweenTower') {
        const packs = items.filter((i) => i.type === 'bellBox' && i.item && i.item === it.material && isFree(i)).map((i) => i.id);
        const pack = packs.find((k) => !used.has(k) && !gave(u, k) && quota(k) > 0) || packs[0], what = { kind: 'tower', pack, gift: pack && nm(pack), lim: pack && [givenOf(pack) + (spent[pack] || 0), LIMIT.kind] };
        if (closedAt(it)) put('skip', 'праздник кончился ' + date(closedAt(it)) + ', постройка закрыта', { gift: '' });
        else if (!pack) put('skip', 'бесплатного подарка для неё нет', { gift: '' });
        else if (used.has(pack)) put('have', 'этому игроку такой подарок уже положен в другую постройку', what);
        else if (gave(u, pack)) { used.add(pack); put('have', 'уже оставлен этому игроку', what); }
        else if (quota(pack) <= 0) put('skip', whyNot(pack), { ...what, wait: true });
        else if (put('sent', '', what)) { used.add(pack); spent[pack] = (spent[pack] || 0) + 1; ev.push(item('remoteTrickTreating', { objId: o.id, itemId: pack })); }
      } else if (it.type === 'valentineTower') { // Чудо-ель: подарков не берёт, сама даёт другу материал
        const was = cones().find((e) => e.user === u), what = { kind: 'cone', pack: bare(it.material || ''), gift: it.material ? nm(it.material).replace(/\*/g, '') : 'материал', lim: [cones().length, FEST.trees] };
        if (was && !(was.count > 0)) put('have', 'у этого игрока уже собрано', what);
        else if (!(o.count > 0)) put('skip', 'на ней сейчас ничего нет: ' + (o.count === 0 ? 'сервер сообщил 0' : 'сервер не сообщил количество'), what);
        else if (cones().length >= FEST.trees) put('skip', 'лимит сборов исчерпан, сервер засчитал ' + cones().length + ' из ' + FEST.trees, { ...what, wait: true });
        else if (put('sent', '', what)) { if (was) was.count--; else cones().push({ user: u, count: 0 }); ev.push(item('remoteValentineCollect', { objId: o.id })); }
      } else if (it.type === 'thanksgivingTable') {
        const box = (it.gifts || []).map(bare).find((id) => isFree(IT[id])), tables = (S.remoteThanksgiving = S.remoteThanksgiving || []);
        const what = { kind: 'table', pack: box, gift: box && nm(box), lim: [tables.length, tableMax()] };
        if (!tableOpen(it)) put('skip', 'праздник кончился ' + date(+it.endEventDate), { gift: '' });
        else if (!box) put('skip', 'бесплатного подарка для него нет', { gift: '' });
        else if (tables.some((e) => e.user === u)) put('have', 'уже оставлен этому игроку', what);
        else if ((o.usedPlatesCount || 0) >= (o.platesCount || it.platesCount || 0)) put('skip', 'все места заняты', what);
        else if (tables.length >= tableMax()) put('skip', 'суточный лимит исчерпан, сервер засчитал ' + tables.length + ' из ' + tableMax(), { ...what, wait: true });
        else if (put('sent', '', what)) { tables.push({ user: u }); ev.push(item('remoteThanksgiving', { objId: o.id, itemId: box })); }
      }
    }
    const kinds = [...new Set(rows.filter((r) => r.kind === 'tower').map((r) => r.pack))], old = postBook()[u];
    if (kinds.length || old) { postBook()[u] = { ...(old || { t: [], again: 0 }), k: [...new Set([...((old || {}).k || []), ...kinds])] }; keep('posts', postBook()); }
    return { ev, rows };
  }
  // Идти ли к другу: ещё не были, ферма не открылась (до трёх попыток) или лимит, на котором остановились, снова свободен.
  function wantsVisit(u) {
    const e = tourLog().by[u];
    if (!e) return true;
    if (e.err) return e.fail < 3;
    return e.rows.some((r) => r.pack && (r.kind !== 'tower' || !gave(u, r.pack)) && ((r.res === 'skip' && r.wait) || (r.res === 'no' && r.kind === 'tower' && (r.tries || 0) < 3)) && room[r.kind](r.pack) > 0);
  }
  // Сервер про лишний подарок молчит, поэтому «отправлено» — ещё не «оставлено». Ответ даёт только свежее состояние.
  const checkEach = () => (settings.careful ? 20 : 40); // после скольких подарков спрашиваем сервер, засчитаны ли они
  async function confirmGifts(sent) {
    if (!sent.length) return [0, 0];
    await goTo(user); await restart();
    return settleGifts(sent);
  }
  function settleGifts(sent) { // S должно быть свежим
    let ok = 0;
    for (const { u, r } of sent) {
      const there = r.kind === 'tower' ? gave(u, r.pack) : (r.kind === 'cone' ? cones() : S.remoteThanksgiving || []).some((e) => e.user === u);
      r.res = there ? 'ok' : 'no'; r.tries = (r.tries || 0) + 1;
      r.why = there ? '' : 'сервер не засчитал' + (r.srv ? ', ответ ' + r.srv : ' и причину не сообщил') + (r.kind === 'tower' ? ' (засчитано ' + givenOf(r.pack) + ' из ' + LIMIT.kind + ')' : '');
      if (there) ok++;
    }
    const n = sent.length;
    sent.length = 0; saveTour(); goalNote();
    if (touring()) replyMarks(); // список «кто стучал» под целью растёт на ходу
    return [ok, n];
  }
  async function eventWalk() {
    if (!on('visits') || !on('treats')) return 0;
    const prefix = user.split('.').slice(0, 2).join('.') + '.', all = (await friendIds()).map((id) => prefix + id), level = await levelOf(all);
    all.sort((a, b) => level(b) - level(a));
    // прошлый обход могли прервать (игру открыли в другом окне) до ответа сервера: сверяем то, что тогда отправили
    const stale = Object.entries(tourLog().by).flatMap(([u, e]) => e.rows.filter((r) => r.res === 'sent').map((r) => ({ u, r })));
    if (stale.length) settleGifts(stale);
    const todo = all.filter(wantsVisit), sent = [], sum = [0, 0];
    let seen = 0, dry = false, vain = false;
    const confirm = async () => { const [ok, n] = await confirmGifts(sent); sum[0] += ok; sum[1] += n; if (settings.careful && n >= 10 && !ok) vain = true; };
    try {
      for (const u of todo) {
        if (!alive()) break;
        if (vain) { say('сервер не засчитал ни одного из последних подарков: прекращаю раздачу до следующего обхода', true); break; }
        if (!anyRoom()) { // может, сервер засчитал не всё: сверимся, прежде чем останавливаться
          await confirm();
          if (!anyRoom()) { dry = true; break; }
        }
        if (!wantsVisit(u)) continue; // лимит кончился по дороге
        doing('Обходит ивентовые постройки друзей: ' + ++seen + ' из ' + todo.length);
        const by = tourLog().by, old = by[u] || {}, e = { n: levels.names.get(u) || '', l: level(u), t: Date.now(), rows: old.rows || [] };
        const lost = (why) => { by[u] = { ...e, err: why, fail: (old.fail || 0) + 1 }; };
        let v;
        try { v = (await goTo(u)).find((x) => x.type === 'gameState' && x.gameObjects); } catch (x) { lost('ошибка запроса: ' + x.message); throw x; }
        if (!v) { lost('сервер не прислал ферму'); continue; }
        const { ev, rows } = eventGifts(u, v.gameObjects);
        e.rows = rows.map((r) => { const was = (old.rows || []).find((x) => x.obj === r.obj && x.pack === r.pack); return !was ? r : was.res === 'ok' && r.res === 'have' ? was : { ...r, ...(was.tries ? { tries: was.tries } : {}) }; });
        by[u] = e;
        if (ev.length) {
          const mine = e.rows.filter((r) => r.res === 'sent');
          const got = await act(ev), codes = [...new Set(got.filter((x) => x && x.type === 'alert' && /^SERVER_[A-Z_]+$/.test(x.msg)).map((x) => x.msg))];
          if (codes.length) for (const r of mine) r.srv = codes.join(', ');
          mine.forEach((r, i) => { if (went.has(ev[i])) sent.push({ u, r }); else Object.assign(r, { res: 'skip', wait: true, why: muted.has(ev[i].action) ? 'не отправлял: сервер уже несколько раз отказал' : 'не успел: обход остановили' }); });
          await take(got);
          goalNote();
        }
        if (sent.length >= checkEach()) await confirm();
        if (seen % 10 === 0) saveTour();
      }
      await confirm();
    } finally { tourLog().dry = dry; saveTour(); }
    await goTo(user);
    walkLeft = !alive() || (!vain && anyRoom() && all.some(wantsVisit)); // кто-то не открылся или подарок не засчитан: вернёмся через несколько минут
    tourNews(all, seen, sum, dry);
    return sum[0];
  }
  function tourNews(all, seen, [ok, n], dry) { // в общий журнал — без ников: он уходит в отчёты
    const by = tourLog().by, left = all.filter((u) => !by[u]).length, why = new Map();
    for (const u of all) for (const [name, text] of [...new Map(obstacles(u).map(([a, b]) => [a + ': ' + b, [a, b]])).values()]) { const k = name + ': ' + text.replace(/, ещё \d+ отправлено/, ', остальные отправлены, но ещё не подтверждены'); why.set(k, (why.get(k) || 0) + 1); }
    if (seen) say('ивентовые постройки: обошёл друзей ' + seen + (left ? ', осталось ' + left : '') + (n ? ', сервер засчитал ' + ok + ' из ' + n : ', новых подарков нет'));
    const text = (dry ? 'обход остановлен, свободных ивентовых подарков нет: ' + [...eventKinds().map((k) => nm(k) + ' — ' + whyNot(k)), room.cone() > 0 ? '' : 'сбор с Чудо-ели — ' + cones().length + ' из ' + FEST.trees].filter(Boolean).join('; ') + '. Продолжу в следующий обход. ' : '')
      + (why.size ? 'пропущено: ' + [...why].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, c]) => k + ' (друзей: ' + c + ')').join('; ') : '');
    if (text && told.tour !== text) say(text);
    told.tour = text;
  }
  // Ответили ли мы гостю сегодня, и если нет — почему.
  function replyTo(u) {
    const today = guests(), stuck = obstacles(u);
    if (treatedToday(u)) {
      const what = goal() === 'guests' ? [...new Set(((tourLog().by[u] || {}).rows || []).filter((r) => r.kind !== 'cone' && (r.res === 'ok' || r.res === 'have') && r.gift).map((r) => r.gift))] : [];
      return [true, 'наш подарок у него' + (what.length ? ': ' + what.join(', ') : '')];
    }
    if (friends && !friends.includes(u.split('.').pop())) return [false, 'его нет в друзьях'];
    if (stuck.length) return [false, stuck.map(([name, why]) => name + ': ' + why).join('; ')];
    if (goal() === 'guests') {
      const e = tourLog().by[u];
      return [false, !e ? (tourLog().dry ? 'суточный лимит исчерпан раньше, чем до него дошла очередь' : 'до него ещё не дошли') : e.err ? 'его ферма не открылась: ' + e.err : e.rows.length ? 'новых подарков для него не было' : 'у него нет ивентовых построек'];
    }
    return [false, today.users.includes(u) && !postBook()[u] ? 'у него нет построек для бесплатного подарка' : 'до него ещё не дошли'];
  }
  function replyMarks() { // отметить в книге гостей, кому сегодня ответили. back — ответ за день, когда гость приходил: завтра он не сотрётся
    const day = mskDay();
    for (const [u, r] of Object.entries(guestBook)) {
      const [ok, text] = replyTo(u);
      r.reply = { day, ok, text };
      if (r.days[day]) r.back = r.reply;
      if (ok) r.given = day;
    }
    saveBook();
  }
  const shortWhy = (text) => (/лимит исчерпан/.test(text) ? 'не хватило подарков, суточный лимит исчерпан' : text);
  function replyNews() {
    replyMarks();
    const day = mskDay(), count = { came: 0, ok: 0 }, whys = new Map();
    for (const r of Object.values(guestBook)) {
      if (!r.days[day]) continue;
      count.came++;
      if (r.reply.ok) count.ok++; else { const why = shortWhy(r.reply.text); whys.set(why, (whys.get(why) || 0) + 1); }
    }
    const text = 'гостей сегодня: ' + count.came + ', наш подарок есть у ' + count.ok + [...whys].sort((a, b) => b[1] - a[1]).map(([w, n]) => '; ' + w + ': ' + n).join('');
    if (count.came && told.reply !== text) say(text);
    told.reply = text;
  }
  const postBook = () => { if (!posts || posts.user !== user) posts = { user, list: store.get('posts.' + user, {}) }; return posts.list; };
  // Бесплатной лопатой копают, только пока яма открыта и не глубже первых 100 метров.
  const openPit = (o, it) => o.state === 'DIGGING' && (o.users || []).reduce((a, q) => a + (q.depth || 0), 0) < (((it.instruments || [])[0] || {}).depth || 100);
  // Во что постучать на этой ферме; заодно запомнить её постройки.
  function knocks(u, objects, spare) {
    const ev = [], kinds = new Set(), trees = [];
    let later = false, ours = 0, full = 0;
    for (const o of objects) {
      const it = IT[bare(o.item)] || {}, ids = (o.users || []).map((q) => q.id);
      if (it.type === 'newYearTree' && treePack(it)) {
        if (!spruces()) continue;
        trees.push(String(o.id));
        if (gave(u, 'tree', o.id)) continue;
        if (ids.includes(user) || ids.length >= (it.placesCount || 99)) { later = true; if (ids.includes(user)) ours++; else full++; continue; } // хозяин ещё не забрал пряники
        if (quota('tree') <= 0) continue;
        spent.tree = (spent.tree || 0) + 1;
        ev.push(item('remoteNewYear', { objId: o.id, itemId: treePack(it) }));
      } else if (it.type === 'halloweenTower') {
        const kind = packOf(it);
        if (!kind || kinds.has(kind)) continue;
        kinds.add(kind);
        if (gave(u, kind) || quota(kind, spare) <= 0) continue;
        spent[kind] = (spent[kind] || 0) + 1;
        ev.push(item('remoteTrickTreating', { objId: o.id, itemId: kind }));
      } else if (it.type === 'monsterPit' && isFree(IT[PIT]) && !kinds.has('pit') && openPit(o, it)) {
        kinds.add('pit');
        if (gave(u, 'pit') || quota('pit', spare) <= 0) continue;
        spent.pit = (spent.pit || 0) + 1;
        ev.push(item('remoteMonsterPit', { objId: o.id, itemId: PIT }));
      }
    }
    if (kinds.size || trees.length) postBook()[u] = { k: [...kinds], t: trees, again: later ? Date.now() + 3 * 36e5 : 0, ...(ours ? { ours } : {}), ...(full ? { full } : {}) }; else delete postBook()[u];
    keep('posts', postBook());
    return ev;
  }
  function checkKnocks(was) { // после restart(): что сервер не засчитал, туда пока не стучим
    const list = refused();
    accepted = 0;
    for (const [kind, [had, n]] of Object.entries(was)) {
      accepted += Math.min(n, Math.max(0, givenOf(kind) - had));
      if (n && givenOf(kind) < had + n) list[kind] = Date.now() + (givenOf(kind) ? 1 : 6) * 36e5;
    }
    if (Object.keys(was).length) keep('refused', list);
  }
  const knockCount = () => Object.fromEntries(Object.keys(spent).map((kind) => [kind, [givenOf(kind), spent[kind]]]));
  function knockNews() { // когда сервер освобождает лимит: заодно узнаем, как часто
    const seen = store.get('knocks.' + user, {}), total = (S.remoteTrickTreating || []).length + (S.remoteNewYear || []).length;
    if (total + 10 < (seen.total || 0)) { keep('refused', {}); say('сервер снова принимает подарки в постройки: было ' + seen.total + ', стало ' + total); }
    if (total !== seen.total) keep('knocks', { total, at: Date.now() });
  }
  // Обход по известным постройкам: только туда, где есть место в лимите. За круг не больше 30 ферм, чтобы не ждал урожай.
  async function patrol(most = 30) {
    if (!on('treats')) return 0;
    const mates = new Set(await friendIds()), asks = settings.besedka ? requests.knock : new Set(), idOf = (u) => u.split('.').pop();
    const todo = [], places = (u, p, guest) => p.k.filter((kind) => !gave(u, kind) && quota(kind, guest ? 0 : reserved()) > 0).length
      + (spruces() && p.again <= Date.now() && quota('tree') > 0 ? p.t.filter((id) => !gave(u, 'tree', id)).length : 0);
    for (const [u, p] of Object.entries(postBook())) {
      if (!mates.has(idOf(u)) && !/^b\d+$/.test(idOf(u))) continue;
      const guest = (guestBook[u] || {}).last > Date.now() - 7 * 864e5;
      const n = places(u, p, guest);
      if (n) todo.push({ u, guest, rank: (guest ? 100 : 0) + (asks.has(idOf(u)) ? 50 : 0) + n });
    }
    if (order() === 'level') { const level = await levelOf(todo.map((x) => x.u)); todo.sort((a, b) => level(b.u) - level(a.u)); }
    else todo.sort((a, b) => b.rank - a.rank);
    let farms = 0, gifts = 0;
    for (const { u, guest } of todo.slice(0, most)) {
      if (!alive()) break;
      if (!places(u, postBook()[u] || { k: [], t: [], again: 0 }, guest)) continue; // лимит кончился по дороге
      doing('Стучит в праздничные постройки: ' + ++farms + ' из ' + Math.min(todo.length, most));
      const v = (await goTo(u)).find((e) => e.type === 'gameState');
      const ev = v ? knocks(u, v.gameObjects, guest ? 0 : reserved()) : [];
      if (ev.length) { await take(await act(ev)); gifts += ev.length; if (goal() === 'guests') goalNote(); }
    }
    if (!farms) return 0;
    await goTo(user); await restart();
const walk = guests().walk; // у кого не было мест или лимита, а теперь получилось
    if (walk && accepted) { const got = walk.later.filter((u) => [S.remoteTrickTreating, S.remoteNewYear, S.remoteMonsterPit].some((l) => (l || []).some((e) => e.user === u))); walk.later = walk.later.filter((u) => !got.includes(u)); walk.hit.push(...got); saveGuests(); }
    if (gifts) say('стук по постройкам: ферм ' + farms + ', сервер принял подарков ' + accepted + ' из ' + gifts);
    return accepted;
  }

  // Промокоды из новостей. Страница /promo просит, чтобы коды доставались живым игрокам, а не ботам, и запас у кода
  // ограничен. Поэтому обычно скрипт только находит код, а активирует его человек кнопкой на панели; сам он вводит
  // коды, если человек включил promoAuto, получив на это письменное разрешение поддержки.
  let newsAt = 0;
  async function readNews() {
    if (!settings.promo || Date.now() - newsAt < 3 * 36e5) return;
    newsAt = Date.now();
    const text = (d) => ((d.querySelector('main') || d.body).textContent || '').replace(/\s+/g, ' ');
    const news = text(await page('/news')), mine = text(await page('/promo')).toUpperCase(), used = store.get('promoDone.' + user, []), codes = [];
    for (const m of news.matchAll(/промокод\s*:\s*([A-Z0-9][A-Z0-9-]{4,30}[A-Z0-9])(?![A-Z0-9-])(.{0,300})/gi)) {
      const code = m[1].toUpperCase(), prize = /Награды?:\s*(.*?)\s*(?:Активировать|Промокод|Читать|$)/i.exec(m[2]);
      if (!used.includes(code) && !mine.includes(code) && !codes.some((c) => c.code === code)) codes.push({ code, prize: prize ? prize[1] : '' });
    }
    const known = store.get('promo.' + user, []).map((c) => c.code);
    for (const c of codes) if (!known.includes(c.code) && !settings.promoAuto) say('в новостях новый промокод ' + c.code + ': кнопка на главной вкладке');
    keep('promo', codes);
    if (settings.promoAuto) for (const c of codes) say('промокод ' + c.code + ': ' + (await usePromo(c.code)));
  }
  async function usePromo(code) { // возвращает ответ сайта
    const form = (await page('/promo')).querySelector('form[action="/promo"]');
    if (!form) throw LOGIN();
    const body = new URLSearchParams(new FormData(form));
    body.set('code', code);
    const d = new DOMParser().parseFromString(await (await request('/promo', { method: 'POST', body })).text(), 'text/html');
    const who = store.get('user', ''), told = d.querySelector('[role=alert], [role=status], .flash, .alert, .notice, .error');
    store.set('promoDone.' + who, [...store.get('promoDone.' + who, []), code].slice(-50));
    store.set('promo.' + who, store.get('promo.' + who, []).filter((c) => c.code !== code));
    const lines = told ? [...(told.querySelectorAll('*').length ? told.querySelectorAll('*') : [told])].filter((x) => !x.children.length).map((x) => x.textContent.replace(/\s+/g, ' ').trim()).filter((t) => t.length > 1) : [];
    return lines.length ? lines.map((t) => t.replace(/[.\s]+$/, '')).join('. ') : 'Код отправлен. Что ответил сайт, видно на странице «Промокод».';
  }
  // Обмены игроков (/obmen): что из предложенного нужно нам и чем можно заплатить, не отняв у заданий.
  let tradesAt = 0;
  function tradeNeeds() { // id → сколько не хватает
    const need = {}, st = stock(), add = (id, n) => { if (n > 0) need[id] = Math.max(need[id] || 0, n); };
    for (const [id, n] of Object.entries(missingParts())) add(id, n);
    for (const type of ['giveItems', 'removeStorageItems']) for (const t of openTasks(type)) if (t.items.length === 1) add(t.items[0], t.left - (st[t.items[0]] || 0));
    for (const t of openTasks('collect')) if (t.items.length === 1) {
      const c = t.items[0], parts = ((IT[c] || {}).items || []).map(bare), full = parts.length ? Math.min(...parts.map((x) => S.collectionItems[x] || 0)) : 0;
      add(c, t.left - full);
      if (t.left > full) for (const x of parts) add(x, t.left - (S.collectionItems[x] || 0));
    }
    return need;
  }
  function spare(id) { // сколько можно отдать
    const it = IT[id] || {}, wanted = wantedItems();
    if (it.type === 'collection') return soon().has(id) || (it.items || []).some((x) => wanted.has(bare(x))) ? 0 : Math.min(...(it.items || []).map((x) => S.collectionItems[bare(x)] || 0));
    if (it.type === 'collectionItem') return wanted.has(id) ? 0 : S.collectionItems[id] || 0;
    if (soon().has(id) || missingParts()[id]) return 0;
    return Math.max(0, (stock()[id] || 0) - (reserve()[id] || 0));
  }
  // Торговец друга: он на работе, обмены остались, предложение не для кого-то одного. Берём, только если нужное нам, а отдаём лишнее.
  const TRADE_COINS = 35000; // столько в сутки, по цене продажи, игра даёт получить от других
  function friendDeal(objects) {
    if (!on('friendTrades')) return null;
    const list = (a) => (a || []).map((x) => ({ item: '@' + bare(x.item), count: x.count || 1 })), need = tradeNeeds();
    for (const o of objects) {
      if (T(o) !== 'traderGrave' || !o.started || !(o.countExchange > 0) || (o.user && o.user !== user)) continue;
      const give = list(o.want), want = list(o.give), id = (x) => bare(x.item);
      if (!give.length || !want.some((x) => need[id(x)]) || ![...give, ...want].every((x) => IT[id(x)])) continue;
      if (give.length > 1 && give.some((x) => IT[id(x)].type === 'collection')) continue; // коллекция и её же предметы считались бы дважды
      if (!give.every((x) => spare(id(x)) >= x.count)) continue;
      const coins = want.reduce((a, x) => a + (IT[id(x)].sellCoins || 0) * x.count, 0);
      if (coins && coins > TRADE_COINS - (S.receivedGiftsCoins || 0)) continue;
      return { type: 'trader', action: 'remoteExchange', objId: o.id, give, want };
    }
    return null;
  }
  async function dealWith(deal) {
    const text = (l) => l.map((x) => nm(x.item) + ' (' + x.count + ')').join(', '), out = await act([deal]);
    const ok = out.some((e) => e.msg === 'SERVER_TRADER_EXCHANGE_SUCCESFULL');
    await take(out);
    say((ok ? 'обменялся с Торговцем друга' : 'Торговец друга отказал') + ': за ' + text(deal.want) + ' отдаю ' + text(deal.give), !ok);
    await goTo(user); await restart(); // остатки на складе теперь другие
  }
  async function readTrades() {
    if (!settings.trades || Date.now() - tradesAt < ((shared.mode || {}).name === 'parts' ? 10 : 30) * MINUTE) return;
    tradesAt = Date.now();
    const need = tradeNeeds(), ids = new Map(), lots = new Map();
    for (const i of items) if (i.name && ['collection', 'collectionItem', 'storage'].includes(i.type)) { const k = i.name.toLowerCase(); ids.set(k, (ids.get(k) || new Set()).add(i.id)); }
    const side = (card, name) => [...card.querySelectorAll(name + ' .ob-item')].map((x) => {
      const title = ((x.querySelector('.ob-name') || {}).textContent || '').trim(), found = [...(ids.get(title.toLowerCase()) || [])];
      return { title, n: +((x.querySelector('.ob-n') || {}).textContent || '').replace(/\D/g, '') || 1, id: found.length === 1 ? found[0] : '' }; // одно имя у разных предметов: не гадаем
    });
    for (let n = 1; n <= 5; n++) {
      const had = lots.size;
      for (const card of (await page('/obmen?page=' + n)).querySelectorAll('.ob-card')) { const no = /обмен №\s*(\d+)/.exec(card.textContent); if (no) lots.set(no[1], { no: no[1], form: card.querySelector('form[action^="/obmen/"][action$="/accept"]'), give: side(card, '.ob-give'), want: side(card, '.ob-want') }); }
      if (lots.size === had) break;
    }
    const good = [...lots.values()].filter((l) => l.give.some((x) => need[x.id]) && l.want.length && l.want.every((x) => x.id));
    const text = (list) => list.map((x) => x.title + ' (' + x.n + ')').join(', ');
    const tips = good.map((l) => ({ no: l.no, give: text(l.give), want: text(l.want), lack: l.want.map((x) => [x.title, x.n - spare(x.id)]).filter(([, n]) => n > 0).map(([t, n]) => t + ': ' + n).join(', ') })).sort((a, b) => !!a.lack - !!b.lack);
    const known = store.get('trades.' + user, { tips: [] }).tips.filter((t) => !t.lack).map((t) => t.no);
    for (const t of tips) if (!t.lack && !known.includes(t.no)) say('полезный обмен № ' + t.no + ': получим ' + t.give + ', отдадим ' + t.want);
    // соглашаемся на один обмен за раз: после него остатки на складе уже другие, пересчитаем в следующем круге
    const deal = settings.tradesAuto && hasTrader() && tips.find((t) => !t.lack && lots.get(t.no).form && !(store.get('dealt.' + user, [])).includes(t.no));
    if (deal) {
      keep('dealt', [...store.get('dealt.' + user, []), deal.no].slice(-100));
      const body = new URLSearchParams(new FormData(lots.get(deal.no).form));
      const d = new DOMParser().parseFromString(await (await request('/obmen/' + deal.no + '/accept', { method: 'POST', body })).text(), 'text/html');
      const told = d.querySelector('[role=alert], [role=status], .flash, .alert, .notice, .error');
      say('согласился на обмен № ' + deal.no + ': получаем ' + deal.give + ', отдаём ' + deal.want + (told ? '. Сайт: ' + told.textContent.replace(/\s+/g, ' ').trim().slice(0, 160) : ''));
      tradesAt = 0;
    }
    keep('trades', { all: lots.size, tips: tips.slice(0, 20), trader: hasTrader() });
  }
  // Беседка: большинство записей создаёт сама игра по образцам, их и разбираем.
  const requests = { at: 0, knock: new Set(), trees: new Set(), gifts: {} };
  async function readBesedka() {
    if (!settings.besedka || Date.now() - requests.at < 10 * MINUTE) return;
    requests.at = Date.now(); requests.knock.clear(); requests.trees.clear(); requests.gifts = {};
    const byName = new Map(items.filter((i) => i.name).map((i) => [norm(i.name), i.id]));
    for (const i of ((IT.FREE_GIFTS || {}).freeGifts || [])) if (IT[bare(i.item)]) byName.set(norm(nm(i.item)), bare(i.item)); // одно имя бывает у нескольких предметов
    for (let n = 1; n <= 3; n++) for (const post of (await page('/besedka?page=' + n)).querySelectorAll('article.bes-post')) {
      const id = ((post.querySelector('.bes-login') || {}).textContent || '').replace(/\D/g, ''), text = ((post.querySelector('.bes-text') || {}).textContent || '').replace(/\s+/g, ' ');
      if (!id) continue;
      if (/Постучись к другу/i.test(text)) requests.knock.add(id);
      else if (/фруктовые деревья/i.test(text)) requests.trees.add(id);
      const want = /Мне нужны материалы[^.]*\. Это ([^.]+)\./i.exec(text), what = want && byName.get(norm(want[1]));
      if (what) (requests.gifts[id] = requests.gifts[id] || new Set()).add(what);
    }
  }
  async function helpTrees() { // «помогите с фруктовыми деревьями»: удобрение бесплатное, у каждого раз в день
    if (!settings.besedka || !on('fertilize')) return;
    const mates = new Set(await friendIds()), prefix = user.split('.').slice(0, 2).join('.') + '.', g = guests();
    const tried = (g.trees = g.trees || []), todo = [...requests.trees].filter((id) => mates.has(id) && !tried.includes(id) && !(S.remoteFertilizeFruitTree || []).some((e) => e.user === prefix + id));
    let helped = 0;
    for (const id of todo) {
      if (!alive() || watered().length >= WATER) break;
      tried.push(id);
      const v = (await goTo(prefix + id)).find((e) => e.type === 'gameState');
      const ev = v ? water(prefix + id, v.gameObjects) : [];
      if (ev.length) { await take(await act(ev)); helped++; }
    }
    if (!todo.length) return;
    saveGuests();
    await goTo(user); await restart();
    if (helped) say('Беседка: удобрил деревья у друзей: ' + helped);
  }
  // Подпись к подарку бывает приглашением: «ёлка», «дворцы», «тук-тук», «заходи в гости». Идём туда, как к гостю.
  const CALLS = /[её]лк|[её]лоч|двор[ец]|стук|стуч|(?:^|[^а-яё])тук|в гост|заходи|приходи(?![а-сф-щъ-я])/i;
  function invited(gifts) {
    const g = guests(), came = (g.came = g.came || []);
    const fresh = [...new Set(gifts.filter((x) => x.user && x.user !== user && CALLS.test(x.msg || '')).map((x) => x.user))].filter((u) => !came.includes(u));
    if (!fresh.length) return;
    came.push(...fresh);
    saveGuests();
    say('в подписях к подаркам зовут в гости: ' + fresh.length);
  }
  let levels = { day: '', by: new Map(), names: new Map() };
  async function levelOf(ids) { // уровни друзей, раз в игровые сутки и для новых
    if (levels.day !== mskDay()) levels = { day: mskDay(), by: new Map(), names: new Map() };
    const ask = ids.filter((u) => !levels.by.has(u) && !/\.b\d+$/.test(u));
    if (ask.length) { const who = await cards(ask); for (const u of ask) { const p = who.get(u) || {}; levels.by.set(u, p.level || 0); levels.names.set(u, p.name || p.short_name || ''); } }
    return (u) => levels.by.get(u) || 0;
  }
  // Ответный стук: к тем, кто стучал к нам (книга гостей).
  // Если сегодня мы у гостя уже постучали, ответ засчитан без повторного визита. Наборы только бесплатные.
  function whyWait(list) { // почему гостям пока не ответили: причины и сколько таких
    const n = new Map();
    for (const u of list) { const why = replyTo(u)[1]; n.set(why, (n.get(why) || 0) + 1); }
    return ' (' + [...n].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([w, k]) => w + ' — ' + k).join('; ') + ')';
  }
  async function answerKnocks() {
    if (!on('answer')) return;
    const g = guests(), answered = (g.answered = g.answered || []), wait = (g.wait = g.wait || {});
    const done = new Set([...(S.remoteTrickTreating || []), ...(S.remoteNewYear || []), ...(S.remoteMonsterPit || [])].map((e) => e.user));
    const open = (g.came || []).filter((u) => !answered.includes(u));
    answered.push(...open.filter((u) => done.has(u))); // сегодня у него уже стучали
    const todo = open.filter((u) => !done.has(u) && !(wait[u] > Date.now()));
    let gifts = 0;
    const sentTo = [];
    for (const u of todo) {
      if (!alive()) break;
      const v = (await goTo(u)).find((e) => e.type === 'gameState'), ev = v ? knocks(u, v.gameObjects, 0) : [];
      const p = postBook()[u];
      if (ev.length) sentTo.push(u);
      if (ev.length || !p) answered.push(u); else wait[u] = Date.now() + 36e5; // мест или лимита нет: зайдём через час
      if (ev.length) { await take(await act(ev)); gifts += ev.length; }
    }
    saveGuests();
    if (!todo.length) return;
    await goTo(user); await restart();
    const got = new Set([...(S.remoteTrickTreating || []), ...(S.remoteNewYear || []), ...(S.remoteMonsterPit || [])].map((e) => e.user));
    for (const u of sentTo) if (!got.has(u)) { answered.splice(answered.indexOf(u), 1); wait[u] = Date.now() + 36e5; } // сервер не засчитал: ответ ещё за нами
    saveGuests();
    const owe = (g.came || []).filter((u) => !answered.includes(u)).length;
    say('ответный стук: зашёл к ' + todo.length + ', сервер принял подарков ' + accepted + ' из ' + gifts + (owe ? '; ждут ответа: ' + owe + whyWait((g.came || []).filter((u) => !answered.includes(u))) : ''));
  }
  async function wishlist() { // пустые слоты желаний: бесплатные подарки, которые задания просят принять (plan_wishlist)
    const free = new Set(((IT.FREE_GIFTS || {}).freeGifts || []).filter((g) => !g.startDate && !g.endDate && !g.limit && !g.mission).map((g) => bare(g.item)));
    const have = (S.wishlist || []).map((w) => (w ? bare(w) : null)), want = [], lack = missingParts();
    for (const q of S.allMissions || []) if (!q.finished && !q.disabled) for (const t of (IT[bare(q.item)] || {}).tasks || []) if (t.type === 'applyGift' && !((q.tasks || {})[t.id] || {}).finished) want.push(...(t.item || []).map(bare));
    want.push(...(story() ? Object.keys(lack) : Object.entries(lack).sort((a, b) => b[1] - a[1]).map(([i]) => i))); // по сюжету: в порядке строек
    // один слот под редкую деталь, которой не хватает меньше всего: друг может подарить её со своего склада
    const hard = story() ? storyPlan().hard : {};
    const parts = new Set([...Object.keys(hard).map((i) => ({ item: i })), ...G.flatMap((o) => ((IT[bare(o.item)] || {}).upgrades || []).flatMap((u) => u.materials || []))].map((m) => bare(m.item)).filter((i) => (IT[i] || {}).type === 'storage' && IT[i].gift && !free.has(i)));
    const rare = Object.entries(lack).filter(([i]) => parts.has(i)).sort((a, b) => !!hard[b[0]] - !!hard[a[0]] || a[1] - b[1]).slice(0, 1).map(([i]) => i);
    const wishable = (i) => (IT[i] || {}).gift || (IT[i] || {}).type === 'collectionItem';
    const gifts = (q) => ((IT[q] || {}).tasks || []).filter((t) => t.type === 'applyGift').map((t) => (t.item || []).map(bare).filter((i) => wishable(i) && !free.has(i))).filter((x) => x.length);
    for (const q of Object.keys(needs().missions)) if (PLOT.includes(bare(needs().missions[q].chapter || ''))) for (const list of gifts(q)) for (const i of list) parts.add(i); // эти слоты потом можно занять другим
    const never = stuckMissions(); // то, что просили для задания, которое не закрыть, тоже уступает место
    for (const q of activeMissions()) if (never.has(bare(q.item))) for (const t of needs().missions[bare(q.item)].tasks) if (t.type === 'cook') for (const g of (needs().recipe[bare((t.item || [])[0])] || {}).ingridients || []) parts.add(bare(g.item));
    const asked = goal() === 'story' ? want.filter((i) => !free.has(i) && wishable(i) && !rare.includes(i)).slice(0, 1) : []; // «Прими 100 чеснока»: друг может подарить его только со своего склада
    const best = [...[...new Set(want)].filter((x) => free.has(x)).slice(0, have.length - rare.length - asked.length), ...asked, ...rare], todo = best.filter((x) => !have.includes(x));
    const mine = new Set(store.get('wishes.' + user, [])); // что ставили сами: постройку уже могли достроить или отложить, а желание держало бы место вечно
    const slots = have.map((w, i) => [w, i]).filter(([w]) => !w || ((free.has(w) || parts.has(w) || mine.has(w)) && !best.includes(w))).sort((a, b) => !!a[0] - !!b[0]).map(([, i]) => i);
    // «Сюжет»: места заняты тем, чего не просят ни стройки, ни задания, а подаркам для них встать некуда. Уступает столько мест, сколько нужно.
    const need = todo.filter((x) => free.has(x)).length;
    if (goal() === 'story') slots.push(...have.map((w, i) => [w, i]).filter(([w, i]) => w && !want.includes(w) && !slots.includes(i)).slice(0, Math.max(0, need - slots.length)).map(([, i]) => i));
    const ev = todo.slice(0, slots.length).map((itemId, k) => ({ type: 'wishlist', action: 'add', itemId, index: slots[k] }));
    if (!ev.length) return 0;
    await act(ev);
    keep('wishes', [...new Set([...have.filter((w) => mine.has(w)), ...ev.map((e) => e.itemId)])]);
    await restart();
    say('в желания: ' + ev.map((e) => nm(e.itemId)).join(', '));
    return ev.length;
  }
  // До пяти лучших мест на ферме по ожидаемой добыче: шансы из справочника сайта, поправленные своими копками.
  // Под грядками и рабочими тоже копают, но грядку хозяин может убрать, поэтому берём постройки, украшения, деревья, камни и рабочих из таблицы.
  const DIGGABLE = /^(building|favoritesBuilding|decoration|woodTree|stone|(wood|stone|cook|trader|digger|guard|team|support)Grave(Double)?(WithBrains)?)$/;
  function digSpots(objects, most = 5) {
    const want = digLater(), urgent = digUrgent(), lack = (sets) => (x, c) => (S.collectionItems[x] || 0) < (sets[c] || 0), m = (shared.mode || {}).name, w = m === 'coins' ? [10, 10, 75] : m === 'parts' ? [25, 50, 300] : [10, 12, 150], again = {}, memo = {}; // нужная вещь, монет за очко, вещь для открытого задания
    // Набор, до которого осталось четыре вещи, важнее того, где не хватает трёхсот: вещь стоит тем больше, чем меньше их осталось собрать.
    const near = Object.fromEntries(Object.entries(urgent).map(([c, n]) => { const left = ((IT[c] || {}).items || []).reduce((a, x) => a + Math.max(0, n - (S.collectionItems[bare(x)] || 0)), 0); return [c, left ? Math.min(5, 5 / left) : 0]; }));
    const value = (id) => {
      if (id in memo) return memo[id];
      const st = digStats[id] || { tries: 0, coins: 0, xp: 0, items: {} }, found = Object.entries(st.items), odds = Object.entries(digOdds(id)), TRUST = 10; // таблица весит как десять своих копок
      const share = (test, by = {}) => odds.reduce((a, [c, p]) => { const list = ((IT[c] || {}).items || []).map(bare); return a + (list.length ? p * (c in by ? by[c] : 1) * list.filter((x) => test(x, c)).length / list.length : 0); }, 0);
      const rate = (test) => (found.reduce((a, [k, n]) => a + (test(k, k.replace(/_\d+$/, '')) ? n : 0), 0) + TRUST * share(test)) / (st.tries + TRUST);
      return (memo[id] = w[0] * rate(lack(want)) + w[2] * share(lack(urgent), near) + rate(() => true) + (st.coins + 60) / (st.tries + 2) / w[1]);
    };
    const aims = (id) => Object.entries(digOdds(id)).some(([c, p]) => p > 0.02 && ((IT[c] || {}).items || []).some((x) => lack(urgent)(bare(x), c) || lack(want)(bare(x), c))); // есть за чем: сюда не жалко и супер-лопаты
    return objects.filter((x) => DIGGABLE.test(T(x) || '') && (!/Grave/.test(T(x)) || digOdds(bare(x.item)) !== oddsBook.usual))
      .map((x) => { const id = bare(x.item), n = again[id] || 0; again[id] = n + 1; return { v: value(id) - n / 10, good: aims(id), id: x.id, x: x.x, y: x.y, item: id }; }).sort((a, b) => b.v - a.v).slice(0, most);
  }
  // Секретный клад: на копку в его месте сервер отвечает SERVER_TREASURE_FOUND. В одном месте копают 3–7 раз (справочник сайта), поэтому
  // копаем там же, пока он так отвечает. Бесплатных копок у друга пять: не хватило — берём супер-лопаты, нет их — вернёмся завтра.
  const KLAD_DIGS = 7, KLAD_DAYS = 7;
  const klads = () => { const all = store.get('klads.' + user, {}); return Object.fromEntries(Object.entries(all).filter(([, k]) => k && Date.now() - k.at < KLAD_DAYS * 24 * 36e5)); };
  function kladFor(u, objects) { // место, где вчера не докопали
    const k = klads()[u], o = k && objects.find((x) => x.id === k.id && bare(x.item) === k.item);
    return o ? { v: 1000, id: o.id, x: o.x, y: o.y, item: k.item, klad: k.n } : null;
  }
  const rememberKlad = (u, k) => { const all = klads(); if (k) all[u] = k; else delete all[u]; keep('klads', all); };
  // Копает на открытой ферме по списку мест, пока есть чем. left: { free, mine, spades } — бесплатные на день, у этого игрока и супер-лопаты,
  // убывает на ходу. after(место, ответ) видит каждую копку. Возвращает ответы сервера и код отказа, если был.
  async function digHere(u, here, left, today, after = async () => {}) {
    const first = here.filter((s) => s.klad != null), queue = [...first, ...route(here.filter((s) => s.klad == null))], rep = [];
    let hot = null, done = 0, refused = '';
    while (alive()) {
      const s = hot ? hot.s : queue.shift();
      if (!s) break;
      if (left.free > 0 && left.mine > 0) { left.free--; left.mine--; } else if (left.spades > 0 && (hot || s.good || s.klad != null)) left.spades--; else break;
      today.digs++; saveGuests();
      const got = await act([item('remoteDig', { objId: s.id, x: s.x, y: s.y })]);
      rep.push(...got);
      await after(s, got);
      const n = (hot ? hot.n : s.klad || 0) + 1, there = got.some((e) => e.type === 'alert' && e.msg === 'SERVER_TREASURE_FOUND');
      refused = (got.find((e) => e.type === 'alert' && /_(NO_TRIES|AWAY|ALL_DIGGED)$/.test(e.msg)) || {}).msg || '';
      if (refused) break;
      if (there && !hot && !s.klad) say('нашёл секретный клад: ' + nm(s.item) + ', копаю там же');
      hot = there && n < KLAD_DIGS ? { s, n } : null;
      if (!there && (s.klad || n > 1)) done++;
      rememberKlad(u, hot && { id: s.id, item: s.item, n, at: ((klads()[u] || {}).id === s.id && klads()[u].at) || Date.now() });
    }
    if (hot) say('секретный клад не докопан, на сегодня копки у этого друга кончились: вернусь завтра');
    if (done) say('секретный клад закончился');
    for (const e of rep) {
      const dug = sent.get(e.id);
      if (!dug || dug.action !== 'remoteDig' || e.type !== 'pickup') continue;
      const it = (here.find((s) => s.id === dug.objId) || {}).item || '?', st = (digStats[it] = digStats[it] || { tries: 0, coins: 0, xp: 0, items: {} });
      st.tries++;
      for (const p of e.pickups || []) if (p.type === 'coins' || p.type === 'xp') st[p.type] += p.count || 1; else { const k = bare(p.item || p.id || p.type); st.items[k] = (st.items[k] || 0) + (p.count || 1); }
    }
    keep('digs', digStats);
    return { rep, refused };
  }
  // Копок в день всего 100, а друзей больше двадцати: сначала смотрим все фермы, потом копаем
  // там, где ожидаемая добыча лучшая. Супер-лопаты идут только туда, где может выпасть нужное, и на найденный клад.
  async function digBest(today) {
    const all = Object.entries(today.plan).flatMap(([u, l]) => l.map((s) => ({ ...s, u }))).sort((a, b) => b.v - a.v);
    // Остаток бесплатных копок знает сервер: 100 в день и 5 у друга, копки руками и супер-лопатами мы сами верно не посчитаем.
    const used = Object.fromEntries((S.remoteTreasure || []).map((x) => [x.user, 5 - x.count])), own = (u) => Math.max(0, 5 - (used[u] || 0));
    const left = { mine: 0, free: S.remoteTreasure ? Math.max(0, Math.min(100, 100 - Object.values(used).reduce((n, x) => n + x, 0))) : Math.max(0, 100 - today.digs), spades: !on('shovels') ? 0 : Math.max(0, (stock().SHOVEL_EXTRA || 0) - (settings.oldStock ? 0 : store.get('before.' + user, {}).SHOVEL_EXTRA || 0)) }; // свои, что были до бота, игрок бережёт
    const byUser = {}, pick = [], room = { ...left };
    for (const s of all) {
      const list = (byUser[s.u] || []).length;
      if (room.free > 0 && list < own(s.u)) room.free--; else if (room.spades > 0 && (s.good || s.klad != null)) room.spades--; else continue;
      pick.push(s); (byUser[s.u] = byUser[s.u] || []).push(s);
    }
    if (pick.length) doing('Копает клады у друзей');
    const began = Date.now();
    for (const [u, spots] of Object.entries(byUser)) {
      if (!alive() || homeCalls(began)) return; // план сохранён, докопаем следующим кругом
      const v = (await goTo(u)).find((e) => e.type === 'gameState');
      const here = v && v.haveTreasure ? spots.filter((s) => v.gameObjects.some((o) => o.id === s.id)) : [];
      delete today.plan[u];
      saveGuests();
      if (!here.length) continue;
      left.mine = own(u);
      const { rep } = await digHere(u, here, left, today);
      sent.clear();
      await take(rep);
    }
    today.plan = {};
    saveGuests();
  }
  // бесплатный набор под ёлку: проверенный пряник или первый бесплатный из списка самой ёлки
  const treePack = (it) => ['CAKE_PACK_FREE1', ...(it.gifts || []).map(bare)].find((id) => isFree(IT[id]));
  const ROUNDS = 15 * 60e3, ripe = () => on('crops') && G.some((o) => T(o) === 'seed' && o.jobFinishTime <= now());
  // Повар сварил всю очередь (в ней три блюда, это 15 минут) и стоит. Без очереди и без готовых блюд он не ждёт нас: ему не из чего варить.
  const cooked = (o) => (o.currentRecipe ? o.jobEndTime + (o.pendingRecipes || []).reduce((a, r) => a + ((IT[bare(r)] || {}).cookingTime || 0) * 1000, 0) <= now() : (o.materials || []).length > 0);
  const idleCook = () => on('cook') && G.some((o) => isCook(o) && o.isUp && cooked(o));
  const homeCalls = (began) => share() && !mask && Date.now() - began > ROUNDS && (ripe() || idleCook());
  async function visits() { // раз в игровые сутки: сундуки, клады, бесплатные подарки
    if (!on('visits')) return 0;
    const prefix = FV.channelid + '.' + FV.siteid + '.';
    const today = guests(), users = [...Array.from({ length: 10 }, (_, i) => 'b' + (i + 1)), ...(await friendIds())].map((u) => prefix + u).filter((u) => !today.users.includes(u));
    if (order() === 'level') { const level = await levelOf(users); users.sort((a, b) => level(b) - level(a)); }
    else users.sort((a, b) => !!(guestBook[b] || {}).last - !!(guestBook[a] || {}).last); // стуков на всех не хватит: сначала к тем, кто стучит к нам
    today.plan = (on('digs') && today.plan) || {};
    if (!users.length && !Object.keys(today.plan).length) return 0;
    today.total = today.users.length + users.length;
    const start = today.digs;
    step = 'visits';
    let seen = 0, paused = false, gifts = 0;
    fest = { trees: 0, tables: 0, traps: 0 };
    const began = Date.now();
    for (const u of users) {
      if (!alive()) break;
      // пешком обход долгий: созрел урожай или встал повар — идём домой, остальных обойдём следующим кругом
      if (homeCalls(began)) { paused = true; break; }
      doing('Обходит друзей и соседей: ' + ++seen + ' из ' + users.length);
      const v = (await goTo(u)).find((e) => e.type === 'gameState');
      today.users.push(u);
      if (!v) { saveGuests(); continue; }
      const o = v.gameObjects, ev = !on('boxes') || guarded(o) ? [] : route(o.filter(looseBox)).map((x) => item('pick', { objId: x.id }));
      if (on('digs') && v.haveTreasure && !v.isAway) { const old = kladFor(u, o), spots = [...(old ? [old] : []), ...digSpots(o).filter((s) => !old || s.id !== old.id)].slice(0, 5); if (!old && klads()[u]) rememberKlad(u, null); if (spots.length) today.plan[u] = spots; }
      if (on('treats')) {
        const hits = knocks(u, o, (guestBook[u] || {}).last ? 0 : reserved()), p = postBook()[u];
        ev.push(...hits); gifts += hits.length;
        if (!/\.b\d+$/.test(u)) { const w = (today.walk = today.walk || { hit: [], empty: [], later: [] }); w[!p ? 'empty' : hits.length || p.k.some((k) => gave(u, k)) || p.t.some((id) => gave(u, 'tree', id)) ? 'hit' : 'later'].push(u); }
      }
      ev.push(...festive(u, o));
      ev.push(...water(u, o)); // дерево сервер выбирает сам
      if (ev.length) await take(await act(ev));
      const deal = friendDeal(o);
      if (deal) await dealWith(deal);
      if (ev.length && goal() === 'guests') goalNote(); // счёт под целью растёт на ходу
      saveGuests();
    }
    if (alive() && !paused && on('digs') && Object.keys(today.plan).length) {
      await goTo(user); await restart(); // граница между обходом и кладами в сводке
      tally('visits'); step = 'digs';
      await digBest(today);
    }
    await goTo(user); // домой
    await restart();
    tally(step); step = '';
    say('обошёл друзей и соседей: ' + seen + (today.digs > start ? ', копок ' + (today.digs - start) : '') + (fest.trees ? ', собрал с праздничных деревьев ' + fest.trees : '') + (fest.tables ? ', подарков на столы ' + fest.tables : '') + (fest.traps ? ', помог с ловушками ' + fest.traps : ''));
    return seen + today.digs - start;
  }

  // ---------------------------------------------------------------- цель «Ходить в гости и копать клады»

  // Один визит к каждому: сначала персонажи, потом друзья от старшего уровня к младшему. Только бесплатные действия гостя; сомнительное
  // пропускаем и пишем причину. Правила и откуда они известны: docs/client.md, «Цель «Ходить в гости и копать клады»».
  const HUNT_ONLY = new Set(['gameState', 'getInfo', 'pick', 'remoteDig', 'remoteNewYear', 'remoteFertilizeFruitTree', 'remoteMonsterPit', 'remoteValentineCollect', 'remoteThanksgiving', 'remoteFriendTransform']);
  const DIGS = { each: 5, day: 100 }; // class_147: const_394 и const_395
  const isNpc = (u) => /\.b\d+$/.test(u) || u.startsWith('[BOT]');
  const npcs = () => [...Array.from({ length: 10 }, (_, i) => user.split('.').slice(0, 2).join('.') + '.b' + (i + 1)), ...((IT.FAKE_USERS || {}).fakeUsers || []).map(bare)]; // десять соседей сервера и двое из справочника: Чудо и Юдо
  let huntAt = ''; // чья ферма открыта
  // Остаток бесплатных лопат по счёту сервера. null: сервер счёта не прислал, тогда не копаем.
  function digsLeft(u) {
    if (!S || !Array.isArray(S.remoteTreasure)) return null;
    const at = S.remoteTreasure.find((x) => x.user === u), day = Math.max(0, Math.min(DIGS.day, DIGS.day - S.remoteTreasure.reduce((n, x) => n + DIGS.each - x.count, 0))), own = Math.max(0, at ? at.count : DIGS.each);
    return { day, own, now: Math.min(day, own) };
  }
  function countDig(u, by) { // то же, что ведёт клиент: до следующей сверки с сервером
    let at = S.remoteTreasure.find((x) => x.user === u);
    if (!at) S.remoteTreasure.push((at = { user: u, count: DIGS.each }));
    at.count += by;
  }
  const huntMax = { tree: () => Math.min(LIMIT.tree, (IT.newYear || {}).dayLimit || LIMIT.tree), pit: () => Math.min(LIMIT.kind, (IT.monsterPitDay || {}).dayLimit || LIMIT.kind) };
  const huntRoom = (kind) => Math.min(quota(kind), huntMax[kind]() - givenOf(kind) - (spent[kind] || 0));
  const huntDry = (kind) => whyNot(kind) || 'дневной лимит исчерпан, сервер засчитал ' + givenOf(kind) + ' из ' + huntMax[kind]();

  let trapsOver = ''; // день, когда сервер сказал, что ловушек на сегодня хватит
  const traps = () => (trapsOver === mskDay() ? FEST.traps : S.friendsTransformCount || 0), tables = () => (S.remoteThanksgiving = S.remoteThanksgiving || []);

  // Журнал обхода: { day, at, by: { игрок: { n: имя, l: уровень, t, rows, part, err, fail } } }. Там имена, поэтому только в этом браузере.
  let huntMemo = null;
  function huntLog() {
    if (!huntMemo || huntMemo.user !== user) huntMemo = { by: {}, ...store.get('hunt.' + user, {}), user };
    if (huntMemo.day !== mskDay()) huntMemo = { user, day: mskDay(), at: 0, by: {} };
    return huntMemo;
  }
  function saveHunt(log, all) {
    const list = Object.entries(log.by), rows = list.flatMap(([, e]) => e.rows), n = (k, ...res) => rows.reduce((a, r) => a + (r.k === k && res.includes(r.res) ? r.n || 1 : 0), 0), left = digsLeft('');
    log.at = Date.now(); keep('hunt', log);
    const old = store.get('huntSum.' + user, {}), sum = {
      day: log.day, at: log.at, npc: list.filter(([u, e]) => isNpc(u) && !e.err).length, mates: list.filter(([u, e]) => !isNpc(u) && !e.err).length,
      npcAll: all ? all.filter(isNpc).length : old.npcAll, matesAll: all ? all.filter((u) => !isNpc(u)).length : old.matesAll,
      used: left && DIGS.day - left.day, left: left && left.day, klads: n('dig', 'ok'), found: rows.filter((r) => r.k === 'dig' && /(^|, )лопата /.test(r.got || '')).length, chest: n('chest', 'ok'), bag: n('bag', 'ok'), other: n('other', 'ok'), tree: n('tree', 'ok'), water: n('water', 'ok'), pit: n('pit', 'ok'), cone: n('cone', 'ok'), table: n('table', 'ok'), trap: n('trap', 'ok'),
      guard: n('chest', 'guard') + n('bag', 'guard') + n('other', 'guard'), bad: rows.filter((r) => r.res === 'no').length + list.filter(([, e]) => e.err).length,
      lim: { tree: [givenOf('tree'), huntMax.tree()], water: [watered().length, WATER], cone: [cones().length, FEST.trees], table: [tables().length, tableMax()], trap: [traps(), FEST.traps] },
    };
    keep('huntSum', sum);
    publish();
    return sum;
  }
  const huntWants = (log, u) => { const e = log.by[u]; return !e || ((!!e.err || !!e.part) && (e.fail || 0) < (u.startsWith('[BOT]') ? 1 : 3)); };

  // Может ли гость открыть этот ящик: те же условия, что в клиенте (class_147, pickupBox). Пусто — может.
  function boxWhy(it) {
    if (it.openOnlyByOwner) return 'открывает только хозяин';
    if ((it.openingPrice || []).length) return 'открывается за плату';
    if ((it.openRequirements || []).length) return 'для открытия есть особое условие';
    return +it.openDate > Date.now() ? 'откроется ' + date(+it.openDate) : '';
  }
  // Что сделать на этой ферме, кроме копки: события и строки журнала к ним.
  // res: sent — отправлено, ok — сервер подтвердил, no — не подтвердил, gone — забрал другой, guard — под охраной, skip — нельзя.
  function huntPlan(u, objects) {
    const rows = [], ev = [], rowOf = new Map(), picks = [], guard = guarded(objects);
    const put = (k, at, res, why, extra) => { const same = res !== 'sent' && rows.find((r) => r.k === k && r.at === at && r.res === res && r.why === why); if (same) { same.n = (same.n || 1) + 1; return same; } const r = { k, at, res, ...(why ? { why } : {}), ...extra }; rows.push(r); return r; };
    const send1 = (e, k, at, extra) => { rowOf.set(e, put(k, at, 'sent', '', extra)); ev.push(e); };
    for (const o of objects) {
      const t = T(o) || '', it = IT[bare(o.item)] || {};
      if (t === 'pickupBox' || t === 'flyingPickupBox') {
        const why = boxWhy(it), k = /ящик|сундук/i.test(it.name || '') ? 'chest' : 'other';
        if (why) put(k, nm(o.item), 'skip', why); else if (guard) put(k, nm(o.item), 'guard'); else picks.push({ o, k, n: 1 });
      } else if (/^diggerGrave/.test(t)) { // Рыбак и Звездочёт устроены так же, но это не кладоискатели
        const n = Array.isArray(o.materials) ? o.materials.length : o.materials || 0, k = it.subType ? 'other' : 'bag';
        if (n) { if (guard) for (let i = 0; i < n; i++) put(k, nm(o.item), 'guard'); else picks.push({ o, k, n }); }
      }
    }
    const by = new Map(picks.map((p) => [p.o.id, p]));
    for (const o of route(picks.map((p) => p.o))) { const p = by.get(o.id); for (let i = 0; i < p.n; i++) send1(item('pick', { objId: o.id }), p.k, nm(o.item)); }
    let pit = false;
    for (const o of objects) {
      const it = IT[bare(o.item)] || {}, ids = (o.users || []).map((q) => q.id);
      if (it.type === 'newYearTree') {
        const pack = treePack(it), at = nm(o.item);
        if (!pack) put('tree', at, 'skip', 'бесплатного пряника для неё нет');
        else if (gave(u, 'tree', o.id)) put('tree', at, 'skip', 'сегодня пряник уже положен');
        else if (ids.includes(user)) put('tree', at, 'skip', 'прежний пряник ещё не забрали');
        else if (ids.length >= (it.placesCount || 0)) put('tree', at, 'skip', 'под ёлкой нет свободных мест');
        else if (huntRoom('tree') <= 0) put('tree', at, 'skip', huntDry('tree'));
        else { spent.tree = (spent.tree || 0) + 1; send1(item('remoteNewYear', { objId: o.id, itemId: pack }), 'tree', at, { id: o.id }); }
      } else if (it.type === 'valentineTower') { // Чудо-ель и похожие: сами дают другу материал
        const was = cones().find((e) => e.user === u), at = nm(o.item);
        if (was && !(was.count > 0)) put('cone', at, 'skip', 'сегодня у этого игрока уже собрано');
        else if (!(o.count > 0)) put('cone', at, 'skip', o.count === 0 ? 'на ней сейчас ничего нет' : 'сервер не сообщил, есть ли на ней что-нибудь');
        else if (cones().length >= FEST.trees) put('cone', at, 'skip', 'дневной лимит исчерпан, сервер засчитал ' + cones().length + ' из ' + FEST.trees);
        else { if (was) was.count--; else cones().push({ user: u, count: 0 }); send1(item('remoteValentineCollect', { objId: o.id }), 'cone', at); }
      } else if (it.type === 'thanksgivingTable') {
        const box = (it.gifts || []).map(bare).find((id) => isFree(IT[id])), at = nm(o.item);
        if (!tableOpen(it)) put('table', at, 'skip', 'праздник кончился ' + date(+it.endEventDate));
        else if (!box) put('table', at, 'skip', 'бесплатного подарка для него нет');
        else if (tables().some((e) => e.user === u)) put('table', at, 'skip', 'сегодня подарок у этого игрока уже оставлен');
        else if ((o.usedPlatesCount || 0) >= (o.platesCount || it.platesCount || 0)) put('table', at, 'skip', 'все места заняты');
        else if (tables().length >= tableMax()) put('table', at, 'skip', 'дневной лимит исчерпан, сервер засчитал ' + tables().length + ' из ' + tableMax());
        else { tables().push({ user: u }); send1(item('remoteThanksgiving', { objId: o.id, itemId: box }), 'table', at); }
      } else if (it.type === 'friendTransformObject') { // ловушки, сдутые мячи, сугробы
        if (o.transformed) put('trap', nm(o.item), 'skip', 'уже сработало');
        else if (traps() >= FEST.traps) put('trap', nm(o.item), 'skip', 'дневной лимит исчерпан: ' + FEST.traps + ' из ' + FEST.traps);
        else { S.friendsTransformCount = traps() + 1; send1(item('remoteFriendTransform', { objId: o.id }), 'trap', nm(o.item)); }
      } else if (it.type === 'monsterPit' && !pit) {
        const deep = (o.users || []).reduce((a, q) => a + (q.depth || 0), 0), tier = (it.instruments || [])[0] || {}, m = { m: deep };
        pit = true;
        if (o.state !== 'DIGGING' || (o.endDate && o.endDate <= now())) put('pit', nm(o.item), 'skip', 'сейчас не копают', m);
        else if (!(tier.depth > 0) || !isFree(IT[PIT]) || (tier.instruments && !tier.instruments.map(bare).includes(PIT))) put('pit', nm(o.item), 'skip', 'не удалось определить, бесплатна ли копка', m);
        else if (!openPit(o, it)) put('pit', nm(o.item), 'skip', 'бесплатно копают до ' + tier.depth + ' м, дальше платно', m);
        else if (gave(u, 'pit')) put('pit', nm(o.item), 'skip', 'сегодня здесь уже копал', m);
        else if (huntRoom('pit') <= 0) put('pit', nm(o.item), 'skip', huntDry('pit'), m);
        else { spent.pit = (spent.pit || 0) + 1; send1(item('remoteMonsterPit', { objId: o.id, itemId: PIT }), 'pit', nm(o.item), m); }
      }
    }
    if (objects.some((o) => T(o) === 'fruitTree')) {
      const had = watered().some((e) => e.user === u), full = watered().length >= WATER, [e] = isNpc(u) ? [] : water(u, objects);
      if (e) send1(e, 'water', 'Плодовые деревья');
      else put('water', 'Плодовые деревья', 'skip', isNpc(u) ? 'у персонажей не поливают' : had ? 'сегодня здесь уже поливал' : full ? 'дневной лимит исчерпан, сервер засчитал ' + watered().length + ' из ' + WATER : 'нет дерева, которому нужен полив');
    }
    return { ev, rows, rowOf, put };
  }
  const lootText = (list) => { const sum = new Map(); for (const p of list) { const k = p.type === 'coins' ? 'монеты' : p.type === 'xp' ? 'опыт' : p.type === 'shovel' ? 'лопата' : nm(p.item || p.id || p.type); sum.set(k, (sum.get(k) || 0) + (p.count || 1)); } return [...sum].map(([k, n]) => k + ' ' + n).join(', '); };
  // Ответ на сундук сервер присылает двумя записями: сначала номер события, следом без номера добыча или отказ.
  function huntReplies(got, rowOf) {
    let row = null;
    for (const x of got) {
      if (!x) continue;
      if (x.id !== undefined && sent.has(x.id)) row = rowOf.get(sent.get(x.id)) || null;
      if (!row) continue;
      if (x.type === 'alert' && typeof x.msg === 'string') row.srv = /^(SERVER_[A-Z_]+|SWEEPER_GUARD_SERVER)$/.test(x.msg) ? x.msg : 'неизвестный';
      if (x.type === 'pickup' && x.action === 'add') row.got = lootText(x.pickups || []);
    }
    const seen = new Set(sent.values());
    for (const [e, r] of rowOf) {
      if (!seen.has(e)) { r.res = 'skip'; r.why = muted.has(e.action) ? 'не отправлял: сервер уже несколько раз отказал' : 'не успел: обход остановили'; continue; }
      if (r.res !== 'sent') continue;
      if (e.action === 'remoteMonsterPit' && r.srv === 'SERVER_MONSTER_PIT_DIG_OK') r.res = 'ok';
      if (e.action === 'remoteFriendTransform' && r.srv === 'SERVER_FRIEND_TRANSFORM_LIMIT_REACHED') trapsOver = mskDay();
      if (r.srv === 'SWEEPER_GUARD_SERVER') { r.res = 'skip'; r.why = 'ловушки охраняет Дворник'; continue; } // гостю это заранее не видно
      if (e.action !== 'pick' && e.action !== 'remoteFriendTransform') continue;
      if (r.srv === 'SERVER_PICKUPBOX_STOLEN') { r.res = 'gone'; r.why = 'уже забрал другой игрок'; } else if (r.srv === 'SERVER_PICKUPBOX_GUARDED') r.res = 'guard';
      else if (r.srv || !r.got) { r.res = 'no'; r.why = r.srv ? 'сервер отказал' : 'сервер не прислал добычу'; } else r.res = 'ok';
    }
  }
  async function huntDigs(u, v, put) {
    const why = (text) => { put('dig', 'Клады', 'skip', text); return ''; }, left = digsLeft(u);
    if (!left) return why('сервер не сообщил, сколько осталось лопат');
    if (left.day <= 0) return why('дневной лимит лопат исчерпан: ' + DIGS.day + ' из ' + DIGS.day);
    if (left.own <= 0) return why('бесплатные лопаты у этого игрока на сегодня кончились');
    if (v.isAway) return why('сервер сообщил, что хозяин давно не заходил: копать у него нельзя');
    if (v.haveTreasure !== true) return why(v.haveTreasure === false ? 'сервер сообщил, что кладов у него сегодня больше нет' : 'сервер не сообщил, есть ли здесь клады');
    const o = v.gameObjects, old = kladFor(u, o), spots = [...(old ? [old] : []), ...digSpots(o, 9).filter((s) => !old || s.id !== old.id)];
    if (!old && klads()[u]) rememberKlad(u, null);
    if (!spots.length) return why('на ферме нет подходящих мест');
    const budget = { free: left.day, mine: left.own, spades: 0 }; // супер-лопаты в этой цели не тратим
    const { rep, refused } = await digHere(u, spots, budget, guests(), async (s, got) => {
      const bad = (got.find((e) => e.type === 'alert' && e.msg !== 'SERVER_TREASURE_FOUND') || {}).msg, loot = got.filter((e) => e.type === 'pickup' && e.action === 'add').flatMap((e) => e.pickups || []), found = got.some((e) => e.type === 'alert' && e.msg === 'SERVER_TREASURE_FOUND');
      const ok = !bad && (found || loot.length > 0);
      if (!bad) countDig(u, -1);
      put('dig', nm(s.item), ok ? 'ok' : 'no', ok ? '' : bad ? 'сервер отказал' : 'сервер не прислал добычу', { ...(loot.length ? { got: lootText(loot) } : {}), ...(bad ? { srv: String(bad).slice(0, 60) } : {}), ...(found ? { klad: 1 } : {}) });
      if (bad) budget.mine = 0; // что бы ни ответил сервер, у этого игрока больше не копаем
      else if (loot.some((p) => p.type === 'shovel')) { await take(got); got.forEach((e) => taken.add(e)); countDig(u, 1); budget.mine++; budget.free++; } // в кладе нашлась лопата: игра даёт ещё одну копку здесь же
    });
    await take(rep);
    const rest = digsLeft(u);
    put('left', 'Лопаты', 'info', 'осталось здесь ' + rest.own + ', всего на сегодня ' + rest.day);
    return refused;
  }
  // Пряники, полив и ямы засчитаны, только если сервер внёс их в своё состояние. S должно быть свежим.
  function huntSettle(log) {
    const day = (t) => new Date(t + 3 * 3600e3).toISOString().slice(0, 10);
    for (const [u, e] of Object.entries(log.by)) for (const r of e.rows) {
      if (r.res !== 'sent') continue;
      const there = r.k === 'tree' ? gave(u, 'tree', r.id) : r.k === 'water' ? watered().some((x) => x.user === u) : r.k === 'cone' ? cones().some((x) => x.user === u) : r.k === 'table' ? tables().some((x) => x.user === u) : r.k === 'pit' && gave(u, 'pit');
      if (there) r.res = 'ok';
      else if (day(e.t) !== mskDay()) { r.res = 'skip'; r.why = 'сутки сменились раньше, чем удалось проверить'; } else { r.res = 'no'; r.why = ['tree', 'water', 'pit', 'cone', 'table'].includes(r.k) ? 'сервер не засчитал' : 'связь оборвалась, ответа нет'; }
    }
  }
  async function huntWalk() {
    if (!on('visits')) return 0;
    const log = huntLog(), prefix = user.split('.').slice(0, 2).join('.') + '.', people = npcs(), mates = (await friendIds()).map((id) => prefix + id), level = await levelOf(mates);
    mates.sort((a, b) => level(b) - level(a));
    const cards1 = await cards(people.filter((u) => !u.startsWith('[BOT]'))), name = (u) => (isNpc(u) ? (cards1.get(u) || {}).name || (IT[u] || {}).name || 'Сосед ' + u.split('.').pop() : levels.names.get(u) || '');
    huntSettle(log); // прошлый обход могли прервать до ответа сервера
    const all = [...people, ...mates], todo = all.filter((u) => huntWants(log, u)), gold = () => (S.storageItems.find((x) => x.item === '@SHOVEL_EXTRA') || {}).count || 0;
    let seen = 0, wait = 0, extra = gold(), stopDig = '', surprises = 0;
    const check = async () => { // сверка с сервером
      wait = 0;
      await goTo(user); await restart();
      huntSettle(log);
      if (gold() < extra) { stopDig = 'на складе убавились супер-лопаты'; say('супер-лопат на складе стало меньше, хотя скрипт их не тратит: копать прекращаю', true); }
      extra = gold();
      saveHunt(log, all);
    };
    saveHunt(log, all);
    try {
      for (const u of todo) {
        if (!alive() || !hunting()) break;
        doing('Обходит ' + (isNpc(u) ? 'персонажей' : 'друзей') + ' и копает клады: ' + ++seen + ' из ' + todo.length);
        const old = log.by[u] || {}, e = { n: name(u), l: isNpc(u) ? (IT[u] || {}).level || 0 : level(u), t: Date.now(), rows: old.rows || [] };
        const lost = (why) => { log.by[u] = { ...e, err: why, fail: (old.fail || 0) + 1 }; };
        sent.clear(); huntAt = u;
        let v;
        try { v = (await goTo(u)).find((x) => x.type === 'gameState' && x.gameObjects); } catch (x) { lost('ошибка запроса: ' + x.message); throw x; }
        if (!v) { lost('сервер не прислал ферму'); continue; }
        if (v.location && v.location.id !== 'main') { lost('открылся не домашний остров'); continue; }
        const { ev, rows, rowOf, put } = huntPlan(u, v.gameObjects);
        log.by[u] = { ...e, rows: (e.rows = [...e.rows, ...rows]), part: true, fail: (old.fail || 0) + 1 }; // part: визит не закончен
        const note = (k, at, res, why, more) => e.rows.push({ k, at, res, ...(why ? { why } : {}), ...more });
        sent.clear();
        if (ev.length) { const got = await act(ev); huntReplies(got, rowOf); await take(got); wait += ev.filter((x) => x.action !== 'pick').length; }
        sent.clear();
        let refused = '';
        if (alive() && hunting()) { if (stopDig) note('dig', 'Клады', 'skip', 'копка остановлена: ' + stopDig); else refused = await huntDigs(u, v, note); }
        sent.clear();
        if (alive() && hunting()) { delete log.by[u].part; delete log.by[u].fail; }
        if (refused === 'SERVER_REMOTE_TREASURE_NO_TRIES') { // счёт разошёлся с сервером: берём его счёт, а после третьего раза больше не пробуем
          if (++surprises === 3) stopDig = 'сервер трижды ответил ' + refused;
          await check();
        } else if (wait >= checkEach()) await check(); else if (seen % 10 === 0 || isNpc(u)) saveHunt(log, all);
      }
      await check();
    } finally { huntAt = ''; saveHunt(log, all); }
    walkLeft = !alive() || !hunting() || all.some((u) => huntWants(log, u));
    huntNews(log, all, seen);
    return seen;
  }
  function huntNews(log, all, seen) { // в общий журнал — без имён: он уходит в отчёты
    if (!seen) { say('сегодня все персонажи и друзья уже обойдены'); return; }
    const s = saveHunt(log, all), why = new Map();
    say(huntText(s).replace(/\n/g, ' '));
    for (const e of Object.values(log.by)) for (const t of new Set([...(e.err ? ['ферма не открылась: ' + e.err] : []), ...e.rows.filter((r) => (r.res === 'skip' || r.res === 'no') && r.why).map((r) => HUNT_KIND[r.k] + ': ' + r.why + (r.srv ? ' (' + r.srv + ')' : ''))])) why.set(t, (why.get(t) || 0) + 1);
    if (why.size) say('пропущено: ' + [...why].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([t, n]) => t + ' (ферм: ' + n + ')').join('; '));
  }
  const HUNT_KIND = { dig: 'клады', chest: 'сундуки', bag: 'мешки кладоискателей', other: 'другие предметы', tree: 'пряники', water: 'полив', pit: 'яма', cone: 'Чудо-ель', table: 'праздничные столы', trap: 'ловушки', left: 'лопаты' };
  function huntText(s) { // сводка под целью
    if (!s) return 'Ещё не ходил.';
    const of = (n, all) => num(n) + (all ? ' из ' + num(all) : '');
    return [...(s.day === mskDay() ? [] : ['Обход за ' + s.day.split('-').reverse().slice(0, 2).join('.') + ', сегодня ещё не ходил.']), 'Посещено персонажей: ' + of(s.npc, s.npcAll) + ', друзей: ' + of(s.mates, s.matesAll) + '.',
      s.left === null ? 'Лопаты: сервер не сообщил остаток, поэтому не копаю.' : 'Бесплатных лопат использовано: ' + s.used + ', осталось: ' + s.left + '. Выкопано кладов: ' + s.klads + '.' + (s.found ? ' Лопат нашлось в кладах: ' + s.found + ', каждая дала ещё одну копку.' : ''),
      'Собрано сундуков: ' + s.chest + ', мешков кладоискателей: ' + s.bag + ', других предметов: ' + s.other + '. Пропущено под охраной: ' + s.guard + '.',
      'Пряников под ёлки: ' + s.tree + ' (за день ' + s.lim.tree.join(' из ') + '), поливок: ' + s.water + ' (за день ' + s.lim.water.join(' из ') + '), бесплатных копок в ямах: ' + s.pit + '.',
      ...(s.lim.cone ? ['Сборов с Чудо-ели: ' + s.cone + ' (за день ' + s.lim.cone.join(' из ') + '), подарков на праздничные столы: ' + s.table + ' (за день ' + s.lim.table.join(' из ') + '), ловушек, мячей и сугробов: ' + s.trap + ' (за день ' + s.lim.trap.join(' из ') + ').'] : []),
      'Ошибок: ' + s.bad + '.'].join('\n');
  }
  function huntLines(e) { // один игрок в журнале обхода
    const how = { ok: 'готово', sent: 'отправлено, ответа ещё нет', no: 'не вышло', gone: 'не досталось', guard: 'пропущено, охраняет сторож', skip: 'пропущено' };
    const line = (r) => (r.res === 'info' ? '  ' + r.at + ': ' + r.why : '  ' + (r.k === 'dig' && r.res !== 'skip' ? 'Копка, ' : '') + r.at + (r.n > 1 ? ' × ' + r.n : '') + (r.m !== undefined ? ', выкопано ' + r.m + ' м' : '') + ': ' + how[r.res] + (r.why ? ', ' + r.why : '') + (r.klad ? ', секретный клад' : '') + (r.got ? ', добыча: ' + r.got : '') + (r.srv ? '; ответ ' + r.srv : ''));
    return [(e.n || 'Игрок без имени') + (e.npc ? ', персонаж' : '') + (e.l ? ', уровень ' + e.l : '') + ', ' + new Date(e.t).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' }), ...(e.err ? ['  ' + e.err] : e.rows.length ? e.rows.map(line) : ['  делать нечего'])].join('\n');
  }

  const nm = (id) => (IT[bare(id)] || {}).name || bare(id);
  // мусор: дешёвые украшения, которые не нужны заданиям и которые можно купить заново за монеты
  const junk = () => { const keepIds = later(); return G.filter((o) => { const it = IT[bare(o.item)] || {}; return it.type === 'decoration' && reachable(o) && it.sellCoins > 0 && it.sellCoins <= settings.junkPrice && !keepIds.has(it.id) && canBuy(it, Infinity); }); };

  // ---------------------------------------------------------------- управление

  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('autozf') : null;
  const tell = (message) => { if (channel) channel.postMessage(message); };
  const MINUTE = 60e3;
  let fails = {}, connected = 0, screenedAt = 0;
  // Сколько раз подряд пробуем и сколько минут ждём между попытками. Дольше — только решение человека.
  const TRIES = { login: 12, maint: 12, server: 3 }, CALM_TRIES = { login: 3, maint: 12, net: 5, odd: 3, server: 3, bug: 3 }, CALM_WAIT = [5, 15, 30, 60];

  async function open() { // открыть игровую сессию, если её нет
    if (shared.trouble && shared.trouble !== 'login') { shared.trouble = shared.problem = ''; publish(); } // новая попытка: прежняя ошибка уже не важна, в журнале она осталась
    if (key === null || Date.now() - connected > 12 * 60 * MINUTE) { doing('Открывает игру'); await connect(); connected = Date.now(); }
    await restart();
    if (step && before && before.user === user) tally(step);
    step = ''; before = { user, xp: S.experience, coins: S.gameMoney };
  }
  function trouble(e, again) { // запомнить беду человеческими словами и сказать, сколько ждать
    key = null;
    if (['TimeoutError', 'AbortError'].includes(e.name)) e = new Trouble('net', 'Сайт игры отвечает слишком медленно.'); // оборвалось посреди ответа
    const kind = e instanceof Trouble ? e.kind : 'bug', calmly = settings.careful;
    if (kind === 'bug') { console.error('autoZF:', e); store.set('errors', [...store.get('errors', []), { t: Date.now(), v: VERSION, phase: shared.phase, text: String(e.stack || e.message).replace(/https?:\/\/\S+?(?=:\d+:\d+)/g, '').slice(0, 600) }].slice(-10)); shareReport(60); }
    shared.trouble = kind;
    if (kind === 'halt') { shared.problem = e.message; return 0; } // причину halt() уже записал
    if (fine >= 30) fails = {}; // после прошлой беды долго всё шло хорошо: это не «подряд»
    fine = 0;
    const n = (fails[kind] = (fails[kind] || 0) + 1), all = Object.entries(fails).reduce((a, [k, x]) => a + (k === 'other' ? 0 : x), 0);
    if (kind === 'other') {
      step = ''; // в другом окне играет человек: его прирост не наш
      const soon = Date.now() - screenedAt < MINUTE; // это была наша же вкладка с игрой, её уже закрыли
      const wait = calmly ? [15, 30, 60][Math.min(n, 3) - 1] : 15;
      shared.problem = 'Игра открыта в другом окне. Сервер пускает только одно' + (again ? ', поэтому autoZF подождёт и попробует снова.' : ': закройте игру и повторите.');
      if (!soon || !again) say('игра открыта в другом окне' + (again ? ', жду ' + wait + ' минут' : ''));
      return soon ? 5000 : wait * MINUTE;
    }
    const most = (calmly ? CALM_TRIES : TRIES)[kind] || 20, enough = again && (n >= most || all >= 20); // дальше без человека не разобраться
    const wait = Math.max(e.wait || 0, MINUTE * (kind === 'maint' ? 30 : calmly ? CALM_WAIT[Math.min(n, CALM_WAIT.length) - 1] : kind === 'login' ? 5 : Math.min(all, 15)));
    const next = enough ? '' : again ? ' Следующая попытка через ' + Math.round(wait / MINUTE) + ' мин.' : '';
    if (kind === 'login') {
      shared.problem = 'Вы не вошли на сайт. Войдите' + (again ? ', и autoZF продолжит сам.' : ' и повторите.');
      if (enough) halt('Вход на сайт не выполнен, попыток подряд: ' + n + '. Войдите сами и запустите autoZF снова.', 'login'); else say('вход на сайт не выполнен.' + next, true);
      return wait;
    }
    shared.problem = kind === 'bug' ? 'Внутренняя ошибка autoZF: ' + e.message : e.message;
    if (enough) halt(shared.problem + ' Ошибок подряд: ' + n + '.', kind); else say(shared.problem + (again && !calmly ? ' Попробую снова.' : '') + next, true);
    return wait;
  }
  let toldCare = '';
  function careNote(always = false) { // в журнале видно, в каком режиме идёт работа
    const text = 'Максимально аккуратный режим: ' + (settings.careful ? 'ВКЛЮЧЁН. Действия по одному, после каждого ответа пауза, круги реже' : 'ВЫКЛЮЧЕН, скорость: ' + (settings.turbo ? '«Турбо»' : settings.speed === 'x2' ? '«х2»' : 'реалистичная'));
    if (always || toldCare !== text + goal()) say(text);
    toldCare = text + goal();
  }
  // «Ходить в гости»: обошли всех, кого можно, — следующий обход через сутки от начала этого. Срок переживает перезагрузку страницы.
  const DAY = 24 * 60 * MINUTE;
  let walkLeft = true, hurry = false; // walkLeft: обход не закончен; hurry: человек просит начать сейчас
  const WALKS = { guests: 'walkAt', treasure: 'huntAt' }; // цели, которые ходят раз в сутки, и где лежит срок следующего обхода
  const walkRest = () => (WALKS[goal()] ? Math.min(DAY, Math.max(0, store.get(WALKS[goal()] + '.' + store.get('user', ''), 0) - Date.now())) : 0);
  async function full() { // полный круг; возвращает, сколько ждать следующего
    const began = Date.now();
    walkLeft = true; freshRound(); careNote();
    acts = {}; stages = {}; stageName = '';
    doing('Подключается к игре');
    await open();
    const was = shared.me;
    doing('Работает на ферме');
    await field(); // сначала своя ферма: обход друзей долгий, урожай не ждёт
    if (alive()) await stage('islands', islands);
    farmDetail();
    shareReport(); // первый отчёт не ждёт конца круга
    if (alive()) { doing('Встречает гостей'); await stage('guests', async () => { await hostGuests(); await answerKnocks(); }); }
    if (alive() && (ordinary() || goal() === 'guests')) { doing('Читает Беседку, новости и обмены'); try { if (ordinary() || on('besedka')) await readBesedka(); if (ordinary()) { await readNews(); await readTrades(); } } catch (e) { if (e.kind !== 'net') throw e; } } // без неё круг тоже полезен
    if (alive()) { doing('Раздаёт подарки'); await stage('gifts', wishGifts); }
    // «Ходить в гости»: один проход, только ивентовые постройки. Обычные ёлки в этой цели не нужны совсем.
    if (alive() && touring()) await stage('knocks', eventWalk);
    else if (alive() && hunting()) await stage('digs', huntWalk);
    else {
      if (alive()) await stage('knocks', async () => { await patrol(); await helpTrees(); });
      if (alive()) await visits(); // только те, у кого сегодня ещё не были: новые друзья попадают сюда сразу
    }
    await restart();
    if (on('host')) replyNews();
    refusalNote(); fails = {}; shared.cycles++; goalNote();
    // пока обходили друзей, урожай мог созреть: тогда следующий круг через минуту
    const t = now();
    const times = ripe() || idleCook() ? [t] : G.map((o) => o.jobFinishTime || o.jobEndTime).filter((x) => x > t), signed = (n) => (n >= 0 ? '+' : '−') + Math.abs(n).toLocaleString('ru');
    say('круг закончен: опыт ' + signed(S.experience - was.xp) + ', монеты ' + signed(S.gameMoney - was.coins));
    const daily = (touring() || hunting()) && !walkLeft, [least, most] = settings.careful ? [15, 60] : [1, 15], back = settings.careful && WALKS[goal()] && walkLeft, ready1 = back ? 0 : times.length ? Math.min(...times) - t : most * MINUTE;
    const wait = daily ? Math.max(began + DAY - Date.now(), MINUTE) : Math.min(Math.max(ready1 + 5e3, least * MINUTE), most * MINUTE);
    if (settings.careful && !daily) {
      const why = back ? 'обход не закончен, потом вернусь к оставшимся' : ready1 + 5e3 < least * MINUTE ? 'круги идут не чаще раза в ' + least + ' минут' : ready1 < most * MINUTE ? 'раньше ничего не созреет и рабочие не вернутся' : 'готового долго не будет, проверю раз в час';
      if (told.pause !== why) say('жду ' + Math.round(wait / MINUTE) + ' мин: ' + why);
      told.pause = why;
    }
    if (daily) { keep(WALKS[goal()], Date.now() + wait); say('следующий обход друзей через 24 часа после начала этого'); }
    stageMark(''); farmDetail(); roundDetail(Date.now() - began, wait);
    shareReport();
    return wait;
  }

  // Отдельные действия с кнопок. Кнопка разрешает своё, даже если в настройках оно выключено.
  const TASKS = {
    round: ['Один круг', 'Всё, что включено на вкладке «Что делать», один раз.', full],
    farm: ['Собрать и посадить', 'Только грядки: урожай, продажа лишнего, посадка.', async () => { mask = (k) => k === 'crops' || (k === 'sellCrops' && settings.sellCrops); await open(); doing('Собирает и сажает'); await field(); }],
    knocks: ['Постучать в постройки', 'К друзьям с дворцами и ёлками, пока сервер принимает бесплатные подарки.', async () => { mask = (k) => k === 'treats' || settings[k]; await open(); if (!(await stage('knocks', patrol))) { delete told['']; if (!skipNews('', 'стучать пока некуда')) say('стучать пока некуда: подарки уже лежат везде, где есть подходящие постройки'); } }],
    visits: ['Обойти друзей', 'Всех, у кого сегодня ещё не были: сундуки, клады, бесплатные подарки.', async () => { mask = (k) => k === 'visits' || settings[k]; await open(); if (!(await visits())) say('сегодня уже у всех были'); }],
    guests: ['Принять гостей и зайти в ответ', 'Забрать их подарки и положить бесплатный в ответ.', async () => { mask = (k) => k === 'host' || k === 'answer' || settings[k]; await open(); doing('Встречает гостей'); await stage('guests', async () => { await hostGuests(); await answerKnocks(); }); }],
    gifts: ['Раздать подарки', 'Бесплатный подарок каждому другу, кому сегодня ещё не дарили.', async () => { mask = (k) => k === 'freeGifts' || settings[k]; await open(); doing('Раздаёт подарки'); if (!(await stage('gifts', wishGifts))) say('сегодня подарки уже получили все'); }],
  };
  async function perform(name) {
    const [title, , run] = TASKS[name];
    if (halted()) return;
    cancelled = false; shared.task = name; freshRound(); careNote(true);
    say('начато: ' + title.toLowerCase());
    try { await run(); if (!shared.trouble) say('закончено: ' + title.toLowerCase()); } catch (e) { trouble(e, false); } finally { mask = null; cancelled = false; shared.task = ''; doing(''); }
  }
  let pending = ''; // действие, которое ждёт конца круга

  // ---------------------------------------------------------------- отправка коллекций

  // Отдельный инструмент: с целями, кругами и настройками не связан, при работающем autoZF не запускается.
  // Откуда известны правила: docs/client.md, «Отправка коллекций». Ник и номер получателя в журнал и отчёты не пишем, только в этот браузер.
  let parcel = null; // идёт отправка: { uid, ids }. Пока она идёт, harmless() не пропустит ни другого получателя, ни других вещей
  let offer = null; // что показано человеку на подтверждение: { to, total, kept, changed }
  let parcelNote = '';
  const CHECK_EVERY = 50, GIVE_UP = 5, RETRY = [5000, 15000, 30000]; // сверка остатков; отказов подряд; паузы, если пропала связь
  const parcelIds = () => { // предметы коллекций, кроме тех, что игра передавать не даёт (excluded_collections)
    const no = new Set(((IT.excluded_collections || {}).items || []).map(bare)), yes = new Set(), closed = new Set();
    for (const c of Object.values(IT)) if (c.type === 'collection') for (const x of c.items || []) if ((IT[bare(x)] || {}).type === 'collectionItem') (no.has(c.id) ? closed : yes).add(bare(x));
    for (const id of closed) yes.delete(id);
    return yes;
  };
  function parcelStock() {
    const ids = parcelIds(), all = Object.entries(S.collectionItems || {}).filter(([, n]) => Number.isInteger(n) && n > 0), list = all.filter(([id]) => ids.has(id)).map(([id, n]) => ({ id, n }));
    const sum = (rows) => rows.reduce((a, [, n]) => a + n, 0), total = list.reduce((a, x) => a + x.n, 0);
    return { list, total, kept: sum(all) - total };
  }
  async function findPlayers(name, level) { // тот же поиск, что на странице «Игроки»: ник или номер
    const rows = new Map(), me = store.get('user', '').split('.').pop();
    let url = '/players?sort=id&q=' + encodeURIComponent(name), cut = false;
    for (let n = 0; url; n++) {
      if (n === 10) { cut = true; break; }
      const d = await page(url);
      for (const li of d.querySelectorAll('[data-friend-id]')) {
        const id = li.getAttribute('data-friend-id'), text = (sel) => ((li.querySelector(sel) || {}).textContent || '').trim(), lv = text('.person-login').match(/Уровень\s+(\d+)/), src = (li.querySelector('img.ava') || { getAttribute: () => '' }).getAttribute('src') || '';
        if (/^\d+$/.test(id) && id !== me) rows.set(id, { id, name: text('.person-name'), level: lv ? +lv[1] : null, avatar: /^\/(?!\/)/.test(src) ? src : '', friend: !!li.querySelector('form[action^="/profile/friends/remove"]') });
      }
      const next = [...d.querySelectorAll('a')].find((a) => a.textContent.trim().startsWith('Дальше')), href = next ? next.getAttribute('href') : '';
      url = href.startsWith('/players') ? href : '';
    }
    const all = [...rows.values()], low = name.toLowerCase(), exact = all.filter((p) => (p.name.toLowerCase() === low || p.id === name) && (!level || p.level === level));
    return { exact: exact.length > 0, list: exact.length ? exact : all, cut };
  }
  // Работает одна, как действие с кнопки: замок общий со всеми вкладками, вторая отправка рядом не начнётся.
  async function solo(run) {
    if (working() || wanted() || pending || siteWarning() || halted() || !navigator.locks) return false;
    takeOver();
    return navigator.locks.request('autozf', { ifAvailable: true }, async (lock) => {
      if (!lock) return false;
      store.set('state', { ...store.get('state', EMPTY), base: null, cycles: 0 });
      begin();
      shared.task = 'parcel';
      freshRound(); careNote(true);
      try { await run(); } catch (e) { trouble(e, false); parcelNote = shared.problem; } finally { parcel = null; cancelled = false; finish(); }
      return true;
    });
  }
  const BUSY = 'autoZF сейчас занят. Остановите его на главной вкладке и повторите.', STOPPED = 'autoZF остановлен для безопасности. Причина на главной вкладке, снимите остановку там.';
  async function parcelCount(to) { // шаг перед подтверждением: только читает
    offer = null; parcelNote = '';
    const ok = await solo(async () => {
      doing('Считает предметы коллекций');
      await open();
      const uid = user.split('.').slice(0, 2).join('.') + '.' + to.id;
      if (uid === user) { parcelNote = 'Это ваш собственный аккаунт.'; return; }
      if (!(await cards([uid])).has(uid)) { parcelNote = 'Игра не нашла этого игрока: возможно, он ещё ни разу не заходил на ферму.'; return; }
      const { total, kept } = parcelStock();
      if (!alive()) return;
      if (total) offer = { to: Object.freeze({ ...to, uid }), total, kept }; else parcelNote = 'Предметов коллекций, которые можно передать, у вас нет.';
    });
    if (!ok) parcelNote = halted() ? STOPPED : BUSY;
    draw();
  }
  async function parcelSend(deal) { // вызывается только кнопкой «Подтвердить отправку»
    parcelNote = '';
    const ok = await solo(async () => {
      doing('Готовит отправку коллекций');
      await open();
      const { list, total, kept } = parcelStock(), began = Date.now();
      if (total !== deal.total) { offer = { ...deal, total, kept, changed: true }; return; } // подтверждали другое число: спросить ещё раз
      const { uid, ...to } = deal.to, run = { to, total, kept, sent: 0, skipped: 0, why: {}, now: '', stop: '', active: true, at: began, end: 0 }, log = [];
      const purse = [S.cashMoney, S.gameMoney], halt = (text) => { throw new Trouble('parcel', text); };
      const save = () => { keep('parcel', run); keep('parcelLog', log.slice(-5000)); const n = run.sent + run.skipped; doing('Отправляет коллекции: ' + n + ' из ' + total + (n > 4 && n < total ? ', ещё ' + left((Date.now() - began) / n * (total - n)) : '')); };
      let open1 = ''; // отправлен, а исход ещё не записан
      const note = (id, result) => { open1 = ''; log.push([Date.now(), nm(id) + ' (' + id + ')', result]); save(); };
      const check = () => { // после каждого чтения состояния: деньги целы, остаток сходится с тем, что отправлено
        if (S.cashMoney < purse[0] || S.gameMoney < purse[1]) halt('Во время отправки уменьшились монеты или зомбаксы. Такого быть не должно, напишите автору.');
        const have = list.reduce((a, x) => a + (S.collectionItems[x.id] || 0), 0);
        if (have !== total - run.sent) halt('Остаток предметов не сошёлся: должно быть ' + (total - run.sent) + ', на сервере ' + have + '.');
      };
      const reread = async (lost) => { // что с предметом на самом деле
        if (!lost) return restart();
        for (const pause of RETRY) {
          await nap(pause, 'hero');
          key = null;
          try { return await open(); } catch (e) { if (!['net', 'odd'].includes(e.kind)) throw e; }
        }
        halt('Нет связи с игрой. Дошёл ли последний предмет, неизвестно: «' + run.now + '». При новом запуске остатки будут прочитаны заново.');
      };
      parcel = { uid, ids: new Set(list.map((x) => x.id)) };
      say('отправка коллекций: начата, предметов ' + total);
      let refused = 0, sure = 0, lostNow = 0;
      try {
        for (const { id, n } of list) {
          run.now = nm(id); save();
          for (let k = 0; k < n;) {
            if (!alive()) halt('Вы остановили отправку.');
            const e = { type: 'gift', action: 'sendGift', gift: { item: '@' + id, count: 1, user: uid, msg: '' } }, had = S.collectionItems[id] || 0;
            if (!harmless(e)) halt('Предмета «' + nm(id) + '» больше нет в коллекции.');
            let got = [], lost = false;
            open1 = id;
            try { got = await send([e]); } catch (x) { if (!['net', 'odd'].includes(x.kind)) throw x; lost = true; }
            const start = fired, sendId = evId;
            let done = got.some((x) => x && x.action === 'sendOk' && String(x.id) === String(sendId)), how = 'ok';
            if (done) S.collectionItems[id] = had - 1;
            else { // не подтвердил: повторять вслепую нельзя, смотрим остаток
              await reread(lost);
              const now1 = S.collectionItems[id] || 0;
              done = now1 === had - 1; how = 'checked';
              if (!done && now1 !== had) halt('Остаток «' + nm(id) + '» изменился не так, как ожидалось: было ' + had + ', стало ' + now1 + '.');
            }
            if (done) {
              run.sent++; k++; refused = lostNow = 0; note(id, how);
              if (how === 'checked') check(); else if (run.sent === 1 || ++sure % CHECK_EVERY === 0) { await restart(); check(); }
            } else if (lost) {
              note(id, 'нет связи, предмет остался');
              if (++lostNow > 2) halt('Сайт игры не отвечает.');
            } else {
              const code = (got.find((x) => x && x.type === 'alert' && /^[A-Z0-9_]+$/.test(x.msg)) || {}).msg || 'сервер не подтвердил отправку, предмет остался';
              check();
              if (/LIMIT/.test(code)) { note(id, code); halt('Сервер сообщил о лимите: ' + code + '.'); }
              run.skipped += n - k; run.why[code] = (run.why[code] || 0) + n - k; note(id, code);
              if (++refused >= GIVE_UP) halt('Сервер отказал ' + GIVE_UP + ' раз подряд, последний ответ: ' + code + '.');
              k = n;
            }
            const from = settings.careful ? Date.now() : start;
            for (let wait; alive() && (wait = from + GAME.menu * share() - Date.now()) > 0;) await nap(wait, 'hero'); // как в игре: на каждый подарок открывается окно
          }
        }
        await restart(); check();
      } catch (e) {
        run.stop = e.message || String(e);
        if (open1) note(open1, 'исход неизвестен. ' + run.stop);
        if (e.kind !== 'parcel') throw e;
      } finally {
        Object.assign(run, { active: false, end: Date.now(), now: '' }); save();
        say('отправка коллекций: отправлено ' + run.sent + ' из ' + total + (run.skipped ? ', пропущено ' + run.skipped + ' (' + Object.keys(run.why).join(', ') + ')' : '') + (run.stop ? '. ' + run.stop : ''));
      }
    });
    if (!ok) parcelNote = halted() ? STOPPED : BUSY;
    draw();
  }

  function begin() { // эта вкладка берёт работу на себя
    shared = { ...EMPTY, ...store.get('state', {}), active: true, trouble: '', problem: '', task: '', phase: '', nextAt: 0 };
    mine = true; cancelled = false;
    user = ''; key = null; // пока работала другая вкладка, записи могли измениться: перечитать их при входе
    publish(true);
  }
  function finish() {
    Object.assign(shared, { active: false, phase: '', nextAt: 0, task: '' });
    publish(true);
    mine = false;
    draw();
  }
  // Работает только одна вкладка: та, что держит замок. Остальные ждут очереди и показывают состояние.
  let waiting = null;
  async function lead() {
    if (waiting || !wanted() || !navigator.locks) return;
    waiting = new AbortController();
    try { await navigator.locks.request('autozf', { signal: waiting.signal }, loop); } catch (e) { if (e.name !== 'AbortError') console.error('autoZF:', e); }
    waiting = null;
    if (wanted()) lead(); // пока заканчивали, кнопку нажали снова
  }
  // Новую версию ставит Tampermonkey, но открытая страница работает на старой. Раз в 10 минут открываем рядом невидимую
  // страницу «Об игре» и смотрим, какую версию Tampermonkey вставил туда. Пока она не новее нашей, страницу не трогаем.
  // Сломанная версия о себе не сообщит, и мы останемся на рабочей.
  const LOOK = 10 * MINUTE, FRAME_WAIT = 20e3;
  let looked = Date.now(), looking = false, installed = '', touched = 0; // touched: когда человек последний раз что-то делал на странице
  for (const kind of ['pointerdown', 'keydown', 'wheel']) addEventListener(kind, () => { touched = Date.now(); }, { capture: true, passive: true });
  const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let n = 0; n < 3; n++) if (x[n] !== y[n]) return x[n] > y[n]; return false; };
  async function checkInstalled() {
    if (looking || installed || Date.now() - looked < LOOK * (settings.careful ? 6 : 1) || (settings.careful && !shared.nextAt) || location.pathname !== HOME || !wanted()) return;
    looking = true; looked = Date.now();
    await queued(async () => { await pace(); await lookFrame(); answered(); }).catch(() => {});
    looking = false;
    renew();
  }
  async function lookFrame() {
    const frame = h('iframe', { src: HOME, tabIndex: -1 });
    frame.style.cssText = 'position:fixed;left:-9999px;width:1px;height:1px;border:0;visibility:hidden';
    frame.setAttribute('aria-hidden', 'true');
    document.body.append(frame);
    try {
      for (const end = Date.now() + FRAME_WAIT; Date.now() < end;) {
        await new Promise((done) => setTimeout(done, 500));
        let seen = '';
        try { seen = frame.contentDocument.documentElement.getAttribute('data-autozf-version') || ''; } catch (e) { /* страница ещё не открылась */ }
        if (!seen) continue;
        if (/^\d+\.\d+\.\d+$/.test(seen) && newer(seen, VERSION)) { installed = seen; trace('Tampermonkey поставил версию ' + seen + ': перейду на неё между кругами'); }
        break;
      }
    } finally { frame.remove(); }
  }
  // Переходим только на уже установленную версию и только пока ждём следующего круга, а человек ничего не делает.
  function renew() {
    if (!installed || Date.now() - touched < 2 * MINUTE || location.pathname !== HOME || sending || pending || !wanted()) return;
    if (shared.nextAt - Date.now() < 15e3) return; // идёт круг или он вот-вот начнётся
    store.set('opened', !panel.hidden);
    publish(true);
    location.reload();
  }
  async function loop() {
    if (!wanted()) return;
    begin(); fails = {}; fine = 0; toldCare = '';
    const before = store.get('version', ''), chosen = store.get('settings', {}) || {};
    if (before && before !== VERSION) say('скрипт обновился: ' + before + ' → ' + VERSION);
    store.set('version', VERSION);
    if (LOADER && GM_info.script && newer(String(GM_info.script.version), VERSION)) say('загрузчик уже версии ' + GM_info.script.version + ', а код ещё ' + VERSION + '. Если завтра останется так же, откройте ссылку на загрузчик и переустановите его', true);
    if (before && !store.get('speedTold', false)) say('теперь скорость реалистичная: каждое действие длится столько же, сколько в игре.');
    store.set('speedTold', true);
    if (settings.careful && (chosen.turbo || chosen.speed)) { say('ускорение выключено: с аккуратным режимом оно несовместимо'); saveSettings(); }
    careNote(true);
    trace('запуск: ' + VERSION + ', цель ' + goal() + ', вкладка ' + (document.hidden ? 'в фоне' : 'открыта'));
    if (renewing() && store.get('shareTold', 0) !== SHARE_TERMS) { store.set('shareTold', SHARE_TERMS); say('условия отчётов изменились: ответьте на главной вкладке, отправлять ли их дальше', true); }
    const beat = setInterval(() => { if (shared.nextAt && Date.now() > shared.nextAt + MINUTE) wake('loop'); /* компьютер спал, таймер отстал */ publish(true); renew(); checkInstalled(); shareReport(); }, 60e3); // обход друзей долгий: новости не ждут конца круга
    const flow = friendFlow();
    while (alive()) {
      if (pending) { const name = pending; pending = ''; await perform(name); if (!alive()) break; }
      let delay = hurry ? 0 : walkRest();
      hurry = false;
      const wish = () => JSON.stringify([settings.goal, settings.clearFirst, settings.clearPlots, settings.storyPlots]), asked1 = wish();
      if (!delay) try { delay = await full(); if (wish() !== asked1) delay = Math.min(delay, 1000); /* цель сменили посреди круга: новый круг сразу */ } catch (e) { delay = trouble(e, true); }
      if (!alive() || pending) continue;
      shared.phase = ''; shared.nextAt = Date.now() + delay;
      publish();
      renew(); // новая версия уже стоит: самое время перейти на неё
      await nap(delay, 'loop');
    }
    wake();
    await flow;
    clearInterval(beat);
    if (!halted()) say('остановлено');
    store.set('shareHot', true);
    shareReport(10, 0.5);
    finish();
  }
  let asking = null; // что сделать, когда человек подтвердит разрешение поддержки
  let choosing = null; // что сделать, когда человек решит насчёт отчётов
  function permitted(then) {
    if (!allowed()) { asking = then; show('home'); return false; }
    if (canShare && shareChoice() === null) { choosing = then; show('home'); return false; }
    return true;
  }
  function choose(yes) { const then = choosing; store.set('share', yes); store.set('shareTerms', SHARE_TERMS); choosing = null; if (yes) store.set('shareNext', 0); if (then) then(); if (yes && mine) shareReport(); draw(); }
  function confirmed() { const then = asking; store.set('allowed', true); asking = null; then(); draw(); }
  const HOME = '/about'; // лёгкая страница «Об игре»: сама игра на ней не запущена и сессию не занимает
  function start() {
    if (siteWarning() || !permitted(start)) return;
    store.set('halt', null); // запускает человек: это и есть его решение
    store.set('state', { ...EMPTY, log: (store.get('state', EMPTY).log || []) }); // новый сеанс: прирост считаем заново
    store.set('on', true);
    for (const k of Object.values(WALKS)) store.set(k + '.' + store.get('user', ''), 0); // «Запустить» — значит сейчас
    if (location.pathname !== HOME) { store.set('opened', true); location.assign(HOME); return; } // работает со страницы «Об игре», панель там откроется сама
    if (!working()) shared = { ...EMPTY, ...store.get('state', {}) };
    react();
  }
  function stop() { store.set('on', false); react(); }
  function react() { // «включено» поменяли здесь или в другой вкладке
    if (wanted()) { takeOver(); lead(); } else { if (waiting && !mine) waiting.abort(); wake(); }
    draw();
  }
  async function command(name) {
    if (halted()) { show('home'); return; }
    if (!(name in TASKS) || shared.task || pending || !permitted(() => command(name))) return;
    if (mine && waiting) { pending = name; wake('loop'); draw(); return; }
    if (wanted()) { tell({ command: name }); return; }
    if (siteWarning()) return;
    takeOver();
    await navigator.locks.request('autozf', { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      store.set('state', { ...store.get('state', EMPTY), base: null, cycles: 0 }); // прирост только за это действие
      begin();
      await perform(name);
      finish();
    });
  }
  const resume = () => { if (mine) { hurry = !!shared.nextAt; wake('loop'); } else tell({ resume: true }); }; // «Продолжить сейчас»
  const cancel = () => { if (mine) { cancelled = true; wake(); } else tell({ cancel: true }); };
  if (channel) channel.onmessage = ({ data }) => {
    if (data.screened) { screenedAt = Date.now(); if (mine && shared.trouble === 'other') wake('loop'); }
    if (!mine) return;
    if (data.command) command(data.command);
    if (data.resume) resume();
    if (data.cancel) cancel();
  };
  addEventListener('storage', (e) => {
    if (e.key === 'autozf.on') react();
    else if (e.key === 'autozf.halt') { if (halted() && mine) { cancelled = true; wake(); } draw(); }
    else if (e.key === 'autozf.settings') { readSettings(); wake('friends'); drawSettings(); if (mine) careNote(); }
    else if (e.key === 'autozf.state' && !mine) { shared = { ...EMPTY, ...store.get('state', {}) }; if (working()) takeOver(); draw(); }
  });
  addEventListener('pagehide', () => { if (mine) { shared.active = false; shared.phase = ''; shared.nextAt = 0; clearTimeout(publishTimer); store.set('state', shared); } });

  // ---------------------------------------------------------------- страница игры

  const onPlay = /^\/play\/?$/.test(location.pathname);
  let screen = null, blocked = false;
  const WARNING = '.play-other #playclienth'; // надпись сайта «Обнаружен сторонний скрипт»
  function siteWarning() { // сайт против: останавливаемся и ничего не прячем
    const mark = document.querySelector(WARNING);
    if (!mark || !mark.getClientRects().length) return false;
    if (!blocked) { blocked = true; if (wanted() || working()) halt('Сайт сообщил о стороннем скрипте.'); if (screen) { screen.disconnect(); screen = null; } react(); }
    return true;
  }
  if (onPlay) setInterval(siteWarning, 3000);
  // Игра и autoZF не могут работать одновременно: на /play вместо игры показываем ход работы.
  function takeOver() {
    if (!onPlay || screen || siteWarning()) return;
    document.body.replaceChildren();
    screen = new MutationObserver((changes) => {
      if (siteWarning()) return;
      for (const c of changes) for (const n of c.addedNodes) if (n.parentNode === document.body && !(n.nodeType === 1 && (n.matches(WARNING) || n.querySelector(WARNING)))) n.remove(); // игра могла догрузиться
    });
    screen.observe(document.body, { childList: true });
    tell({ screened: true });
    screenedAt = Date.now();
    draw();
  }
  async function playMyself() { // дождаться, пока autoZF отпустит игру, и загрузить её заново
    cancel(); stop();
    const go = () => { store.set('state', { ...store.get('state', EMPTY), active: false }); location.reload(); };
    setTimeout(go, 20e3);
    if (navigator.locks) await navigator.locks.request('autozf', go); else go();
  }

  // ---------------------------------------------------------------- интерфейс

  // Всё собирается через DOM: чужие строки (имена игроков) попадают на страницу только как текст.
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) if (k in el && k !== 'role') el[k] = v; else el.setAttribute(k, v);
    el.append(...children.filter((c) => c != null));
    return el;
  }
  const num = (n) => Math.round(n).toLocaleString('ru');
  const plus = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + num(Math.abs(n));
  const clock = (t) => new Date(t).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
  const left = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); if (s >= 3600) return Math.floor(s / 3600) + ' ч ' + Math.floor(s % 3600 / 60) + ' мин'; return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const plural = (n, one, few, many) => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .root {
      --bg: #fbfbf8; --card: #f0f1ea; --line: #d9dbd0; --text: #23281f; --soft: #5f6758; --main: #3c6b3a; --onmain: #fff;
      --warnbg: #f8ecd2; --warn: #7a4b00; --off: #a4aa9b;
      font: 15px/1.45 system-ui, "Segoe UI", Roboto, sans-serif; color: var(--text); color-scheme: light;
    }
    @media (prefers-color-scheme: dark) { .root {
      --bg: #1b1f19; --card: #252a22; --line: #3a4135; --text: #e7eae1; --soft: #a5ad9b; --main: #97c98a; --onmain: #14210f;
      --warnbg: #3b2f17; --warn: #f0cd8c; --off: #6d7566; color-scheme: dark;
    } }
    [hidden] { display: none !important; }
    button, input { font: inherit; color: inherit; }
    button { cursor: pointer; }
    button:disabled { cursor: default; opacity: .5; }
    :focus-visible { outline: 2px solid var(--main); outline-offset: 2px; }
    a { color: var(--main); }
    h2 { font-size: 20px; line-height: 1.25; margin: 0; }
    h3 { font-size: 15px; margin: 0 0 4px; }
    p { margin: 0; }
    .soft { color: var(--soft); font-size: 13px; }
    .tour { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 320px; overflow-y: auto; margin: 8px 0; }

    .pill { position: fixed; right: 14px; bottom: 14px; z-index: 2147483646; display: flex; align-items: center; gap: 8px; min-height: 40px;
      padding: 0 16px; border: 1px solid var(--line); border-radius: 20px; background: var(--bg); color: var(--text); font-weight: 600; box-shadow: 0 2px 10px rgb(0 0 0 / .18); }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--off); flex: none; }
    .dot.on { background: var(--main); } .dot.bad { background: #d08a1d; }

    .panel { position: fixed; top: 0; right: 0; bottom: 0; z-index: 2147483647; width: min(430px, 100vw); display: flex; flex-direction: column;
      background: var(--bg); color: var(--text); border-left: 1px solid var(--line); box-shadow: -6px 0 24px rgb(0 0 0 / .18); }
    .top { display: flex; align-items: center; justify-content: space-between; padding: 12px 12px 8px 20px; }
    .top b { font-size: 17px; }
    .close { border: 0; background: none; padding: 8px 10px; border-radius: 8px; color: var(--soft); }
    .close:hover { background: var(--card); }
    .tabs { display: flex; flex-wrap: wrap; flex: none; padding: 0 12px; border-bottom: 1px solid var(--line); }
    .tabs button { flex: 1 1 auto; border: 0; background: none; padding: 10px 4px; font-size: 14px; color: var(--soft); border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
    .tabs button[aria-selected=true] { color: var(--text); font-weight: 600; border-color: var(--main); }
    .body { flex: 1; min-height: 0; overflow: auto; padding: 20px; overscroll-behavior: contain; }

    .home { display: flex; flex-direction: column; gap: 16px; }
    .big { width: 100%; min-height: 52px; border-radius: 12px; border: 1px solid var(--main); background: var(--main); color: var(--onmain); font-size: 17px; font-weight: 600; }
    .big.stop { background: none; color: var(--text); border-color: var(--off); }
    .second { min-height: 40px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); }
    .note { padding: 12px 14px; border-radius: 10px; background: var(--warnbg); color: var(--warn); display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
    .note a { color: inherit; font-weight: 600; }
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); margin: 0; border: 1px solid var(--line); border-radius: 12px; }
    .stats div { padding: 12px 14px; min-width: 0; } .stats div + div { border-left: 1px solid var(--line); }
    .stats dt { color: var(--soft); font-size: 13px; }
    .stats dd { margin: 0; font-size: 19px; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .stats .gain { font-size: 13px; font-weight: 400; color: var(--soft); min-height: 19px; }
    .stats .gain.up { color: var(--main); }
    .log { list-style: none; margin: 6px 0 0; padding: 0; font-size: 14px; }
    .log li { display: grid; grid-template-columns: 46px 1fr; gap: 8px; padding: 6px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
    .log time { color: var(--soft); font-variant-numeric: tabular-nums; } .log .bad { color: var(--warn); }

    .group { border: 0; padding: 0; margin: 0 0 24px; min-width: 0; }
    .group legend { font-weight: 600; font-size: 16px; padding: 0 0 4px; }
    .opt { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 0; border-top: 1px solid var(--line); }
    .opt > span { min-width: 0; } .opt .soft { display: block; } .opt .warn { color: var(--warn); }
    .opt input[type=checkbox] { appearance: none; flex: none; width: 42px; height: 24px; margin: 0; border-radius: 12px; background: var(--off); position: relative; cursor: pointer; transition: background .15s; }
    .opt input[type=checkbox]::after { content: ""; position: absolute; left: 3px; top: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: transform .15s; }
    .opt input[type=checkbox]:checked { background: var(--main); } .opt input[type=checkbox]:checked::after { transform: translateX(18px); }
    .opt input:not([type=checkbox]) { flex: none; width: 104px; min-height: 36px; padding: 0 10px; border: 1px solid var(--off); border-radius: 8px; background: var(--bg); }
    .opt.wide { flex-direction: column; align-items: stretch; gap: 8px; } .opt.wide input, .opt.wide select { width: 100% !important; }
    select { font: inherit; color: inherit; min-height: 36px; padding: 0 10px; border: 1px solid var(--off); border-radius: 8px; background: var(--bg); }
    .task { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; padding: 14px 0; border-top: 1px solid var(--line); }
    .guest { display: flex; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
    .guest > div { min-width: 0; } .guest .cash { flex: none; font-weight: 600; }
    .day { width: 100%; border-collapse: collapse; margin: 6px 0 8px; font-size: 14px; }
    .day th, .day td { padding: 6px 0; text-align: left; border-top: 1px solid var(--line); font-weight: 400; }
    .lines { white-space: pre-line; }
    .about { font-size: 13px; padding: 6px 0 2px; } .about b { display: block; margin-top: 8px; } .about ol, .about ul { margin: 2px 0 0; padding-left: 20px; } .about li { margin: 3px 0; }
    .knocks { display: flex; flex-direction: column; gap: 6px; } .came { list-style: none; margin: 4px 0 0; padding: 0; max-height: 320px; overflow-y: auto; } .came li { padding: 6px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
    .day th + th, .day td + td, .day th + td { text-align: right; padding-left: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .day thead th { border: 0; color: var(--soft); font-size: 13px; } .day tfoot th, .day tfoot td { font-weight: 600; }
    .promo, .mode { display: flex; justify-content: space-between; align-items: center; gap: 14px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; overflow-wrap: anywhere; }
    .promo > div, .mode > div { min-width: 0; } .promo button, .mode button { flex: none; } .home .stack { margin: 0; }
    .preset { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
    .sow { display: flex; flex-direction: column; gap: 6px; } .sow label { display: flex; flex-direction: column; gap: 6px; } .sow select { width: 100%; } .sow .tick { flex-direction: row; align-items: baseline; margin-top: 8px; }
    textarea { width: 100%; font: 12px/1.4 ui-monospace, monospace; color: inherit; background: var(--bg); border: 1px solid var(--off); border-radius: 8px; padding: 8px; }
    .share { display: flex; flex-direction: column; gap: 10px; } .share .row { flex-wrap: wrap; } .task .row { flex-wrap: wrap; }
    .plan { display: flex; flex-direction: column; gap: 8px; } .plan .row { flex-wrap: nowrap; } .plan .row select { min-width: 0; flex: 1; } .plan .row input { width: 96px; flex: none; font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--off); border-radius: 8px; padding: 8px 10px; }
    .past { margin-top: 14px; }
    .quest { padding: 14px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
    .quest ul { list-style: none; margin: 0; padding: 0; font-size: 14px; }
    .quest li { display: flex; justify-content: space-between; gap: 14px; padding: 4px 0; }
    .quest li > span { min-width: 0; } .quest li > b { flex: none; font-variant-numeric: tabular-nums; }
    .quest .done { color: var(--soft); } .quest .done b { font-weight: 400; } .quest .lack { display: block; color: var(--warn); }
    .person { display: flex; align-items: center; gap: 12px; min-width: 0; overflow-wrap: anywhere; } .person > div { min-width: 0; flex: 1; } .person img { flex: none; border-radius: 8px; } .person button { flex: none; }
    .parcel form input { font: inherit; color: inherit; width: 100%; min-height: 40px; padding: 0 10px; border: 1px solid var(--off); border-radius: 8px; background: var(--bg); } .parcel form button { align-self: flex-start; margin-top: 6px; } .parcel progress { width: 100%; accent-color: var(--main); }
    .confirm { padding: 14px; border-radius: 10px; background: var(--warnbg); display: flex; flex-direction: column; gap: 10px; } .confirm .person { width: 100%; }
    .facts { margin: 0; } .facts div { display: flex; justify-content: space-between; gap: 14px; padding: 6px 0; border-top: 1px solid var(--line); } .facts dt { color: var(--soft); flex: none; } .facts dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; min-width: 0; }
    .foot { margin-top: 20px; } .home .stats + p { margin-top: 10px; }
    .stack { display: flex; flex-direction: column; gap: 14px; margin-bottom: 20px; }

    .screen { position: fixed; inset: 0; z-index: 2147483645; overflow: auto; background: var(--bg); }
    .screen > div { max-width: 560px; margin: 0 auto; padding: 40px 20px 60px; display: flex; flex-direction: column; gap: 20px; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; }
    @media (max-width: 480px) { .body { padding: 16px; } .stats dd { font-size: 17px; } .stats div { padding: 10px; } .screen > div { padding-top: 24px; } }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  `;

  const views = []; // всё, что перерисовывается при смене состояния
  function homeView(onScreen) { // главная: одна и та же в панели и вместо игры на /play
    const title = h('h2'), sub = h('p', { className: 'soft' }), big = h('button', { type: 'button' });
    const note = h('div', { className: 'note', role: 'status' }), noteText = h('p'), again = h('button', { type: 'button', className: 'second', textContent: 'Продолжить сейчас', onclick: resume });
    const enter = h('a', { href: '/login', textContent: 'Войти на сайт' });
    const seen = h('button', { type: 'button', className: 'second', textContent: 'Я проверил, снять остановку', onclick: () => { store.set('halt', null); draw(); } });
    note.append(noteText, enter, again, seen);
    const careName = h('b'), careWhy = h('p', { className: 'soft' });
    const careLine = h('div', { className: 'mode care' }, h('div', {}, careName, careWhy), h('button', { type: 'button', className: 'second', textContent: 'Изменить', onclick: () => { show('settings'); fields.careful.focus(); } }));
    const agree = h('button', { type: 'button', className: 'second', textContent: 'Разрешение есть, риск беру на себя', onclick: confirmed });
    const rules = h('div', { className: 'note rules', role: 'status' }, h('p', { textContent: 'Правила сайта запрещают ботов и автоматическую игру. Без письменного разрешения поддержки для вашего аккаунта пользоваться autoZF нельзя: аккаунт могут заблокировать, а прогресс пропадёт. Весь риск вы берёте на себя, автор скрипта за последствия не отвечает. Спросить разрешение можно в разделе «Поддержка» на сайте.' }), h('div', { className: 'row' }, agree, h('button', { type: 'button', className: 'second', textContent: 'Отмена', onclick: () => { asking = null; draw(); } })));
    const cell = (name) => { const value = h('dd'), gain = h('dd', { className: 'gain' }); return { name, value, gain, el: h('div', {}, h('dt', { textContent: name }), value, gain) }; };
    const level = cell('Уровень'), xp = cell('Опыт'), coins = cell('Монеты');
    const stats = h('dl', { className: 'stats' }, level.el, xp.el, coins.el), session = h('p', { className: 'soft' });
    const list = h('ol', { className: 'log' }), journal = h('section', {}, h('h3', { textContent: 'Журнал' }), list);
    const modeName = h('b'), modeWhy = h('p', { className: 'soft' });
    const modeLine = h('div', { className: 'mode' }, h('div', {}, modeName, modeWhy), h('button', { type: 'button', className: 'second', textContent: 'Сменить', onclick: () => { show('settings'); fields.mode.focus(); } }));
    const mySelf = h('button', { type: 'button', className: 'second', onclick: () => { mySelf.disabled = true; mySelf.textContent = 'Открываю игру'; playMyself(); } });
    const el = h('div', { className: 'home' }, h('div', {}, title, sub), note, rules, canShare ? shareQuestion() : null, big, onScreen ? h('div', { className: 'row' }, mySelf, h('button', { type: 'button', className: 'second', textContent: 'Настройки', onclick: () => show('settings') })) : null, careLine, goalView(), modeLine, sowView(), h('div', {}, stats, session), promoView(), dayView(), journal);
    big.onclick = () => { if (wanted()) stop(); else if (working()) cancel(); else start(); };
    let drawn = '';
    views.push(() => {
      const busy = working(), run = wanted(), bad = shared.problem;
      const task = shared.task === 'parcel' ? 'Отправка коллекций' : shared.task && TASKS[shared.task] ? TASKS[shared.task][0] : '';
      const stopped = halted();
      careName.textContent = 'Максимально аккуратный режим: ' + (settings.careful ? 'включён' : 'выключен');
      careWhy.textContent = settings.careful ? 'Действия по одному, с паузами, без ускорений. При предупреждении сайта или игры всё остановится.' : 'Скорость: ' + (settings.turbo ? '«Турбо»' : settings.speed === 'x2' ? '«х2»' : 'реалистичная') + '. Остановка при предупреждениях работает и так.';
      title.textContent = blocked ? 'Остановлен сайтом' : stopped && !busy ? 'Остановлен для безопасности' : !busy ? (run ? 'Запускается' : 'Не запущен') : !run && !task ? 'Останавливается' : shared.trouble === 'other' ? 'Ждёт, пока игра закроется' : shared.trouble === 'login' ? 'Ждёт входа на сайт' : task || (shared.nextAt ? 'Ждёт следующего круга' : 'Играет');
      sub.textContent = stopped && !busy ? 'Ждёт вашего решения.' : !busy ? (run ? 'Подключается к игре.' : 'Нажмите «Запустить», остальное autoZF сделает сам.') : shared.nextAt ? 'Продолжит через ' + left(shared.nextAt - Date.now()) + (shared.nextAt - Date.now() > 36e5 ? ', в ' + clock(shared.nextAt) : '') : shared.phase || 'Подключается к игре';
      big.textContent = busy && !run && !task ? 'Останавливается' : run || busy ? 'Остановить' : 'Запустить';
      big.className = run || busy ? 'big stop' : 'big';
      big.disabled = blocked || !navigator.locks || (busy && !run && (!task || cancelled));
      rules.hidden = !asking; big.hidden = !!(asking || choosing);
      note.hidden = !bad && !blocked && !stopped && navigator.locks;
      seen.hidden = !stopped || blocked || busy;
      noteText.textContent = !navigator.locks ? 'Браузер устарел: обновите его, чтобы autoZF заработал.' : blocked ? 'Сайт сообщил о стороннем скрипте, поэтому autoZF ничего не делает. Напишите в поддержку игры (раздел «Поддержка» на сайте) и спросите, можно ли вам им пользоваться. Чтобы играть самому, выключите autoZF в Tampermonkey и обновите страницу.' : bad;
      if (stopped && !blocked && navigator.locks) noteText.textContent = stopped.why + ' Поэтому ' + new Date(stopped.t).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + ' autoZF прекратил все действия. Проверьте сайт и игру сами. Продолжит он, только если вы нажмёте «Запустить».';
      enter.hidden = shared.trouble !== 'login' && (stopped || {}).kind !== 'login'; again.hidden = !(busy && run && shared.trouble && shared.nextAt);
      mySelf.textContent = mySelf.disabled ? mySelf.textContent : run || busy ? 'Остановить и играть самому' : 'Играть самому';
      const me = shared.me, base = shared.base, m = shared.mode;
      modeLine.hidden = !m;
      if (m) { modeName.textContent = 'Режим «' + (MODE_NAMES[m.name] || 'Обычный') + '»'; modeWhy.textContent = m.why.charAt(0).toUpperCase() + m.why.slice(1) + '.'; }
      stats.hidden = session.hidden = !me;
      if (me) for (const [c, k] of [[level, 'level'], [xp, 'xp'], [coins, 'coins']]) {
        const gain = base ? me[k] - base[k] : 0;
        c.value.textContent = num(me[k]); c.gain.textContent = gain ? plus(gain) : ''; c.gain.className = gain > 0 ? 'gain up' : 'gain';
      }
      if (base) session.textContent = 'Прирост за сеанс, с ' + new Date(base.at).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + '. ' + (shared.cycles ? 'Кругов: ' + shared.cycles + '.' : '');
      const mark = shared.log.length + ':' + (shared.log.at(-1) || {}).t;
      journal.hidden = !shared.log.length;
      if (mark !== drawn) { drawn = mark; list.replaceChildren(...shared.log.slice(-60).reverse().map((line) => h('li', {}, h('time', { textContent: clock(line.t) }), h('span', { className: line.bad ? 'bad' : '', textContent: line.text })))); }
    });
    return el;
  }

  const fields = {};
  function settingsView() {
    const el = h('div', {}), change = (name, value) => { readSettings(); settings[name] = cleaned(name, value); saveSettings(); wake('friends'); drawSettings(); if (mine) careNote(); };
    let previous = null;
    const flags = Object.keys(DEFAULTS).filter((k) => typeof DEFAULTS[k] === 'boolean' && k !== 'turbo' && k !== 'careful'), // наборы говорят, что делать, а не как быстро
      note = h('p', { className: 'soft', role: 'status' });
    const back = h('button', { type: 'button', className: 'second', textContent: 'Вернуть как было', hidden: true, onclick: () => { settings = previous; previous = null; done('Вернул прежние настройки.'); } });
    const done = (text) => { saveSettings(); drawSettings(); wake('friends'); note.textContent = text; back.hidden = !previous; };
    const apply = (title, list, extra = {}) => {
      readSettings(); previous = { ...settings };
      for (const k of flags) settings[k] = list ? list.includes(k) : DEFAULTS[k] || settings[k];
      Object.assign(settings, { goal: 'none' }, extra);
      if (previous.goal === 'guests' && working() && !shared.phase) resume(); // иначе новая цель ждала бы до суток
      done(title + (working() ? ' Действует со следующего шага.' : ''));
    };
    el.append(h('div', { className: 'stack' }, h('h3', { textContent: 'Готовые наборы' }), h('p', { className: 'soft', textContent: 'Набор включает своё и выключает остальное. Потом любой пункт можно поменять.' }),
      ...Object.entries(PRESETS).map(([name, [title, hint, list, extra]]) => { const b = h('button', { type: 'button', className: 'second', textContent: title, onclick: () => apply('Включён набор «' + title + '».', list, extra) }); b.dataset.preset = name; return h('div', { className: 'preset' }, b, h('p', { className: 'soft', textContent: hint })); }),
      h('div', { className: 'row' }, h('button', { type: 'button', className: 'second', textContent: 'Снять все', onclick: () => apply('Все галочки сняты: скрипт ничего не делает, пока вы что-нибудь не включите.', []) }), back), note));
    for (const [title, list] of GROUPS.filter(([, l]) => !l.every((x) => (x[4] || {}).hidden))) el.append(h('fieldset', { className: 'group' }, h('legend', { textContent: title }), ...list.map(([name, label, hint, usual, extra = {}]) => {
      const kind = typeof usual, input = extra.options ? h('select', {}, ...Object.entries(extra.options).map(([value, text]) => h('option', { value, textContent: text }))) : h('input', kind === 'boolean' ? { type: 'checkbox' } : kind === 'number' ? { type: 'number', min: String(extra.min), max: String(extra.max) } : { type: 'text', maxLength: extra.max });
      input.name = name;
      input.onchange = () => change(name, kind === 'boolean' ? input.checked : input.value);
      fields[name] = input;
      if (extra.hidden) return null; // этот пункт живёт на главной вкладке
      return h('label', { className: kind === 'string' ? 'opt wide' : 'opt' }, h('span', {}, label, hint ? h('span', { className: extra.danger ? 'soft warn' : 'soft', textContent: hint }) : null), input);
    })));
    return el;
  }
  function drawSettings() { for (const [name, input] of Object.entries(fields)) if (input.type === 'checkbox') input.checked = settings[name]; else input.value = settings[name]; if (fields.speed) { fields.speed.disabled = settings.careful || settings.turbo; fields.turbo.disabled = settings.careful; } }

  function tasksView() {
    const buttons = Object.entries(TASKS).map(([name, [title, hint]]) => { const b = h('button', { type: 'button', className: 'second', textContent: title, onclick: () => { command(name); if (!onPlay) show('home'); } }); b.dataset.task = name; return h('div', { className: 'task' }, b, h('p', { className: 'soft', textContent: hint })); });
    const hint = h('p', { className: 'soft' });
    views.push(() => { const no = blocked || !!shared.task && working() || !!pending; for (const b of buttons) b.firstChild.disabled = no; hint.textContent = working() && wanted() ? 'autoZF сейчас играет. Выбранное действие он выполнит, когда закончит текущий круг.' : 'Разовые действия, без запуска постоянной игры.'; });
    return h('div', {}, h('div', { className: 'stack' }, hint), ...buttons, shareView(), reportView());
  }

  function parcelView() {
    const button = (textContent, onclick, className = 'second') => h('button', { type: 'button', className, textContent, onclick });
    const name = h('input', { type: 'text', maxLength: 60, autocomplete: 'off' }), level = h('input', { type: 'number', min: '1', max: '999' }), find = h('button', { type: 'submit', className: 'second', textContent: 'Найти игрока' });
    const told = h('p', { role: 'status' }), who = h('div', { className: 'stack' }), ask = h('div', { className: 'confirm', role: 'alertdialog', ariaLabel: 'Подтверждение отправки' }), track = h('div', { className: 'stack' }), ops = h('details', {}, h('summary', { textContent: 'Журнал отправки' })), lines = h('ol', { className: 'log' });
    const copied = h('p', { className: 'soft', role: 'status' });
    let found = null, to = null, seeking = false, text = '', drawnWho = '', drawnAsk = '', drawnTrack = '';
    const card = (p, ...more) => h('div', { className: 'person' }, p.avatar ? h('img', { src: p.avatar, alt: '', width: 44, height: 44 }) : null, h('div', {}, h('a', { href: '/players/' + encodeURIComponent(p.id), target: '_blank', rel: 'noopener', textContent: p.name || 'Игрок без имени' }), h('p', { className: 'soft', textContent: 'Уровень ' + (p.level ?? 'неизвестен') + ', ID ' + p.id })), ...more);
    const form = h('form', { className: 'sow', onsubmit: async (e) => {
      e.preventDefault();
      const q = name.value.trim();
      if (!q || seeking || working()) return;
      seeking = true; found = to = offer = null; parcelNote = ''; text = 'Ищу игрока…'; draw();
      try {
        found = await findPlayers(q, +level.value || 0);
        if (found.exact && found.list.length === 1 && !found.cut) to = found.list[0];
        text = !found.list.length ? 'Никого не нашёл. Проверьте ник.' : to ? 'Найден один игрок. Проверьте, что это он.' : (found.exact ? 'Подходят несколько игроков, выберите нужного.' : 'Точного совпадения нет. Вот похожие, выберите нужного или уточните ник и уровень.') + (found.cut ? ' Показаны не все: ник слишком общий.' : '');
      } catch (x) { text = x instanceof Trouble ? x.message : 'Не получилось найти: ' + x.message; }
      seeking = false; draw();
    } }, h('label', {}, 'Ник игрока', name), h('label', {}, 'Уровень, можно не указывать', level), find);
    const all = button('Отправить всё', () => { const p = to; if (!p || !p.friend || working() || wanted() || !permitted(() => { show('parcel'); parcelCount(p); })) return; parcelCount(p); }, 'big');
    const halt = button('Остановить отправку', () => { cancel(); draw(); }, 'big stop');
    const bar = h('progress', { max: 1, value: 0 });
    const copy = button('Скопировать журнал', async () => {
      const list = store.get('parcelLog.' + store.get('user', ''), []);
      try { await navigator.clipboard.writeText(list.map(([t, id, x]) => new Date(t).toLocaleString('ru') + '\t' + id + '\t' + result(x)).join('\n')); copied.textContent = 'Скопировано строк: ' + list.length + '.'; } catch (e) { copied.textContent = 'Браузер не дал скопировать.'; }
    });
    const result = (x) => (x === 'ok' ? 'отправлен' : x === 'checked' ? 'отправлен, проверено по остатку' : 'не отправлен: ' + x);
    ops.append(lines, copy, copied);
    views.push(() => {
      const mine1 = store.get('user', ''), run = store.get('parcel.' + mine1, null), busy = working(), going = busy && shared.task === 'parcel', sending1 = going && run && run.active;
      name.disabled = level.disabled = find.disabled = seeking || going; all.disabled = busy || wanted() || blocked || !navigator.locks || !to || !to.friend;
      told.textContent = going ? (sending1 ? '' : shared.phase + '…') : busy || wanted() ? 'autoZF сейчас играет. Чтобы отправить коллекции, остановите его на главной вкладке: сервер пускает только одно окно.' : parcelNote || text;
      told.hidden = !told.textContent; form.hidden = !!sending1; who.hidden = !!(sending1 || offer);
      const markWho = JSON.stringify([found, to]);
      if (markWho !== drawnWho) {
        drawnWho = markWho;
        who.replaceChildren(...(to ? [card(to), to.friend ? null : h('p', { className: 'soft', textContent: 'Этого игрока нет у вас в друзьях, а дарить игра даёт только друзьям. Добавьте его на его странице и найдите снова.' }), all].filter(Boolean)
          : found ? found.list.slice(0, 50).map((p) => card(p, button('Выбрать', () => { to = p; text = 'Проверьте, что это нужный игрок.'; draw(); }))) : []));
      }
      const markAsk = JSON.stringify(offer);
      ask.hidden = !offer || busy;
      if (markAsk !== drawnAsk) {
        drawnAsk = markAsk;
        ask.replaceChildren(...(offer ? [h('h3', { textContent: 'Подтверждение отправки' }), offer.changed ? h('p', { textContent: 'Количество предметов изменилось, поэтому нужно подтвердить ещё раз.' }) : null, card(offer.to),
          h('p', {}, 'Предметов коллекций к отправке: ', h('b', { textContent: num(offer.total) })), h('p', { textContent: 'Все доступные для передачи предметы коллекций будут отправлены этому игроку. Вернуть их нельзя.' }),
          offer.kept ? h('p', { textContent: 'Останутся у вас, потому что игра не даёт их передавать: ' + num(offer.kept) + '.' }) : null,
          h('div', { className: 'row' }, button('Подтвердить отправку', () => { const deal = offer; if (!deal || working()) return; offer = null; parcelSend(deal); }), button('Отмена', () => { offer = null; text = 'Отправка отменена, ничего не отправлено.'; draw(); }))].filter(Boolean) : []));
      }
      track.hidden = ops.hidden = !run || (going && !sending1) || !!offer;
      halt.hidden = !sending1; halt.disabled = cancelled;
      const markTrack = JSON.stringify([run, sending1, cancelled]);
      if (run && markTrack !== drawnTrack) {
        drawnTrack = markTrack;
        const n = run.sent + run.skipped, line = (k, v) => h('div', {}, h('dt', { textContent: k }), h('dd', { textContent: v }));
        bar.max = run.total || 1; bar.value = n;
        const status = sending1 ? (cancelled ? 'останавливается' : 'отправка выполняется') : run.active ? 'прервана: страницу закрыли' : run.stop ? 'остановлена. ' + run.stop : 'завершена';
        track.replaceChildren(h('h3', { textContent: sending1 ? 'Отправка предметов коллекций' : 'Итог последней отправки' }), h('p', { className: 'soft', textContent: new Date(run.at).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) }), card(run.to), bar,
          h('dl', { className: 'facts' }, line('Всего предметов', num(run.total)), line('Успешно отправлено', num(run.sent)), line('Осталось', num(run.total - n)), line('Пропущено', num(run.skipped)), line('Прогресс', (run.total ? n / run.total * 100 : 0).toLocaleString('ru', { maximumFractionDigits: 1 }) + '%'), sending1 && run.now ? line('Сейчас', run.now) : null, line('Статус', status)),
          ...Object.entries(run.why).map(([why, k]) => h('p', { className: 'soft', textContent: 'Пропущено ' + num(k) + ': ' + why })), halt);
        lines.replaceChildren(...store.get('parcelLog.' + mine1, []).slice(-100).reverse().map(([t, id, x]) => h('li', {}, h('time', { textContent: clock(t) }), h('span', { className: /^(ok|checked)$/.test(x) ? '' : 'bad', textContent: id + ': ' + result(x) }))));
      }
    });
    return h('div', { className: 'parcel stack' }, h('h3', { textContent: 'Отправка коллекций' }), h('p', { className: 'soft', textContent: 'Отправляет другу все ваши предметы коллекций по одному, вместе с повторами и собранными наборами. Монеты, зомбаксы и другие вещи не трогает. Перед отправкой закройте игру в других вкладках.' }), form, told, who, ask, track, ops);
  }

  // «2026-12-22» → «22 декабря»; игровые сутки идут по Москве, поэтому без пересчёта в местное время
  const dayName = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('ru', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const sums = (row) => Object.values(row.by).reduce((a, c) => [a[0] + c[0], a[1] + c[1]], [0, 0]);
  function dayView() { // сводка за игровые сутки: что принесло опыт и монеты
    const el = h('section', {});
    views.push(() => {
      const list = store.get('days.' + store.get('user', ''), []), book = store.get('guests.' + store.get('user', ''), null), mark = mskDay() + JSON.stringify(list) + (book ? book.users.length + '/' + book.total : '');
      if (el.dataset.mark === mark) return;
      el.dataset.mark = mark;
      const today = list.find((x) => x.day === mskDay()), past = list.filter((x) => x.day !== mskDay()).slice(-7).reverse();
      el.hidden = !list.length;
      const line = (tag, name, c) => h('tr', {}, h(tag, { textContent: name }), h('td', { textContent: plus(c[0]) }), h('td', { textContent: plus(c[1]) }));
      const rows = today ? Object.entries(today.by).filter(([, c]) => c[0] || c[1]).sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]) : [];
      el.replaceChildren(h('h3', { textContent: 'Сегодня' }),
        rows.length ? h('table', { className: 'day' }, h('thead', {}, h('tr', {}, h('th', { textContent: 'Что делал' }), h('th', { textContent: 'Опыт' }), h('th', { textContent: 'Монеты' }))),
          h('tbody', {}, ...rows.map(([k, c]) => line('td', STEPS[k] || k, c))), h('tfoot', {}, line('th', 'Всего', sums(today)))) : h('p', { className: 'soft', textContent: 'Новые игровые сутки начались, прироста пока нет.' }),
        h('p', { className: 'soft', textContent: (book && book.total && book.day === mskDay() ? 'Друзей и соседей обошли: ' + book.users.length + ' из ' + book.total + '. ' : '') + (today && today.quests ? 'Выполнено заданий: ' + today.quests + '. Награда за задание входит в строку, на которой оно закончилось. ' : '') + 'Сутки в игре начинаются в 00:00 по Москве.' }),
        ...(past.length ? [h('h3', { className: 'past', textContent: 'Прошлые дни' }), h('table', { className: 'day' }, h('tbody', {}, ...past.map((x) => line('td', dayName(x.day), sums(x)))))] : []));
    });
    return el;
  }
  function goalView() {
    const setting = (name, value) => { readSettings(); settings[name] = cleaned(name, value); saveSettings(); drawSettings(); draw(); };
    const option = (value, textContent) => h('option', { value, textContent }), pick = h('select', { ariaLabel: 'Цель' }, ...Object.entries(GOALS).map(([k, g]) => option(k, g.title)));
    const hint = h('p', { className: 'soft' }), status = h('p', { role: 'status', className: 'lines' });
    const about = h('div', { className: 'about' }), more = h('details', {}, h('summary', { textContent: 'Подробнее: что делает эта цель' }), about);
    const now2 = h('button', { type: 'button', className: 'second', textContent: 'Обойти сейчас', onclick: resume });
    let told2 = '';
    const alone = { workers: 'Отправлять рабочих за брёвнами и камнями', hire: 'Нанимать новых рабочих', tradesAuto: 'Соглашаться на обмены без вас', promoAuto: 'Активировать промокоды без вас', boxes: 'Открывать сундуки у друзей' }; // подписи, непонятные вне своего раздела
    function drawAbout(g) { // шаги написаны руками, а что включено и выключено, берём из настроек
      const mark = g + JSON.stringify(settings);
      if (mark === told2) return;
      told2 = mark;
      const free = GOALS[g].usual || g === 'none', x = GOALS[g], names = { on: [], off: [] };
      for (const [name, label, , usual, extra = {}] of GROUPS.flatMap(([, list]) => list)) {
        if (typeof usual !== 'boolean' || extra.hidden || ['careful', 'turbo', 'accept', 'invite'].includes(name) || (name === 'questStones' && g !== 'story')) continue;
        const must = (x.must || []).includes(name);
        if (must || (free ? !(x.off || []).includes(name) : x.may.includes(name))) names[must || settings[name] ? 'on' : 'off'].push(alone[name] || label);
      }
      const extra1 = g === 'guests' ? [] : [['Сейчас включено', names.on], ['Выключено вами или по умолчанию', names.off]].filter(([, l]) => l.length).map(([title, l]) => [title, [l.join('; ') + '.']]);
      about.replaceChildren(...[...ABOUT[g], ...extra1].flatMap(([title, list]) => [h('b', { textContent: title }), list.length > 1 ? h(title === 'По шагам' ? 'ol' : 'ul', {}, ...list.map((textContent) => h('li', { textContent }))) : h('p', { textContent: list[0] })]));
    }
    const first = h('select', { ariaLabel: 'Режим очистки' }, ...['wood', 'stone', 'both'].map((k) => option(k, CUTS[k])));
    const plots = h('input', { type: 'checkbox' });
    const clear = h('div', {}, h('label', {}, 'Режим', first), h('label', { className: 'tick' }, plots, 'Разрешить удаление грядок, в том числе с растениями'), h('p', { className: 'soft', textContent: 'Только если рабочему со склада не хватает места: столько грядок, сколько он займёт, сначала пустые. Растущий урожай на них пропадёт. Другие объекты не удаляются никогда.' })), crops = h('div', { className: 'plan' });
    const yards = h('input', { type: 'checkbox' }), story1 = h('div', {}, h('label', { className: 'tick' }, yards, 'Разрешить убирать пустые грядки под постройки'), h('p', { className: 'soft', textContent: 'Когда новой постройке негде встать. Грядки с растениями не трогает, под одну постройку убирает не больше ' + YARD.most + ', на ферме оставляет не меньше ' + YARD.leave + '.' }));
    const go = () => { if (working() && !shared.phase) resume(); };
    yards.onchange = () => { setting('storyPlots', yards.checked); go(); };
    first.onchange = () => { setting('clearFirst', first.value); go(); };
    plots.onchange = () => { setting('clearPlots', plots.checked); go(); };
    pick.onchange = () => { setting('goal', pick.value); go(); };
    const who = () => store.get('user', ''), save = (p) => { store.set('plan.' + who(), p); store.set('grown.' + who(), {}); draw(); go(); };
    let drawn = '';
    function drawPlan(p, list) {
      const time = (x) => (x < 1 ? Math.round(x * 60) + ' мин' : x.toLocaleString('ru', { maximumFractionDigits: 1 }) + ' ч');
      const plants = (value, ariaLabel, empty) => { const el = h('select', { ariaLabel }, option('', empty), ...list.map((x) => option(x.id, x.name + ', ' + time(x.hours) + ', ' + num(x.coins) + ' мон.'))); if (value && !list.some((x) => x.id === value)) el.append(option(value, value)); el.value = value; return el; };
      const mode = h('select', { ariaLabel: 'Как растить' }, option('cycle', 'По кругу, поровну'), option('count', 'Сначала нужное количество'));
      mode.value = p.mode; mode.onchange = () => save({ ...p, mode: mode.value });
      const rows = p.list.map((x, i) => {
        const what = plants(x.id, 'Растение ' + (i + 1), 'Убрать'), n = h('input', { type: 'number', min: '1', max: '100000', value: String(x.n || ''), ariaLabel: 'Сколько, растение ' + (i + 1) });
        const put = () => save({ ...p, list: p.list.map((y, k) => (k === i ? { id: what.value, n: +n.value } : y)).filter((y) => y.id) });
        what.onchange = put; n.onchange = put;
        return h('div', { className: 'row' }, what, p.mode === 'count' ? n : null);
      });
      const add = plants('', 'Добавить растение', 'Добавить растение'), then = plants(p.then, 'Потом сажать', 'Потом ничего');
      add.onchange = () => save({ ...p, list: [...p.list, { id: add.value, n: 1000 }] });
      then.onchange = () => save({ ...p, then: then.value });
      crops.replaceChildren(...(list.length ? [mode, ...rows, add, p.mode === 'count' ? h('label', {}, 'Когда всё посажено, сажать', then) : null].filter(Boolean) : [h('p', { className: 'soft', textContent: 'Список растений появится, когда скрипт один раз откроет вашу ферму. Нажмите «Запустить».' })]));
    }
    views.push(() => {
      const g = goal(), me = who(), p = cropPlan(me), list = store.get('seeds.' + me, []), now1 = store.get('goalNow.' + me, {}), done = store.get('grown.' + me, {}), name = (id) => (list.find((x) => x.id === id) || {}).name || id;
      pick.value = g; first.value = settings.clearFirst; plots.checked = settings.clearPlots; yards.checked = settings.storyPlots; story1.hidden = g !== 'story'; hint.textContent = GOALS[g].hint; drawAbout(g); now2.hidden = !(WALKS[g] && working() && wanted() && shared.nextAt && !shared.trouble); clear.hidden = g !== 'clear'; crops.hidden = g !== 'crops';
      const mark = JSON.stringify([me, p, list]);
      if (mark !== drawn) { drawn = mark; drawPlan(p, list); }
      const fresh = now1.goal === g;
      status.textContent = g === 'clear' ? (!fresh ? '' : (settings.clearFirst === 'both' ? now1.wood || now1.stone : now1[settings.clearFirst]) ? 'Осталось: деревьев ' + now1.wood + ', камней ' + now1.stone + '. Рабочих ' + now1.workers + ', заняты ' + now1.busy + '.' + (now1.room && !settings.clearPlots ? ' ' + now1.room : '') : 'Готово: в этом режиме на открытой земле рубить больше нечего.')
        : g === 'crops' ? (!p.list.length ? 'Добавьте хотя бы одно растение, иначе сажать будет нечего.' : 'Посажено: ' + p.list.map((x) => name(x.id) + ' ' + num(done[x.id] || 0) + (p.mode === 'count' ? ' из ' + num(x.n) : '')).join(', ') + (p.mode === 'count' && done[p.then] && !p.list.some((x) => x.id === p.then) ? ', потом ' + name(p.then) + ' ' + num(done[p.then]) : '') + '.') + (fresh && now1.boost > Date.now() ? ' «Супер-урожай» действует до ' + new Date(now1.boost).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + '.' : '')
        : g === 'guests' ? walkText() : g === 'treasure' ? huntText(store.get('huntSum.' + me, null)) : fresh && now1.story ? storyText(now1.story, g) : '';
      status.hidden = !status.textContent;
    });
    return h('div', { className: 'sow goal' }, h('label', {}, h('b', { textContent: 'Цель' }), pick), hint, more, clear, crops, status, now2, knockView('guests'), tourView('treasure'), story1);
  }
  function storyText(s, g) { // по строке на мысль
    return [...(s.now.length ? s.now.map((x, i) => (i ? 'Потом: ' : 'Сейчас: ') + x + '.') : ['Строить сейчас нечего.']),
      s.wait.length ? 'Самим пока не добыть: ' + s.wait.join('; ') + '. Одну такую деталь держу в желаниях, её могут подарить друзья.' : '',
      s.tight.length ? 'Не хватает места на ферме: ' + s.tight.join(', ') + '.' : '',
      g === 'story' ? 'Готовых построек ' + s.built[0] + ' из ' + s.built[1] + ', заданий выполнено ' + s.done + ', открыто ' + s.open + '.' : '',
      g === 'story' && s.human ? 'Стать человеком: ' + s.human + '.' : ''].filter(Boolean).join('\n');
  }
  function walkText() { // сводка дня по гостям и обходу
    const g = store.get('guests.' + store.get('user', ''), null);
    if (!g || g.day !== mskDay()) return 'Сегодня ещё не ходил.';
    const real = (g.users || []).filter((u) => !/\.b\d+$/.test(u)).length, w = g.walk || { hit: [], empty: [], later: [] }, came = (g.came || []).length, back = (g.came || []).filter((u) => (g.answered || []).includes(u)).length;
    const walked = 'Обошёл друзей: ' + real + (g.total ? ', осталось: ' + Math.max(0, g.total - 10 - real) : '') + '. ';
    if (goal() === 'guests') {
      const who = store.get('user', ''), n = store.get('goalNow.' + who, {}), sum = store.get('tourSum.' + who, {}), tour = sum.day === mskDay() ? sum : { all: 0, got: 0, none: 0 };
      const real = Object.values(store.get('book.' + who, {})).filter((r) => (r.days || {})[mskDay()]).length; // came не годится: в нём ещё вчерашние долги и просьбы из подписей
      return 'Сегодня к вам стучали: ' + real + '. Ивентовые постройки: обошёл друзей ' + tour.all + ', подарок оставлен или шишка собрана у ' + tour.got + ', таких построек нет у ' + tour.none + '.'
        + (n.goal === 'guests' && (n.kinds || []).length ? '\nПо данным сервера: ' + n.kinds.map(([name, k, max]) => name + ' ' + k + ' из ' + max).join(', ') + '.' : '');
    }
    return 'Сегодня к вам пришли: ' + came + ', ответил: ' + back + ', осталось ответить: ' + (came - back) + '. ' + walked + 'Постучал: ' + w.hit.length + ', стучать некуда: ' + w.empty.length + ', нет мест или кончился лимит: ' + w.later.length + '.';
  }
  // Кто стучал за последний день, когда были гости, и кому мы ответили. Имена остаются в браузере: в журнал и отчёты не идут.
  function knockDay() {
    const all = bookRows(store.get('book.' + store.get('user', ''), {})), day = all.flatMap((r) => Object.keys(r.days || {})).reduce((a, b) => (a > b ? a : b), ''), came = all.filter((r) => (r.days || {})[day]);
    const back = (r) => [r.back, r.reply].find((x) => x && x.day === day) || { ok: false, text: 'обход ещё не закончен, отметки нет' };
    const rows = came.map((r) => ({ r, ...back(r) })), whys = new Map();
    for (const x of rows) if (!x.ok) whys.set(shortWhy(x.text), (whys.get(shortWhy(x.text)) || 0) + 1);
    return { day, yes: rows.filter((x) => x.ok), no: rows.filter((x) => !x.ok), whys: [...whys].sort((a, b) => b[1] - a[1]) };
  }
  function knockView(only) { // only: показывать лишь при этой цели
    const sum = h('p'), why = h('p', { className: 'soft lines' }), lists = [['Не ответили', 'no'], ['Ответили', 'yes']].map(([title, key]) => { const head = h('summary'), list = h('ul', { className: 'came' }); return { title, key, head, list, el: h('details', {}, head, list) }; });
    const el = h('section', { className: 'knocks' }, h('h3', { textContent: 'Кто стучал и кому ответили' }), sum, why, ...lists.map((x) => x.el));
    let drawn = '';
    views.push(() => {
      el.hidden = !!only && goal() !== only;
      if (el.hidden || el.closest('[hidden]')) return;
      const d = knockDay(), mark = JSON.stringify(d) + mskDay();
      if (mark === drawn) return;
      drawn = mark;
      const all = d.yes.length + d.no.length;
      sum.textContent = !all ? 'Пока никто не стучал. Имена появятся здесь после первого обхода.' : (d.day === mskDay() ? 'Сегодня' : d.day.split('-').reverse().slice(0, 2).join('.')) + ' стучали ' + plural(all, 'игрок', 'игрока', 'игроков') + '. Отвечено ' + d.yes.length + ' из ' + all + '.';
      why.textContent = d.whys.map(([text, n]) => text.charAt(0).toUpperCase() + text.slice(1) + ': ' + n).join('\n'); why.hidden = !d.whys.length;
      for (const x of lists) {
        const rows = d[x.key];
        x.el.hidden = !rows.length; x.head.textContent = x.title + ': ' + rows.length;
        x.list.replaceChildren(...rows.map(({ r, text }) => h('li', {}, h('a', { href: '/players/' + encodeURIComponent(r.id), target: '_blank', rel: 'noopener', textContent: r.name || 'Игрок без имени' }), r.level ? ', уровень ' + r.level : '', h('p', { className: 'soft', textContent: text.charAt(0).toUpperCase() + text.slice(1) + '.' }))));
      }
    });
    return el;
  }
  function sowView() { // что сажать: сам, ждать или выбранное растение
    const pick = h('select', { ariaLabel: 'Что сажать' }), note = h('p', { className: 'soft' });
    pick.onchange = () => {
      readSettings(); settings.sow = cleaned('sow', pick.value); saveSettings(); drawSettings();
      if (settings.sow !== 'wait' && working() && !shared.phase) resume(); // посадить сразу, не дожидаясь следующего круга
      draw();
    };
    let drawn = '';
    views.push(() => {
      const who = store.get('user', ''), list = store.get('seeds.' + who, []), empty = store.get('empty.' + who, 0), mark = JSON.stringify(list);
      if (mark !== drawn) {
        drawn = mark;
        const time = (x) => (x < 1 ? Math.round(x * 60) + ' мин' : x.toLocaleString('ru', { maximumFractionDigits: 1 }) + ' ч');
        pick.replaceChildren(h('option', { value: 'auto', textContent: 'Выбирать автоматически' }), h('option', { value: 'wait', textContent: 'Ничего: собирать и ждать меня' }),
          ...list.map((x) => h('option', { value: x.id, textContent: x.name + ': ' + time(x.hours) + ', прибыль ' + num(x.gain) + ', опыт ' + x.xp })));
        if (!['auto', 'wait'].includes(settings.sow) && !list.some((x) => x.id === settings.sow)) pick.append(h('option', { value: settings.sow, textContent: settings.sow }));
      }
      if (pick.value !== settings.sow) pick.value = settings.sow;
      note.textContent = !settings.crops ? 'Сбор и посадка выключены на вкладке «Что делать».' : settings.sow === 'wait' ? (empty ? 'Свободных грядок: ' + empty + '. Выберите растение, и autoZF его посадит.' : 'Урожай соберу сразу, сажать буду, когда выберете растение.') : settings.sow === 'auto' ? 'Сначала то, что просят задания.' : 'Только это растение, пока вы не выберете другое.';
    });
    const el = h('div', { className: 'sow' }, h('label', {}, h('b', { textContent: 'Что сажать' }), pick), note);
    views.push(() => { el.hidden = !['none', 'helper'].includes(goal()); });
    return el;
  }
  // Отчёт для автора: человек видит его целиком и отправляет сам. Имена, номера игроков и подпись к подаркам не попадают.
  function report(rounded = false, detail = true) { // rounded: для отправки, чтобы по точному опыту нельзя было найти игрока в рейтинге
    const who = store.get('user', ''), farm = store.get('farm.' + who, {}), own = Object.fromEntries(Object.entries(settings).filter(([k, v]) => k !== 'giftMsg' && v !== DEFAULTS[k]));
    const clean = (t) => t.replace(/^гости: .*?;/, 'гости: (имена скрыты);').replace(/\b\d+\.\d+\.\d+\b(?!\s*→)/g, (x) => (/^1\.\d{1,2}\.\d{1,2}$/.test(x) ? x : '(номер)'));
    const time = (t) => new Date(t).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return ['Отчёт autoZF ' + VERSION, 'Браузер: ' + navigator.userAgent, 'Уровень, опыт, монеты: ' + (shared.me ? [shared.me.level, ...[shared.me.xp, shared.me.coins].map((x) => (rounded ? Math.round(x / 1000) * 1000 : x))].join(', ') : 'ещё не запускался'),
      'Изменённые настройки: ' + JSON.stringify(own), 'Режим: ' + (shared.mode ? shared.mode.name + ', ' + shared.mode.why : 'нет'), 'Ферма: ' + JSON.stringify(farm),
      'Сводка по дням: ' + JSON.stringify(store.get('days.' + who, []).slice(-3)), '', 'Ошибки:', ...store.get('errors', []).map((x) => time(x.t) + ' ' + x.v + ' ' + x.phase + '\n' + x.text), '', 'Журнал:',
      ...shared.log.map((l) => time(l.t) + (l.bad ? ' ! ' : ' ') + clean(l.text)),
      ...(detail ? ['', 'Составлен: ' + new Date().toLocaleString('ru'), 'Снимок фермы: ' + JSON.stringify(store.get('snap.' + who, {})), '', 'Подробности:', ...store.get('trace', []).map((l) => new Date(l.t).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' ' + clean(l.text))] : [])].join('\n');
  }
  // Отчёты автору. Отправляются, только если человек ответил «Отправлять»; без ответа — нет.
  // Текст сжат, зашифрован ключом автора и подписан ключом этой установки. Чем подпись является и чем нет: docs/reports.md.
  const REPORT_KEY = 'MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAs25ZbW9zvlLlc6WgLObD8Di01Hsfd3vNL13s6n+vvDUSnXklk9kzrIRMEMAWLl8HehacXJKLkLySIOmISbSXncboglkg4J9x+i9nja8yj3CsJYAqN3z1XpjaB1XcaE2u1rbtKwlhyyFi9hL51eXFSgHrQ2n7hBCbIi/mM2XmgimJL7z6VLvfleHAVJ3O/lpZNWIYFsijy7vNEQPYirVYWMYhQ2t+K6qwYIOr1XxI+Wu82cto0/6M5kHDwAC2FXmy0uRBy5hC2cW51Ibe3jZhEl1c0f/1/XKQbIV076Iote1kvZyaRKOLbEqFrGK+ei0bBztPff60BioxBAmZG62hBHJERdSFXtmYdv+x54wCkhsUIvfEsesw9VAT+xXoz7wER2jRzO1zumKBF2J9Q6mPQUuBEBhLGoJGhug6/YK43sCJm2gpd7lBJdU6Tv/vVwyJMjl5GKyzwmyMEQhVUXbEK8aZJXwgX4ClEcY5JIWAwYW73hfls3XjJruCEL8+bvt5AgMBAAE=';
  const REPORT_SITE = 'https://textdb.dev/api/data/', REPORT_INDEX = 'autozf-reports-1', REPORT_EVERY = 10 * MINUTE, REPORT_SOON = 2, OLD_EVERY = 6 * 60 * MINUTE;
  const canShare = typeof GM_xmlhttpRequest === 'function' && !!(window.crypto && crypto.subtle && window.CompressionStream);
  const SHARE_TERMS = 3, OLD_TERMS = 2; // с согласием на прежние условия уходит только прежнее: раз в 6 часов и без подробностей
  // поднять, если меняется, что или когда уходит: согласие на прежнее не считается
  const shareChoice = () => { const v = store.get('share', null); return v === false || (v === true && store.get('shareTerms', 1) === SHARE_TERMS) ? v : null; };
  const renewing = () => canShare && store.get('share', null) === true && shareChoice() === null; // согласился раньше, но условия изменились
  const sharesOld = () => store.get('share', null) === true && store.get('shareTerms', 1) === OLD_TERMS;
  const b64 = (buf) => { let t = ''; for (const x of new Uint8Array(buf)) t += String.fromCharCode(x); return btoa(t); };
  const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
  const ask = (key, data) => new Promise((ok, no) => GM_xmlhttpRequest({
    method: data === undefined ? 'GET' : 'POST', url: REPORT_SITE + key, data, headers: data === undefined ? {} : { 'content-type': 'text/plain' }, anonymous: true, timeout: 30e3,
    onload: (x) => ok(x), onerror: () => no(new Error('нет связи с textdb.dev')), ontimeout: () => no(new Error('textdb.dev не отвечает')),
  }));
  // Сайт отвечает 500, если тип не ровно «text/plain», а расширение может приписать к нему кодировку. Тогда шлём тот же текст файлом: у него тип не меняется.
  async function remote(key, text) {
    let x = await ask(key, text);
    if (text !== undefined && x.status === 500) x = await ask(key, new Blob([text], { type: 'text/plain' }));
    if (x.status !== 200) throw new Error('textdb.dev ответил ' + x.status);
    if (typeof x.responseText === 'string') return x.responseText;
    // На пустой ответ Tampermonkey даёт undefined. Если же ответ не пуст, но не прочитался, список отчётов затирать нельзя.
    if (/^content-length:\s*[1-9]/im.test(x.responseHeaders || '')) throw new Error('ответ textdb.dev не прочитан');
    return '';
  }
  async function signer() { // ключ подписи этой установки; номер установки — отпечаток открытого ключа
    const kind = { name: 'ECDSA', namedCurve: 'P-256' };
    let pair = store.get('signKey', null);
    if (!pair) {
      const made = await crypto.subtle.generateKey(kind, true, ['sign', 'verify']);
      pair = { secret: await crypto.subtle.exportKey('jwk', made.privateKey), open: b64(await crypto.subtle.exportKey('raw', made.publicKey)) };
      store.set('signKey', pair);
    }
    const secret = await crypto.subtle.importKey('jwk', pair.secret, kind, false, ['sign']);
    const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', unb64(pair.open)))].slice(0, 10).map((x) => x.toString(16).padStart(2, '0')).join('');
    return { id, open: pair.open, sign: async (text) => b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, secret, new TextEncoder().encode(text))) };
  }
  async function pack(text, slot, me) {
    const zipped = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']), iv = crypto.getRandomValues(new Uint8Array(12));
    const author = await crypto.subtle.importKey('spki', unb64(REPORT_KEY), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const body = [await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, author, await crypto.subtle.exportKey('raw', aes)), iv, await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, zipped)].map(b64).join('.');
    return JSON.stringify({ v: 1, slot, open: me.open, body, sign: await me.sign(slot + '\n' + body) });
  }
  let sharing = false;
  // Раз в 10 минут, если есть новое; о важном (отказ сервера, ошибка, смена настроек) — через soon минут после прошлого.
  // gap: только для согласия на прежние условия, раньше срока, но не чаще, чем раз в столько минут.
  async function shareReport(gap = 0, soon = REPORT_SOON) {
    const full1 = shareChoice() === true, may = () => shareChoice() === true || sharesOld();
    if (!canShare || !may() || sharing) return;
    const last = store.get('shareLast', 0), since = Date.now() - last, next = store.get('shareNext', 0), newest = Math.max(...[shared.log, store.get('trace', [])].map((x) => (x.length ? x[x.length - 1].t : 0)));
    const due = store.get('shareFail', '') ? since >= 5 * MINUTE // после неудачи не долбим чужой сайт
      : !full1 ? (gap ? since >= gap * MINUTE : Date.now() >= next)
        : (Date.now() >= next && (newest >= last || !next)) || (store.get('shareHot', false) && since >= soon * MINUTE);
    if (!due) return;
    sharing = true;
    store.set('shareLast', Date.now()); store.set('shareNext', Date.now() + (full1 ? REPORT_EVERY : OLD_EVERY)); store.set('shareHot', false);
    try {
      const me = await signer(), slot = 'autozf-' + me.id + '-' + new Date().toISOString().slice(0, 10), text = report(true, full1);
      const sealed = await pack(text, slot, me);
      if (!may()) return; // передумал, пока шифровали
      await remote(slot, sealed);
      store.set('shareSent', { at: Date.now(), text }); store.set('shareSlots', [...new Set([...store.get('shareSlots', []), slot])]);
      const listed = store.get('shareListed', null) || {}; // общий список трогаем раз в час, а не с каждым отчётом
      if (listed.slot !== slot || Date.now() - listed.at > 60 * MINUTE) {
        const list = (await remote(REPORT_INDEX)).split('\n').filter((x) => /^autozf-[0-9a-f]{20}-\d{4}-\d\d-\d\d$/.test(x));
        if (!list.includes(slot)) await remote(REPORT_INDEX, [...list, slot].slice(-5000).join('\n'));
        store.set('shareListed', { slot, at: Date.now() });
      }
      store.set('shareFail', '');
    } catch (e) { store.set('shareFail', String(e.message).slice(0, 120)); } finally { sharing = false; draw(); }
  }
  async function eraseReports() { // затирает всё, что отправила эта установка
    const slots = store.get('shareSlots', []);
    while (slots.length) { await remote(slots[0], 'deleted'); slots.shift(); store.set('shareSlots', slots); }
    store.set('shareSent', null); store.set('signKey', null); store.set('shareListed', null);
  }
  const SHARE_TEXT = [
    'Отчёт уходит, пока autoZF играет: раз в 10 минут, если появилось новое, а после ошибки, отказа сервера, смены настроек и при остановке раньше, но не чаще раза в 2 минуты; при остановке может уйти сразу.',
    'В нём журнал, ошибки, настройки и их изменения, состав фермы, рабочие, мозги, склад и грядки, счёт и время действий за круг, отказы сервера и на что они пришли, сводка по дням, уровень, округлённые опыт и монеты, версия браузера.',
    'Имён, номеров игроков, подписи к подаркам и пароля в нём нет.',
    'Отчёт зашифрован, прочитать его может только автор. Хранится он на чужом открытом сайте textdb.dev, срок хранения там не указан. Этот сайт видит ваш IP-адрес, как любой сайт.',
    'Без отчётов autoZF работает точно так же. Передумать можно в любой момент на вкладке «Действия».',
  ];
  function shareQuestion() {
    const ask1 = h('b');
    const text = h('textarea', { readOnly: true, rows: 10, hidden: true, ariaLabel: 'Пример отчёта' }), button = (textContent, onclick) => h('button', { type: 'button', className: 'second', textContent, onclick });
    const el = h('div', { className: 'note rules share', role: 'status' }, ask1, ...SHARE_TEXT.map((textContent) => h('p', { textContent })),
      h('div', { className: 'row' }, button('Отправлять', () => choose(true)), button('Не отправлять', () => choose(false)), button('Показать, что уйдёт', () => { text.value = report(true); text.hidden = !text.hidden; })), text);
    views.push(() => { const again = renewing(); el.hidden = !choosing && !again; ask1.textContent = again ? 'Отчёты стали чаще и подробнее. Отправлять автору отчёты о работе скрипта?' : 'Отправлять автору отчёты о работе скрипта?'; });
    return el;
  }
  function shareView() { // вкладка «Действия»: включить, выключить, посмотреть отправленное, удалить
    if (!canShare) return null;
    const button = (textContent) => h('button', { type: 'button', className: 'second', textContent }), told = h('p', { className: 'soft', role: 'status' });
    const flip = button(''), look = button('Показать последний'), wipe = button('Удалить отправленные'), text = h('textarea', { readOnly: true, rows: 10, hidden: true, ariaLabel: 'Отправленный отчёт' });
    flip.onclick = () => { if (shareChoice()) choose(false); else { choosing = () => {}; show('home'); } };
    look.onclick = () => { text.value = (store.get('shareSent', null) || {}).text || ''; text.hidden = !text.hidden; };
    wipe.onclick = async () => { wipe.disabled = true; try { await eraseReports(); text.hidden = true; told.textContent = 'Отправленные отчёты затёрты.'; } catch (e) { told.textContent = 'Удалить не получилось: ' + e.message + '. Попробуйте ещё раз.'; } wipe.disabled = false; draw(); };
    const state = h('p', { className: 'soft' });
    views.push(() => {
      const yes = shareChoice() === true, sent = store.get('shareSent', null), fail = store.get('shareFail', '');
      flip.textContent = yes ? 'Больше не отправлять отчёты' : 'Отправлять отчёты автору';
      state.textContent = (yes ? 'Отчёты отправляются: раз в 10 минут, если есть новое, а после ошибки, отказа сервера, смены настроек и при остановке раньше.' : renewing() ? 'Условия отчётов изменились, ответьте на главной вкладке.' + (sharesOld() ? ' Пока отчёты уходят по-прежнему: раз в 6 часов и без подробностей.' : '') : 'Отчёты не отправляются.') + (sent ? ' Последний ушёл ' + new Date(sent.at).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + '.' : '') + ((yes || sharesOld()) && fail ? ' Не отправился: ' + fail + '.' : '');
      look.hidden = !sent; wipe.hidden = !store.get('shareSlots', []).length;
    });
    return h('div', { className: 'task' }, h('div', { className: 'row' }, flip, look, wipe), state, text, told);
  }
  function reportView() {
    const text = h('textarea', { readOnly: true, rows: 10, hidden: true, ariaLabel: 'Отчёт' }), told = h('p', { className: 'soft', role: 'status' });
    const copy = h('button', { type: 'button', className: 'second', textContent: 'Скопировать', hidden: true, onclick: async () => {
      try { await navigator.clipboard.writeText(text.value); told.textContent = 'Скопировано. Отправьте автору скрипта любым удобным способом.'; } catch (e) { text.focus(); text.select(); told.textContent = 'Текст выделен: нажмите Ctrl+C.'; }
    } });
    const make = h('button', { type: 'button', className: 'second', textContent: 'Собрать отчёт для автора', onclick: () => { text.value = report(); text.hidden = copy.hidden = false; told.textContent = 'Проверьте текст. Сам скрипт никуда его не отправляет.'; } });
    return h('div', { className: 'task' }, make, h('p', { className: 'soft', textContent: 'Если что-то работает не так. В отчёте журнал, ошибки, настройки и состав фермы, без имён, номеров игроков и паролей.' }), text, copy, told);
  }
  function promoView() {
    const el = h('div', { className: 'stack' }), answer = h('p', { className: 'soft', role: 'status' });
    views.push(() => {
      const list = store.get('promo.' + store.get('user', ''), []), mark = 'm' + JSON.stringify(list) + answer.textContent;
      el.hidden = !list.length && !answer.textContent;
      if (el.dataset.mark === mark) return;
      el.dataset.mark = mark;
      el.replaceChildren(...list.map((c) => {
        const button = h('button', { type: 'button', className: 'second', textContent: 'Активировать', onclick: async () => {
          button.disabled = true;
          try { answer.textContent = c.code + ': ' + (await usePromo(c.code)); } catch (e) { answer.textContent = c.code + ': ' + e.message; button.disabled = false; }
          draw();
        } });
        return h('div', { className: 'promo' }, h('div', {}, h('b', { textContent: 'Промокод ' + c.code }), c.prize ? h('p', { className: 'soft', textContent: c.prize }) : null), button);
      }), answer);
    });
    return el;
  }
  function questsView() { // открытые задания: что сделано и чего не хватает
    const el = h('div', {});
    views.push(() => {
      if (el.closest('[hidden]')) return;
      const list = store.get('quests.' + store.get('user', ''), []), swap = store.get('trades.' + store.get('user', ''), null), mark = 'm' + JSON.stringify([list, swap]);
      if (el.dataset.mark === mark) return;
      el.dataset.mark = mark;
      const share = (q) => q.tasks.reduce((a, t) => a + t.done / t.need, 0) / (q.tasks.length || 1);
      el.replaceChildren(h('p', { className: 'soft', textContent: list.length ? 'Открытые задания игры, сначала те, что ближе к концу. Часть заданий autoZF выполняет попутно, остальные нужно закончить самому.' : 'Здесь появятся задания игры после первого круга.' }),
        h('div', { className: 'foot' }, ...[...list].sort((a, b) => share(b) - share(a)).map((q) => h('section', { className: 'quest' }, h('h3', { textContent: q.name }), h('ul', {}, ...q.tasks.map((t) => h('li', { className: t.done >= t.need ? 'done' : '' },
          h('span', {}, t.text, t.lack ? h('span', { className: 'lack', textContent: 'Не хватает: ' + t.lack }) : null), h('b', { textContent: t.done >= t.need ? 'готово' : num(t.done) + ' из ' + num(t.need) }))))))),
        ...(swap ? [h('section', { className: 'foot swaps' }, h('h3', { textContent: 'Полезные обмены' }), h('p', { className: 'soft', textContent: (swap.tips.length ? 'Просмотрено предложений: ' + swap.all + '. ' : 'Просмотрено предложений: ' + swap.all + ', нужного вам среди них нет. ') + (swap.trader ? '' : 'Чтобы согласиться, нужен Торговец.') }),
          ...swap.tips.map((t) => h('div', { className: 'quest' }, h('b', { textContent: 'Обмен № ' + t.no }), h('p', { textContent: 'Получите: ' + t.give }), h('p', { textContent: 'Отдадите: ' + t.want }), t.lack ? h('p', { className: 'lack', textContent: 'Свободно отдать не хватает: ' + t.lack }) : null)),
          swap.tips.length ? h('a', { href: '/obmen', target: '_blank', rel: 'noopener', textContent: 'Открыть «Торговлю»' }) : null)] : []));
    });
    return el;
  }
  // Журнал обхода по друзьям: ник, уровень, постройка, подарок, лимит, итог. Живёт только в браузере.
  function tourText(e) {
    const how = { ok: 'доступен, оставлен, сервер засчитал', sent: 'доступен, отправлен, ответа сервера ещё нет', no: 'доступен, но ', have: 'не нужен: ', skip: 'недоступен: ' };
    const line = (r) => '  ' + r.at + ' (' + r.id + ')' + (r.pack ? ' ← ' + r.gift + ' (' + r.pack + ')' : '') + ': ' + (r.kind === 'cone' && r.res === 'ok' ? 'доступно, собрано, сервер засчитал' : how[r.res] + (r.why || ''))
      + (r.lim ? '; по данным сервера перед попыткой ' + r.lim[0] + ' из ' + r.lim[1] : '') + (r.srv && r.res === 'ok' ? '; ответ ' + r.srv : '');
    return [(e.n || 'Игрок без имени') + ', уровень ' + e.l + ', ' + new Date(e.t).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' }), ...(e.err ? ['  ' + e.err] : e.rows.length ? e.rows.map(line) : ['  ивентовых построек нет'])].join('\n');
  }
  function tourView(only) { // only: журнал цели «…копать клады», виден лишь при ней; без него — журнал «Ходить в гости»
    const [book, sum, text] = only ? ['hunt.', 'huntSum.', huntLines] : ['tour.', 'tourSum.', tourText];
    const find = h('input', { type: 'search', placeholder: 'Ник друга', ariaLabel: only ? 'Найти игрока в журнале кладов' : 'Найти друга в журнале обхода' }), list = h('div', { className: 'soft tour' }), copy = h('button', { type: 'button', className: 'second', textContent: 'Скопировать весь журнал' }), note = h('p', { className: 'soft', role: 'status' });
    const el = h('details', {}, h('summary', { textContent: only ? 'Журнал кладов: что сделано у каждого' : 'Журнал обхода по друзьям' }), find, list, copy, note);
    const saved = () => store.get(book + store.get('user', ''), {}), rows = () => { const t = saved(); return t.by && (only || t.day === mskDay()) ? Object.entries(t.by).map(([u, e]) => ({ ...e, npc: isNpc(u) })).sort((a, b) => b.t - a.t) : []; };
    let drawn = '';
    const show = () => {
      el.hidden = !!only && goal() !== only;
      if (!el.open || el.closest('[hidden]')) return;
      const at = (store.get(sum + store.get('user', ''), {}).at || 0) + find.value;
      if (at === drawn) return;
      drawn = at;
      const hit = rows().filter((e) => e.n.toLowerCase().includes(find.value.trim().toLowerCase()));
      list.textContent = hit.slice(0, 40).map(text).join('\n') || 'Записей нет.';
      note.textContent = hit.length > 40 ? 'Показаны последние 40 из ' + hit.length + '. Остальных найдите по нику или скопируйте весь журнал.' : '';
    };
    el.ontoggle = find.oninput = show;
    copy.onclick = async () => { try { await navigator.clipboard.writeText(rows().map(text).join('\n')); note.textContent = 'Скопировано. В журнале ники друзей: не выкладывайте его в открытый доступ.'; } catch (x) { note.textContent = 'Браузер не дал скопировать.'; } };
    views.push(show);
    return el;
  }
  function guestsView() {
    const el = h('div', {});
    let drawn = '';
    views.push(() => {
      if (el.closest('[hidden]')) return;
      const rows = bookRows(store.get('book.' + store.get('user', ''), {}));
      const summary = walkText(), mark = JSON.stringify(rows) + summary;
      if (drawn === mark) return;
      drawn = mark;
      el.replaceChildren(h('p', { textContent: summary }), h('p', { className: 'soft', textContent: rows.length ? 'Кто оставлял подарки в ваших праздничных постройках. Сначала те, кто потратил на вас зомбаксы.' : 'Здесь появятся игроки, которые оставят подарки в ваших праздничных постройках.' }), h('div', { className: 'foot' }, ...rows.map((r) => h('div', { className: 'guest' },
        h('div', {}, h('a', { href: '/players/' + encodeURIComponent(r.id), target: '_blank', rel: 'noopener', textContent: r.name || 'Игрок без имени' }),
          h('p', { className: 'soft', textContent: [plural(r.dayCount, 'день', 'дня', 'дней'), r.streak > 1 ? 'подряд ' + r.streak : '', plural(r.gifts, 'подарок', 'подарка', 'подарков'), r.last ? 'последний раз ' + new Date(r.last).toLocaleDateString('ru') : ''].filter(Boolean).join(', ') }),
          (r.log || []).length ? h('p', { className: 'soft', textContent: 'Оставлял: ' + r.log.slice(-3).reverse().map((x) => new Date(x.t).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + ' ' + x.at + ', ' + x.gift + (x.cash ? ' за ' + plural(x.cash, 'зомбакс', 'зомбакса', 'зомбаксов') : ', бесплатный')).join('; ') }) : null,
          r.reply ? h('p', { className: 'soft', textContent: (r.reply.day === mskDay() ? 'Сегодня: ' : 'Ответ ' + r.reply.day.split('-').reverse().join('.') + ': ') + r.reply.text + (!r.reply.ok && r.given ? '. Наш последний подарок: ' + r.given.split('-').reverse().join('.') : '') }) : null),
        r.cash ? h('div', { className: 'cash', textContent: plural(r.cash, 'зомбакс', 'зомбакса', 'зомбаксов') }) : null))));
    });
    return el;
  }

  const host = h('div', { id: 'autozf' }), shadow = host.attachShadow({ mode: 'open' }), root = h('div', { className: 'root', lang: 'ru' });
  const sheet = new CSSStyleSheet(); // не тег style: его мог бы запретить сайт
  sheet.replaceSync(CSS);
  shadow.adoptedStyleSheets = [sheet];
  shadow.append(root);

  const dot = h('span', { className: 'dot' }), pillText = h('span');
  const pill = h('button', { type: 'button', className: 'pill', onclick: () => show() }, dot, pillText);
  const TABS = { home: ['Главная', homeView(false)], settings: ['Что делать', settingsView()], quests: ['Задания', questsView()], tasks: ['Действия', tasksView()], guests: ['Гости', h('div', {}, knockView(), tourView(), guestsView())], parcel: ['Коллекции', parcelView()] };
  const tabs = h('div', { className: 'tabs', role: 'tablist' }), body = h('div', { className: 'body' });
  for (const [name, [title, view]] of Object.entries(TABS)) {
    const tab = h('button', { type: 'button', role: 'tab', id: 'tab-' + name, textContent: title, onclick: () => show(name) });
    tab.setAttribute('aria-controls', 'view-' + name);
    tab.onkeydown = (e) => { const all = Object.keys(TABS), step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (step) { show(all[(all.indexOf(name) + step + all.length) % all.length]); } };
    tabs.append(tab);
    body.append(h('div', { id: 'view-' + name, role: 'tabpanel', hidden: true }, view));
  }
  const slowHint = 'Браузер замедляет фоновые вкладки, а сайт не даёт это обойти: держите эту вкладку видимой, например в отдельном окне.';
  const slow = h('p', { className: 'soft foot', textContent: slowHint });
  TABS.home[1].append(slow, h('p', { className: 'soft' }, 'Правила сайта запрещают ботов: нужно письменное разрешение поддержки для вашего аккаунта. Зомбаксы autoZF не тратит. ', h('a', { href: 'https://github.com/kotekompotek/autoZF', target: '_blank', rel: 'noopener', textContent: 'Справка, версия ' + VERSION + (LOADER ? ', через загрузчик' : '') })));
  const panel = h('div', { className: 'panel', role: 'dialog', hidden: true }, h('div', { className: 'top' }, h('b', { textContent: 'autoZF' }), h('button', { type: 'button', className: 'close', textContent: 'Закрыть', onclick: () => hide() })), tabs, body);
  panel.setAttribute('aria-label', 'autoZF');
  panel.onkeydown = (e) => { if (e.key === 'Escape') hide(); };
  const cover = h('div', { className: 'screen', hidden: true }, h('div', {}, h('p', { className: 'soft', textContent: 'Пока играет autoZF, сама игра закрыта: сервер пускает только одно окно.' }), homeView(true)));
  root.append(cover, pill, panel);

  let current = 'home';
  function show(name = current) {
    current = name;
    panel.hidden = false;
    for (const key of Object.keys(TABS)) { const tab = shadow.getElementById('tab-' + key); tab.setAttribute('aria-selected', String(key === name)); tab.tabIndex = key === name ? 0 : -1; shadow.getElementById('view-' + key).hidden = key !== name; }
    body.scrollTop = 0;
    shadow.getElementById('tab-' + name).focus({ preventScroll: true });
    draw();
  }
  function hide() { panel.hidden = true; draw(); if (!pill.hidden) pill.focus(); }
  let ready = false, ownTitle = null;
  function draw() {
    if (!ready) return;
    const busy = working(), stopped = halted(), bad = blocked || stopped || (shared.problem && (busy || wanted()));
    if (stopped && ownTitle === null) { ownTitle = document.title; document.title = '⚠ autoZF остановлен. ' + ownTitle; } // видно по вкладке, даже если она в фоне
    if (!stopped && ownTitle !== null) { document.title = ownTitle; ownTitle = null; }
    dot.className = 'dot' + (bad ? ' bad' : busy ? ' on' : '');
    pillText.textContent = 'autoZF' + (bad ? ': нужно внимание' : busy ? (shared.nextAt ? ': ждёт' : ': играет') : '');
    pill.hidden = !panel.hidden || !!screen;
    cover.hidden = !screen;
    slow.hidden = !!worker;
    for (const view of views) view();
  }
  function menuItem() { // пункт в меню сайта рядом с «Игроки», если меню нашлось
    const near = document.querySelector('nav a[href^="/players"], header a[href^="/players"]');
    if (!near || document.getElementById('autozf-menu')) return;
    const link = h('a', { href: '#', id: 'autozf-menu', className: near.className, textContent: 'autoZF', onclick: (e) => { e.preventDefault(); show('home'); } });
    const li = near.closest('li');
    if (li) li.after(h('li', { className: li.className }, link)); else near.after(link);
  }

  document.documentElement.append(host); // не в body: на странице игры его содержимое заменяется
  ready = true;
  menuItem();
  drawSettings();
  setInterval(() => { if (!document.hidden) draw(); }, 1000); // обратный отсчёт
  document.addEventListener('visibilitychange', () => draw());
  addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
  if (!siteWarning()) { if (working()) takeOver(); react(); }
  if (store.get('opened', false)) { store.set('opened', false); if (location.pathname === HOME) show('home'); }
  draw();
})();
