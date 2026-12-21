/*
 * zf-bridge.js — мост для чтения состояния «Зомби Фермы» прямо на странице игры.
 *
 * Только чтение: мост копирует запросы и ответы /zombiesp/go и /zombiesp/items,
 * которые игра отправляет сама, и ничего не отправляет, не меняет и не задерживает.
 * Он не маскируется: обёртка fetch называется zfBridgeFetch, версия лежит в
 * window.zfBridge.version. Если сайт показал «Обнаружен сторонний скрипт», мост
 * снимает себя и больше ничего не делает. Подробности: bridge/README.md.
 */
(function (root) {
  'use strict';

  const VERSION = '0.1.0';
  const SECRET_KEYS = new Set(['auth', 'sig', 'crc', 'key']);
  const LOG_SIZE = 200;
  const REPLY_BUDGET = 900; // знаков JSON: инструмент вызова обрезает ответ примерно на 1000
  const MAX_INFLATED = 64 * 1024 * 1024;
  const GAME_URL = /\/zombiesp\/(go|items)(?=$|[?#])/;
  const INCOMPLETE_NOTE = 'full state not seen yet: wait for the next START or gameState reply';

  // ---------- общие мелочи ----------

  const noop = () => {};
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  function num(v) {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  }

  function short(v, max) {
    const s = String(v);
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  /** "@P_03R" -> "P_03R" */
  function ref(v) {
    if (v == null) return null;
    return String(v).replace(/^@/, '');
  }

  function clampInt(v, def, min, max) {
    const n = num(v);
    if (n === null) return def;
    return Math.min(max, Math.max(min, Math.floor(n)));
  }

  function page(list, query, def, max) {
    const q = isObj(query) ? query : {};
    const total = list.length;
    const offset = clampInt(q.offset, 0, 0, total);
    const limit = clampInt(q.limit, def, 1, max);
    return { total, offset, limit, items: list.slice(offset, offset + limit) };
  }

  /**
   * Если limit не задан явно, страница укорачивается, пока ответ не уложится в бюджет.
   * В limit остаётся настоящий размер страницы, так что листать можно через offset += limit.
   */
  function fitPage(out, query) {
    if (isObj(query) && query.limit != null) return out;
    while (out.items.length > 1 && JSON.stringify(out).length > REPLY_BUDGET) {
      out.items.pop();
      out.limit = out.items.length;
    }
    return out;
  }

  // ---------- секреты ----------

  /** Копия значения без полей auth, sig, crc и key на любой глубине. */
  function stripSecrets(value) {
    if (Array.isArray(value)) return value.map(stripSecrets);
    if (isObj(value)) {
      const out = {};
      for (const k of Object.keys(value)) {
        if (!SECRET_KEYS.has(k)) out[k] = stripSecrets(value[k]);
      }
      return out;
    }
    return value;
  }

  /** JSON.parse, который выбрасывает секретные поля ещё при разборе. */
  function parseJson(text) {
    return JSON.parse(text, (k, v) => (SECRET_KEYS.has(k) ? undefined : v));
  }

  // ---------- разбор тел ----------

  function toBytes(body) {
    if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return new Uint8Array(body);
  }

  async function inflate(bytes) {
    const stream = new DecompressionStream('deflate'); // 'deflate' здесь — формат zlib
    const writer = stream.writable.getWriter();
    const written = writer.write(bytes).then(() => writer.close());
    written.catch(noop);
    const reader = stream.readable.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      total += step.value.length;
      if (total > MAX_INFLATED) throw new Error('inflated body is too large');
      chunks.push(step.value);
    }
    await written;
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  /** Байты ответа -> текст. Тело, начинающееся с 0x78, считается сжатым zlib. */
  async function bodyText(body) {
    if (typeof body === 'string') return body;
    let bytes = toBytes(body);
    if (bytes.length > 0 && bytes[0] === 0x78) bytes = await inflate(bytes);
    return new TextDecoder('utf-8').decode(bytes);
  }

  function decodeText(text) {
    if (typeof text !== 'string' || text === '') return { ok: false, error: 'empty' };
    const cut = text.indexOf('$');
    let json = text;
    if (cut >= 0 && cut < 48 && /^[0-9a-fA-F]*$/.test(text.slice(0, cut))) json = text.slice(cut + 1);
    let message;
    try {
      message = parseJson(json);
    } catch {
      return { ok: false, error: 'not-json' };
    }
    if (!isObj(message) || typeof message.cmd !== 'string') return { ok: false, error: 'no-cmd' };
    return { ok: true, message };
  }

  /**
   * Ответ /zombiesp/go: [zlib](<32 hex>$<json>) -> {ok:true, message} или {ok:false, error}.
   * cmd=ERR — тоже разобранный ответ: {ok:true, message:{cmd:"ERR", msg}}.
   */
  async function decodeBody(body) {
    let text;
    try {
      text = await bodyText(body);
    } catch {
      return { ok: false, error: 'inflate-failed' };
    }
    return decodeText(text);
  }

  /** Тело запроса /zombiesp/go (форма с полем data или сам JSON) -> {ok, message}. */
  function parseRequestBody(text) {
    if (typeof text !== 'string' || text === '') return { ok: false, error: 'empty' };
    let json = text;
    if (text[0] !== '{') {
      try {
        json = new URLSearchParams(text).get('data');
      } catch {
        json = null;
      }
    }
    if (!json) return { ok: false, error: 'no-data' };
    let message;
    try {
      message = parseJson(json);
    } catch {
      return { ok: false, error: 'not-json' };
    }
    if (!isObj(message) || typeof message.type !== 'string') return { ok: false, error: 'no-type' };
    return { ok: true, message };
  }

  /** Справочник /zombiesp/items -> Map id -> {type, name}. */
  function buildCatalog(items) {
    const catalog = new Map();
    if (!Array.isArray(items)) return catalog;
    for (const item of items) {
      if (!isObj(item) || item.id == null) continue;
      catalog.set(ref(item.id), {
        type: typeof item.type === 'string' ? item.type : null,
        name: typeof item.name === 'string' ? item.name : null
      });
    }
    return catalog;
  }

  // ---------- состояние: чистые функции ----------

  function initialState(self) {
    return {
      self: self || null, // свой id: <channelid>.<siteid>.<UID>
      owner: null, // чья ферма на экране
      location: null,
      complete: false, // объекты фермы на экране известны целиком
      playerComplete: false, // монеты, уровень и склад известны (был START)
      coins: null,
      cash: null,
      xp: null,
      level: null,
      brains: null,
      gifts: null,
      storage: new Map(), // предмет -> количество
      objects: new Map(), // String(id) -> {id, item, x, y, finish, materials, stale}
      clock: null, // {client, wall}: последнее время клиента и момент, когда его увидели
      pendingVisit: null, // {id, user, location} из исходящего gameState
      visit: null, // {isAway, haveTreasure} для чужой фермы
      pickups: {}, // сколько чего сервер выбросил на карту после последнего START
      pickupsPicked: 0,
      alert: null,
      error: null,
      updatedAt: null,
      farmAt: null,
      playerAt: null
    };
  }

  function toObject(raw) {
    if (!isObj(raw) || raw.id == null) return null;
    const finish = num(raw.jobFinishTime);
    return {
      id: raw.id,
      item: ref(raw.item),
      x: num(raw.x),
      y: num(raw.y),
      finish: finish !== null ? finish : num(raw.jobEndTime),
      materials: Array.isArray(raw.materials) ? raw.materials.length : 0,
      stale: false
    };
  }

  function toObjects(list) {
    const objects = new Map();
    for (const raw of list) {
      const obj = toObject(raw);
      if (obj) objects.set(String(obj.id), obj);
    }
    return objects;
  }

  function applyOut(s, msg, t) {
    let changed = false;
    if (typeof msg.user === 'string' && msg.user !== '' && s.self !== msg.user) {
      s.self = msg.user;
      changed = true;
    }
    const clientTime = msg.type === 'START' ? num(msg.clientTime) : msg.type === 'EVT' ? num(msg.time) : null;
    if (clientTime !== null) {
      s.clock = { client: clientTime, wall: t };
      changed = true;
    }
    if (msg.type !== 'EVT' || !Array.isArray(msg.events)) return changed;
    let objects = null;
    for (const ev of msg.events) {
      if (!isObj(ev)) continue;
      if (ev.type === 'gameState') {
        s.pendingVisit = {
          id: ev.id == null ? null : ev.id,
          user: typeof ev.user === 'string' ? ev.user : null,
          location: typeof ev.locationId === 'string' ? ev.locationId : null
        };
        changed = true;
      } else if (ev.type === 'pickup' && ev.action === 'pick') {
        s.pickupsPicked += Array.isArray(ev.pickups) ? ev.pickups.length : 0;
        changed = true;
      } else if (ev.objId != null) {
        // Сервер не сообщает, принял ли он действие, поэтому объект только помечается.
        const key = String(ev.objId);
        const old = (objects || s.objects).get(key);
        if (old && !old.stale) {
          if (!objects) objects = s.objects = new Map(s.objects);
          objects.set(key, Object.assign({}, old, { stale: true }));
          changed = true;
        }
      }
    }
    return changed;
  }

  function applyStart(s, msg, t) {
    const st = msg.state;
    const ev = isObj(msg.params) ? msg.params.event : null;
    let changed = false;
    if (isObj(st)) {
      s.coins = num(st.gameMoney);
      s.cash = num(st.cashMoney);
      s.xp = num(st.experience);
      s.level = num(st.level);
      s.brains = num(st.brainsCount);
      s.gifts = Array.isArray(st.gifts) ? st.gifts.length : null;
      const storage = new Map();
      if (Array.isArray(st.storageItems)) {
        for (const row of st.storageItems) {
          if (isObj(row) && row.item != null) storage.set(ref(row.item), num(row.count) || 0);
        }
      }
      s.storage = storage;
      s.playerComplete = true;
      s.playerAt = t;
      s.pickups = {};
      s.pickupsPicked = 0;
      changed = true;
    }
    if (isObj(ev) && Array.isArray(ev.gameObjects)) {
      s.objects = toObjects(ev.gameObjects);
      s.location = isObj(ev.location) && ev.location.id != null ? String(ev.location.id) : null;
      s.owner = s.self;
      s.visit = null;
      s.pendingVisit = null;
      s.complete = true;
      s.farmAt = t;
      changed = true;
    }
    return changed;
  }

  function applyGameState(s, ev, t) {
    const pending = s.pendingVisit;
    const matches = pending && (ev.id == null || pending.id == null || String(ev.id) === String(pending.id));
    s.objects = toObjects(ev.gameObjects);
    s.owner = matches ? pending.user : null;
    const location = isObj(ev.location) && ev.location.id != null ? String(ev.location.id) : null;
    s.location = location !== null ? location : matches ? pending.location : null;
    const home = s.owner !== null && s.owner === s.self;
    s.visit = home ? null : { isAway: ev.isAway === true, haveTreasure: ev.haveTreasure === true };
    s.pendingVisit = null;
    s.complete = true;
    s.farmAt = t;
  }

  function applyIn(s, msg, t) {
    if (msg.cmd === 'ERR') {
      s.error = { msg: short(msg.msg == null ? '' : msg.msg, 80), t };
      return true;
    }
    if (msg.cmd === 'START') return applyStart(s, msg, t);
    if (msg.cmd !== 'EVT' || !Array.isArray(msg.events)) return false;
    let changed = false;
    let objects = null;
    for (const ev of msg.events) {
      if (!isObj(ev)) continue;
      if (ev.type === 'gameState' && Array.isArray(ev.gameObjects)) {
        applyGameState(s, ev, t);
        objects = null;
        changed = true;
      } else if ((ev.action === 'start' || ev.action === 'stop') && ev.objId != null) {
        const key = String(ev.objId);
        const old = (objects || s.objects).get(key);
        if (!old) continue;
        let finish = null;
        if (ev.action === 'start') {
          finish = num(ev.jobFinishTime);
          if (finish === null) finish = num(ev.jobEndTime);
          if (finish === null) continue;
        }
        if (!objects) objects = s.objects = new Map(s.objects);
        objects.set(key, Object.assign({}, old, { finish, stale: false }));
        changed = true;
      } else if (ev.type === 'pickup' && ev.action === 'add' && Array.isArray(ev.pickups)) {
        const pickups = Object.assign({}, s.pickups);
        for (const p of ev.pickups) {
          if (!isObj(p) || typeof p.type !== 'string') continue;
          const count = num(p.count);
          pickups[p.type] = (pickups[p.type] || 0) + (count === null ? 1 : count);
        }
        s.pickups = pickups;
        changed = true;
      } else if (ev.type === 'alert') {
        s.alert = { msg: short(ev.msg == null ? '' : ev.msg, 80), t };
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Чистая функция: новое состояние по одной записи обмена.
   * entry = {dir: "out" | "in", t: время наблюдения (мс, Date.now), msg: разобранный JSON}.
   * Входное состояние не меняется.
   */
  function reduce(state, entry) {
    if (!isObj(entry) || !isObj(entry.msg)) return state;
    const s = Object.assign({}, state);
    const changed = entry.dir === 'out' ? applyOut(s, entry.msg, entry.t) : applyIn(s, entry.msg, entry.t);
    if (!changed) return state;
    s.updatedAt = entry.t;
    return s;
  }

  /** Текущее время по часам клиента игры или null, если часы ещё не видели. */
  function clientNow(state, wallNow) {
    if (!state.clock) return null;
    return state.clock.client + (wallNow - state.clock.wall);
  }

  /** true — таймер истёк или лежат материалы; false — таймер идёт; null — неизвестно. */
  function readyOf(obj, now) {
    if (obj.materials > 0) return true;
    if (obj.finish === null || now === null) return null;
    return obj.finish <= now;
  }

  function finishInSec(obj, now) {
    if (obj.finish === null || now === null) return null;
    return Math.max(0, Math.ceil((obj.finish - now) / 1000));
  }

  function typeOf(catalog, item) {
    if (!catalog || catalog.size === 0) return null;
    const entry = catalog.get(item);
    return entry && entry.type ? entry.type : '?';
  }

  function topEntries(pairs, limit) {
    const sorted = pairs.slice().sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const out = {};
    for (const [name, count] of sorted.slice(0, limit)) out[name] = count;
    return out;
  }

  function countPairs(state, catalog, by) {
    const useType = by !== 'item' && !!catalog && catalog.size > 0;
    const counts = new Map();
    for (const obj of state.objects.values()) {
      const name = useType ? typeOf(catalog, obj.item) : String(obj.item);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return { by: useType ? 'type' : 'item', pairs: Array.from(counts.entries()) };
  }

  function ageSec(at, wallNow) {
    return at === null ? null : Math.max(0, Math.round((wallNow - at) / 1000));
  }

  /** Сжатая сводка. Всегда маленькая: склад и счётчики обрезаны. */
  function snapshotOf(state, catalog, wallNow) {
    const now = clientNow(state, wallNow);
    const counted = countPairs(state, catalog, 'type');
    let ready = 0;
    let stale = 0;
    for (const obj of state.objects.values()) {
      if (readyOf(obj, now) === true) ready += 1;
      if (obj.stale) stale += 1;
    }
    const home = state.owner === null || state.self === null ? null : state.owner === state.self;
    const out = {
      complete: state.complete,
      playerComplete: state.playerComplete,
      owner: state.owner,
      home,
      location: state.location,
      coins: state.coins,
      cash: state.cash,
      xp: state.xp,
      level: state.level,
      brains: state.brains,
      gifts: state.gifts,
      storage: topEntries(Array.from(state.storage.entries()), 12),
      storageKinds: state.storage.size,
      objects: state.objects.size,
      countsBy: counted.by,
      counts: topEntries(counted.pairs, 12),
      countKinds: counted.pairs.length,
      ready: now === null ? null : ready,
      stale,
      clock: now !== null,
      updatedAt: state.updatedAt,
      farmAgeSec: ageSec(state.farmAt, wallNow),
      playerAgeSec: ageSec(state.playerAt, wallNow)
    };
    if (home !== true && state.self !== null) out.self = state.self;
    if (state.visit) out.visit = state.visit;
    if (Object.keys(state.pickups).length > 0) out.pickups = topEntries(Object.entries(state.pickups), 6);
    if (state.pickupsPicked > 0) out.pickupsPicked = state.pickupsPicked;
    if (state.alert) out.alert = state.alert;
    if (state.error) out.error = state.error;
    if (!state.complete) out.note = INCOMPLETE_NOTE;
    // Склад и счётчики урезаются с хвоста, пока сводка не уложится в бюджет.
    const storageKeys = Object.keys(out.storage);
    const countKeys = Object.keys(out.counts);
    while (JSON.stringify(out).length > REPLY_BUDGET && storageKeys.length + countKeys.length > 0) {
      if (storageKeys.length >= countKeys.length) delete out.storage[storageKeys.pop()];
      else delete out.counts[countKeys.pop()];
    }
    return out;
  }

  function byId(a, b) {
    const x = num(a.id);
    const y = num(b.id);
    if (x !== null && y !== null) return x - y;
    return String(a.id) < String(b.id) ? -1 : 1;
  }

  /**
   * Объекты фермы на экране, постранично.
   * query: {type, item, ready, stale, offset, limit, brief}.
   * brief: строки вида [id, item, x, y, ready, finishInSec] вместо объектов.
   */
  function listObjects(state, catalog, query, wallNow) {
    const q = isObj(query) ? query : {};
    const now = clientNow(state, wallNow);
    const item = q.item == null ? null : ref(q.item);
    const type = q.type == null ? null : String(q.type);
    const rows = [];
    for (const obj of state.objects.values()) {
      if (item !== null && obj.item !== item) continue;
      if (type !== null && typeOf(catalog, obj.item) !== type) continue;
      if (typeof q.ready === 'boolean' && readyOf(obj, now) !== q.ready) continue;
      if (typeof q.stale === 'boolean' && obj.stale !== q.stale) continue;
      rows.push(obj);
    }
    rows.sort(byId);
    const brief = q.brief === true;
    const out = page(rows, q, brief ? 20 : 8, 50);
    out.complete = state.complete;
    out.items = out.items.map((obj) => {
      const ready = readyOf(obj, now);
      const left = finishInSec(obj, now);
      if (brief) return [obj.id, obj.item, obj.x, obj.y, ready, left];
      const entry = catalog ? catalog.get(obj.item) : null;
      const row = {
        id: obj.id,
        item: obj.item,
        type: entry ? entry.type : null,
        name: entry && entry.name ? short(entry.name, 20) : null,
        x: obj.x,
        y: obj.y,
        ready,
        finishInSec: left
      };
      if (obj.materials > 0) row.materials = obj.materials;
      if (obj.stale) row.stale = true;
      return row;
    });
    if (type !== null && (!catalog || catalog.size === 0)) out.note = 'catalog not seen: filter by type is unavailable';
    return fitPage(out, q);
  }

  function listStorage(state, catalog, query) {
    const rows = Array.from(state.storage.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const out = page(rows, query, 12, 50);
    out.items = out.items.map(([item, count]) => {
      const entry = catalog ? catalog.get(item) : null;
      return { item, name: entry && entry.name ? short(entry.name, 20) : null, count };
    });
    return fitPage(out, query);
  }

  function listCounts(state, catalog, query) {
    const q = isObj(query) ? query : {};
    const counted = countPairs(state, catalog, q.by === 'item' ? 'item' : 'type');
    const rows = counted.pairs.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const out = page(rows, q, 20, 50);
    out.by = counted.by;
    return fitPage(out, q);
  }

  // ---------- журнал: короткие описания ----------

  function eventName(ev) {
    if (ev.type == null) return ev.action == null ? '?' : String(ev.action);
    if (ev.action == null || ev.action === ev.type) return String(ev.type);
    return ev.type + '.' + ev.action;
  }

  function summarizeOutEvent(ev) {
    if (!isObj(ev)) return '?';
    let s = eventName(ev);
    if (ev.itemId != null) s += ' ' + ref(ev.itemId);
    if (ev.objId != null) s += ' #' + ev.objId;
    if (ev.extraId != null) s += ' ->#' + ev.extraId;
    if (ev.x != null && ev.y != null) s += ' @' + ev.x + ',' + ev.y;
    if (ev.count != null) s += ' n=' + ev.count;
    if (ev.user != null) s += ' user=' + ev.user;
    if (ev.locationId != null) s += ' loc=' + ev.locationId;
    if (Array.isArray(ev.pickups)) s += ' x' + ev.pickups.length;
    if (isObj(ev.gift) && ev.gift.id != null) s += ' gift=' + ev.gift.id;
    return short(s, 40);
  }

  function summarizeInEvent(ev) {
    if (!isObj(ev)) return '?';
    let s = eventName(ev);
    if (ev.type === 'gameState') {
      if (isObj(ev.location) && ev.location.id != null) s += ' loc=' + ev.location.id;
      if (Array.isArray(ev.gameObjects)) s += ' objs=' + ev.gameObjects.length;
      if (ev.isAway === true) s += ' away';
      if (ev.haveTreasure === true) s += ' treasure';
    } else if (ev.type === 'pickup' && Array.isArray(ev.pickups)) {
      for (const p of ev.pickups) {
        if (isObj(p)) s += ' ' + p.type + '+' + (p.count == null ? 1 : p.count);
      }
    } else if (ev.type === 'alert') {
      s += ' ' + (ev.msg == null ? '' : ev.msg);
    } else if (ev.objId != null) {
      s += ' #' + ev.objId;
    } else {
      // Незнакомое событие: показываем только имена полей, без значений.
      const keys = Object.keys(ev).filter((k) => k !== 'id' && k !== 'type' && k !== 'action' && !SECRET_KEYS.has(k));
      if (keys.length > 0) s += ' {' + keys.slice(0, 6).join(',') + '}';
    }
    return short(s, 40);
  }

  /** Короткая запись журнала: {t, dir, type, events, more?}. Секретов в ней нет. */
  function summarize(entry) {
    const msg = isObj(entry.msg) ? entry.msg : {};
    const out = entry.dir === 'out';
    const type = String(out ? msg.type : msg.cmd);
    let events = [];
    if (Array.isArray(msg.events)) {
      let acks = 0;
      for (const ev of msg.events) {
        const bareAck = !out && isObj(ev) && Object.keys(ev).every((k) => k === 'id');
        if (bareAck) acks += 1;
        else events.push(out ? summarizeOutEvent(ev) : summarizeInEvent(ev));
      }
      if (acks > 0) events.push('ack x' + acks);
    } else if (!out && type === 'ERR') {
      events.push(short(msg.msg == null ? '' : msg.msg, 40));
    } else if (!out && type === 'START') {
      const st = isObj(msg.state) ? msg.state : {};
      const ev = isObj(msg.params) && isObj(msg.params.event) ? msg.params.event : {};
      events.push(short('state lvl=' + st.level + ' coins=' + st.gameMoney, 40));
      if (Array.isArray(ev.gameObjects)) {
        events.push(short('farm loc=' + (isObj(ev.location) ? ev.location.id : '?') + ' objs=' + ev.gameObjects.length, 40));
      }
    }
    const row = { t: entry.t, dir: out ? 'out' : 'in', type, events };
    if (events.length > 4) {
      row.more = events.length - 4;
      row.events = events.slice(0, 4);
    }
    return row;
  }

  // ---------- страница ----------

  /** Свой id из flashvars. Читаются только три ключа; auth и key не трогаем. */
  function selfFromFlashvars(flashvars) {
    if (!isObj(flashvars)) return null;
    const channel = flashvars.channelid;
    const site = flashvars.siteid;
    const uid = flashvars.UID;
    if (channel == null || site == null || uid == null) return null;
    return channel + '.' + site + '.' + uid;
  }

  function isVisible(win, el) {
    if (el.hidden === true) return false;
    if (typeof win.getComputedStyle === 'function') {
      const style = win.getComputedStyle(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    }
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
    return true;
  }

  /** Показана ли надпись сайта «Обнаружен сторонний скрипт» (.play-other с #playclienth). */
  function overlayShown(win) {
    const doc = win && win.document;
    if (!doc || typeof doc.querySelector !== 'function') return false;
    const heading = doc.querySelector('.play-other #playclienth');
    if (!heading) return false;
    const box = (typeof heading.closest === 'function' && heading.closest('.play-other')) || heading;
    return isVisible(win, box);
  }

  /** Небольшая безопасная копия произвольного значения для возврата наружу. */
  function compact(value, depth) {
    const level = depth || 0;
    if (value === undefined || value === null) return null;
    if (typeof value === 'string') return short(value, 200);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value !== 'object') return short(String(value), 60);
    if (level >= 3) return '…';
    if (Array.isArray(value)) return value.slice(0, 20).map((v) => compact(v, level + 1));
    const out = {};
    for (const k of Object.keys(value).slice(0, 20)) {
      if (!SECRET_KEYS.has(k)) out[k] = compact(value[k], level + 1);
    }
    return out;
  }

  function urlOf(input) {
    if (typeof input === 'string') return input;
    if (input && typeof input.url === 'string') return input.url; // Request
    if (input && typeof input.href === 'string') return input.href; // URL
    return null;
  }

  /**
   * Способ прочитать тело запроса, не тронув сам запрос. Вызывается до передачи запроса дальше:
   * после неё тело Request уже израсходовано. Возвращает функцию или null.
   */
  function requestBodyReader(input, init) {
    const body = isObj(init) ? init.body : undefined;
    if (body != null) {
      if (typeof body === 'string') return () => body;
      if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
        const text = body.toString();
        return () => text;
      }
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
        const copy = toBytes(body).slice(); // вызывающий может переиспользовать буфер
        return () => new TextDecoder('utf-8').decode(copy);
      }
      if (typeof Blob !== 'undefined' && body instanceof Blob) return () => body.text();
      if (typeof FormData !== 'undefined' && body instanceof FormData) {
        const data = body.get('data');
        return () => (typeof data === 'string' ? data : null);
      }
      return null; // поток: прочитать, не израсходовав, нельзя
    }
    if (input && typeof input === 'object' && typeof input.clone === 'function' && input.bodyUsed === false) {
      const copy = input.clone();
      return () => copy.text();
    }
    return null;
  }

  function createBridge(win, options) {
    const opts = options || {};
    const clock = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const pollMs = opts.pollMs || 1000;

    let status = 'idle';
    let active = false; // обёртка копирует обмен только пока true
    let wrapper = null;
    let originalDescriptor;
    let observer = null;
    let timer = null;
    let queue = Promise.resolve();
    let state = initialState(null);
    let catalog = null;
    const journal = [];
    const counters = { out: 0, in: 0, undecoded: 0, errors: 0, lastError: null };

    function noteError(err) {
      counters.errors += 1;
      counters.lastError = short(err && err.message ? err.message : String(err), 80);
    }

    function record(entry) {
      state = reduce(state, entry);
      journal.push(summarize(entry));
      if (journal.length > LOG_SIZE) journal.splice(0, journal.length - LOG_SIZE);
      counters[entry.dir] += 1;
    }

    /** Задачи моста идут строго по очереди и никогда не бросают наружу. */
    function enqueue(task) {
      queue = queue
        .then(async () => {
          if (!active || checkSite()) return;
          try {
            await task();
          } catch (err) {
            noteError(err);
          }
        })
        .then(undefined, noop);
    }

    function restoreFetch() {
      if (!wrapper || win.fetch !== wrapper) return false;
      if (originalDescriptor) Object.defineProperty(win, 'fetch', originalDescriptor);
      else delete win.fetch;
      wrapper = null;
      return true;
    }

    function removeHooks() {
      active = false;
      if (observer) {
        try {
          observer.disconnect();
        } catch (err) {
          noteError(err);
        }
        observer = null;
      }
      if (timer !== null) {
        (win.clearInterval || clearInterval)(timer);
        timer = null;
      }
      // Если fetch поверх нас обернул кто-то ещё, чужую обёртку не трогаем:
      // наша остаётся в цепочке и просто передаёт вызовы дальше.
      return restoreFetch();
    }

    /** true, если сайт показал свою надпись: тогда мост снят окончательно. */
    function checkSite() {
      if (status === 'blocked-by-site') return true;
      try {
        if (!overlayShown(win)) return false;
      } catch (err) {
        noteError(err);
        return false;
      }
      removeHooks();
      status = 'blocked-by-site';
      return true;
    }

    function watchResponse(kind, promise) {
      if (!promise || typeof promise.then !== 'function') return;
      promise
        .then((response) => {
          try {
            if (!active || !response || typeof response.clone !== 'function') return;
            const copy = response.clone(); // до того, как игра начнёт читать тело
            const wall = clock();
            enqueue(async () => {
              const bytes = new Uint8Array(await copy.arrayBuffer());
              if (kind === 'items') {
                const items = buildCatalog(JSON.parse(await bodyText(bytes)));
                if (items.size > 0) catalog = items;
                return;
              }
              const decoded = await decodeBody(bytes);
              if (decoded.ok) record({ dir: 'in', t: wall, msg: decoded.message });
              else counters.undecoded += 1;
            });
          } catch (err) {
            noteError(err);
          }
        }, noop)
        .then(undefined, noop);
    }

    function makeWrapper(target) {
      const zfBridgeFetch = function zfBridgeFetch(input, init) {
        let kind = null;
        if (active) {
          try {
            const url = urlOf(input);
            const match = url ? GAME_URL.exec(url) : null;
            if (match) {
              kind = match[1];
              const wall = clock();
              const readBody = kind === 'go' ? requestBodyReader(input, init) : null;
              if (readBody) {
                enqueue(async () => {
                  const parsed = parseRequestBody(await readBody());
                  if (parsed.ok) record({ dir: 'out', t: wall, msg: parsed.message });
                  else counters.undecoded += 1;
                });
              }
            }
          } catch (err) {
            noteError(err);
          }
        }
        const promise = target.apply(this, arguments); // запрос уходит как был
        if (kind) {
          try {
            watchResponse(kind, promise);
          } catch (err) {
            noteError(err);
          }
        }
        return promise; // тот же самый объект, что вернул исходный fetch
      };
      zfBridgeFetch.zfBridge = VERSION; // обёртка не скрывается
      return zfBridgeFetch;
    }

    function result(extra) {
      return Object.assign({ ok: status === 'installed', status, version: VERSION }, extra);
    }

    function install() {
      try {
        if (checkSite()) return result({ error: 'blocked-by-site' });
        if (status === 'installed') return result();
        if (typeof win.fetch !== 'function') return result({ error: 'no-fetch' });
        if (!wrapper) {
          if (win.fetch.zfBridge) return result({ error: 'fetch-already-wrapped' });
          const target = win.fetch;
          const descriptor = Object.getOwnPropertyDescriptor(win, 'fetch');
          const made = makeWrapper(target);
          win.fetch = made;
          if (win.fetch !== made) return result({ error: 'cannot-wrap-fetch' });
          wrapper = made;
          originalDescriptor = descriptor;
        }
        if (state.self === null) {
          const self = selfFromFlashvars(win.flashvars);
          if (self) state = Object.assign({}, state, { self });
        }
        const doc = win.document;
        if (typeof win.MutationObserver === 'function' && doc && doc.documentElement) {
          observer = new win.MutationObserver(checkSite);
          observer.observe(doc.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden']
          });
        }
        timer = (win.setInterval || setInterval)(checkSite, pollMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
        active = true;
        status = 'installed';
        return result();
      } catch (err) {
        noteError(err);
        try {
          removeHooks();
        } catch {
          // уже ничего не сделать
        }
        if (status !== 'blocked-by-site') status = 'idle';
        return result({ error: short(err && err.message ? err.message : String(err), 80) });
      }
    }

    function uninstall() {
      if (status === 'blocked-by-site') return { ok: true, status, version: VERSION };
      const hadWrapper = wrapper !== null;
      let restored = true;
      try {
        restored = removeHooks() || !hadWrapper;
      } catch (err) {
        noteError(err);
        restored = false;
      }
      status = 'idle';
      const out = { ok: true, status, version: VERSION, restored };
      if (!restored) out.note = 'fetch was wrapped again by other code; zfBridgeFetch stays as a pass-through';
      return out;
    }

    function findPlayer() {
      const doc = win.document;
      if (!doc) return null;
      let player = typeof doc.getElementById === 'function' ? doc.getElementById('flashobj') : null;
      if (!player && typeof doc.querySelector === 'function') {
        player = doc.querySelector('#game ruffle-player, #game ruffle-object, #game ruffle-embed');
      }
      return player || null;
    }

    const okResult = (value) => ({ ok: true, result: compact(value) });
    const errResult = (err) => ({ ok: false, error: short(err && err.message ? err.message : String(err), 200) });

    /** Вызвать колбэк ExternalInterface, который зарегистрировала сама игра. */
    function call(name, ...args) {
      try {
        if (checkSite()) return { ok: false, error: 'blocked-by-site' };
        if (typeof name !== 'string' || name === '') return { ok: false, error: 'bad-name' };
        const player = findPlayer();
        if (!player) return { ok: false, error: 'no-player' };
        let target = null;
        if (typeof player.ruffle === 'function') {
          try {
            target = player.ruffle();
          } catch {
            target = null;
          }
        }
        if (!target || typeof target.callExternalInterface !== 'function') {
          target = typeof player.callExternalInterface === 'function' ? player : null;
        }
        if (!target) return { ok: false, error: 'no-external-interface' };
        const value = target.callExternalInterface(name, ...args);
        if (value && typeof value.then === 'function') return value.then(okResult, errResult);
        return okResult(value);
      } catch (err) {
        return errResult(err);
      }
    }

    /** Имена функций, которые Ruffle повесил на элемент плеера (колбэки игры). */
    function callbacks(query) {
      try {
        if (checkSite()) return { ok: false, error: 'blocked-by-site' };
        const player = findPlayer();
        if (!player) return { ok: false, error: 'no-player' };
        const names = Object.getOwnPropertyNames(player)
          .filter((name) => {
            try {
              return typeof player[name] === 'function';
            } catch {
              return false;
            }
          })
          .sort();
        return Object.assign({ ok: true }, page(names, query, 30, 100));
      } catch (err) {
        return errResult(err);
      }
    }

    return {
      version: VERSION,
      get status() {
        return status;
      },
      install,
      uninstall,
      snapshot() {
        const out = snapshotOf(state, catalog, clock());
        out.status = status;
        out.catalog = catalog ? catalog.size : 0;
        return out;
      },
      objects(query) {
        return listObjects(state, catalog, query, clock());
      },
      storage(query) {
        return listStorage(state, catalog, query);
      },
      counts(query) {
        return listCounts(state, catalog, query);
      },
      log(query) {
        return fitPage(page(journal.slice().reverse(), query, 4, 20), query);
      },
      call,
      callbacks,
      stats() {
        return Object.assign({ status, version: VERSION, log: journal.length }, counters);
      },
      /** Промис: всё, что мост уже успел увидеть, обработано. */
      settled() {
        return queue.then(() => undefined);
      }
    };
  }

  const exported = {
    VERSION,
    stripSecrets,
    decodeBody,
    parseRequestBody,
    buildCatalog,
    initialState,
    reduce,
    snapshotOf,
    listObjects,
    listStorage,
    listCounts,
    summarize,
    selfFromFlashvars,
    overlayShown,
    createBridge
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = exported;

  // На странице: один мост на окно. Повторная вставка скрипта ничего не меняет.
  if (root && root.document && !root.zfBridge) root.zfBridge = createBridge(root);
})(typeof window !== 'undefined' ? window : undefined);
