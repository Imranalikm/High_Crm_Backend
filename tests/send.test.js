const test = require('node:test');
const assert = require('node:assert/strict');
const { resetDb, makeClient, makeAdmin, startApp, api, sequelize } = require('./helpers');
const socket = require('../src/config/socket');
const { NotificationBroadcast, AppNotification, CrmGroup } = require('../src/models');

let app, a, b, admin, limited, emptyGroup, emitted;
const send = (body, user = admin) => api(app.url, user, 'POST', '/notifications/broadcasts', body);
const all = (title = 'Maintenance', message = 'Tonight at 10 PM') => ({ audienceType: 'all', title, message });

test.before(async () => {
  await resetDb();
  a = await makeClient({ name: 'Asha', email: 'asha@test.local' });
  b = await makeClient({ name: 'Bilal', email: 'bilal@test.local' });
  admin = await makeAdmin();
  limited = await makeAdmin({ superAdmin: false });
  emptyGroup = await CrmGroup.create({ name: 'Empty', mt5GroupName: 'real\\empty' });
  socket.getIo = () => ({ to: (room) => ({ emit: (event, payload) => emitted.push({ room, event, payload }) }) });
  app = await startApp();
});
test.after(async () => { await app.close(); await sequelize.close(); });
test.beforeEach(async () => {
  emitted = [];
  await AppNotification.destroy({ where: {} });
  await NotificationBroadcast.destroy({ where: {} });
});

test('send creates one delivery per recipient', async () => {
  const res = await send(all());
  assert.equal(res.status, 201);
  assert.equal(res.body.data.recipientCount, 2);
  const rows = await AppNotification.findAll({ where: { broadcastId: res.body.data.id } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.type === 'announcement' && !r.isRead));
});

test('send emits to each recipient room after saving', async () => {
  await send(all());
  assert.deepEqual(emitted.map((e) => e.room).sort(), [`user_${a.id}`, `user_${b.id}`].sort());
  for (const e of emitted) {
    assert.equal(e.event, 'new_notification');
    assert.equal(typeof e.payload.id, 'number');
    assert.equal(e.room, `user_${e.payload.userId}`);
  }
});

test('blank or over-long text is refused', async () => {
  for (const body of [all('   '), all('T', ''), all('x'.repeat(121)), all('T', 'x'.repeat(1001)), all(5)]) {
    assert.equal((await send(body)).status, 400);
  }
  assert.equal(await AppNotification.count(), 0);
});

test('preview counts without sending', async () => {
  const res = await api(app.url, admin, 'POST', '/notifications/broadcasts/preview', { audienceType: 'all' });
  assert.deepEqual(res.body.data, { count: 2 });
  assert.equal(await NotificationBroadcast.count(), 0);
});

test('empty audience is refused', async () => {
  const res = await send({ audienceType: 'group', groupId: emptyGroup.id, title: 'T', message: 'M' });
  assert.equal(res.status, 400);
  assert.equal(await NotificationBroadcast.count(), 0);
});

test('the same send within 60 seconds is refused', async () => {
  assert.equal((await send(all())).status, 201);
  assert.equal((await send(all())).status, 409);
  assert.equal(await NotificationBroadcast.count(), 1);
  assert.equal((await send(all('Maintenance', 'Moved to 11 PM'))).status, 201);
});

test('two sends at the same moment create one broadcast', async () => {
  const results = await Promise.all([send(all()), send(all())]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await NotificationBroadcast.count(), 1);
});

test('html is stored verbatim', async () => {
  const html = '<img src=x onerror=alert(1)>';
  await send(all('T', html));
  assert.equal((await AppNotification.findOne()).message, html);
});

test('only permitted staff can send', async () => {
  assert.equal((await send(all(), a)).status, 403);
  assert.equal((await send(all(), limited)).status, 403);
  assert.equal((await send(all(), null)).status, 401);
  assert.equal(await AppNotification.count(), 0);
});

test('unread returns only my announcements', async () => {
  await send(all('First', 'one'));
  await send(all('Second', 'two'));
  await AppNotification.create({ userId: a.id, title: 'Deposit', message: 'm', type: 'deposit' });
  const mine = async () => (await api(app.url, a, 'GET', '/notifications/announcements/unread')).body.data;
  const rows = await mine();
  assert.deepEqual(rows.map((r) => [r.userId, r.title]), [[a.id, 'First'], [a.id, 'Second']]);
  await api(app.url, a, 'PUT', `/notifications/${rows[0].id}/read`);
  assert.deepEqual((await mine()).map((r) => r.title), ['Second']);
});
