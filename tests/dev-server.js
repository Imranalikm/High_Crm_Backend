// Local try-out on the TEST database: `node tests/dev-server.js`. Wipes that database first.
// Starts no MT5, mail or FX services.
const { resetDb, makeClient, makeAdmin, PASSWORD } = require('./helpers');
const http = require('http');
const app = require('../src/app');
const { initSocket } = require('../src/config/socket');
const { CrmGroup, Mt5Account } = require('../src/models');

const PORT = Number(process.env.DEV_PORT) || 5002;

(async () => {
  await resetDb();
  const admin = await makeAdmin();
  const clients = [];
  for (const name of ['Asha', 'Bilal', 'Chen']) {
    clients.push(await makeClient({ name, email: `${name.toLowerCase()}@test.local` }));
  }
  await CrmGroup.create({ name: 'Standard', mt5GroupName: 'real\\std' });
  await Mt5Account.create({ userId: clients[0].id, groupName: 'Standard', accountid: '1001', leverage: '1:100', mPassword: 'x', iPassword: 'x' });

  const server = http.createServer(app);
  initSocket(server);
  server.listen(PORT, () => {
    console.log(`Dev API on http://localhost:${PORT}. Password for all: ${PASSWORD}`);
    console.log(`Admin: ${admin.email}  Clients: ${clients.map((c) => c.email).join(', ')}`);
  });
})().catch((e) => { console.error(e); process.exit(1); });
