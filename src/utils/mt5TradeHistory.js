const { gatewayRead } = require('./mt5Gateway');

/*
 * Read-only: closed MT5 history orders for a set of logins, from the gateway's
 * tradeHistoryByLoginTime endpoint, for the IB CRM. Goes through mt5Gateway, so it uses the active
 * MT5 server (Settings → MT5 Servers) and can only ever call read-only endpoints.
 *
 * Every number is passed on as a string, so the IB CRM never sees a float for lots or prices.
 */

const LOGIN_CHUNK = 200;

const asText = (value) => (value === null || value === undefined ? '' : String(value));

function toRow(row) {
  return {
    orderId: asText(row.orderId),
    dealId: asText(row.dealId),
    positionId: asText(row.positionId),
    loginId: asText(row.loginId),
    symbol: asText(row.symbol),
    type: asText(row.type),
    initialVolume: asText(row.initialVolume),
    currentVolume: asText(row.currentVolume),
    price: asText(row.price),
    currentPrice: asText(row.currentPrice),
    openTime: asText(row.openTime),
    closeTime: asText(row.closeTime),
    entry: asText(row.entry),
    reason: asText(row.reason),
    comment: asText(row.comment),
  };
}

function gatewayError(retcode) {
  const error = new Error(`MT5 gateway answered ${retcode}.`);
  error.gateway = true;
  return error;
}

/**
 * @param {string[]} logins MT5 logins (digits only)
 * @param {string} from YYYY-MM-DD
 * @param {string} to YYYY-MM-DD
 */
async function fetchTradeHistory(logins, from, to) {
  const rows = [];
  for (let i = 0; i < logins.length; i += LOGIN_CHUNK) {
    let data;
    try {
      data = await gatewayRead('post', '/Home/tradeHistoryByLoginTime', {
        loginIds: logins.slice(i, i + LOGIN_CHUNK).map(Number),
        startDate: from,
        endDate: to,
      });
    } catch (err) {
      const retcode = err.response?.data?.retcode;
      if (retcode === 'MT_RET_ERR_NOTFOUND') continue; // no trades in range
      if (retcode) throw gatewayError(retcode);
      throw err;
    }
    if (data?.retcode === 'MT_RET_ERR_NOTFOUND') continue;
    if (data?.retcode && !String(data.retcode).startsWith('MT_RET_OK')) throw gatewayError(data.retcode);
    rows.push(...(Array.isArray(data?.tradeHistory) ? data.tradeHistory : []));
  }
  return rows.map(toRow);
}

module.exports = { fetchTradeHistory };
