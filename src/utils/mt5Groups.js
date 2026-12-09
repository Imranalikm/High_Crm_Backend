const axios = require('axios');
const { getToken, connectManager } = require('./tokenFetch');

/*
 * Read-only: every account group on the MT5 server, from the gateway's groupInfo endpoint, for the
 * IB CRM's commission rules. Nothing on the trading server is changed.
 */

const TIMEOUT_MS = 30_000;

async function get(url, token) {
  return axios.get(url, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: TIMEOUT_MS,
  });
}

const notConnected = (body) =>
  JSON.stringify(body ?? '').toLowerCase().includes('manager is not connected');

async function fetchGroups() {
  const token = await getToken();
  const url = `${process.env.EXTERNAL_API_BASE_URL}/Home/groupInfo/*`;

  let response;
  try {
    response = await get(url, token);
  } catch (err) {
    if (!err.response || !notConnected(err.response.data)) throw err;
    await connectManager(token);
    response = await get(url, token);
  }
  if (notConnected(response.data)) {
    await connectManager(token);
    response = await get(url, token);
  }

  const data = response.data || {};
  if (data.retcode && !String(data.retcode).startsWith('MT_RET_OK')) {
    const error = new Error(`MT5 gateway answered ${data.retcode}.`);
    error.gateway = true;
    throw error;
  }
  const rows = Array.isArray(data.groups) ? data.groups : Array.isArray(data) ? data : [];
  const names = rows
    .map((row) => (row && row.groupname !== undefined && row.groupname !== null ? String(row.groupname).trim() : ''))
    .filter((name) => name !== '');
  return [...new Set(names)].sort().map((group) => ({ group }));
}

module.exports = { fetchGroups };
