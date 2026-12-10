// Shared setup for tests and the dev server. Require this BEFORE any app module.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/highcrm_test';
if (!new URL(process.env.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Refusing to run: the database name must end in _test');
}
// dotenv never overrides a variable that is already set, so these keep real mail and MT5 out of reach.
// SMTP_HOST must not be '' (email.helper falls back to the live mail server).
Object.assign(process.env, {
  SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', EMAIL_USER: '', EMAIL_PASS: '',
  MT5_SERVER_NAME: '', MT5_WS_URL: '',
});

const http = require('http');
const { sequelize, User, Role } = require('../src/models');
const { generateAccessToken } = require('../src/utils/jwt.helper');

const PASSWORD = 'Test@12345';

const resetDb = () => sequelize.sync({ force: true });

async function role(key, type) {
  const [found] = await Role.findOrCreate({ where: { key }, defaults: { name: key, key, type } });
  return found;
}

async function makeUser(roleKey, type, fields) {
  const r = await role(roleKey, type);
  const user = await User.create({ password: PASSWORD, status: 'active', ...fields, roleId: r.id });
  user.role = r;
  return user;
}

const makeClient = ({ name, email, status = 'active' }) => makeUser('user', 'user', { name, email, status });

let admins = 0;
function makeAdmin({ superAdmin = true } = {}) {
  admins += 1;
  const key = superAdmin ? 'super_admin' : 'limited_admin';
  return makeUser(key, 'admin', { name: `Admin ${admins}`, email: `admin${admins}@test.local` });
}

async function startApp() {
  const server = http.createServer(require('../src/app'));
  await new Promise((resolve) => server.listen(0, resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}

async function api(url, user, method, path, body) {
  const res = await fetch(`${url}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(user ? { Authorization: `Bearer ${generateAccessToken(user)}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

module.exports = { PASSWORD, resetDb, makeClient, makeAdmin, startApp, api, sequelize };
