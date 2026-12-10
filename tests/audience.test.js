const test = require('node:test');
const assert = require('node:assert/strict');
const { resetDb, makeClient, makeAdmin, sequelize } = require('./helpers');
const { CrmGroup, Mt5Account, ClientReferral, IbAccountRef } = require('../src/models');
const { resolveAudience, listAudienceOptions, searchClients, AudienceError } = require('../src/services/audience');

let a, b, p, x, admin, std, vip;
const sorted = (ids) => [...ids].sort((m, n) => m - n);

let logins = 0;
const account = (userId, groupName, accountType = 'LIVE') =>
  Mt5Account.create({ userId, groupName, accountType, accountid: String(1000 + (logins += 1)), leverage: '1:100', mPassword: 'x', iPassword: 'x' });

test.before(async () => {
  await resetDb();
  a = await makeClient({ name: 'Asha', email: 'asha@test.local' });
  b = await makeClient({ name: 'Bilal', email: 'bilal@test.local' });
  p = await makeClient({ name: 'Pending', email: 'p@test.local', status: 'pending' });
  x = await makeClient({ name: 'Blocked', email: 'x@test.local', status: 'blocked' });
  admin = await makeAdmin();
  std = await CrmGroup.create({ name: 'Standard', mt5GroupName: 'real\\std' });
  vip = await CrmGroup.create({ name: 'VIP', mt5GroupName: 'real\\shared' });
  await CrmGroup.create({ name: 'Pro', mt5GroupName: 'real\\shared' });
});
test.after(() => sequelize.close());

test('all returns active clients only', async () => {
  const r = await resolveAudience({ audienceType: 'all' });
  assert.deepEqual(sorted(r.userIds), sorted([a.id, b.id]));
  assert.equal(r.label, 'All clients');
  assert.equal(r.ref, null);
});

test('picked drops staff, inactive and duplicates', async () => {
  const r = await resolveAudience({ audienceType: 'users', userIds: [a.id, a.id, p.id, x.id, admin.id] });
  assert.deepEqual(r.userIds, [a.id]);
  assert.equal(r.label, '1 picked');
  assert.deepEqual(r.ref, { userIds: [a.id] });
});

test('group matches the CRM name and a unique MT5 name', async () => {
  await account(a.id, 'Standard');
  await account(a.id, 'Standard');
  await account(b.id, 'real\\std');
  const r = await resolveAudience({ audienceType: 'group', groupId: std.id });
  assert.deepEqual(sorted(r.userIds), sorted([a.id, b.id]));
  assert.equal(r.label, 'Group: Standard');
});

test('group ignores a shared MT5 name and demo accounts', async () => {
  await account(a.id, 'real\\shared');
  await account(b.id, 'VIP', 'DEMO');
  const r = await resolveAudience({ audienceType: 'group', groupId: vip.id });
  assert.deepEqual(r.userIds, []);
});

test('ib matches the code ignoring case, not deleted rows', async () => {
  await ClientReferral.create({ userId: a.id, referralCode: 'ibx1', capturedAt: new Date() });
  await ClientReferral.create({ userId: b.id, referralCode: 'IBX1', capturedAt: new Date(), deletedAt: new Date() });
  const r = await resolveAudience({ audienceType: 'ib', ibCode: 'IBX1' });
  assert.deepEqual(r.userIds, [a.id]);
  assert.equal(r.label, 'IB: IBX1');
  // % is a character, not a wildcard
  assert.deepEqual((await resolveAudience({ audienceType: 'ib', ibCode: '%' })).userIds, []);
});

test('bad input is refused', async () => {
  for (const input of [
    { audienceType: 'everyone' },
    { audienceType: 'users', userIds: [] },
    { audienceType: 'users', userIds: ['abc'] },
    { audienceType: 'group', groupId: 999999 },
    { audienceType: 'ib', ibCode: '  ' },
  ]) {
    await assert.rejects(resolveAudience(input), AudienceError, JSON.stringify(input));
  }
});

test('pickers list groups, IBs and matching clients', async () => {
  await IbAccountRef.create({ ibId: '11111111-1111-1111-1111-111111111111', ibCode: 'IBX1', userId: b.id, state: 'ACTIVE' });
  const options = await listAudienceOptions();
  assert.deepEqual(options.groups.map((g) => g.name), ['Pro', 'Standard', 'VIP']);
  assert.deepEqual(options.ibs, [{ ibCode: 'IBX1', name: 'Bilal' }]);
  assert.deepEqual(await searchClients('ASH'), [{ id: a.id, name: 'Asha', email: 'asha@test.local' }]);
  assert.deepEqual(await searchClients('pending'), []);
  assert.deepEqual(await searchClients('%'), []);
});
