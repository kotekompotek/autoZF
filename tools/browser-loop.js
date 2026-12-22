// autoZF: временный цикл игры прямо во вкладке браузера (пока Python-бот нигде не запущен).
// Вставляется на любой странице zombiefarm.top, КРОМЕ /play: клиент игры он не трогает,
// ходит в тот же API, что и Python-бот. Виден на странице (плашка слева внизу) и
// останавливается кнопкой, обновлением или закрытием вкладки. Зомбаксы не тратит.
// Если игру открыть в другом окне, сервер отзовёт сессию: цикл подождёт 15 минут и продолжит.
(() => {
  if (window.zfLoop && window.zfLoop.running) return 'уже работает';
  document.querySelectorAll('[data-zfloop]').forEach((e) => e.remove()); // плашка от прошлого запуска
  const L = (window.zfLoop = { running: true, log: [], cycles: 0, strikes: 0, started: Date.now(), digs: 0, sent: new Map() });
  // что выпадало при копке под каждым предметом (record_dig в planner.py); хранится в браузере
  // пока своей нет, начинаем с замеров 22.12.2026 (предмет: копок, монет, опыта): где копать лучше, видно сразу
  const DIG_START = { D_IDOL2: [16, 2692, 114], D_TRACK_1_1: [16, 408, 46], D_TRACK_1_4: [13, 261, 30], D_TRACK_1_6: [11, 325, 23], D_POST1: [6, 105, 15], B_MILL: [6, 185, 18], B_LIGHTHOUSE: [6, 114, 18], B_PHONE: [4, 91, 6], B_NYTREE: [4, 109, 12], B_CASTLE: [4, 153, 12], B_ELEFANT_HOUSE: [3, 1664, 9], D_BALLOONS: [3, 72, 7] };
  try { L.digStats = JSON.parse(localStorage.getItem('zfDigStats') || 'null'); } catch (e) { /* без хранилища */ }
  if (!L.digStats) L.digStats = Object.fromEntries(Object.entries(DIG_START).map(([k, [tries, coins, xp]]) => [k, { tries, coins, xp, items: {} }]));
  const box = document.createElement('div');
  box.dataset.zfloop = '1';
  box.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99999;background:#222;color:#fff;padding:8px 12px;border-radius:8px;font:13px sans-serif;max-width:460px';
  const text = document.createElement('div');
  const btn = document.createElement('button');
  btn.textContent = 'Остановить';
  btn.style.marginTop = '6px';
  btn.onclick = () => stop('остановлен кнопкой');
  box.append(text, btn);
  document.body.append(box);
  const draw = () => (text.textContent = 'autoZF: ' + (L.running ? 'работает' : 'остановлен') + ' · циклов ' + L.cycles + ' · ' + (L.log.at(-1) || 'запуск'));
  const say = (m) => { L.log.push(new Date().toTimeString().slice(0, 8) + ' ' + m); if (L.log.length > 80) L.log.shift(); draw(); };
  function stop(why) { L.running = false; clearTimeout(L.timer); say(why); }
  L.stop = stop;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mskDay = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  // у кого сегодня уже были и сколько раз копали; новые игровые сутки начинают счёт заново
  const guests = () => {
    let v = L.guests;
    if (!v) try { v = JSON.parse(localStorage.getItem('zfGuests') || 'null'); } catch (e) { v = null; }
    if (!v || v.day !== mskDay()) v = { day: mskDay(), users: [], digs: 0 };
    return (L.guests = v);
  };
  const saveGuests = () => { try { localStorage.setItem('zfGuests', JSON.stringify(L.guests)); } catch (e) { /* без хранилища */ } };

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

  const MAX_PLOTS = 200;
  let FV, user, key = null, reqId = 1, evId = 5000, last = 0, items, IT, SOC = {}, MAP = [], S, G;
  async function go(o) {
    const w = last + 500 - Date.now();
    if (w > 0) await sleep(w);
    last = Date.now();
    const id = reqId++, d = { ...o, id, user };
    if (key !== null) d.sig = md5(key + id + FV.auth + 'local');
    else { const a = id + FV.auth; d.auth = md5(a + salt(a)); }
    const data = JSON.stringify(d);
    const r = await fetch('/zombiesp/go', { method: 'POST', body: new URLSearchParams({ data, crc: md5(data + salt(data)), gz: 'y' }) });
    const buf = await r.arrayBuffer(), u = new Uint8Array(buf);
    const tx = new TextDecoder().decode(u[0] === 0x78 ? await inflate(buf) : u), k = tx.indexOf('$');
    const js = JSON.parse(k >= 0 && k < 48 ? tx.slice(k + 1) : tx);
    if (js.cmd === 'ERR') throw new Error('сервер: ' + js.msg);
    if (js.key != null) key = js.key;
    return js;
  }
  async function act(evs) {
    const out = [];
    for (let i = 0; i < evs.length; i += 20) {
      const r = await go({ type: 'EVT', events: evs.slice(i, i + 20).map((e) => { if (e.action === 'remoteDig') L.sent.set(evId + 1, e); return { ...e, id: ++evId }; }), time: now() });
      out.push(...(r.events || []));
    }
    return out;
  }
  async function restart() {
    const r = await go({ type: 'START', clientTime: now(), serverTime: Date.now(), lang: 'ru' });
    if (!r.state) throw new Error('нет состояния игры');
    S = r.state; G = r.params.event.gameObjects;
  }
  async function take(replies) { // подобрать выпавшую добычу
    const p = replies.filter((e) => e.type === 'pickup' && e.action === 'add').flatMap((e) => e.pickups);
    if (p.length) await act([{ type: 'pickup', action: 'pick', pickups: p }]);
  }
  const T = (o) => (IT[o.item.slice(1)] || {}).type;
  const item = (action, f) => ({ type: 'item', action, ...f });
  // Что пригодится в заданиях (то же, что autozf/needs.py): «купить» считает покупки, а не предмет
  // на поле; все остальные задания считают действие, только пока открыты.
  const bare = (id) => String(id).replace(/^@/, '');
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
  // где копать нужные коллекции: таблица игроков, копия autozf/data/dig_spots.json
  const DIG_SPOTS = {"звездная": ["Склеп", "Камнетёс", "Пара камнетёсов", "Дровосек", "Пара дровосеков", "Сторож", "Фонарь", "Пирс"], "луксорская": ["Пирамида", "Мельница", "Маяк", "Флаг БАТЭ", "Флаг ЦСКА"], "люксорская": ["Пирамида", "Мельница", "Маяк", "Флаг БАТЭ", "Флаг ЦСКА"], "байкерская": ["Машина", "Песок", "Бизнес-центр", "Бассейн", "Нефтяная вышка", "Цветик", "Кладоискатель", "Идол", "Глаз-алмаз", "Особняк", "Валентинка", "Вождь", "Столб-символ", "грядки"], "знаков": ["Песок", "Галька", "Мостовая", "Машина", "Бригада", "Глаз-алмаз", "Особняк", "Валентинка", "Нефтяная вышка", "Вождь", "Бассейн", "Кладоискатель", "деревья", "камни", "грядки"], "ручная": ["Кладоискатель", "Рука терминатора", "Бассейн", "Бригада Элвиса", "Пирс", "Забор", "Столб-символ", "деревья", "камни", "грядки"], "обувная": ["Чучело Санты", "Кладоискатель", "Беседка", "Забор", "Мост", "деревья", "камни", "грядки"], "очень страшная": ["Пирамида", "Мельница", "Маяк", "Медвезомби", "Медвежонок", "Медвед", "Клоун", "Ожившая рука", "Айти", "Замок", "Бригада Элвиса", "Часовня", "Рука терминатора"], "строительная": ["Башня", "Маяк", "Айти", "Дровосек", "деревья", "камни"], "столовая": ["Пара дровосеков", "Часовня", "Башня", "Вождь", "Камнетёс"], "редкая": ["Склеп", "Камнетёс", "Дровосек", "Фонарь", "Сторож", "Пирс", "Ваза", "Волшебный кролик", "Лилии"], "автомобильная": ["Песок", "Галька", "Машина", "Нефтяная вышка", "Глаз-алмаз", "Цветик", "Валентинка", "Вождь", "Особняк", "Бизнес-центр", "Мостовая"], "туристическая": ["Лилии", "Зомбоящик", "Идол", "Университет", "Волшебный кролик"], "домашняя": ["Клоун", "Университет", "Медвезомби", "Медвежонок", "Медвед", "Ожившая рука", "Замок", "Бригада Элвиса", "Идол", "Зомбоящик", "Шалаш"], "игрушек": ["Клоун", "Медвезомби", "Медвежонок", "Медвед", "Ожившая рука", "Лилии", "Замок", "Бригада Элвиса", "Горгулья"], "елочная": ["Ёлка", "Пирамида Майя", "Снеговик", "Бригада", "Фонтан", "Часовня", "Рука терминатора"], "белого кролика": ["Ёлка", "Снеговик", "Бригада", "Чучело Санты", "Дерево и филин"], "цветов": ["Папоротник", "Повара", "Куст", "Лилии", "Фиалки", "Волшебный кролик", "Пальма", "Японский храм", "Башня", "Ваза", "Ограда", "Скамейка", "Беседка"], "деда мороза": ["Бригада", "Зимний папоротник", "Снежный забор", "Чучело Санты", "Дерево и филин"], "анти-зомби": ["Валентинка", "Вождь", "Сторож", "Особняк", "Букет", "Часовня", "Рука терминатора", "Японский храм", "Ограда", "Кактус", "Снежный куст", "Карусель", "Бассейн", "Пирамида", "Столб", "Фонтан", "Забор", "Лилии"], "брендов": ["Бизнес-центр", "Белый дом", "Фиалки", "Бассейн", "Кладоискатель"], "весенняя": ["Валентинка", "Особняк", "Вождь", "Сторож", "Букет", "Фонтан", "Кладоискатель"], "тинейджерская": ["Японский храм", "Ёлка", "Дуб", "Пальма", "камни"], "компа": ["камни"], "морская": ["Ракета", "Буква Ю", "Буква Р", "Буква А", "камни", "деревья"], "пляжная": ["Ракета", "Буква Ю", "Буква Р", "Буква А", "Ёлка", "Папоротник", "Ограда", "камни", "деревья"], "майя": ["Каменное сердце", "Слоник", "Японский храм", "На остров Майя"], "секретная": ["Каменное сердце", "Мрамор"], "гипер": ["Каменное сердце", "Пальма", "Секвойя", "Японский храм", "Плюшевое сердце", "Мрамор", "На остров Майя"], "президентская": ["Зимний папоротник", "Ледяной забор", "Снежный забор", "Снежное дерево", "Хижина", "Мобильный телефон", "Лавочка в снегу", "Костёр"], "зимняя": ["Ограда", "Снежная башня", "Снежный куст", "Кактус", "Карусель"], "школьная": ["Буква М", "Буква Н", "Буква Р", "Буква Я", "Буква Ш", "Кактус", "Марафонец", "Флаг марафонца"], "японская": ["Буква Е"], "военная": ["Танк", "Рука терминатора", "Марафонец", "Флаг марафонца"], "футбольная": ["Флаг Милана"], "изумрудная": ["Бамбук"]};
  const norm = (t) => String(t).toLowerCase().replace(/ё/g, 'е').replace('коллекция', '').split(/\s+/).filter(Boolean).join(' ');
  function digTips() {
    const names = [], kinds = new Set(), generic = { деревья: 'woodTree', камни: 'stone', грядки: 'seed' };
    for (const c of new Set([...openTasks('collect').flatMap((t) => t.items), ...partChain().collections])) for (const sp of DIG_SPOTS[norm((IT[c] || {}).name || '')] || []) if (generic[sp]) kinds.add(generic[sp]); else names.push(norm(sp));
    return { names, kinds };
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
  function collectionPlan() { // сколько раз какую коллекцию можно обменять без потерь для заданий
    const cols = items.filter((i) => i.type === 'collection'), have = {}, plan = {};
    for (const c of cols) have[c.id] = Math.min(...(c.items || [0]).map((x) => S.collectionItems[bare(x)] || 0));
    for (const q of activeMissions()) for (const t of needs().missions[bare(q.item)].tasks) {
      const d = (q.tasks || {})[t.id] || {};
      let left = (t.count || 0) - (d.count || 0);
      if (t.type !== 'collect' || d.finished) continue;
      for (const x of t.item || []) { const id = bare(x), n = Math.min(left, (have[id] || 0) - (plan[id] || 0)); if (n > 0) { plan[id] = (plan[id] || 0) + n; left -= n; } }
    }
    const keep = soon(); // под далёкие задания не копим: опыт и награды обмена нужны сейчас
    for (const c of cols) if (have[c.id] > 0 && !keep.has(c.id) && !(c.items || []).some((x) => keep.has(bare(x)))) plan[c.id] = have[c.id];
    return plan;
  }
  function reserve() { // сколько чего держать на складе для открытых заданий и тех, что откроются следом
    const keep = {}, hold = (x, n) => { keep[bare(x)] = Math.max(keep[bare(x)] || 0, n); }, next = new Set();
    const scan = (m, prog, open) => { for (const t of m.tasks) {
      const d = prog[t.id] || {}, left = (t.count || 0) - (d.count || 0), list = t.item || [];
      if (d.finished || left <= 0 || !list.length) continue;
      if (t.type === 'cook') for (const g of (needs().recipe[bare(list[0])] || {}).ingridients || []) hold(g.item, (g.count || 1) * left);
      else if (['giveItems', 'sendGift', 'removeStorageItems'].includes(t.type) && list.length === 1) hold(list[0], left);
      else if (t.type === 'sell' && !open && list.length <= 5) for (const x of list) hold(x, left);
    } };
    for (const q of activeMissions()) { const m = needs().missions[bare(q.item)]; scan(m, q.tasks || {}, true); for (const id of m.open || []) next.add(id); }
    for (const id of next) if (needs().missions[id]) scan(needs().missions[id], {}, false);
    return keep;
  }
  const profit = (i) => (((IT[bare(i.storageItem)] || {}).sellCoins || 0) - i.buyCoins) * 3600 / i.harvestTime;
  const seeds = () => [...new Map(items.filter((i) => i.type === 'seed').map((i) => [i.id, i])).values()];
  // открытые задания, которые сейчас не закрыть: продукт для блюда ещё не по уровню (stuck_missions)
  function stuckMissions() {
    const out = new Set(), have = stock();
    for (const q of activeMissions()) for (const t of needs().missions[bare(q.item)].tasks) {
      const d = (q.tasks || {})[t.id] || {};
      if (t.type !== 'cook' || d.finished) continue;
      for (const g of (needs().recipe[bare((t.item || [])[0])] || {}).ingridients || []) {
        const s = seeds().filter((i) => bare(i.storageItem) === bare(g.item));
        if ((have[bare(g.item)] || 0) < (g.count || 1) * ((t.count || 0) - (d.count || 0)) && s.length && s.every((i) => (i.level || 0) > S.level)) out.add(bare(q.item));
      }
    }
    return out;
  }
  function pickTasks() {
    const out = [], stuck = stuckMissions();
    for (const q of activeMissions()) if (!stuck.has(bare(q.item))) for (const t of needs().missions[bare(q.item)].tasks) {
      const d = (q.tasks || {})[t.id] || {}, left = (t.count || 0) - (d.count || 0), want = new Set((t.item || []).map(bare));
      if (t.type !== 'pick' || d.finished || left <= 0) continue;
      const ids = new Set(seeds().filter((i) => want.has(bare(i.storageItem))).map((i) => i.id));
      const growing = G.filter((o) => ids.has(bare(o.item))).length;
      if (ids.size && left > growing) out.push({ seeds: ids, left: left - growing });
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
    return out;
  }
  function achBonus() { // опыт из незакрытых достижений «посадить N» и «собрать N» на одну посадку (achievement_bonus в planner.py)
    const out = {};
    for (const q of S.allMissions || []) {
      if (!String(q.type).startsWith('achievement') || q.finished) continue; // в состоянии игры тип «achievement»
      const a = IT[bare(q.item)] || {}, xp = (a.achievementPrizes || []).flatMap((b) => b.prizes || []).filter((p) => bare(p.item) === 'XP').reduce((s, p) => s + p.count, 0);
      for (const t of a.tasks || []) {
        const d = (q.tasks || {})[t.id] || {}, list = new Set((t.item || []).map(bare));
        const byCrop = t.type === 'pick' || t.type === 'sell', sown = byCrop ? G.filter((o) => T(o) === 'seed' && list.has(bare((IT[bare(o.item)] || {}).storageItem || ''))).length : 0;
        if (!xp || d.finished || (d.count || 0) + sown >= t.count) continue; // уже растёт достаточно
        for (const i of seeds()) if ((t.type === 'buy' && list.has(i.id)) || (byCrop && list.has(bare(i.storageItem)))) out[i.id] = (out[i.id] || 0) + xp / t.count;
      }
    }
    return out;
  }
  function chooseSeed(budget, tasks) {
    const ok = seeds().filter((i) => canBuy(i, budget) && i.harvestTime > 0);
    const wanted = new Set(tasks.filter((t) => t.left > 0).flatMap((t) => [...t.seeds]));
    const best = (list, key) => list.reduce((a, b) => { if (!a) return b; const x = key(b), y = key(a); return x[0] > y[0] || (x[0] === y[0] && x[1] > y[1]) ? b : a; }, null);
    const quest = ok.filter((i) => wanted.has(i.id));
    // сначала задание, которому осталось меньше всего: короткие закрываются и открывают следующие
    const left = (i) => Math.min(...tasks.filter((t) => t.left > 0 && t.seeds.has(i.id)).map((t) => t.left));
    if (quest.length) return best(quest, (i) => [-left(i), profit(i)]);
    // заданиям ничего не нужно: опыт в час, при равном опыте то, что быстрее окупается
    const bonus = achBonus();
    return best(ok.filter((i) => profit(i) > 0), (i) => [((i.xp || 0) + 1 + (bonus[i.id] || 0)) * 3600 / i.harvestTime, profit(i) / i.buyCoins]); // +1: опыт за сам сбор, см. HARVEST_XP в planner.py
  }
  // витрина магазина: чего в ней нет, сервер не продаёт (Catalog.sold); грядки продаются и без неё
  let onSale = null;
  const sold = (id) => { if (!onSale) onSale = new Set(Object.values(IT.shop || {}).filter(Array.isArray).flat().filter((x) => typeof x === 'string').map(bare)); return !onSale.size || onSale.has(id); };
  const canBuy = (i, budget) => i && sold(i.id) && !i.buyCash && !i.buyReal && i.buyCoins > 0 && i.buyCoins <= budget && (i.level || 0) <= S.level && !i.startSellingDate && !i.endSellingDate && (!i.locations || i.locations.includes('main'));
  const rectOf = (o) => { const it = IT[o.item.slice(1)], c = it && it.objAnim && SOC[it.objAnim[o.rotate || 0] || it.objAnim[0]]; return c && c[2] > 0 ? [o.x + c[0], o.y + c[1], c[2], c[3]] : null; };
  function farSpot() { // свободная клетка 1×1 на основном участке, самая дальняя от грядок
    if (G.some((o) => !rectOf(o))) return null;
    const occ = new Set();
    for (const o of G) { const r = rectOf(o); for (let x = r[0]; x < r[0] + r[2]; x++) for (let y = r[1]; y < r[1] + r[3]; y++) occ.add(x + ',' + y); }
    const plot = G.find((o) => ['seed', 'slag', 'ground'].includes(T(o)));
    let best = null;
    for (let x = 0; x < 128; x++) for (let y = 0; y < 128; y++) {
      if ((MAP[y >> 1] || [])[x >> 1] !== 1 || occ.has(x + ',' + y)) continue;
      const d = Math.abs(x - plot.x) + Math.abs(y - plot.y);
      if (!best || d > best[2]) best = [x, y, d];
    }
    return best;
  }

  function nearSpot(itemId, ax, ay, placed = [], step = 1) { // ближайшее к точке место, куда предмет встаёт целиком
    const c = SOC[((IT[itemId] || {}).objAnim || [])[0]];
    if (!c || !(c[2] > 0) || G.some((o) => !rectOf(o))) return null;
    const occ = new Set();
    for (const o of [...G, ...placed]) { const r = rectOf(o); for (let x = r[0]; x < r[0] + r[2]; x++) for (let y = r[1]; y < r[1] + r[3]; y++) occ.add(x + ',' + y); }
    let best = null;
    for (let x = ((ax % step) + step) % step; x < 128; x += step) for (let y = ((ay % step) + step) % step; y < 128; y += step) {
      const d = Math.abs(x - ax) + Math.abs(y - ay);
      if (best && d >= best[2]) continue;
      let fits = true;
      for (let i = x + c[0]; fits && i < x + c[0] + c[2]; i++) for (let j = y + c[1]; j < y + c[1] + c[3]; j++) if ((MAP[j >> 1] || [])[i >> 1] !== 1 || occ.has(i + ',' + j)) { fits = false; break; }
      if (fits) best = [x, y, d];
    }
    return best;
  }
  const brainCost = (o) => { const it = IT[bare(o.item)] || {}; return !/Grave/.test(it.type || '') || it.haveBrains ? 0 : it.brainsCount || (/Double$/.test(it.type) ? 2 : 1); };
  // have: постоянные мозги (свои и закопанные соседи); temporary: купленные на время, под наём не считаются
  const brains = () => ({ have: (S.brainsCount || 0) + (S.burySlots || []).filter((b) => b.user).length, temporary: (S.buyedBrains || []).filter((b) => b.endTime > now()).reduce((a, b) => a + (b.count || 1), 0), used: G.reduce((a, o) => a + brainCost(o), 0) });
  function hirePlan(budget, placed = [], objId = Math.max(...G.map((o) => o.id)) + 1) { // один работник за цикл: свободный мозг, монеты и цель без работника
    const b = brains(), taken = new Set(G.map((o) => o.target && o.target.id).filter(Boolean)), options = [];
    if (b.have - b.used < 1) return null;
    for (const [w, k] of [['woodGrave', 'woodTree'], ['stoneGrave', 'stone']]) {
      const offer = items.filter((i) => i.type === w && !i.buyCash && !i.buyReal && i.buyCoins > 0 && (i.level || 0) <= S.level).sort((x, y) => x.buyCoins - y.buyCoins)[0];
      const team = G.filter((o) => T(o) === w), targets = G.filter((o) => T(o) === k && o.materialCount > 0 && !taken.has(o.id));
      if (offer && targets.length > team.filter((o) => !(o.target && o.target.id)).length) options.push([team.length, offer, targets[0]]);
    }
    for (const [, offer, target] of options.sort((x, y) => x[0] - y[0])) {
      const spot = budget >= offer.buyCoins && nearSpot(offer.id, target.x, target.y, placed);
      if (spot) return item('buy', { objId, itemId: offer.id, x: spot[0], y: spot[1] });
    }
    return null;
  }

  async function setup() {
    await readAuth();
    items = await (await fetch('/zombiesp/items', { method: 'POST' })).json();
    IT = Object.fromEntries(items.map((i) => [i.id, i]));
    const R = '/zf/res-sp/', dg = await (await fetch(R + FV.digestVer + 'digests.txt')).text();
    const DG = Object.fromEntries(dg.split('\n').filter((l) => l && l[0] !== '!').map((l) => l.split('=')));
    const res = async (p) => { const i = p.lastIndexOf('/') + 1; return (await fetch(R + p.slice(0, i) + DG[p] + p.slice(i))).arrayBuffer(); };
    const soc = await inflate(await res('res/compositions.soc')), dv = new DataView(soc.buffer);
    let p = 0;
    const ri = () => { const v = dv.getInt32(p); p += 4; return v; };
    for (let i = 0, n = ri(); i < n; i++) { let l = ri(), s = ''; while (l-- > 0) s += String.fromCharCode(soc[p++]); p++; const rect = [ri(), ri(), ri(), ri()]; const k = ri(); p += 12 * k; SOC[s] = rect; }
    const w8 = await inflate(await res('world.bin')), wd = new DataView(w8.buffer), cols = wd.getInt32(0), rows = wd.getInt32(4);
    for (let y = 0, q = 8; y < rows; y++) { const row = []; for (let x = 0; x < cols; x++, q += 4) row.push(wd.getInt32(q)); MAP.push(row); }
    await connect();
  }
  async function readAuth() { // параметры игры со страницы /play; ключ со временем меняется
    const m = (await (await fetch('/play')).text()).match(/\bflashvars\s*=\s*\{([\s\S]*?)\}\s*;/);
    if (!m) throw new Error('нет параметров игры: вход не выполнен?');
    FV = Object.fromEntries([...m[1].matchAll(/(\w+)\s*:\s*("(?:[^"\\]|\\.)*")/g)].map((x) => [x[1], JSON.parse(x[2])]));
    user = FV.channelid + '.' + FV.siteid + '.' + FV.UID;
  }
  async function connect() { // новая сессия; прежняя, где бы она ни была открыта, закрывается
    key = null; reqId = 1;
    reqId = (await go({ type: 'TIME', clientVersion: 1464934649 })).time;
  }

  const openTasks = (type) => activeMissions().flatMap((q) => needs().missions[bare(q.item)].tasks.filter((t) => t.type === type).map((t) => { const d = (q.tasks || {})[t.id] || {}; return { items: (t.item || []).map(bare), left: d.finished ? 0 : (t.count || 0) - (d.count || 0) }; })).filter((t) => t.left > 0);
  const stock = () => Object.fromEntries(S.storageItems.map((x) => [bare(x.item), x.count]));
  function missingParts() { // чего не хватает на следующие улучшения (missing_parts)
    const need = {}, st = stock();
    for (const o of G) for (const m of (((IT[bare(o.item)] || {}).upgrades || [])[o.level || 0] || {}).materials || []) if (m.item !== '@COINS' && m.item !== '@CASH') need[bare(m.item)] = (need[bare(m.item)] || 0) + m.count;
    return Object.fromEntries(Object.entries(need).map(([i, n]) => [i, n - (st[i] || 0)]).filter(([, n]) => n > 0));
  }
  function partChain() { // деталь → блюдо → редкие продукты → коллекции, которые их дают (part_chain)
    const st = stock(), lack = missingParts(), seen = new Set(Object.keys(lack)), queue = Object.entries(lack), dishes = {};
    while (queue.length) {
      const [it, n] = queue.pop(), r = needs().recipe[it], from = r ? r.ingridients.map((x) => [x.item, x.count || 1]) : [];
      if (r) dishes[it] = n;
      for (const o of G) for (const c of (IT[bare(o.item)] || {}).crafts || []) if (bare(c.result) === it && (o.level || 0) >= (c.level || 0) && !c.delayTime) from.push(...(c.materials || []).map((m) => [m.item, m.count]));
      for (const [p, each] of from) { const id = bare(p), left = each * n - (st[id] || 0); if (left > 0 && !seen.has(id) && id !== 'COINS' && id !== 'CASH') { seen.add(id); queue.push([id, left]); } }
    }
    return { dishes, collections: items.filter((i) => i.type === 'collection' && (i.prizes || []).some((p) => seen.has(bare(p.item || '')))).map((i) => i.id) };
  }
  function cooks() { // забрать блюда и поставить в очередь те, что просят задания (plan_cooks)
    const ev = [], have = stock(), graves = G.filter((o) => T(o) === 'cookGrave'), coming = {};
    for (const g of graves) for (const r of [g.currentRecipe, ...(g.pendingRecipes || [])]) if (r) coming[bare(r)] = (coming[bare(r)] || 0) + 1;
    const orders = openTasks('cook').map((t) => { const r = needs().recipe[t.items[0]]; return r && { r, left: t.left - (coming[r.id] || 0) }; }).filter(Boolean);
    for (const [d, n] of Object.entries(partChain().dishes)) { const r = needs().recipe[d]; orders.push({ r, left: n - (coming[r.id] || 0) }); }
    for (const g of graves) {
      for (const m of g.materials || []) ev.push(item('pick', { objId: g.id, itemId: bare(m) }));
      let queued = (g.pendingRecipes || []).length;
      for (const o of orders) while (o.left > 0 && queued < 2 && o.r.ingridients.every((x) => (have[bare(x.item)] || 0) >= (x.count || 1))) {
        for (const x of o.r.ingridients) have[bare(x.item)] -= x.count || 1;
        ev.push(item('cook', { objId: g.id, itemId: o.r.id, extraId: null, repeat: false }));
        o.left--; queued++;
      }
      if (!g.isUp && queued) ev.push(item('start', { objId: g.id })); // очередь сама не начинается
    }
    return ev;
  }
  function crafts(budget) { // изготовить в своих постройках то, что просят задания (plan_crafts)
    const ev = [], have = stock();
    for (const t of openTasks('craftItem')) for (const o of G) for (const c of (IT[bare(o.item)] || {}).crafts || []) {
      if (!t.items.includes(bare(c.result)) || (o.level || 0) < (c.level || 0) || c.delayTime) continue;
      const need = Object.fromEntries((c.materials || []).map((m) => [bare(m.item), m.count])), coins = need.COINS || 0;
      delete need.COINS;
      while (t.left > 0 && !need.CASH && coins <= budget && Object.entries(need).every(([i, n]) => (have[i] || 0) >= n)) {
        for (const [i, n] of Object.entries(need)) have[i] -= n;
        budget -= coins; t.left -= c.resultCount || 1;
        ev.push(item('craft', { objId: o.id, itemId: c.id }));
      }
    }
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
  // одна постройка за цикл: что просит купить открытое задание, потом список BUILDINGS (plan_buildings).
  // Покупка засчитывается, только пока задание открыто, поэтому нужное будущим заданиям заранее не берём.
  const BUILDINGS = ['B_LIGHTHOUSE', 'B_MILL', 'B_PYRAMID'];
  function buildingPlan(budget, placed, objId) {
    const owned = new Set(G.map((o) => bare(o.item))), done = new Set((S.allMissions || []).filter((q) => q.finished).map((q) => bare(q.item))), open = new Set(activeMissions().map((q) => bare(q.item)));
    const house = (x) => (IT[x] || {}).type === 'building', later = new Set();
    for (const [id, m] of Object.entries(needs().missions)) if (!done.has(id) && !open.has(id)) for (const t of m.tasks) if (t.type === 'buy' && (t.item || []).length <= 5) (t.item || []).map(bare).filter(house).forEach((x) => later.add(x));
    const quest = openTasks('buy').filter((t) => t.items.length <= 5).flatMap((t) => t.items.filter(house)), plot = G.find((o) => ['seed', 'slag', 'ground'].includes(T(o))) || { x: 60, y: 60 };
    quest.sort((a, b) => (IT[a].buyCoins || 0) - (IT[b].buyCoins || 0));
    for (const id of [...quest, ...BUILDINGS.filter((x) => !owned.has(x) && !later.has(x))]) {
      const spot = canBuy(IT[id], budget) && nearSpot(id, plot.x, plot.y, placed);
      if (spot) { say('строю ' + nm(id)); return item('buy', { objId, itemId: id, x: spot[0], y: spot[1] }); }
    }
    return null;
  }

  async function field() {
    await restart();
    const t = now(), ev = [];
    for (const g of S.gifts || []) ev.push({ type: 'gift', action: 'applyGift', gift: { id: g.id } });
    // ежедневный бонус: рулетка раз в сутки, когда наступило dailyBonus.playFrom (plan_daily_bonus)
    if (S.dailyBonus && S.dailyBonus.playFrom != null && S.dailyBonus.playFrom <= t) { ev.push({ type: 'dailyBonus', action: 'play' }); say('ежедневный бонус'); }
    for (const o of G) {
      if (T(o) === 'seed' && o.jobFinishTime <= t) ev.push(item('pick', { objId: o.id }), item('dig', { objId: o.id }));
      else if (T(o) === 'slag') ev.push(item('dig', { objId: o.id }));
    }
    for (const o of G) if (T(o) === 'pickupBox') ev.push(item('pick', { objId: o.id })); // сундуки от срубленных деревьев и камней
    // закопать соседей-ботов в свободные слоты: каждый даёт мозг (настоящих игроков не трогаем)
    const buried = new Set((S.burySlots || []).map((x) => x.user).filter(Boolean)), bots = Array.from({ length: 10 }, (_, i) => FV.channelid + '.' + FV.siteid + '.b' + (i + 1)).filter((u) => !buried.has(u));
    (S.burySlots || []).forEach((x, slot) => { if (x.enabled && !x.user && bots.length) ev.push({ type: 'bury', action: 'bury', user: bots.shift(), slot }); });
    const busy = new Set(G.map((o) => o.target && o.target.id).filter(Boolean));
    for (const g of G.filter((o) => ['woodGrave', 'stoneGrave'].includes(T(o)))) {
      for (const mat of g.materials || []) ev.push(item('pick', { objId: g.id, itemId: mat.slice(1) }));
      if (g.jobEndTime > t) continue;
      const kind = T(g) === 'woodGrave' ? 'woodTree' : 'stone', own = g.target && g.target.id;
      const c = G.filter((o) => T(o) === kind && o.materialCount > 0 && (o.id === own || !busy.has(o.id)))
        .sort((a, b) => a.materialCount - b.materialCount || (a.id !== own) - (b.id !== own) || Math.hypot(a.x - g.x, a.y - g.y) - Math.hypot(b.x - g.x, b.y - g.y))[0];
      if (c) { busy.add(c.id); ev.push(item('gain', { objId: g.id, extraId: c.id })); }
    }
    ev.push(...cooks());
    for (const [id, n] of Object.entries(collectionPlan())) ev.push(item('collect', { itemId: id, count: n }));
    if (ev.length) { await take(await act(ev)); await restart(); }

    // урожай, который сами ещё не вырастим (мухоморы, кактусы из коллекций), не продаём: он редкий и нужен для рецептов
    const crops = new Set(items.filter((i) => i.type === 'seed' && i.storageItem && (i.level || 0) <= S.level).map((i) => i.storageItem));
    const keep = reserve(); // запас под задания: продукты для блюд, то, что попросят отдать или продать
    const sell = S.storageItems.filter((s) => crops.has(s.item) && s.count > (keep[bare(s.item)] || 0))
      .map((s) => item('sell', { itemId: bare(s.item), count: s.count - (keep[bare(s.item)] || 0) }));
    if (sell.length) { await act(sell); await restart(); }

    let budget = S.gameMoney;
    const tasks = pickTasks(), buy = [];
    for (const o of G.filter((x) => x.item === '@GROUND')) {
      const seed = chooseSeed(budget, tasks);
      if (!seed) break;
      for (const t of tasks) if (t.seeds.has(seed.id)) t.left--;
      budget -= seed.buyCoins;
      buy.push(item('buy', { itemId: seed.id, objId: o.id, x: o.x, y: o.y }));
    }
    const quest = (S.allMissions || []).find((q) => q.item === '@Q1_1' && !q.finished);
    const flowers = quest ? 3 - (((quest.tasks || {}).Q1_1_T3 || {}).count || 0) : 0;
    if (flowers > 0 && budget >= IT.D_FLOWER1.buyCoins + 300 && S.level >= IT.D_FLOWER1.level) { // по одному цветку за цикл
      const spot = farSpot();
      if (spot) buy.push(item('buy', { objId: Math.max(...G.map((o) => o.id)) + 1, itemId: 'D_FLOWER1', x: spot[0], y: spot[1] }));
    }
    let nextId = Math.max(...G.map((o) => o.id)) + 1 + buy.filter((e) => e.itemId === 'D_FLOWER1').length;
    const placed = [], plots = G.filter((o) => ['seed', 'slag', 'ground'].includes(T(o))), size = SOC[IT.GROUND.objAnim[0]];
    // место под постройки, которых ещё нет: грядки его не занимают
    const held = [];
    for (const id of BUILDINGS) if (plots.length && !G.some((o) => bare(o.item) === id)) { const s = nearSpot(id, plots[0].x, plots[0].y, held); if (s) held.push({ item: '@' + id, x: s[0], y: s[1] }); }
    // новые грядки на сетке имеющихся, потом в любом свободном месте, ближайшие первыми; не больше 20 за цикл и MAX_PLOTS всего
    for (let n = Math.min(MAX_PLOTS - plots.length, 20); n > 0 && plots.length && !buy.some((e) => e.itemId === 'D_FLOWER1'); n--) {
      const seed = chooseSeed(budget - IT.GROUND.buyCoins, tasks), at = [plots[0].x, plots[0].y, [...held, ...placed]], spot = seed && (nearSpot('GROUND', ...at, size[2]) || nearSpot('GROUND', ...at, 1));
      if (!spot) break;
      for (const t of tasks) if (t.seeds.has(seed.id)) t.left--;
      budget -= IT.GROUND.buyCoins + seed.buyCoins;
      placed.push({ item: '@GROUND', x: spot[0], y: spot[1] });
      buy.push(item('buy', { objId: nextId, itemId: 'GROUND', x: spot[0], y: spot[1] }), item('buy', { itemId: seed.id, objId: nextId++, x: spot[0], y: spot[1] }));
    }
    const hire = buy.some((e) => e.itemId === 'D_FLOWER1') ? null : hirePlan(budget, placed, nextId);
    if (hire) buy.push(hire);
    // одно улучшение постройки за цикл, если всё есть на складе и запас под задания цел (plan_upgrade)
    const have = Object.fromEntries(S.storageItems.map((x) => [bare(x.item), x.count]));
    for (const o of G) { // постройки, пристани и мосты
      const ups = (IT[bare(o.item)] || {}).upgrades || [], next = ups[o.level || 0];
      if (!next) continue;
      const need = Object.fromEntries((next.materials || []).map((m) => [bare(m.item), m.count])), coins = need.COINS || 0;
      delete need.COINS;
      if (need.CASH || coins > budget || !Object.entries(need).every(([i, n]) => (have[i] || 0) - (keep[i] || 0) >= n)) continue;
      budget -= coins;
      buy.push(item('upgrade', { objId: o.id }));
      say('улучшаю ' + nm(o.item) + ' до ' + ((o.level || 0) + 1) + '-го уровня');
      break;
    }
    const [made, left] = crafts(budget);
    buy.push(...made); budget = left;
    const house = buy.some((e) => e.itemId === 'D_FLOWER1') ? null : buildingPlan(budget, hire ? [...placed, { item: '@' + hire.itemId, x: hire.x, y: hire.y }] : placed, hire ? nextId + 1 : nextId);
    if (house) buy.push(house);
    // подарить со склада то, что просят задания; получатель — сосед-бот (plan_quest_gifts)
    const inStock = stock();
    for (const t of openTasks('sendGift')) if (t.items.length === 1) for (let n = Math.min(t.left, inStock[t.items[0]] || 0); n > 0; n--) buy.push({ type: 'gift', action: 'sendGift', gift: { item: '@' + t.items[0], count: 1, user: FV.channelid + '.' + FV.siteid + '.b1', msg: '' } });
    if (buy.length) { await act(buy); await restart(); }
    let extra = await wishlist();
    for (const step of L.steps) extra += (await step(ctx)) || 0; // шаги, добавленные снаружи: zfLoop.steps.push(async (ctx) => …)
    return ev.length + sell.length + buy.length + extra;
  }

  async function friendIds() { // друзья со страницы профиля: у каждого форма «Удалить»; раз в игровые сутки
    if (L.friends && L.friendsDay === mskDay()) return L.friends;
    const d = new DOMParser().parseFromString(await (await fetch('/profile?tab=friends')).text(), 'text/html');
    L.friends = [...new Set([...d.querySelectorAll('form[action^="/profile/friends/remove"] input[name=id]')].map((f) => f.value))];
    L.friendsDay = mskDay();
    return L.friends;
  }
  // Дружба идёт своим потоком, не дожидаясь игровых кругов: не чаще одной заявки в 6,5 с (меньше 10 в минуту).
  // Кого уже звали, помним (zfAsked) и второй раз не зовём: человек мог отказать.
  async function friendFlow() {
    if (L.friendFlow) return;
    L.friendFlow = true;
    const load = async (u) => new DOMParser().parseFromString(await (await fetch(u)).text(), 'text/html');
    const idOf = (f) => (f.querySelector('input[name=id]') || {}).value;
    const send = async (f) => { const fd = new URLSearchParams(); for (const i of f.querySelectorAll('input')) fd.append(i.name, i.value); if (f.getAttribute('action').includes('/answer')) fd.set('accept', '1'); const r = await fetch(f.getAttribute('action'), { method: 'POST', body: fd }), page = await r.text(); await sleep(6500); return r.ok && (f.getAttribute('action').includes('/answer') || page.includes('Заявка в друзья отправлена')); };
    let refused = 0, fresh = 0; // отказы сайта подряд; когда последний раз смотрели новичков
    let asked = new Set(), url = '/players?sort=id';
    try { asked = new Set(JSON.parse(localStorage.getItem('zfAsked') || '[]')); url = localStorage.getItem('zfPlayers') || url; } catch (e) { /* без хранилища */ }
    const F = (L.friendStat = { asked: 0, accepted: 0, passes: 0, last: null });
    while (L.running) {
      let pause = 5000;
      L.friendsDay = ''; // кто-то мог принять нашу заявку: перечитать список друзей к следующему кругу
      try {
        for (const f of (await load('/profile?tab=friends')).querySelectorAll('form[action^="/profile/friends/answer"]')) { if (!L.running) break; if (await send(f)) { F.accepted++; L.friendsDay = ''; } }
        const news = Date.now() - fresh > 2 * 36e5; // раз в два часа первыми зовём только что зарегистрировавшихся
        if (news) fresh = Date.now();
        const d = await load(news ? '/players?sort=id-desc' : url);
        for (const f of d.querySelectorAll('form[action^="/profile/friends/add"]')) {
          if (!L.running) break;
          if (asked.has(idOf(f))) continue;
          if (await send(f)) { asked.add(idOf(f)); refused = 0; F.asked++; F.last = new Date().toTimeString().slice(0, 8); } else if (++refused >= 3) break; // похоже на лимит сайта
          try { localStorage.setItem('zfAsked', JSON.stringify([...asked])); } catch (e) { /* без хранилища */ }
        }
        if (!L.running) break;
        if (refused >= 3) { refused = 0; F.limited = new Date().toTimeString().slice(0, 8); say('друзья: сайт не принимает заявки, пауза 30 минут'); await sleep(18e5); continue; }
        if (news) continue;
        const next = [...d.querySelectorAll('a')].find((a) => a.textContent.trim().startsWith('Дальше'));
        url = next ? next.getAttribute('href') : '/players?sort=id';
        try { localStorage.setItem('zfPlayers', url); } catch (e) { /* без хранилища */ }
        if (!next) { F.passes++; pause = 9e5; L.friendsDay = ''; } // список пройден: новички появятся позже
        if (F.asked + F.accepted) say('друзья: отправлено заявок ' + F.asked + ', принято ' + F.accepted);
      } catch (e) { say('друзья: ' + e.message); pause = 3e5; }
      await sleep(pause);
    }
    L.friendFlow = false;
  }
  // Книга гостей: кто, когда и чем стучал в наши постройки. Хранится в браузере (zfBook).
  const book = () => { if (!L.book) try { L.book = JSON.parse(localStorage.getItem('zfBook') || '{}'); } catch (e) { L.book = {}; } return L.book; };
  const saveBook = () => { try { localStorage.setItem('zfBook', JSON.stringify(L.book)); } catch (e) { /* без хранилища */ } };
  // имена и желания игроков: players/getInfo отдаёт карточки пачкой
  const cards = async (c, ids) => { const out = []; for (let i = 0; i < ids.length; i += 100) out.push(...(await c.act([{ type: 'players', action: 'getInfo', players: ids.slice(i, i + 100) }])).flatMap((e) => e.players || [])); return new Map(out.map((p) => [p.id, p])); };
  // Гости у нас: записать в книгу, принять подарки (дворцы: trick, ёлки: applyNewYearGift), улучшить дворец.
  async function hostGuests(c) {
    const g = guests(), came = (g.came = g.came || []), b = book(), ev = [], met = [];
    for (const o of c.G) {
      const type = c.T(o), list = (o.users || []).filter((u) => u.id && u.id !== c.user);
      if (!['halloweenTower', 'newYearTree'].includes(type)) continue;
      for (const u of list) {
        const pack = c.IT[c.bare(u.itemId || '')] || {}, count = (u.gift || {}).count || pack.count || 1, paid = (pack.buyCash || 0) > 0 || count > 1;
        const r = (b[u.id] = b[u.id] || { name: '', days: {}, free: 0, paid: 0, gifts: 0, cash: 0 });
        r.days[g.day] = (r.days[g.day] || 0) + 1; r[paid ? 'paid' : 'free']++; r.gifts += count; r.cash += pack.buyCash || 0;
        r.last = Date.now(); r.where = c.nm(o.item);
        met.push(u.id);
        if (!came.includes(u.id)) came.push(u.id);
        ev.push(type === 'halloweenTower' ? c.item('trick', { objId: o.id, extraId: u.id, itemId: u.itemId }) : { type: 'newYearTree', action: 'applyNewYearGift', objId: o.id, index: 0 }); // после приёма список сдвигается, поэтому всегда первый
      }
    }
    if (ev.length) {
      saveBook(); saveGuests(); // сначала запись: после приёма гость из списка пропадает
      const who = await cards(c, [...new Set(met)]);
      for (const [id, p] of who) if (b[id]) { b[id].name = p.name || p.short_name || b[id].name; b[id].level = p.level; }
      saveBook();
      await c.take(await c.act(ev));
      await c.restart();
      c.say('гости: ' + [...new Set(met)].map((u) => b[u].name || u.split('.').pop()).join(', ') + '; принято подарков ' + ev.length);
    }
    // уровень дворца стоит tts[уровень] пряников со склада
    for (const o of c.G.filter((x) => c.T(x) === 'halloweenTower')) {
      const it = c.IT[c.bare(o.item)], price = (it.tts || [])[o.level || 0], has = (c.S.storageItems.find((x) => x.item === it.material) || {}).count || 0;
      if (!price || has < price) continue;
      await c.take(await c.act([c.item('upgrade', { objId: o.id })]));
      await c.restart();
      const now = c.G.find((x) => x.id === o.id) || {};
      c.say((now.level || 0) > (o.level || 0) ? c.nm(o.item) + ': уровень ' + now.level : c.nm(o.item) + ': сервер не принял улучшение');
    }
    return ev.length;
  }
  // книга гостей по важности: сначала потратившие зомбаксы, потом те, кто ходит чаще
  L.guestBook = () => Object.entries(book()).map(([id, r]) => ({ id: id.split('.').pop(), ...r, visits: r.free + r.paid, dayCount: Object.keys(r.days).length })).sort((x, y) => y.cash - x.cash || y.paid - x.paid || y.dayCount - x.dayCount || y.gifts - x.gifts);
  function guestPanel() { // кнопка «Гости» на плашке: таблица со ссылками на профили
    const bar = document.querySelector('[data-zfloop]');
    if (!bar || bar.querySelector('[data-guests]')) return;
    const open = document.createElement('button'), list = document.createElement('div');
    open.dataset.guests = '1'; open.textContent = 'Гости'; open.style.cssText = 'margin:6px 0 0 6px';
    list.style.cssText = 'display:none;margin-top:8px;max-height:300px;overflow:auto';
    open.onclick = () => {
      if (list.style.display !== 'none') { list.style.display = 'none'; return; }
      const t = document.createElement('table'), line = (cells, tag) => { const tr = t.insertRow(); for (const x of cells) { const td = document.createElement(tag); td.style.cssText = 'padding:2px 8px;text-align:left;color:#fff'; td.append(x); tr.append(td); } return tr; };
      line(['Игрок', 'Дней', 'Визитов', 'Подарков', 'Платных', 'Зомбаксов', 'Последний раз'], 'th');
      for (const r of L.guestBook()) {
        const a = document.createElement('a');
        a.href = '/players/' + encodeURIComponent(r.id); a.target = '_blank'; a.style.color = '#8cf'; a.textContent = (r.name || 'игрок') + ' (' + r.id + ')';
        const tr = line([a, String(r.dayCount), String(r.visits), String(r.gifts), String(r.paid), String(r.cash), new Date(r.last).toLocaleString('ru')], 'td');
        if (r.paid) tr.style.background = '#5a4300';
      }
      if (t.rows.length === 1) line(['пока никого'], 'td');
      list.replaceChildren(t); list.style.display = 'block';
    };
    bar.append(open, list);
  }
  // Бесплатный подарок каждому другу раз в сутки: то, что он сам просит в желаниях, иначе «Мир».
  // Подпись согласована с владельцем 22.12.2026; другую (или пустую) можно задать в localStorage.zfGiftMsg.
  const GIFT_MSG = 'Дворец Елки отвечаю 100% Шишки по лимиту';
  async function wishGifts(c) {
    const all = L.freeList || ((c.IT.FREE_GIFTS || {}).freeGifts || []), t = Date.now(), prefix = c.user.split('.').slice(0, 2).join('.') + '.';
    const ok = all.filter((g) => (g.level || 0) <= c.S.level && !g.mission && (!g.startDate || +g.startDate < t) && (!g.endDate || +g.endDate > t));
    const sent = (c.S.freeGiftUsers || []).filter((g) => g.blockedUntil > c.now()), blocked = new Set(sent.map((g) => g.user));
    const left = Object.fromEntries(ok.map((g) => [c.bare(g.item), (g.limit || 1e9) - sent.filter((x) => x.item === g.item).length]));
    const plain = ok.filter((g) => !g.limit && !g.startDate && !g.endDate).map((g) => c.bare(g.item)), usual = plain.includes('CR_44') ? 'CR_44' : plain[0];
    const todo = [...new Set([...Array.from({ length: 10 }, (_, i) => 'b' + (i + 1)), ...(await friendIds())].map((u) => prefix + u))].filter((u) => !blocked.has(u));
    if (!usual || !todo.length) return 0;
    const who = await cards(c, todo.filter((u) => !/\.b\d+$/.test(u))), packs = {};
    let pleased = 0;
    for (const u of todo) {
      const wish = (((who.get(u) || {}).liteGameState || {}).wishlist || []).filter(Boolean).map((x) => c.bare(x));
      const hit = wish.filter((x) => left[x] > 0).sort((x, y) => left[x] - left[y])[0]; // редкое (шишки по лимиту) первым
      if (hit) { left[hit]--; pleased++; }
      (packs[hit || usual] = packs[hit || usual] || []).push(u);
    }
    let msg = GIFT_MSG;
    try { msg = localStorage.getItem('zfGiftMsg') ?? GIFT_MSG; } catch (e) { /* без хранилища */ }
    const ev = [];
    for (const [itemId, users] of Object.entries(packs)) for (let i = 0; i < users.length; i += 20) ev.push({ type: 'gifts', action: 'sendFreeGifts', itemId, userIds: users.slice(i, i + 20), msg });
    await c.act(ev);
    await c.restart();
    c.say('подарки: ' + todo.length + ', по желаниям ' + pleased);
    return ev.length;
  }
  // Ответный стук: к тем, кто стучал к нам (книга гостей), и к друзьям, у кого под ёлкой не было места.
  // Если сегодня мы у гостя уже постучали, ответ засчитан без повторного визита. Наборы только бесплатные.
  async function answerKnocks(c) {
    guestPanel();
    const g = guests(), H3 = 3 * 36e5;
    const next = (g.knock = g.knock || {}), answered = (g.answered = g.answered || []);
    const done = new Set([...(c.S.remoteTrickTreating || []), ...(c.S.remoteNewYear || [])].map((e) => e.user));
    const open = (g.came || []).filter((u) => !answered.includes(u)), already = open.filter((u) => done.has(u));
    answered.push(...already);
    const came = new Set(open.filter((u) => !done.has(u)));
    for (const u of g.users) if (!(u in next)) next[u] = Date.now() + H3;
    const todo = [...new Set([...came, ...g.users.filter((u) => next[u] && next[u] <= Date.now())])];
    let gifts = 0;
    for (const u of todo) {
      if (!L.running) break;
      const v = (await c.act([{ type: 'gameState', action: 'gameState', locationId: 'main', user: u, objId: null, travelId: null }])).find((e) => e.type === 'gameState');
      if (came.has(u)) answered.push(u);
      next[u] = 0; // больше сегодня не нужно
      if (!v) continue;
      const used = new Set((c.S.remoteTrickTreating || []).filter((e) => e.user === u).map((e) => c.bare(e.item)));
      const trees = new Set((c.S.remoteNewYear || []).filter((e) => e.user === u).map((e) => String(e.treeId))), ev = [];
      for (const o of v.gameObjects) {
        const it = c.IT[c.bare(o.item)] || {}, ids = (o.users || []).map((q) => q.id);
        if (it.type === 'newYearTree' && !ids.includes(c.user) && !trees.has(String(o.id))) {
          if (ids.length < (it.placesCount || 99)) ev.push(c.item('remoteNewYear', { objId: o.id, itemId: 'CAKE_PACK_FREE1' }));
          else next[u] = Date.now() + H3; // мест нет: хозяин соберёт пряники, зайдём ещё раз
        }
        const pack = it.type === 'halloweenTower' && c.items.find((i) => i.type === 'bellBox' && i.item === it.material && !i.buyCash && !i.buyCoins && !i.disabled);
        if (pack && !used.has(pack.id)) { used.add(pack.id); ev.push(c.item('remoteTrickTreating', { objId: o.id, itemId: pack.id })); }
      }
      if (ev.length) { await c.take(await c.act(ev)); gifts += ev.length; }
    }
    try { localStorage.setItem('zfGuests', JSON.stringify(g)); } catch (e) { /* без хранилища */ }
    if (!todo.length) return 0;
    await c.act([{ type: 'gameState', action: 'gameState', locationId: 'main', user: c.user, objId: null, travelId: null }]);
    await c.restart();
    c.say('ответный стук: зашёл к ' + todo.length + ' (стучали к нам ' + came.size + '), подарков ' + gifts);
    return gifts;
  }
  async function wishlist() { // пустые слоты желаний: бесплатные подарки, которые задания просят принять (plan_wishlist)
    const free = new Set(((IT.FREE_GIFTS || {}).freeGifts || []).filter((g) => !g.startDate && !g.endDate && !g.limit && !g.mission).map((g) => bare(g.item)));
    const have = (S.wishlist || []).map((w) => (w ? bare(w) : null)), want = [], lack = missingParts();
    for (const q of S.allMissions || []) if (!q.finished && !q.disabled) for (const t of (IT[bare(q.item)] || {}).tasks || []) if (t.type === 'applyGift' && !((q.tasks || {})[t.id] || {}).finished) want.push(...(t.item || []).map(bare));
    want.push(...Object.entries(lack).sort((a, b) => b[1] - a[1]).map(([i]) => i));
    // один слот под редкую деталь, которой не хватает меньше всего: друг может подарить её со своего склада
    const parts = new Set(G.flatMap((o) => ((IT[bare(o.item)] || {}).upgrades || []).flatMap((u) => u.materials || [])).map((m) => bare(m.item)).filter((i) => (IT[i] || {}).type === 'storage' && IT[i].gift && !free.has(i)));
    const rare = Object.entries(lack).filter(([i]) => parts.has(i)).sort((a, b) => a[1] - b[1]).slice(0, 1).map(([i]) => i);
    const best = [...[...new Set(want)].filter((x) => free.has(x)).slice(0, have.length - rare.length), ...rare], todo = best.filter((x) => !have.includes(x));
    const slots = have.map((w, i) => [w, i]).filter(([w]) => !w || ((free.has(w) || parts.has(w)) && !best.includes(w))).sort((a, b) => !!a[0] - !!b[0]).map(([, i]) => i);
    const ev = todo.slice(0, slots.length).map((itemId, k) => ({ type: 'wishlist', action: 'add', itemId, index: slots[k] }));
    if (!ev.length) return 0;
    await act(ev);
    await restart();
    say('в желания: ' + ev.map((e) => nm(e.itemId)).join(', '));
    return ev.length;
  }
  // до пяти лучших мест на ферме по ожидаемой добыче: прошлые копки, подсказки игроков,
  // постройки и украшения чуть впереди (plan_visit)
  function digSpots(objects) {
    const pri = { building: 0, decoration: 1, woodTree: 3, stone: 3 }, want = wantedItems(), tips = digTips(), again = {};
    const tipped = (x) => tips.names.some((n) => norm((IT[bare(x.item)] || {}).name || '').startsWith(n));
    const value = (x) => {
      const st = L.digStats[bare(x.item)] || { tries: 0, coins: 0, xp: 0, items: {} }, found = Object.entries(st.items);
      const hits = found.filter(([k]) => want.has(k)).reduce((a, [, n]) => a + n, 0);
      return (10 * hits + st.xp + st.coins / 50 + found.reduce((a, [, n]) => a + n, 0) + 10) / (st.tries + 2) + (tipped(x) ? 4 : tips.kinds.has(T(x)) ? 0.5 : 0) - pri[T(x)];
    };
    return objects.filter((x) => T(x) in pri).map((x) => { const n = again[x.item] || 0; again[x.item] = n + 1; return { v: value(x) - n, id: x.id, x: x.x, y: x.y, item: bare(x.item) }; }).sort((a, b) => b.v - a.v).slice(0, 5);
  }
  // Копок в день всего 100, а друзей больше двадцати: сначала смотрим все фермы, потом копаем
  // там, где ожидаемая добыча лучшая. Супер-лопаты идут только на места не хуже среднего.
  async function digBest(today) {
    const all = Object.entries(today.plan).flatMap(([u, l]) => l.map((s) => ({ ...s, u }))).sort((a, b) => b.v - a.v);
    const free = Math.max(0, 100 - today.digs), extra = (S.storageItems.find((x) => x.item === '@SHOVEL_EXTRA') || {}).count || 0;
    const pick = [...all.slice(0, free), ...all.slice(free).filter((s) => s.v >= 5).slice(0, extra)], byUser = {};
    for (const s of pick) (byUser[s.u] = byUser[s.u] || []).push(s);
    for (const [u, spots] of Object.entries(byUser)) {
      if (!L.running) return; // план сохранён, докопаем после перезапуска
      const v = (await act([{ type: 'gameState', action: 'gameState', locationId: 'main', user: u, objId: null, travelId: null }])).find((e) => e.type === 'gameState');
      const here = v && v.haveTreasure ? spots.filter((s) => v.gameObjects.some((o) => o.id === s.id)) : [];
      delete today.plan[u];
      today.digs = L.digs = today.digs + here.length;
      saveGuests();
      if (!here.length) continue;
      const rep = await act(here.map((s) => item('remoteDig', { objId: s.id, x: s.x, y: s.y }))), byId = new Map(here.map((s) => [s.id, s]));
      for (const e of rep) {
        const sent = L.sent.get(e.id);
        if (!sent || sent.action !== 'remoteDig' || e.type !== 'pickup') continue;
        const it = (byId.get(sent.objId) || {}).item || '?', st = (L.digStats[it] = L.digStats[it] || { tries: 0, coins: 0, xp: 0, items: {} });
        st.tries++;
        for (const p of e.pickups || []) if (p.type === 'coins' || p.type === 'xp') st[p.type] += p.count || 1; else { const k = bare(p.item || p.id || p.type); st.items[k] = (st.items[k] || 0) + (p.count || 1); }
      }
      try { localStorage.setItem('zfDigStats', JSON.stringify(L.digStats)); } catch (e) { /* нет хранилища: статистика живёт до перезагрузки */ }
      L.sent.clear();
      await take(rep);
    }
    today.plan = {};
    saveGuests();
  }
  async function visits() { // раз в игровые сутки: сундуки, клады, бесплатные подарки
    const freePack = {};
    for (const i of items) if (i.type === 'bellBox' && i.item && !i.buyCash && !i.buyCoins && !i.disabled) freePack[i.item] = i.id;
    const prefix = FV.channelid + '.' + FV.siteid + '.';
    const today = guests(), users = [...Array.from({ length: 10 }, (_, i) => 'b' + (i + 1)), ...(await friendIds())].map((u) => prefix + u).filter((u) => !today.users.includes(u));
    today.plan = today.plan || {};
    if (!users.length && !Object.keys(today.plan).length) return 0;
    L.digs = today.digs;
    const start = L.digs;
    for (const u of users) {
      if (!L.running) return;
      const v = (await act([{ type: 'gameState', action: 'gameState', locationId: 'main', user: u, objId: null, travelId: null }])).find((e) => e.type === 'gameState');
      today.users.push(u);
      if (!v) { saveGuests(); continue; }
      const o = v.gameObjects, ev = o.filter((x) => T(x) === 'pickupBox').map((x) => item('pick', { objId: x.id }));
      if (v.haveTreasure && !v.isAway) { const spots = digSpots(o); if (spots.length) today.plan[u] = spots; }
      const used = new Set((S.remoteTrickTreating || []).filter((e) => e.user === u).map((e) => e.item.slice(1)));
      const trees = new Set((S.remoteNewYear || []).filter((e) => e.user === u).map((e) => String(e.treeId)));
      for (const x of o) {
        const it = IT[x.item.slice(1)] || {}, guests = (x.users || []).map((q) => q.id);
        if (it.type === 'newYearTree' && guests.length < (it.placesCount || 99) && !guests.includes(user) && !trees.has(String(x.id))) ev.push(item('remoteNewYear', { objId: x.id, itemId: 'CAKE_PACK_FREE1' }));
        const pack = it.type === 'halloweenTower' && freePack[it.material];
        if (pack && !used.has(pack)) { used.add(pack); ev.push(item('remoteTrickTreating', { objId: x.id, itemId: pack })); }
      }
      // удобрить плодовое дерево друга (раз в день у каждого; дерево сервер выбирает сам)
      if (o.some((x) => x.fertilized === false) && !(S.remoteFertilizeFruitTree || []).some((e) => e.user === u)) ev.push({ type: 'item', action: 'remoteFertilizeFruitTree' });
      // дерево без места: зайдём ещё раз через 3 часа; остальных сегодня больше не беспокоим
      today.knock = today.knock || {};
      today.knock[u] = o.some((x) => { const it = IT[bare(x.item)] || {}, ids = (x.users || []).map((q) => q.id); return it.type === 'newYearTree' && ids.length >= (it.placesCount || 99) && !ids.includes(user) && !trees.has(String(x.id)); }) ? Date.now() + 3 * 36e5 : 0;
      if (ev.length) await take(await act(ev));
      saveGuests();
    }
    await digBest(today);
    await act([{ type: 'gameState', action: 'gameState', locationId: 'main', user, objId: null, travelId: null }]); // домой
    say('обошёл гостей: ' + users.length + (L.digs > start ? ', копок ' + (L.digs - start) : ''));
  }

  async function cycle() {
    if (!L.running) return;
    let delay = 5 * 60e3;
    if (L.busy) { L.timer = setTimeout(cycle, 20e3); return; } // агент сейчас что-то делает вручную
    L.busy = true;
    try {
      const before = S ? [S.gameMoney, S.experience] : null;
      if (L.lost) { await readAuth(); await connect(); L.lost = false; }
      const acts = await field(); // сначала своя ферма: обход друзей долгий, урожай не ждёт
      await visits(); // только те, у кого сегодня ещё не были: новые друзья попадают сюда сразу
      await restart();
      L.cycles++; L.strikes = 0;
      const t = now(), times = G.map((o) => o.jobFinishTime || o.jobEndTime).filter((x) => x > t);
      delay = Math.min(Math.max((times.length ? Math.min(...times) - t : 15 * 60e3) + 5e3, 60e3), 15 * 60e3);
      if (G.some((o) => T(o) === 'seed' && o.jobFinishTime <= t)) delay = 60e3; // созрело, пока ходили по друзьям
      say('действий ' + acts + ', монет ' + S.gameMoney + (before ? ' (' + (S.gameMoney - before[0] >= 0 ? '+' : '') + (S.gameMoney - before[0]) + ')' : '') + ', опыт ' + S.experience + ', ур. ' + S.level + ', дальше через ' + Math.round(delay / 60e3) + ' мин');
    } catch (e) {
      L.lost = true; // после любой ошибки начинаем с новой сессии
      if (/OTHER_WINDOW/.test(e.message)) { delay = 15 * 60e3; say('игра открыта в другом окне: жду 15 минут и продолжу'); }
      else {
        if (++L.strikes >= 20) return stop('много ошибок подряд, остановлен: ' + e.message);
        delay = Math.min(L.strikes * 60e3, 15 * 60e3);
        say('ошибка (' + L.strikes + '): ' + e.message + '; повтор через ' + Math.round(delay / 60e3) + ' мин');
      }
    } finally {
      L.busy = false;
    }
    L.timer = setTimeout(cycle, delay);
    if (L.running) friendFlow();
  }
  // Разметка игры для агента: вместо скриншота — JSON, вместо клика по координатам — действие над объектом по его id.
  const nm = (id) => (IT[bare(id)] || {}).name || bare(id);
  const mins = (t) => Math.max(0, Math.round((t - now()) / 60e3));
  const page = (list, o) => { const off = (o && o.offset) || 0, lim = Math.min((o && o.limit) || 12, 40); return { total: list.length, offset: off, items: list.slice(off, off + lim) }; };
  const junk = () => { const keep = later(); return G.filter((o) => { const it = IT[bare(o.item)] || {}; return it.type === 'decoration' && it.sellCoins > 0 && it.sellCoins <= 1500 && !keep.has(it.id) && it.buyCoins > 0 && !it.buyCash && (it.level || 0) <= S.level; }); };
  // для отладки и добавленных шагов: состояние и действия цикла
  const ctx = { get S() { return S; }, get G() { return G; }, get IT() { return IT; }, get items() { return items; }, SOC, MAP, act, restart, take, item, now, T, bare, reserve, say, nm, needs, activeMissions, later, nearSpot, brains, wantedItems, get user() { return user; } };
  L.steps = [hostGuests, answerKnocks, wishGifts];
  async function exclusive(f) { if (L.busy) throw new Error('занято: идёт другой цикл'); L.busy = true; try { return await f(); } finally { L.busy = false; } }
  L.view = (section, o) => exclusive(async () => {
    if (!S || (o && o.fresh)) await restart();
    const t = now();
    if (section === 'objects') return page(G.filter((x) => !o || !o.type || T(x) === o.type).map((x) => ({ id: x.id, item: bare(x.item), name: nm(x.item), type: T(x), x: x.x, y: x.y, min: x.jobFinishTime || x.jobEndTime ? mins(x.jobFinishTime || x.jobEndTime) : null })), o);
    if (section === 'storage') return page(S.storageItems.map((x) => ({ item: bare(x.item), name: nm(x.item), count: x.count, sell: (IT[bare(x.item)] || {}).sellCoins || 0 })), o);
    if (section === 'quests') return page((S.allMissions || []).filter((q) => q.type === 'gameMission' && !q.finished && !q.disabled).map((q) => { const d = IT[bare(q.item)] || {}; return { id: bare(q.item), name: d.name, tasks: (d.tasks || []).map((k) => k.type + ' ' + (k.item || []).map(nm).join('/') + ' ' + (((q.tasks || {})[k.id] || {}).count || 0) + '/' + k.count), prizes: (d.prizes || []).map((z) => z.count + ' ' + nm(z.item)).join(', ') }; }), { limit: 4, ...o });
    if (section === 'needs') return { reserve: reserve(), collections: collectionPlan(), keptDecor: [...new Set(G.filter((x) => T(x) === 'decoration' && later().has(bare(x.item))).map((x) => nm(x.item)))] };
    if (section === 'state') { if (!o || !o.key) return Object.keys(S); const v = JSON.stringify(o.key.split('.').reduce((a, k) => (a == null ? a : a[k]), S)) || 'null', from = o.from || 0; return { length: v.length, text: v.slice(from, from + 900) }; }
    if (section === 'digs') return page(Object.entries(L.digStats).map(([k, v]) => ({ item: k, name: nm(k), ...v, items: Object.entries(v.items).map(([i, n]) => nm(i) + ' ×' + n).join(', ') })).sort((a, b) => b.tries - a.tries), o);
    if (section === 'junk') return page(junk().map((x) => ({ id: x.id, name: nm(x.item), sell: IT[bare(x.item)].sellCoins, x: x.x, y: x.y })), o);
    const sown = G.filter((x) => T(x) === 'seed'), groups = {};
    for (const x of sown) { const k = nm(x.item); groups[k] = groups[k] || { n: 0, min: 1e9 }; groups[k].n++; groups[k].min = Math.min(groups[k].min, mins(x.jobFinishTime)); }
    return {
      me: { level: S.level, xp: S.experience, coins: S.gameMoney, cash: S.cashMoney },
      plots: { total: G.filter((x) => ['seed', 'slag', 'ground'].includes(T(x))).length, ready: sown.filter((x) => x.jobFinishTime <= t).length, empty: G.filter((x) => x.item === '@GROUND').length, growing: Object.entries(groups).map(([k, v]) => k + ' ×' + v.n + ', первый через ' + v.min + ' мин') },
      workers: G.filter((x) => /Grave$/.test(T(x) || '')).map((x) => ({ id: x.id, name: nm(x.item), state: x.jobEndTime > t ? 'работает, ещё ' + mins(x.jobEndTime) + ' мин' : 'свободен', materials: (x.materials || []).length })),
      junk: { count: junk().length, coins: junk().reduce((a, x) => a + IT[bare(x.item)].sellCoins, 0) },
      brains: brains(), gifts: (S.gifts || []).length, storageKinds: S.storageItems.length,
      loop: { running: L.running, cycles: L.cycles, last: L.log.at(-1) || null },
      sections: ['objects', 'storage', 'quests', 'junk', 'needs', 'state', 'digs'],
    };
  });
  L.dev = (f) => exclusive(() => f(ctx));
  L.do = (name, a) => exclusive(async () => {
    await restart();
    const before = [S.gameMoney, S.experience];
    let done;
    if (name === 'cycle') done = await field();
    else if (name === 'visits') { await visits(); done = L.digs; }
    else if (name === 'sellStorage') { const have = S.storageItems.find((x) => bare(x.item) === bare(a.item)); if (!have || !(a.count > 0) || a.count > have.count) throw new Error('на складе нет столько'); await act([item('sell', { itemId: bare(a.item), count: a.count })]); done = a.count; }
    else if (name === 'sellObjects') { // только мусор: дешёвые украшения, не из заданий, и только названные по id
      const allowed = new Map(junk().map((x) => [x.id, x])), ids = (a && a.ids) || [];
      const bad = ids.filter((id) => !allowed.has(id));
      if (!ids.length || bad.length) throw new Error('не мусор или нет такого объекта: ' + bad.join(','));
      await act(ids.map((id) => item('sell', { objId: id })));
      done = ids.length;
    } else if (name === 'hire') { const e = hirePlan(S.gameMoney); if (!e) throw new Error('нанять некого: нет свободного мозга, монет, цели или места'); await act([e]); done = e; }
    else throw new Error('действия: cycle, visits, hire, sellStorage {item,count}, sellObjects {ids}');
    await restart();
    return { ok: true, done, coins: S.gameMoney, coinsDelta: S.gameMoney - before[0], xpDelta: S.experience - before[1] };
  });
  setup().then(cycle, (e) => stop('не запустился: ' + e.message));
  return 'запущен';
})();
