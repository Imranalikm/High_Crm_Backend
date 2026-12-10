const test = require('node:test');
const assert = require('node:assert/strict');
const { resetDb, makeClient, makeAdmin, startApp, api, sequelize } = require('./helpers');
const { NotificationBroadcast, AppNotification } = require('../src/models');

let app, a, b, admin;
const call = (user, method, path, body) => api(app.url, user, method, `/notifications${path}`, body);
const send = async (title) => (await call(admin, 'POST', '/broadcasts', { audienceType: 'all', title, message: 'm' })).body.data.id;
const history = async (query = '') => (await call(admin, 'GET', `/broadcasts${query}`)).body;
const delivery = (userId, broadcastId) => AppNotification.findOne({ where: { userId, broadcastId } });

test.before(async () => {
  await resetDb();
  a = await makeClient({ name: 'Asha', email: 'asha@test.local' });
  b = await makeClient({ name: 'Bilal', email: 'bilal@test.local' });
  admin = await makeAdmin();
  app = await startApp();
});
test.after(async () => { await app.close(); await sequelize.close(); });
test.beforeEach(async () => {
  await AppNotification.destroy({ where: {} });
  await NotificationBroadcast.destroy({ where: {} });
});

test('history counts reads', async () => {
  const id = await send('One');
  await call(a, 'PUT', `/${(await delivery(a.id, id)).id}/read`);
  const [row] = (await history()).data;
  assert.deepEqual(
    [row.id, row.title, row.audienceLabel, row.recipientCount, row.readCount, row.senderName, row.withdrawnAt],
    [id, 'One', 'All clients', 2, 1, admin.name, null],
  );
  assert.ok(row.sentAt);
});

test('history is newest first and paged', async () => {
  await send('Older');
  await send('Newer');
  const first = await history('?limit=1');
  assert.deepEqual([first.total, first.data.map((r) => r.title)], [2, ['Newer']]);
  assert.deepEqual((await history('?limit=1&page=2')).data.map((r) => r.title), ['Older']);
  assert.equal((await history('?limit=abc&page=-4')).data.length, 2);
});

test('withdraw removes unread only', async () => {
  const id = await send('Oops');
  await call(a, 'PUT', `/${(await delivery(a.id, id)).id}/read`);
  const res = await call(admin, 'POST', `/broadcasts/${id}/withdraw`);
  assert.deepEqual(res.body.data, { removed: 1 });
  assert.ok(await delivery(a.id, id));
  assert.equal(await delivery(b.id, id), null);
  const [row] = (await history()).data;
  assert.ok(row.withdrawnAt);
  assert.deepEqual([row.readCount, row.recipientCount], [1, 2]);
});

test('withdraw twice or unknown id', async () => {
  const id = await send('Oops');
  assert.equal((await call(admin, 'POST', `/broadcasts/${id}/withdraw`)).status, 200);
  assert.equal((await call(admin, 'POST', `/broadcasts/${id}/withdraw`)).status, 409);
  for (const bad of ['999999', 'abc', '99999999999']) {
    assert.equal((await call(admin, 'POST', `/broadcasts/${bad}/withdraw`)).status, 404, bad);
  }
});

test('reading a withdrawn message', async () => {
  const id = await send('Oops');
  const row = await delivery(b.id, id);
  await call(admin, 'POST', `/broadcasts/${id}/withdraw`);
  assert.equal((await call(b, 'PUT', `/${row.id}/read`)).status, 404);
});

test('staff get the pickers', async () => {
  assert.deepEqual((await call(admin, 'GET', '/broadcasts/options')).body.data, { groups: [], ibs: [] });
  assert.deepEqual((await call(admin, 'GET', '/broadcasts/clients?q=bil')).body.data, [{ id: b.id, name: 'Bilal', email: 'bilal@test.local' }]);
});

test('clients cannot read history, options or search', async () => {
  for (const path of ['/broadcasts', '/broadcasts/options', '/broadcasts/clients?q=a']) {
    assert.equal((await call(a, 'GET', path)).status, 403, path);
  }
  assert.equal((await call(a, 'POST', '/broadcasts/1/withdraw')).status, 403);
});
