'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const zf = require('../zf-bridge.js');

const HASH = '0123456789abcdef0123456789abcdef';
const wire = (message) => Buffer.from(HASH + '$' + JSON.stringify(message), 'utf8');

test('сжатый ответ распаковывается и разбирается', async () => {
  const body = zlib.deflateSync(wire({ cmd: 'TIME', id: 1, time: 1766325600 }));
  assert.equal(body[0], 0x78);
  const decoded = await zf.decodeBody(body);
  assert.deepEqual(decoded, { ok: true, message: { cmd: 'TIME', id: 1, time: 1766325600 } });
});

test('ArrayBuffer и Uint8Array принимаются одинаково', async () => {
  const body = zlib.deflateSync(wire({ cmd: 'EVT', events: [{ id: 3 }] }));
  const buffer = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  assert.deepEqual(await zf.decodeBody(buffer), await zf.decodeBody(new Uint8Array(buffer)));
  assert.equal((await zf.decodeBody(buffer)).message.cmd, 'EVT');
});

test('большой сжатый ответ собирается из нескольких кусков', async () => {
  const gameObjects = [];
  for (let id = 1; id <= 5000; id += 1) gameObjects.push({ id, item: '@P_' + (id % 97), x: id % 80, y: id % 60 });
  const message = { cmd: 'START', state: { level: 7 }, params: { event: { location: { id: 'main' }, gameObjects } } };
  const decoded = await zf.decodeBody(zlib.deflateSync(wire(message)));
  assert.equal(decoded.ok, true);
  assert.equal(decoded.message.params.event.gameObjects.length, 5000);
  assert.equal(decoded.message.params.event.gameObjects[4999].id, 5000);
});

test('несжатый ответ: байты, строка и JSON без хеша', async () => {
  const message = { cmd: 'EVT', events: [{ id: 1 }], note: 'грядка' };
  assert.deepEqual((await zf.decodeBody(wire(message))).message, message);
  assert.deepEqual((await zf.decodeBody(wire(message).toString('utf8'))).message, message);
  assert.deepEqual((await zf.decodeBody(JSON.stringify(message))).message, message);
});

test('знак $ внутри JSON не мешает разбору', async () => {
  const message = { cmd: 'EVT', events: [{ type: 'alert', msg: 'цена 5$' }] };
  assert.deepEqual((await zf.decodeBody(JSON.stringify(message))).message, message);
  assert.deepEqual((await zf.decodeBody(wire(message))).message, message);
});

test('ERR — разобранный ответ с текстом ошибки', async () => {
  const decoded = await zf.decodeBody(zlib.deflateSync(wire({ cmd: 'ERR', msg: 'SESSION_EXPIRED' })));
  assert.equal(decoded.ok, true);
  assert.equal(decoded.message.cmd, 'ERR');
  assert.equal(decoded.message.msg, 'SESSION_EXPIRED');
});

test('мусор не бросает исключений, а возвращает ok:false', async () => {
  assert.deepEqual(await zf.decodeBody(new Uint8Array(0)), { ok: false, error: 'empty' });
  assert.deepEqual(await zf.decodeBody(''), { ok: false, error: 'empty' });
  assert.deepEqual(await zf.decodeBody(Buffer.from('hello world')), { ok: false, error: 'not-json' });
  assert.deepEqual(await zf.decodeBody(Buffer.from(HASH + '$not json')), { ok: false, error: 'not-json' });
  assert.deepEqual(await zf.decodeBody('[1,2,3]'), { ok: false, error: 'no-cmd' });
  assert.deepEqual(await zf.decodeBody('{"time":1}'), { ok: false, error: 'no-cmd' });
  // начинается с 0x78, но это не zlib
  assert.deepEqual(await zf.decodeBody(Buffer.from([0x78, 0x9c, 1, 2, 3, 4, 5, 6, 7])), {
    ok: false,
    error: 'inflate-failed'
  });
  // оборванный поток zlib
  const cut = zlib.deflateSync(wire({ cmd: 'TIME', time: 1, pad: 'x'.repeat(500) })).subarray(0, 20);
  assert.equal((await zf.decodeBody(cut)).ok, false);
  // сжатый мусор
  assert.deepEqual(await zf.decodeBody(zlib.deflateSync(Buffer.from('not json at all'))), {
    ok: false,
    error: 'not-json'
  });
});

test('секреты выбрасываются уже при разборе ответа', async () => {
  const message = {
    cmd: 'TIME',
    time: 5,
    key: 'zf:SESSION-KEY',
    nested: { auth: 'A', sig: 'B', crc: 'C', keep: 1, list: [{ key: 'K', ok: true }] }
  };
  const decoded = await zf.decodeBody(zlib.deflateSync(wire(message)));
  assert.deepEqual(decoded.message, { cmd: 'TIME', time: 5, nested: { keep: 1, list: [{ ok: true }] } });
  assert.equal(JSON.stringify(decoded).includes('SESSION-KEY'), false);
});

test('stripSecrets убирает auth, sig, crc и key на любой глубине и не меняет исходник', () => {
  const source = {
    type: 'EVT',
    auth: 'AUTH',
    sig: 'SIG',
    crc: 'CRC',
    key: 'KEY',
    events: [{ type: 'item', action: 'pick', objId: 247, sig: 'INNER', deep: { key: 'K2', keyName: 'stays' } }]
  };
  const copy = JSON.parse(JSON.stringify(source));
  const clean = zf.stripSecrets(source);
  assert.deepEqual(clean, {
    type: 'EVT',
    events: [{ type: 'item', action: 'pick', objId: 247, deep: { keyName: 'stays' } }]
  });
  assert.deepEqual(source, copy);
  assert.equal(zf.stripSecrets('auth'), 'auth');
  assert.equal(zf.stripSecrets(null), null);
});

test('тело запроса: форма с полями data, crc и gz', () => {
  const data = JSON.stringify({
    type: 'EVT',
    id: 1766325601,
    user: '1.103.b1',
    sig: 'f'.repeat(32),
    time: 90000,
    events: [{ type: 'item', action: 'buy', itemId: 'P_03R', objId: 247, x: 31, y: 71, id: 5 }]
  });
  const form = new URLSearchParams({ data, crc: 'c'.repeat(32), gz: 'y' }).toString();
  const parsed = zf.parseRequestBody(form);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.message, {
    type: 'EVT',
    id: 1766325601,
    user: '1.103.b1',
    time: 90000,
    events: [{ type: 'item', action: 'buy', itemId: 'P_03R', objId: 247, x: 31, y: 71, id: 5 }]
  });
});

test('тело запроса: первый запрос с auth, кириллица и сам JSON', () => {
  const first = { type: 'TIME', id: 1, user: '1.103.b1', auth: 'a'.repeat(32), clientVersion: 1464934649 };
  const form = 'gz=y&crc=' + 'c'.repeat(32) + '&data=' + encodeURIComponent(JSON.stringify(first));
  assert.deepEqual(zf.parseRequestBody(form).message, {
    type: 'TIME',
    id: 1,
    user: '1.103.b1',
    clientVersion: 1464934649
  });
  const text = { type: 'EVT', events: [{ type: 'gift', action: 'send', msg: 'привет + пока' }] };
  const encoded = new URLSearchParams({ data: JSON.stringify(text) }).toString();
  assert.deepEqual(zf.parseRequestBody(encoded).message, text);
  assert.deepEqual(zf.parseRequestBody(JSON.stringify(first)).message.type, 'TIME');
});

test('тело запроса: мусор', () => {
  assert.deepEqual(zf.parseRequestBody(''), { ok: false, error: 'empty' });
  assert.deepEqual(zf.parseRequestBody(null), { ok: false, error: 'empty' });
  assert.deepEqual(zf.parseRequestBody('a=1&b=2'), { ok: false, error: 'no-data' });
  assert.deepEqual(zf.parseRequestBody('data=%7Bbroken'), { ok: false, error: 'not-json' });
  assert.deepEqual(zf.parseRequestBody('data=%5B1%5D'), { ok: false, error: 'no-type' });
});

test('справочник: из предмета берутся только тип и название', () => {
  const catalog = zf.buildCatalog([
    { id: 'P_03R', type: 'seed', name: 'Подсолнух', buyCoins: 10, key: 'x' },
    { id: '@S_03', type: 'storage', name: 'Семечки' },
    { id: 'BAD', type: 5 },
    { type: 'seed' },
    null
  ]);
  assert.equal(catalog.size, 3);
  assert.deepEqual(catalog.get('P_03R'), { type: 'seed', name: 'Подсолнух' });
  assert.deepEqual(catalog.get('S_03'), { type: 'storage', name: 'Семечки' });
  assert.deepEqual(catalog.get('BAD'), { type: null, name: null });
  assert.equal(zf.buildCatalog({ not: 'an array' }).size, 0);
});
