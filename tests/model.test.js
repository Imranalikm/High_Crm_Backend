const test = require('node:test');
const assert = require('node:assert/strict');
const { resetDb, makeClient, sequelize } = require('./helpers');
const { NotificationBroadcast, AppNotification } = require('../src/models');

test.before(resetDb);
test.after(() => sequelize.close());

test('a delivery is linked to its broadcast', async () => {
  const user = await makeClient({ name: 'A', email: 'a@test.local' });
  const b = await NotificationBroadcast.create({ title: 'T', message: 'M', audienceType: 'all', audienceLabel: 'All clients', recipientCount: 1, sentBy: user.id });
  await AppNotification.create({ userId: user.id, title: 'T', message: 'M', type: 'announcement', broadcastId: b.id });
  assert.equal(await b.countDeliveries(), 1);
});
