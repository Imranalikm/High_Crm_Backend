/**
 * Trading details for the signed-in client (read-only): their own accounts, open positions,
 * pending orders, order history and closed trades. Every query is limited to the caller's
 * own MT5 logins; a login or userId sent by the browser can never widen that.
 */
const mt5Stream = require('../services/mt5Stream');
const { gatewayRead, mapLimit } = require('../utils/mt5Gateway');
const { getTradeHistory } = require('./tradeHistory.controller');
const { getOrderHistory, normalizePending } = require('./orders.controller');
const { ownAccounts, accountView } = require('./user.account.controller');

/** GET /panel/trading/accounts */
async function getAccounts(req, res, next) {
  try {
    const rows = await ownAccounts(req.user.id);
    return res.json({ success: true, data: rows.map(accountView), feedConnected: mt5Stream.isConnected() });
  } catch (err) { next(err); }
}

/** GET /panel/trading/positions?login= : open positions snapshot (live updates arrive over the socket) */
async function getPositions(req, res, next) {
  try {
    const rows = await ownAccounts(req.user.id);
    let logins = rows.map((a) => String(a.accountid));
    if (req.query.login) logins = logins.filter((l) => l === String(req.query.login));
    return res.json({ success: true, data: mt5Stream.positionsForLogins(logins), feedConnected: mt5Stream.positionsLive() });
  } catch (err) { next(err); }
}

/** GET /panel/trading/orders/pending?login= */
async function getPendingOrders(req, res, next) {
  try {
    const rows = await ownAccounts(req.user.id);
    const byLogin = new Map(rows.map((a) => [String(a.accountid), a]));
    let logins = [...byLogin.keys()];
    if (req.query.login) logins = logins.filter((l) => l === String(req.query.login));

    let failed = 0;
    const lists = await mapLimit(logins, 5, async (login) => {
      try {
        const data = await gatewayRead('get', `/Home/getPendingOrder/${encodeURIComponent(login)}`);
        return (data?.pendingOrders || []).map((o) => normalizePending(o, login, byLogin.get(login)));
      } catch (err) {
        if (err.response?.data?.retcode === 'MT_RET_ERR_NOTFOUND') return [];
        failed += 1;
        return [];
      }
    });
    const data = lists.flat().sort((a, b) => new Date(b.time || 0) - new Date(a.time || 0));
    if (failed && failed === logins.length && logins.length) {
      return res.status(502).json({ success: false, message: 'Could not load pending orders from MT5 right now.' });
    }
    return res.json({ success: true, data });
  } catch (err) { next(err); }
}

// History endpoints reuse the admin handlers, locked to the caller's own accounts
const scoped = (handler) => (req, res, next) => {
  req.query = { ...req.query, userId: String(req.user.id) };
  return handler(req, res, next);
};

module.exports = {
  getAccounts,
  getPositions,
  getPendingOrders,
  getOrderHistory: scoped(getOrderHistory),
  getTradeHistory: scoped(getTradeHistory),
};
