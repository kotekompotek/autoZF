'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');

const zf = require('../zf-bridge.js');

const SELF = '1.103.b1';
const OTHER = '1.103.c7';
const GO = 'https://zombiefarm.top/zombiesp/go';
const HASH = '0123456789abcdef0123456789abcdef';

const deflated = (message) => zlib.deflateSync(Buffer.from(HASH + '$' + JSON.stringify(message), 'utf8'));
const formOf = (message) => new URLSearchParams({ data: JSON.stringify(message), crc: 'SECRET-CRC', gz: 'y' }).toString();
const postOf = (message) =>
  new Request(GO, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: formOf(message)
  });

const startOut = () => ({ type: 'START', id: 1001, user: SELF, sig: 'SECRET-SIG', clientTime: 50000, serverTime: 1, lang: 'ru' });
const startIn = () => ({
  cmd: 'START',
  id: 1001,
  key: 'SECRET-KEY',
  state: {
    gameMoney: 120,
    cashMoney: 5,
    experience: 340,
    level: 4,
    brainsCount: 2,
    storageItems: [{ item: '@S_03', count: 2 }],
    gifts: []
  },
  params: {
    event: {
      location: { id: 'main', guestInfos: [] },
      gameObjects: [
        { id: 247, item: '@P_03R', x: 31, y: 71, rotate: 0, jobFinishTime: 40000 },
        { id: 249, item: '@GROUND', x: 35, y: 71, rotate: 0 }
      ]
    }
  }
});

/** Поддельная страница: window с fetch, document и flashvars. */
function makePage(respond) {
  const calls = [];
  const flashvars = { UID: 'b1', channelid: 1, siteid: 103, locale: 'ru' };
  // Мост не должен читать auth и key вообще.
  for (const secret of ['auth', 'key']) {
    Object.defineProperty(flashvars, secret, {
      enumerable: true,
      get() {
        throw new Error('flashvars.' + secret + ' was read');
      }
    });
  }
  const document = {
    overlay: null,
    player: null,
    querySelector(selector) {
      return selector === '.play-other #playclienth' ? this.overlay : null;
    },
    getElementById(id) {
      return id === 'flashobj' ? this.player : null;
    }
  };
  const originalFetch = function originalFetch(input, init) {
    const promise = Promise.resolve().then(() => respond(input, init));
    calls.push({ self: this, input, init, argc: arguments.length, promise });
    return promise;
  };
  const win = { fetch: originalFetch, document, flashvars };
  return { win, calls, originalFetch, document };
}

async function flush(bridge) {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    await bridge.settled();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('вызывающий получает тот же промис и тот же ответ и может прочитать тело', async (t) => {
  const body = deflated(startIn());
  const response = new Response(body);
  const { win, calls } = makePage(() => response);
  const bridge = zf.createBridge(win);
  t.after(() => bridge.uninstall());
  assert.deepEqual(bridge.install(), { ok: true, status: 'installed', version: zf.VERSION });

  const promise = win.fetch(postOf(startOut()));
  assert.equal(promise, calls[0].promise); // тот самый промис исходного fetch
  const got = await promise;
  assert.equal(got, response); // тот самый объект ответа
  assert.equal(got.bodyUsed, false);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), body); // тело целое и читается

  await flush(bridge);
  const snap = bridge.snapshot();
  assert.equal(snap.status, 'installed');
  assert.equal(snap.complete, true);
  assert.equal(snap.owner, SELF);
  assert.equal(snap.home, true);
  assert.equal(snap.coins, 120);
  assert.equal(snap.level, 4);
  assert.deepEqual(snap.storage, { S_03: 2 });
  assert.equal(snap.objects, 2);
  assert.equal(snap.ready, 1);
  assert.deepEqual(bridge.objects({ ready: true }).items.map((o) => o.id), [247]);
});

test('запрос уходит без изменений: те же аргументы, this и тело (Request)', async (t) => {
  const seen = [];
  const { win, calls } = makePage(async (input) => {
    seen.push({ used: input.bodyUsed, method: input.method, url: input.url, type: input.headers.get('content-type'), body: await input.text() });
    return new Response(deflated({ cmd: 'EVT', events: [{ id: 5 }] }));
  });
  const bridge = zf.createBridge(win);
  t.after(() => bridge.uninstall());
  bridge.install();

  const message = { type: 'EVT', id: 1002, user: SELF, sig: 'SECRET-SIG', time: 90000, events: [{ type: 'item', action: 'pick', objId: 247, id: 5 }] };
  const request = postOf(message);
  await win.fetch(request);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, request); // тот же объект Request
  assert.equal(calls[0].argc, 1);
  assert.equal(calls[0].self, win);
  assert.deepEqual(seen, [
    { used: false, method: 'POST', url: GO, type: 'application/x-www-form-urlencoded', body: formOf(message) }
  ]);

  await flush(bridge);
  const log = bridge.log();
  assert.deepEqual(log.items.map((e) => [e.dir, e.type, e.events]), [
    ['in', 'EVT', ['ack x1']],
    ['out', 'EVT', ['item.pick #247']]
  ]);
});

test('запрос уходит без изменений: строка и init', async (t) => {
  const { win, calls } = makePage(() => new Response(HASH + '$' + JSON.stringify({ cmd: 'EVT', events: [] })));
  const bridge = zf.createBridge(win);
  t.after(() => bridge.uninstall());
  bridge.install();

  const message = { type: 'EVT', id: 3, user: SELF, sig: 'SECRET-SIG', time: 123000, events: [] };
  const variants = [
    formOf(message),
    new URLSearchParams(formOf(message)),
    new TextEncoder().encode(formOf(message)),
    new Blob([formOf(message)])
  ];
  for (const body of variants) {
    const init = { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } };
    const keys = Object.keys(init);
    const detached = win.fetch; // вызов без this, как у простого fetch(...)
    await detached('/zombiesp/go', init);
    const call = calls[calls.length - 1];
    assert.equal(call.input, '/zombiesp/go');
    assert.equal(call.init, init);
    assert.equal(call.init.body, body);
    assert.equal(call.argc, 2);
    assert.equal(call.self, undefined);
    assert.deepEqual(Object.keys(init), keys);
  }
  await flush(bridge);
  assert.equal(bridge.stats().out, 4);
  assert.equal(bridge.stats().in, 4);
  assert.equal(bridge.stats().errors, 0);
  // Несжатый ответ тоже понят, часы взяты из поля time.
  assert.equal(bridge.snapshot().clock, true);
});

test('чужие запросы не трогаются вовсе', async (t) => {
  let cloned = 0;
  const response = new Response('{"ok":true}');
  const realClone = response.clone.bind(response);
  response.clone = () => {
    cloned += 1;
    return realClone();
  };
  const { win, calls } = makePage(() => response);
  const bridge = zf.createBridge(win);
  t.after(() => bridge.uninstall());
  bridge.install();

  const request = new Request('https://zombiefarm.top/sg/stat', { method: 'POST', body: 'a=1' });
  let requestCloned = 0;
  request.clone = () => {
    requestCloned += 1;
    throw new Error('must not be cloned');
  };
  for (const input of [request, 'https://zombiefarm.top/play', '/ruffle/ruffle.js', '/zombiesp/gone', new URL('https://example.org/zombiesp/other')]) {
    assert.equal(await win.fetch(input), response);
  }
  await flush(bridge);
  assert.equal(calls.length, 5);
  assert.equal(cloned, 0);
  assert.equal(requestCloned, 0);
  assert.equal(bridge.log().total, 0);
  assert.deepEqual(bridge.stats(), { status: 'installed', version: zf.VERSION, log: 0, out: 0, in: 0, undecoded: 0, errors: 0, lastError: null });
});

test('ошибки моста и сети не доходят до игры в изменённом виде', async (t) => {
  const failure = new Error('network down');
  const replies = [
    () => {
      const response = new Response(deflated({ cmd: 'EVT', events: [] }));
      response.clone = () => {
        throw new Error('clone exploded');
      };
      return response;
    },
    () => Promise.reject(failure),
    () => new Response(Buffer.from([0x78, 0x9c, 1, 2, 3])), // не распаковывается
    () => new Response('<html>502</html>', { status: 502 })
  ];
  const { win } = makePage(() => replies.shift()());
  const bridge = zf.createBridge(win);
  t.after(() => bridge.uninstall());
  bridge.install();

  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.removeListener('unhandledRejection', onUnhandled));

  const first = await win.fetch(postOf(startOut()));
  assert.equal(first.bodyUsed, false);
  assert.equal((await first.arrayBuffer()).byteLength > 0, true);

  await assert.rejects(win.fetch(postOf(startOut())), (err) => err === failure);

  const third = await win.fetch(postOf(startOut()));
  assert.deepEqual(Buffer.from(await third.arrayBuffer()), Buffer.from([0x78, 0x9c, 1, 2, 3]));

  const fourth = await win.fetch(postOf(startOut()));
  assert.equal(fourth.status, 502);
  assert.equal(await fourth.text(), '<html>502</html>');

  await flush(bridge);
  await sleep(10);
  assert.deepEqual(unhandled, []);
  const stats = bridge.stats();
  assert.equal(stats.out, 4);
  assert.equal(stats.in, 0);
  assert.equal(stats.undecoded, 2);
  assert.equal(stats.errors, 1);
  assert.equal(stats.lastError, 'clone exploded');
  assert.equal(bridge.status, 'installed');
});

test('синхронное исключение исходного fetch доходит до вызывающего как есть', (t) => {
  const boom = new TypeError('bad input');
  const win = {
    fetch() {
      throw boom;
    },
    document: { querySelector: () => null }
  };
  const bridge = zf.createBridge(win);
  t.after(() => bridge.uninstall());
  bridge.install();
  assert.throws(() => win.fetch(GO, { method: 'POST', body: formOf(startOut()) }), (err) => err === boom);
});

test('uninstall возвращает исходный fetch и останавливает запись', async () => {
  const { win, calls, originalFetch } = makePage(() => new Response(deflated(startIn())));
  const before = Object.getOwnPropertyDescriptor(win, 'fetch');
  const bridge = zf.createBridge(win);
  assert.equal(bridge.status, 'idle');
  assert.equal(win.fetch, originalFetch); // создание моста ничего не меняет

  bridge.install();
  assert.equal(bridge.status, 'installed');
  assert.notEqual(win.fetch, originalFetch);
  assert.equal(win.fetch.name, 'zfBridgeFetch'); // обёртка не маскируется
  assert.equal(win.fetch.zfBridge, zf.VERSION);
  assert.match(String(win.fetch), /zfBridgeFetch/);
  const wrapped = win.fetch;
  assert.deepEqual(bridge.install(), { ok: true, status: 'installed', version: zf.VERSION }); // повторно — без второй обёртки
  assert.equal(win.fetch, wrapped);

  assert.deepEqual(bridge.uninstall(), { ok: true, status: 'idle', version: zf.VERSION, restored: true });
  assert.equal(bridge.status, 'idle');
  assert.equal(win.fetch, originalFetch);
  assert.deepEqual(Object.getOwnPropertyDescriptor(win, 'fetch'), before);

  await win.fetch(postOf(startOut()));
  await flush(bridge);
  assert.equal(calls.length, 1);
  assert.equal(bridge.log().total, 0);
  assert.equal(bridge.snapshot().complete, false);

  // Старая ссылка на обёртку после снятия просто передаёт вызов дальше.
  const response = await wrapped.call(win, postOf(startOut()));
  await flush(bridge);
  assert.equal(response instanceof Response, true);
  assert.equal(bridge.log().total, 0);

  // Можно поставить снова: оборачивается тот же исходный fetch.
  bridge.install();
  await win.fetch(postOf(startOut()));
  await flush(bridge);
  assert.equal(bridge.snapshot().complete, true);
  bridge.uninstall();
  assert.equal(win.fetch, originalFetch);
});

test('fetch, унаследованный от прототипа, после снятия снова наследуется', () => {
  const proto = { fetch: () => Promise.resolve(new Response('x')) };
  const win = Object.create(proto);
  win.document = { querySelector: () => null };
  const bridge = zf.createBridge(win);
  bridge.install();
  assert.equal(Object.prototype.hasOwnProperty.call(win, 'fetch'), true);
  bridge.uninstall();
  assert.equal(Object.prototype.hasOwnProperty.call(win, 'fetch'), false);
  assert.equal(win.fetch, proto.fetch);
});

test('чужая обёртка поверх нашей не затирается при снятии', async () => {
  const { win, calls, originalFetch } = makePage(() => new Response(deflated(startIn())));
  const bridge = zf.createBridge(win);
  bridge.install();
  const ours = win.fetch;
  const theirs = function siteWrapper() {
    return ours.apply(this, arguments);
  };
  win.fetch = theirs;

  const result = bridge.uninstall();
  assert.equal(result.restored, false);
  assert.match(result.note, /pass-through/);
  assert.equal(bridge.status, 'idle');
  assert.equal(win.fetch, theirs);

  const response = await win.fetch(postOf(startOut()));
  assert.equal(response instanceof Response, true);
  await flush(bridge);
  assert.equal(calls.length, 1);
  assert.equal(bridge.log().total, 0);
  assert.notEqual(originalFetch, ours);
});

test('надпись сайта: мост снимает себя и больше ничего не делает', async () => {
  const { win, calls, originalFetch, document } = makePage(() => new Response(deflated(startIn())));
  let externalCalls = 0;
  document.player = {
    ruffle: () => ({
      callExternalInterface() {
        externalCalls += 1;
        return 1;
      }
    })
  };
  const bridge = zf.createBridge(win, { pollMs: 5 });
  bridge.install();
  await win.fetch(postOf(startOut()));
  await flush(bridge);
  assert.equal(bridge.snapshot().complete, true);
  assert.equal(bridge.log().total, 2);

  document.overlay = { hidden: false }; // сайт показал «Обнаружен сторонний скрипт»
  await sleep(40);

  assert.equal(bridge.status, 'blocked-by-site');
  assert.equal(win.fetch, originalFetch);
  assert.deepEqual(bridge.install(), { ok: false, status: 'blocked-by-site', version: zf.VERSION, error: 'blocked-by-site' });
  assert.equal(win.fetch, originalFetch);
  assert.deepEqual(bridge.call('zfZoomMapIn', null), { ok: false, error: 'blocked-by-site' });
  assert.deepEqual(bridge.callbacks(), { ok: false, error: 'blocked-by-site' });
  assert.equal(externalCalls, 0);
  assert.equal(document.overlay.hidden, false); // надпись мост не трогает

  await win.fetch(postOf(startOut()));
  await flush(bridge);
  assert.equal(calls.length, 2);
  assert.equal(bridge.log().total, 2); // новых записей нет
  assert.deepEqual(bridge.uninstall(), { ok: true, status: 'blocked-by-site', version: zf.VERSION });

  // Даже если надпись исчезла, мост остаётся снятым.
  document.overlay = null;
  assert.equal(bridge.install().ok, false);
  assert.equal(bridge.status, 'blocked-by-site');
});

test('надпись замечается и без таймера: при следующем запросе и перед установкой', async () => {
  const { win, originalFetch, document } = makePage(() => new Response(deflated(startIn())));
  const bridge = zf.createBridge(win, { pollMs: 3600000 });
  bridge.install();
  document.overlay = { hidden: false };
  const response = await win.fetch(postOf(startOut())); // сам запрос проходит как обычно
  assert.equal(response instanceof Response, true);
  await flush(bridge);
  assert.equal(bridge.status, 'blocked-by-site');
  assert.equal(win.fetch, originalFetch);
  assert.equal(bridge.log().total, 0);
  assert.equal(bridge.snapshot().complete, false);

  const second = makePage(() => new Response('x'));
  second.document.overlay = { hidden: false };
  const late = zf.createBridge(second.win);
  assert.equal(late.install().ok, false);
  assert.equal(late.status, 'blocked-by-site');
  assert.equal(second.win.fetch, second.originalFetch);
});

test('надпись замечается через MutationObserver', async () => {
  const { win, originalFetch, document } = makePage(() => new Response('x'));
  const observers = [];
  document.documentElement = {};
  win.MutationObserver = class {
    constructor(callback) {
      this.callback = callback;
      this.connected = false;
      observers.push(this);
    }
    observe(target, options) {
      this.connected = true;
      this.target = target;
      this.options = options;
    }
    disconnect() {
      this.connected = false;
    }
  };
  const bridge = zf.createBridge(win, { pollMs: 3600000 });
  bridge.install();
  assert.equal(observers.length, 1);
  assert.equal(observers[0].target, document.documentElement);
  assert.equal(observers[0].options.subtree, true);

  observers[0].callback([], observers[0]); // надписи нет — ничего не происходит
  assert.equal(bridge.status, 'installed');
  document.overlay = { hidden: false };
  observers[0].callback([], observers[0]);
  assert.equal(bridge.status, 'blocked-by-site');
  assert.equal(observers[0].connected, false);
  assert.equal(win.fetch, originalFetch);
});

test('скрытая заготовка надписи в разметке мост не останавливает', async (t) => {
  const { win, document } = makePage(() => new Response('x'));
  const box = { hidden: false, display: 'none' };
  const heading = { closest: (selector) => (selector === '.play-other' ? box : null) };
  document.overlay = heading;
  win.getComputedStyle = (el) => ({ display: el.display, visibility: 'visible' });
  const bridge = zf.createBridge(win, { pollMs: 5 });
  t.after(() => bridge.uninstall());
  assert.equal(zf.overlayShown(win), false);
  assert.equal(bridge.install().ok, true);
  await sleep(25);
  assert.equal(bridge.status, 'installed');

  box.display = 'block'; // сайт показал надпись
  assert.equal(zf.overlayShown(win), true);
  await sleep(40);
  assert.equal(bridge.status, 'blocked-by-site');

  assert.equal(zf.overlayShown({ document: { querySelector: () => ({ hidden: true }) } }), false);
  assert.equal(zf.overlayShown({ document: { querySelector: () => ({ getClientRects: () => [] }) } }), false);
  assert.equal(zf.overlayShown({ document: { querySelector: () => ({ getClientRects: () => [{}] }) } }), true);
  assert.equal(zf.overlayShown({}), false);
});

test('полный обмен: поездка, журнал без секретов, справочник', async (t) => {
  const visit = { type: 'EVT', id: 1002, user: SELF, sig: 'SECRET-SIG', time: 80000, events: [{ type: 'gameState', action: 'gameState', locationId: 'main', user: OTHER, objId: null, travelId: null, id: 7 }] };
  const farm = { cmd: 'EVT', id: 1002, events: [{ id: 7, type: 'gameState', gameObjects: [{ id: 11, item: '@TREE', x: 1, y: 2 }], haveTreasure: true, isAway: false, location: { id: 'main' }, playerSettings: {} }] };
  const items = [
    { id: 'TREE', type: 'woodTree', name: 'Дерево', key: 'SECRET-KEY' },
    { id: 'P_03R', type: 'seed', name: 'Подсолнух' }
  ];
  const replies = [
    new Response(deflated({ cmd: 'TIME', id: 1, time: 1000, key: 'SECRET-KEY' })),
    new Response(deflated(startIn())),
    new Response(JSON.stringify(items)),
    new Response(deflated(farm))
  ];
  const { win } = makePage(() => replies.shift());
  let wall = 1766325600000;
  const bridge = zf.createBridge(win, { now: () => wall });
  t.after(() => bridge.uninstall());
  bridge.install();

  await win.fetch(postOf({ type: 'TIME', id: 1, user: SELF, auth: 'SECRET-AUTH', clientVersion: 1464934649 }));
  wall += 1000;
  await win.fetch(postOf(startOut()));
  await win.fetch('https://zombiefarm.top/zombiesp/items', { method: 'POST' });
  wall += 30000;
  await win.fetch(postOf(visit));
  await flush(bridge);

  const snap = bridge.snapshot();
  assert.equal(snap.owner, OTHER);
  assert.equal(snap.home, false);
  assert.equal(snap.self, SELF);
  assert.deepEqual(snap.visit, { isAway: false, haveTreasure: true });
  assert.equal(snap.coins, 120);
  assert.equal(snap.catalog, 2);
  assert.equal(snap.countsBy, 'type');
  assert.deepEqual(snap.counts, { woodTree: 1 });
  assert.equal(snap.updatedAt, wall);
  assert.equal(snap.playerAgeSec, 30);
  assert.deepEqual(bridge.objects().items, [
    { id: 11, item: 'TREE', type: 'woodTree', name: 'Дерево', x: 1, y: 2, ready: null, finishInSec: null }
  ]);
  assert.deepEqual(bridge.storage().items, [{ item: 'S_03', name: null, count: 2 }]);
  assert.deepEqual(bridge.counts().items, [['woodTree', 1]]);

  const log = bridge.log({ limit: 20 });
  assert.equal(log.total, 6);
  assert.deepEqual(log.items.map((e) => e.dir + ':' + e.type), ['in:EVT', 'out:EVT', 'in:START', 'out:START', 'in:TIME', 'out:TIME']);
  assert.deepEqual(log.items[0].events, ['gameState loc=main objs=1 treasure']);
  assert.deepEqual(log.items[1].events, ['gameState user=1.103.c7 loc=main']);
  assert.equal(log.items[0].t, wall);
  assert.deepEqual(bridge.log({ offset: 4, limit: 1 }).items.map((e) => e.dir + ':' + e.type), ['in:TIME']);
  assert.equal(bridge.log().limit, 4);

  // Наружу не попадает ни один секрет.
  const everything = JSON.stringify([snap, log, bridge.objects({ limit: 50 }), bridge.storage(), bridge.stats()]);
  assert.equal(everything.includes('SECRET'), false);
  assert.equal(bridge.stats().errors, 0);
});

test('журнал — кольцевой буфер на 200 записей', async (t) => {
  let n = 0;
  const { win } = makePage(() => new Response(HASH + '$' + JSON.stringify({ cmd: 'EVT', events: [{ id: (n += 1) }] })));
  const bridge = zf.createBridge(win);
  t.after(() => bridge.uninstall());
  bridge.install();
  for (let i = 1; i <= 130; i += 1) {
    await win.fetch('/zombiesp/go', { method: 'POST', body: formOf({ type: 'EVT', id: i, user: SELF, time: i, events: [{ type: 'item', action: 'pick', objId: i, id: i }] }) });
  }
  await flush(bridge);
  const log = bridge.log({ limit: 20 });
  assert.equal(log.total, 200);
  assert.equal(log.items.length, 20);
  assert.deepEqual(log.items[1].events, ['item.pick #130']);
  assert.deepEqual(bridge.log({ offset: 199, limit: 5 }).items[0].events, ['item.pick #31']);
  assert.equal(bridge.stats().out, 130);
});

test('call: колбэк игры через player.ruffle().callExternalInterface', () => {
  const { win, document } = makePage(() => new Response('x'));
  const bridge = zf.createBridge(win);
  const seen = [];
  const api = {
    callExternalInterface(name, ...args) {
      seen.push([this === api, name, args]);
      if (name === 'boom') throw new Error('callback failed');
      if (name === 'nothing') return undefined;
      if (name === 'big') return { auth: 'SECRET', text: 'я'.repeat(500), list: new Array(100).fill(1), deep: { a: { b: { c: { d: 1 } } } } };
      return true;
    }
  };

  assert.deepEqual(bridge.call('zfZoomMapIn', null), { ok: false, error: 'no-player' });
  document.player = { ruffle: () => api, callExternalInterface: () => assert.fail('fallback must not be used') };

  assert.deepEqual(bridge.call('zfZoomMapIn', null), { ok: true, result: true }); // работает и без install()
  assert.deepEqual(bridge.call('zfSetSomething', 1, 'two', { three: 3 }), { ok: true, result: true });
  assert.deepEqual(seen, [
    [true, 'zfZoomMapIn', [null]],
    [true, 'zfSetSomething', [1, 'two', { three: 3 }]]
  ]);
  assert.deepEqual(bridge.call('nothing'), { ok: true, result: null });
  assert.deepEqual(bridge.call('boom'), { ok: false, error: 'callback failed' });
  assert.deepEqual(bridge.call(''), { ok: false, error: 'bad-name' });
  assert.deepEqual(bridge.call(5), { ok: false, error: 'bad-name' });

  const big = bridge.call('big');
  assert.equal(big.ok, true);
  assert.equal(big.result.auth, undefined);
  assert.equal(big.result.text.length, 200);
  assert.equal(big.result.list.length, 20);
  assert.deepEqual(big.result.deep, { a: { b: '…' } });
  assert.equal(bridge.status, 'idle');
});

test('call: запасной путь через сам элемент и отсутствие API', async () => {
  const { win, document } = makePage(() => new Response('x'));
  const bridge = zf.createBridge(win);
  const seen = [];
  document.player = {
    callExternalInterface(name, ...args) {
      seen.push([name, args]);
      return Promise.resolve('later');
    }
  };
  assert.deepEqual(await bridge.call('zfZoomMapOut', null), { ok: true, result: 'later' });
  assert.deepEqual(seen, [['zfZoomMapOut', [null]]]);

  // ruffle() бросает (например, версия API не поддержана) — берётся сам элемент.
  document.player = {
    ruffle() {
      throw new Error('Version 1 not supported.');
    },
    callExternalInterface: () => 7
  };
  assert.deepEqual(bridge.call('x'), { ok: true, result: 7 });

  document.player = { ruffle: () => ({}) };
  assert.deepEqual(bridge.call('x'), { ok: false, error: 'no-external-interface' });
  document.player = {};
  assert.deepEqual(bridge.call('x'), { ok: false, error: 'no-external-interface' });
  document.player = { callExternalInterface: () => Promise.reject(new Error('async failure')) };
  assert.deepEqual(await bridge.call('x'), { ok: false, error: 'async failure' });
});

test('callbacks: функции, которые Ruffle повесил на элемент плеера', () => {
  const { win, document } = makePage(() => new Response('x'));
  const bridge = zf.createBridge(win);
  assert.deepEqual(bridge.callbacks(), { ok: false, error: 'no-player' });
  class Player {
    ruffle() {}
  }
  const player = new Player();
  for (const name of ['zfZoomMapOut', 'zfZoomMapIn']) {
    Object.defineProperty(player, name, { value: () => true, configurable: true });
  }
  player.width = 800;
  document.player = player;
  assert.deepEqual(bridge.callbacks(), { ok: true, total: 2, offset: 0, limit: 30, items: ['zfZoomMapIn', 'zfZoomMapOut'] });
  assert.deepEqual(bridge.callbacks({ offset: 1, limit: 1 }).items, ['zfZoomMapOut']);
});

test('обычный скрипт на странице: window.zfBridge создаётся один раз и ничего не ставит сам', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'zf-bridge.js'), 'utf8');
  const nativeFetch = () => Promise.resolve(null);
  const sandbox = { document: { querySelector: () => null }, fetch: nativeFetch };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'zf-bridge.js' });

  const bridge = sandbox.zfBridge;
  assert.equal(typeof bridge, 'object');
  assert.equal(bridge.version, zf.VERSION);
  assert.match(bridge.version, /^\d+\.\d+\.\d+$/);
  assert.equal(bridge.status, 'idle');
  assert.equal(sandbox.fetch, nativeFetch); // вставка скрипта сама fetch не оборачивает
  assert.equal(sandbox.module, undefined);
  for (const name of ['install', 'uninstall', 'snapshot', 'objects', 'log', 'call']) {
    assert.equal(typeof bridge[name], 'function', name);
  }
  assert.equal(bridge.snapshot().complete, false);

  vm.runInContext(source, sandbox, { filename: 'zf-bridge.js' }); // повторная вставка
  assert.equal(sandbox.zfBridge, bridge);
});

test('мост сам не обращается к сети и не создаёт событий ввода', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'zf-bridge.js'), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const banned of [
    /XMLHttpRequest/,
    /sendBeacon/,
    /WebSocket/,
    /EventSource/,
    /dispatchEvent/,
    /\.click\(/,
    /new\s+(Mouse|Pointer|Keyboard|Touch|Input)Event/,
    /createEvent/,
    /new\s+Proxy/,
    /toString\s*=/,
    /importScripts|createElement|appendChild|innerHTML|\.remove\(|removeChild/,
    /\beval\(|new\s+Function/,
    /localStorage|sessionStorage|document\.cookie|indexedDB/
  ]) {
    assert.equal(banned.test(code), false, String(banned));
  }
  // Единственное обращение к fetch-подобным вызовам — передача вызова исходной функции.
  assert.equal((code.match(/target\.apply\(this, arguments\)/g) || []).length, 1);
  assert.equal(/\bfetch\s*\(/.test(code), false);
  assert.equal(/new\s+Request\b/.test(code), false);
});
