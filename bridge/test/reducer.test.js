'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const zf = require('../zf-bridge.js');

const SELF = '1.103.b1';
const OTHER = '1.103.c7';
const T0 = 1766325600000; // момент наблюдения (Date.now), мс

const CATALOG = zf.buildCatalog([
  { id: 'P_03R', type: 'seed', name: 'Подсолнух' },
  { id: 'GROUND', type: 'ground', name: 'Грядка' },
  { id: 'SLAG', type: 'slag', name: 'Сорняк' },
  { id: 'WG', type: 'woodGrave', name: 'Могила дровосека с очень длинным названием' },
  { id: 'TREE', type: 'woodTree', name: 'Дерево' },
  { id: 'S_03', type: 'storage', name: 'Семечки' }
]);

const startOut = () => ({ type: 'START', id: 1001, user: SELF, clientTime: 50000, serverTime: 1766325000, lang: 'ru' });

const startIn = () => ({
  cmd: 'START',
  id: 1001,
  state: {
    gameMoney: 120,
    cashMoney: 5,
    experience: 340,
    level: 4,
    brainsCount: 2,
    storageItems: [
      { item: '@S_03', count: 2 },
      { item: '@S_14', count: 7 }
    ],
    gifts: [{ id: 1, item: '@S_03', count: 1, user: OTHER, msg: 'привет' }]
  },
  params: {
    event: {
      location: { id: 'main', guestInfos: [] },
      gameObjects: [
        { id: 247, item: '@P_03R', x: 31, y: 71, rotate: 0, jobFinishTime: 40000 },
        { id: 248, item: '@P_03R', x: 33, y: 71, rotate: 0, jobFinishTime: 110000 },
        { id: 249, item: '@GROUND', x: 35, y: 71, rotate: 0 },
        { id: 250, item: '@WG', x: 10, y: 10, jobEndTime: 20000, materials: ['@S_19'], target: { id: 251 } },
        { id: 251, item: '@TREE', x: 12, y: 10, materialCount: 5 }
      ]
    }
  }
});

function feed(state, entries) {
  return entries.reduce((s, [dir, msg, t]) => zf.reduce(s, { dir, msg, t: t === undefined ? T0 : t }), state);
}

const home = () => feed(zf.initialState(null), [['out', startOut()], ['in', startIn()]]);

const visitOut = (user, id, time) => ({
  type: 'EVT',
  id: 1002,
  user: SELF,
  time,
  events: [{ type: 'gameState', action: 'gameState', locationId: 'main', user, objId: null, travelId: null, id }]
});

const visitIn = (id, gameObjects, extra) => ({
  cmd: 'EVT',
  id: 1002,
  events: [
    Object.assign(
      { id, type: 'gameState', gameObjects, haveTreasure: false, isAway: false, location: { id: 'main' }, playerSettings: {} },
      extra
    )
  ]
});

test('до первого полного состояния сводка честно говорит complete:false', () => {
  const empty = zf.snapshotOf(zf.initialState(SELF), null, T0);
  assert.equal(empty.complete, false);
  assert.equal(empty.playerComplete, false);
  assert.equal(empty.coins, null);
  assert.equal(empty.owner, null);
  assert.equal(empty.objects, 0);
  assert.match(empty.note, /START or gameState/);

  // Обычные действия полного состояния не дают.
  const partial = feed(zf.initialState(SELF), [
    ['out', { type: 'EVT', user: SELF, time: 70000, events: [{ type: 'item', action: 'pick', objId: 247, id: 1 }] }],
    ['in', { cmd: 'EVT', events: [{ id: 1 }, { action: 'start', objId: 247, jobFinishTime: 99000, jobStartTime: 70000 }] }]
  ]);
  const snap = zf.snapshotOf(partial, null, T0);
  assert.equal(snap.complete, false);
  assert.equal(snap.objects, 0);
  assert.equal(snap.clock, true);
});

test('START -> сводка своей фермы', () => {
  const snap = zf.snapshotOf(home(), null, T0);
  assert.equal(snap.complete, true);
  assert.equal(snap.playerComplete, true);
  assert.equal(snap.owner, SELF);
  assert.equal(snap.home, true);
  assert.equal(snap.location, 'main');
  assert.equal(snap.coins, 120);
  assert.equal(snap.cash, 5);
  assert.equal(snap.xp, 340);
  assert.equal(snap.level, 4);
  assert.equal(snap.brains, 2);
  assert.equal(snap.gifts, 1);
  assert.deepEqual(snap.storage, { S_14: 7, S_03: 2 });
  assert.equal(snap.storageKinds, 2);
  assert.equal(snap.objects, 5);
  assert.equal(snap.countsBy, 'item'); // справочник не видели
  assert.deepEqual(snap.counts, { P_03R: 2, GROUND: 1, TREE: 1, WG: 1 });
  assert.equal(snap.ready, 2); // 247 по таймеру и 250 с материалами
  assert.equal(snap.stale, 0);
  assert.equal(snap.updatedAt, T0);
  assert.equal(snap.farmAgeSec, 0);
  assert.equal(snap.note, undefined);
  assert.equal(snap.self, undefined);
  assert.equal(snap.visit, undefined);
});

test('со справочником объекты считаются по типам', () => {
  const snap = zf.snapshotOf(home(), CATALOG, T0);
  assert.equal(snap.countsBy, 'type');
  assert.deepEqual(snap.counts, { seed: 2, ground: 1, woodGrave: 1, woodTree: 1 });
  const unknown = feed(home(), [['out', visitOut(SELF, 3, 60000)], ['in', visitIn(3, [{ id: 1, item: '@NEW_1', x: 1, y: 1 }])]]);
  assert.deepEqual(zf.snapshotOf(unknown, CATALOG, T0).counts, { '?': 1 });
});

test('готовность считается по часам клиента плюс прошедшее время', () => {
  const state = home(); // clientTime 50000 в момент T0
  const at = (ms) => zf.listObjects(state, null, { limit: 50 }, T0 + ms).items;
  assert.deepEqual(
    at(0).map((o) => [o.id, o.ready, o.finishInSec]),
    [
      [247, true, 0],
      [248, false, 60],
      [249, null, null],
      [250, true, 0],
      [251, null, null]
    ]
  );
  assert.deepEqual(at(59500).map((o) => [o.id, o.ready, o.finishInSec])[1], [248, false, 1]);
  assert.deepEqual(at(60000).map((o) => [o.id, o.ready, o.finishInSec])[1], [248, true, 0]);
  assert.equal(zf.snapshotOf(state, null, T0 + 60000).ready, 3);

  // Новое время клиента в запросе сдвигает часы.
  const later = feed(state, [['out', { type: 'EVT', user: SELF, time: 109000, events: [] }, T0 + 5000]]);
  assert.deepEqual(zf.listObjects(later, null, { item: 'P_03R' }, T0 + 5000).items[1].finishInSec, 1);

  // Пока время клиента не видели, готовность по таймеру неизвестна.
  const noClock = feed(zf.initialState(SELF), [['in', startIn()]]);
  const rows = zf.listObjects(noClock, null, {}, T0).items;
  assert.deepEqual(rows.map((o) => o.ready), [null, null, null, true, null]);
  assert.equal(zf.snapshotOf(noClock, null, T0).ready, null);
  assert.equal(zf.snapshotOf(noClock, null, T0).clock, false);
});

test('поездка к другому игроку через gameState', () => {
  const guestObjects = [
    { id: 11, item: '@P_03R', x: 1, y: 1, jobFinishTime: 10 },
    { id: 12, item: '@TREE', x: 2, y: 2 }
  ];
  const state = feed(home(), [
    ['out', visitOut(OTHER, 7, 80000), T0 + 30000],
    ['in', visitIn(7, guestObjects, { haveTreasure: true }), T0 + 30400]
  ]);
  const snap = zf.snapshotOf(state, null, T0 + 30400);
  assert.equal(snap.owner, OTHER);
  assert.equal(snap.home, false);
  assert.equal(snap.self, SELF);
  assert.equal(snap.location, 'main');
  assert.equal(snap.complete, true);
  assert.equal(snap.objects, 2);
  assert.deepEqual(snap.visit, { isAway: false, haveTreasure: true });
  // Свои монеты, уровень и склад при поездке не меняются.
  assert.equal(snap.coins, 120);
  assert.equal(snap.level, 4);
  assert.deepEqual(snap.storage, { S_14: 7, S_03: 2 });
  assert.equal(snap.updatedAt, T0 + 30400);
  assert.deepEqual(
    zf.listObjects(state, null, {}, T0 + 30400).items.map((o) => o.id),
    [11, 12]
  );
});

test('возвращение домой: user равен своему id', () => {
  const away = feed(home(), [['out', visitOut(OTHER, 7, 80000)], ['in', visitIn(7, [{ id: 11, item: '@TREE', x: 1, y: 1 }])]]);
  const back = feed(away, [
    ['out', visitOut(SELF, 8, 95000), T0 + 60000],
    ['in', visitIn(8, startIn().params.event.gameObjects), T0 + 60300]
  ]);
  const snap = zf.snapshotOf(back, null, T0 + 60300);
  assert.equal(snap.owner, SELF);
  assert.equal(snap.home, true);
  assert.equal(snap.visit, undefined);
  assert.equal(snap.objects, 5);
  assert.equal(snap.coins, 120);
});

test('gameState без увиденного запроса: владелец неизвестен, объекты известны', () => {
  const state = feed(zf.initialState(SELF), [['in', visitIn(7, [{ id: 11, item: '@TREE', x: 1, y: 1 }])]]);
  const snap = zf.snapshotOf(state, null, T0);
  assert.equal(snap.complete, true);
  assert.equal(snap.playerComplete, false);
  assert.equal(snap.owner, null);
  assert.equal(snap.home, null);
  assert.equal(snap.objects, 1);
  assert.equal(snap.coins, null);

  // Ответ с другим id события не приписывается чужому запросу.
  const mismatch = feed(home(), [['out', visitOut(OTHER, 7, 80000)], ['in', visitIn(99, [])]]);
  assert.equal(zf.snapshotOf(mismatch, null, T0).owner, null);
});

test('свой id берётся из поля user запроса', () => {
  const state = feed(zf.initialState(null), [['out', { type: 'TIME', id: 1, user: SELF, clientVersion: 1 }]]);
  assert.equal(state.self, SELF);
  assert.equal(zf.selfFromFlashvars({ channelid: 1, siteid: 103, UID: 'b1', auth: 'A', key: 'K' }), SELF);
  assert.equal(zf.selfFromFlashvars({ channelid: 1, siteid: 103 }), null);
  assert.equal(zf.selfFromFlashvars(undefined), null);
});

test('отправленное действие помечает объект, событие start задаёт новый таймер', () => {
  const sent = feed(home(), [
    [
      'out',
      {
        type: 'EVT',
        user: SELF,
        time: 90000,
        events: [{ type: 'item', action: 'buy', itemId: 'P_03R', objId: 249, x: 35, y: 71, id: 5 }]
      },
      T0 + 40000
    ]
  ]);
  const before = zf.listObjects(sent, null, { stale: true }, T0 + 40000);
  assert.equal(before.total, 1);
  assert.equal(before.items[0].id, 249);
  assert.equal(before.items[0].stale, true);
  assert.equal(before.items[0].item, 'GROUND'); // исход действия сервер не сообщает
  assert.equal(zf.snapshotOf(sent, null, T0 + 40000).stale, 1);

  const started = feed(sent, [
    [
      'in',
      { cmd: 'EVT', events: [{ id: 5 }, { action: 'start', objId: 249, jobFinishTime: 200000, jobStartTime: 90000 }] },
      T0 + 40300
    ]
  ]);
  const row = zf.listObjects(started, null, { limit: 50 }, T0 + 40300).items.find((o) => o.id === 249);
  assert.equal(row.stale, undefined);
  assert.equal(row.ready, false);
  assert.equal(row.finishInSec, 110); // 200000 - (90000 + 300) = 109700 мс

  const stopped = feed(started, [['in', { cmd: 'EVT', events: [{ action: 'stop', objId: 249 }] }, T0 + 41000]]);
  const idle = zf.listObjects(stopped, null, { limit: 50 }, T0 + 41000).items.find((o) => o.id === 249);
  assert.equal(idle.ready, null);
  assert.equal(idle.finishInSec, null);

  // События про незнакомый объект и start без времени ничего не меняют.
  const same = feed(started, [
    ['in', { cmd: 'EVT', events: [{ action: 'start', objId: 999, jobFinishTime: 1 }, { action: 'start', objId: 249 }] }]
  ]);
  assert.equal(same, started);
});

test('пикапы считаются отдельно и не прибавляются к монетам', () => {
  const state = feed(home(), [
    [
      'in',
      {
        cmd: 'EVT',
        events: [
          { id: 6 },
          {
            type: 'pickup',
            action: 'add',
            pickups: [
              { type: 'coins', count: 5, x: 31, y: 71 },
              { type: 'xp', count: 1, x: 31, y: 71 },
              { type: 'collection', count: 1, id: 'C_12', x: 31, y: 71 }
            ]
          }
        ]
      }
    ],
    ['in', { cmd: 'EVT', events: [{ type: 'pickup', action: 'add', pickups: [{ type: 'coins', count: 7, x: 1, y: 1 }, { type: 'shovel', x: 1, y: 1 }] }] }],
    ['out', { type: 'EVT', user: SELF, time: 91000, events: [{ type: 'pickup', action: 'pick', pickups: [1, 2, 3], id: 9 }] }]
  ]);
  const snap = zf.snapshotOf(state, null, T0);
  assert.deepEqual(snap.pickups, { coins: 12, collection: 1, shovel: 1, xp: 1 });
  assert.equal(snap.pickupsPicked, 3);
  assert.equal(snap.coins, 120);
  assert.equal(snap.xp, 340);

  // Новый START начинает счёт заново.
  const again = feed(state, [['in', startIn()]]);
  assert.equal(zf.snapshotOf(again, null, T0).pickups, undefined);
  assert.equal(zf.snapshotOf(again, null, T0).pickupsPicked, undefined);
});

test('ERR и alert попадают в сводку', () => {
  const state = feed(home(), [
    ['in', { cmd: 'EVT', events: [{ type: 'alert', msg: 'SERVER_MAINTENANCE' }] }, T0 + 1000],
    ['in', { cmd: 'ERR', msg: 'BAD_SIG' }, T0 + 2000]
  ]);
  const snap = zf.snapshotOf(state, null, T0 + 2000);
  assert.deepEqual(snap.alert, { msg: 'SERVER_MAINTENANCE', t: T0 + 1000 });
  assert.deepEqual(snap.error, { msg: 'BAD_SIG', t: T0 + 2000 });
  assert.equal(snap.complete, true);
});

test('reduce не меняет входное состояние и терпит мусор', () => {
  const before = home();
  const frozen = JSON.stringify(zf.snapshotOf(before, null, T0));
  const oldObject = before.objects.get('249');
  const oldStorage = before.storage;
  const after = feed(before, [
    ['out', { type: 'EVT', user: SELF, time: 90000, events: [{ type: 'item', action: 'dig', objId: 249, id: 1 }] }],
    ['in', { cmd: 'EVT', events: [{ action: 'start', objId: 249, jobFinishTime: 5 }] }],
    ['out', visitOut(OTHER, 2, 91000)],
    ['in', visitIn(2, [])]
  ]);
  assert.notEqual(after, before);
  assert.equal(JSON.stringify(zf.snapshotOf(before, null, T0)), frozen);
  assert.equal(before.objects.get('249'), oldObject);
  assert.deepEqual(oldObject, { id: 249, item: 'GROUND', x: 35, y: 71, finish: null, materials: 0, stale: false });
  assert.equal(before.storage, oldStorage);
  assert.equal(before.objects.size, 5);

  for (const junk of [null, undefined, 5, {}, { dir: 'in' }, { dir: 'in', msg: [] }, { dir: 'in', msg: { cmd: 'EVT', events: [null, 5, 'x', []] } }]) {
    assert.equal(zf.reduce(before, junk), before);
  }
  const odd = { cmd: 'START', state: { storageItems: 'nope', gifts: 5 }, params: { event: { gameObjects: [null, { item: '@X' }, { id: 1 }] } } };
  const survived = zf.reduce(before, { dir: 'in', t: T0, msg: odd });
  assert.equal(survived.objects.size, 1);
  assert.equal(survived.coins, null);
});

// ---------- objects(): страницы и фильтры ----------

function bigFarm() {
  const gameObjects = [];
  for (let i = 0; i < 30; i += 1) {
    const kind = i % 3;
    gameObjects.push({
      id: 130 - i, // сервер отдаёт не по порядку
      item: kind === 0 ? '@P_03R' : kind === 1 ? '@GROUND' : '@TREE',
      x: i,
      y: 2 * i,
      jobFinishTime: kind === 0 ? (i < 15 ? 10000 : 900000) : undefined
    });
  }
  const start = startIn();
  start.params.event.gameObjects = gameObjects;
  return feed(zf.initialState(null), [['out', startOut()], ['in', start]]);
}

test('objects: страницы', () => {
  const state = bigFarm();
  const first = zf.listObjects(state, CATALOG, undefined, T0);
  assert.equal(first.total, 30);
  assert.equal(first.offset, 0);
  assert.equal(first.limit, 8);
  assert.equal(first.complete, true);
  assert.deepEqual(first.items.map((o) => o.id), [101, 102, 103, 104, 105, 106, 107, 108]); // по возрастанию id
  assert.deepEqual(Object.keys(first.items[0]), ['id', 'item', 'type', 'name', 'x', 'y', 'ready', 'finishInSec']);

  const second = zf.listObjects(state, CATALOG, { offset: 8, limit: 4 }, T0);
  assert.deepEqual(second.items.map((o) => o.id), [109, 110, 111, 112]);
  const tail = zf.listObjects(state, CATALOG, { offset: 28, limit: 10 }, T0);
  assert.deepEqual(tail.items.map((o) => o.id), [129, 130]);
  assert.deepEqual(zf.listObjects(state, CATALOG, { offset: 500 }, T0).items, []);

  // Плохие значения не ломают выдачу, а лимит ограничен.
  assert.equal(zf.listObjects(state, CATALOG, { limit: 100000 }, T0).limit, 50);
  assert.equal(zf.listObjects(state, CATALOG, { limit: 100000 }, T0).items.length, 30);
  assert.equal(zf.listObjects(state, CATALOG, { limit: -5, offset: -3 }, T0).limit, 1);
  assert.equal(zf.listObjects(state, CATALOG, { limit: 'abc', offset: {} }, T0).limit, 8);
  assert.equal(zf.listObjects(state, CATALOG, 'nonsense', T0).total, 30);
});

test('objects: фильтры по предмету, типу, готовности', () => {
  const state = bigFarm();
  assert.equal(zf.listObjects(state, CATALOG, { item: 'P_03R' }, T0).total, 10);
  assert.equal(zf.listObjects(state, CATALOG, { item: '@P_03R' }, T0).total, 10);
  assert.equal(zf.listObjects(state, CATALOG, { item: 'NOPE' }, T0).total, 0);

  const seeds = zf.listObjects(state, CATALOG, { type: 'seed', limit: 50 }, T0);
  assert.equal(seeds.total, 10);
  assert.ok(seeds.items.every((o) => o.type === 'seed' && o.name === 'Подсолнух'));
  assert.equal(zf.listObjects(state, CATALOG, { type: 'woodTree' }, T0).total, 10);

  const ready = zf.listObjects(state, CATALOG, { ready: true, limit: 50 }, T0);
  assert.equal(ready.total, 5);
  assert.ok(ready.items.every((o) => o.ready === true && o.finishInSec === 0));
  const growing = zf.listObjects(state, CATALOG, { ready: false, limit: 50 }, T0);
  assert.equal(growing.total, 5);
  assert.ok(growing.items.every((o) => o.ready === false && o.finishInSec === 850));
  assert.equal(zf.listObjects(state, CATALOG, { type: 'seed', ready: true, offset: 2, limit: 2 }, T0).items.length, 2);
  assert.equal(zf.listObjects(state, CATALOG, { type: 'ground', ready: true }, T0).total, 0);

  // Без справочника фильтр по типу невозможен, и об этом сказано.
  const blind = zf.listObjects(state, null, { type: 'seed' }, T0);
  assert.equal(blind.total, 0);
  assert.match(blind.note, /catalog not seen/);
  assert.equal(zf.listObjects(state, null, {}, T0).items[0].type, null);
});

test('objects: короткие строки и длинные названия', () => {
  const state = bigFarm();
  const brief = zf.listObjects(state, CATALOG, { brief: true, item: 'P_03R' }, T0);
  assert.equal(brief.limit, 20);
  assert.deepEqual(brief.items[0], [103, 'P_03R', 27, 54, false, 850]);
  assert.deepEqual(brief.items[9], [130, 'P_03R', 0, 0, true, 0]);

  const grave = zf.listObjects(home(), CATALOG, { item: 'WG' }, T0).items[0];
  assert.equal(grave.name.length, 20);
  assert.equal(grave.materials, 1);
});

test('ответы помещаются в 1000 знаков', () => {
  const start = startIn();
  start.state.gameMoney = 123456789;
  start.state.experience = 987654321;
  start.state.storageItems = [];
  for (let i = 0; i < 60; i += 1) start.state.storageItems.push({ item: '@S_LONG_' + i, count: 1000 + i });
  start.params.event.gameObjects = [];
  const items = [];
  for (let i = 0; i < 400; i += 1) {
    const item = 'ITEM_LONG_' + (i % 40);
    start.params.event.gameObjects.push({ id: 100000 + i, item: '@' + item, x: 100 + i, y: 200 + i, jobFinishTime: 9000000 + i, materials: ['@S_1'] });
    if (i < 40) items.push({ id: item, type: 'decorationType' + i, name: 'Очень длинное название предмета номер ' + i });
  }
  const catalog = zf.buildCatalog(items);
  let state = feed(zf.initialState(null), [['out', startOut()], ['in', start]]);
  state = feed(state, [
    ['out', visitOut(OTHER, 7, 80000)],
    ['in', visitIn(7, start.params.event.gameObjects, { isAway: true, haveTreasure: true })],
    ['in', { cmd: 'EVT', events: [{ type: 'alert', msg: 'SERVER_' + 'X'.repeat(300) }] }],
    ['in', { cmd: 'EVT', events: [{ type: 'pickup', action: 'add', pickups: [{ type: 'coins', count: 99999 }, { type: 'xp', count: 99999 }] }] }],
    ['in', { cmd: 'ERR', msg: 'E'.repeat(300) }]
  ]);
  const size = (value) => JSON.stringify(value).length;
  assert.ok(size(zf.snapshotOf(state, catalog, T0)) < 1000, 'snapshot со справочником: ' + size(zf.snapshotOf(state, catalog, T0)));
  assert.ok(size(zf.snapshotOf(state, null, T0)) < 1000, 'snapshot без справочника: ' + size(zf.snapshotOf(state, null, T0)));
  const firstPage = zf.listObjects(state, catalog, {}, T0);
  assert.ok(size(firstPage) < 1000, 'objects: ' + size(firstPage));
  // Страница по умолчанию укорочена под бюджет, и limit говорит, на сколько сдвигать offset.
  assert.ok(firstPage.limit < 8 && firstPage.limit === firstPage.items.length && firstPage.limit >= 1);
  const nextPage = zf.listObjects(state, catalog, { offset: firstPage.limit }, T0);
  assert.equal(nextPage.items[0].id, 100000 + firstPage.limit);
  // Явный limit выполняется как есть.
  assert.equal(zf.listObjects(state, catalog, { limit: 30 }, T0).items.length, 30);
  const snap = zf.snapshotOf(state, catalog, T0);
  assert.ok(Object.keys(snap.storage).length >= 1 && Object.keys(snap.storage).length < 12);
  assert.equal(snap.storageKinds, 60);
  assert.equal(snap.countKinds, 40);
  assert.ok(size(zf.listObjects(state, catalog, { brief: true }, T0)) < 1000, 'objects brief');
  assert.ok(size(zf.listStorage(state, catalog, {})) < 1000, 'storage');
  assert.ok(size(zf.listCounts(state, catalog, {})) < 1000, 'counts');
});

test('storage и counts листаются', () => {
  const state = bigFarm();
  assert.deepEqual(zf.listStorage(state, CATALOG, { limit: 1 }), {
    total: 2,
    offset: 0,
    limit: 1,
    items: [{ item: 'S_14', name: null, count: 7 }]
  });
  assert.deepEqual(zf.listStorage(state, CATALOG, { offset: 1 }).items, [{ item: 'S_03', name: 'Семечки', count: 2 }]);
  const byType = zf.listCounts(state, CATALOG, {});
  assert.equal(byType.by, 'type');
  assert.deepEqual(byType.items, [['ground', 10], ['seed', 10], ['woodTree', 10]]);
  const byItem = zf.listCounts(state, CATALOG, { by: 'item', offset: 1, limit: 1 });
  assert.equal(byItem.by, 'item');
  assert.deepEqual(byItem.items, [['P_03R', 10]]);
  assert.equal(zf.listCounts(state, null, {}).by, 'item');
});

// ---------- журнал ----------

test('журнал: короткие описания без секретов', () => {
  const out = zf.summarize({
    dir: 'out',
    t: T0,
    msg: {
      type: 'EVT',
      id: 1,
      user: SELF,
      sig: 'SECRET-SIG',
      auth: 'SECRET-AUTH',
      time: 90000,
      events: [
        { type: 'item', action: 'pick', objId: 247, id: 1 },
        { type: 'item', action: 'buy', itemId: 'P_03R', objId: 247, x: 31, y: 71, id: 2 },
        { type: 'gameState', action: 'gameState', locationId: 'main', user: OTHER, objId: null, travelId: null, id: 3 },
        { type: 'pickup', action: 'pick', pickups: [1, 2], id: 4 },
        { type: 'item', action: 'remoteDig', objId: 12, x: 4, y: 5, id: 5, key: 'SECRET-KEY' },
        { type: 'gift', action: 'applyGift', gift: { id: 1 }, id: 6 }
      ]
    }
  });
  assert.deepEqual(out, {
    t: T0,
    dir: 'out',
    type: 'EVT',
    events: ['item.pick #247', 'item.buy P_03R #247 @31,71', 'gameState user=1.103.c7 loc=main', 'pickup.pick x2'],
    more: 2
  });
  assert.equal(JSON.stringify(out).includes('SECRET'), false);

  const reply = zf.summarize({
    dir: 'in',
    t: T0 + 1,
    msg: {
      cmd: 'EVT',
      events: [
        { id: 1 },
        { id: 2 },
        { action: 'start', objId: 247, jobFinishTime: 1, jobStartTime: 0 },
        { type: 'pickup', action: 'add', pickups: [{ type: 'coins', count: 5 }, { type: 'xp', count: 1 }] },
        { type: 'gameMission', action: 'changeTask', mission: 'M1', task: 2, crc: 'SECRET-CRC' }
      ]
    }
  });
  assert.deepEqual(reply.events, ['start #247', 'pickup.add coins+5 xp+1', 'gameMission.changeTask {mission,task}', 'ack x2']);
  assert.equal(reply.more, undefined);

  assert.deepEqual(zf.summarize({ dir: 'in', t: 1, msg: { cmd: 'ERR', msg: 'BAD' } }).events, ['BAD']);
  assert.deepEqual(zf.summarize({ dir: 'in', t: 1, msg: startIn() }).events, ['state lvl=4 coins=120', 'farm loc=main objs=5']);
  assert.deepEqual(zf.summarize({ dir: 'out', t: 1, msg: startOut() }), { t: 1, dir: 'out', type: 'START', events: [] });
  const farm = zf.summarize({ dir: 'in', t: 1, msg: visitIn(7, [{ id: 1 }], { isAway: true, haveTreasure: true }) });
  assert.deepEqual(farm.events, ['gameState loc=main objs=1 away treasure']);
  const long = zf.summarize({ dir: 'in', t: 1, msg: { cmd: 'EVT', events: [{ type: 'alert', msg: 'SERVER_' + 'Z'.repeat(200) }] } });
  assert.equal(long.events[0].length, 40);
});
