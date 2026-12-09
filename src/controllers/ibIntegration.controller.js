const { createIbAccount, getIbAccount, IbAccountError } = require('../services/ibAccounts.service');
const { listIbClients, getIbClient, InvalidCursorError } = require('../services/ibClients.service');
const { fetchTradeHistory } = require('../utils/mt5TradeHistory');
const { fetchSymbols } = require('../utils/mt5Symbols');
const { fetchGroups } = require('../utils/mt5Groups');
const mt5Stream = require('../services/mt5Stream');
const { listUnreferredAccounts, setClientReferral, ReferralError } = require('../services/ibUnreferred.service');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[A-Za-z0-9_-]{1,32}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function invalid(res, message) {
  return res.status(422).json({ success: false, code: 'VALIDATION_ERROR', message });
}

function handle(work) {
  return async (req, res, next) => {
    try {
      await work(req, res);
    } catch (err) {
      if (err instanceof IbAccountError) {
        return res.status(err.status).json({ success: false, code: err.code, message: err.message });
      }
      if (err instanceof InvalidCursorError) return invalid(res, err.message);
      if (err instanceof ReferralError) {
        return res.status(err.status).json({ success: false, code: err.code, message: err.message });
      }
      return next(err);
    }
    return undefined;
  };
}

function parseIbAccount(body) {
  const clean = (value) => (typeof value === 'string' ? value.trim() : '');
  const input = {
    ibId: clean(body?.ibId),
    ibCode: clean(body?.ibCode),
    firstName: clean(body?.firstName),
    lastName: clean(body?.lastName),
    email: clean(body?.email).toLowerCase(),
  };
  if (!UUID.test(input.ibId)) return { error: 'ibId must be a UUID.' };
  if (!CODE.test(input.ibCode)) return { error: 'ibCode may only contain letters, numbers, - and _ (max 32).' };
  if (!input.firstName || input.firstName.length > 100) return { error: 'First name is required (max 100).' };
  if (input.lastName.length > 100) return { error: 'Last name is too long (max 100).' };
  if (!EMAIL.test(input.email) || input.email.length > 254) return { error: 'A valid email is required.' };
  return { input };
}

const postIbAccount = handle(async (req, res) => {
  const { input, error } = parseIbAccount(req.body);
  if (error) return invalid(res, error);
  const { account, created } = await createIbAccount(input);
  return res.status(created ? 201 : 200).json({ success: true, message: 'IB account.', data: { account, created } });
});

const fetchIbAccount = handle(async (req, res) => {
  if (!UUID.test(req.params.ibId)) {
    return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'IB account not found.' });
  }
  return res.json({ success: true, message: 'IB account.', data: { account: await getIbAccount(req.params.ibId) } });
});

const getClients = handle(async (req, res) => {
  const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) return invalid(res, 'limit must be between 1 and 500.');
  const cursor = typeof req.query.cursor === 'string' && req.query.cursor ? req.query.cursor : undefined;
  return res.json({ success: true, message: 'Clients.', data: await listIbClients(cursor, limit) });
});

const getClient = handle(async (req, res) => {
  const client = await getIbClient(req.params.id);
  if (!client) return res.status(404).json({ success: false, code: 'CLIENT_NOT_FOUND', message: 'Client not found.' });
  return res.json({ success: true, message: 'Client.', data: { client } });
});

const LOGIN = /^\d{1,20}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LOGINS = 200;

/** Read-only history orders for the given logins, straight from the MT5 gateway. */
const postTrades = handle(async (req, res) => {
  const logins = Array.isArray(req.body?.logins) ? req.body.logins.map(String) : [];
  const { from, to } = req.body ?? {};
  if (logins.length === 0 || logins.length > MAX_LOGINS || !logins.every((login) => LOGIN.test(login))) {
    return invalid(res, `logins must be 1 to ${MAX_LOGINS} MT5 logins (digits only).`);
  }
  if (!DAY.test(from ?? '') || !DAY.test(to ?? '') || from > to) {
    return invalid(res, 'from and to must be dates (YYYY-MM-DD), from on or before to.');
  }
  try {
    const trades = await fetchTradeHistory(logins, from, to);
    return res.json({ success: true, message: 'Trades.', data: { trades } });
  } catch (err) {
    console.error('[IB CRM trades] MT5 gateway failed:', err.message);
    return res.status(502).json({
      success: false,
      code: 'GATEWAY_ERROR',
      message: err.gateway ? err.message : 'The MT5 gateway did not answer.',
    });
  }
});

const asText = (value) => (value === null || value === undefined ? '' : String(value));

// MT5 volume is in 1/10,000 lot; divided as text so lots never pass through a float.
function volumeToLots(volume) {
  const digits = String(volume ?? '').trim();
  if (!/^\d+$/.test(digits)) return '';
  const padded = digits.padStart(5, '0');
  const lots = `${padded.slice(0, -4).replace(/^0+(?=\d)/, '')}.${padded.slice(-4)}`;
  return lots.replace(/\.?0+$/, '');
}

const MAX_POSITION_LOGINS = 500;

// Read-only: open positions on these logins, from the live MT5 feed held in memory.
const getPositions = handle(async (req, res) => {
  const raw = typeof req.query.logins === 'string' ? req.query.logins : '';
  const logins = [...new Set(raw.split(',').map((login) => login.trim()).filter(Boolean))];
  if (logins.length === 0 || logins.length > MAX_POSITION_LOGINS || !logins.every((login) => LOGIN.test(login))) {
    return invalid(res, `logins must be 1 to ${MAX_POSITION_LOGINS} comma-separated MT5 logins (digits only).`);
  }
  const positions = mt5Stream.positionsForLogins(logins).map((p) => ({
    positionId: asText(p.positionId),
    login: asText(p.login),
    symbol: asText(p.symbol),
    side: p.side === 'SELL' ? 'sell' : 'buy',
    lots: volumeToLots(p.volume),
    openPrice: asText(p.priceOpen),
    currentPrice: asText(p.priceCurrent),
    profit: asText(p.profit),
    stopLoss: asText(p.stopLoss),
    takeProfit: asText(p.takeProfit),
    openTime: asText(p.time),
  }));
  return res.json({
    success: true,
    message: 'Open positions.',
    data: { live: mt5Stream.positionsLive(), asOf: new Date().toISOString(), positions },
  });
});

// Read-only: the MT5 symbol list, for the IB CRM's asset classes.
const getSymbols = handle(async (req, res) => {
  try {
    const symbols = await fetchSymbols();
    return res.json({ success: true, message: 'Symbols.', data: { symbols } });
  } catch (err) {
    console.error('[IB CRM symbols] MT5 gateway failed:', err.message);
    return res.status(502).json({
      success: false,
      code: 'GATEWAY_ERROR',
      message: err.gateway ? err.message : 'The MT5 gateway did not answer.',
    });
  }
});

// Read-only: the MT5 account groups, for the IB CRM's commission rules.
const getGroups = handle(async (req, res) => {
  try {
    const groups = await fetchGroups();
    return res.json({ success: true, message: 'Groups.', data: { groups } });
  } catch (err) {
    console.error('[IB CRM groups] MT5 gateway failed:', err.message);
    return res.status(502).json({
      success: false,
      code: 'GATEWAY_ERROR',
      message: err.gateway ? err.message : 'The MT5 gateway did not answer.',
    });
  }
});

// Read-only: live accounts whose owner has no IB referral code, so the IB CRM never sees them.
const getUnreferredAccounts = handle(async (req, res) => {
  return res.json({ success: true, message: 'Unreferred accounts.', data: await listUnreferredAccounts() });
});

// Staff in the IB CRM assigned this client to an IB: store its code (never overwriting one unseen).
const postClientReferral = handle(async (req, res) => {
  const referralCode = typeof req.body?.referralCode === 'string' ? req.body.referralCode.trim() : '';
  const expected = req.body?.expectedCurrent;
  const expectedCurrent = typeof expected === 'string' && expected ? expected : null;
  const client = await setClientReferral(req.params.id, referralCode, expectedCurrent);
  return res.json({ success: true, message: 'Referral saved.', data: { client } });
});

module.exports = {
  postIbAccount,
  fetchIbAccount,
  getClients,
  getClient,
  postTrades,
  getSymbols,
  getGroups,
  getPositions,
  getUnreferredAccounts,
  postClientReferral,
};
