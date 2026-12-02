const { gatewayRead } = require('./mt5Gateway');

/*
 * Read-only: every symbol on the MT5 server, from the gateway's getSymbolInfo endpoint, for the
 * IB CRM's asset classes. Goes through mt5Gateway, so it uses the active MT5 server and can only
 * ever call read-only endpoints.
 *
 * Every number is passed on as a string, so the IB CRM never sees a float. Volumes stay in MT5
 * units (1/10,000 of a lot); the IB CRM converts them to lots.
 */

const asText = (value) => (value === null || value === undefined ? '' : String(value));

function toRow(row) {
  return {
    symbol: asText(row.symbolname),
    path: asText(row.path),
    description: asText(row.description),
    baseCurrency: asText(row.baseCurrency),
    profitCurrency: asText(row.profitCurrency),
    marginCurrency: asText(row.marginCurrency),
    digits: asText(row.digits),
    contractSize: asText(row.contractSize),
    volumeMin: asText(row.min),
    volumeMax: asText(row.max),
    volumeStep: asText(row.step),
  };
}

async function fetchSymbols() {
  let data;
  try {
    data = await gatewayRead('get', '/Home/getSymbolInfo/*');
  } catch (err) {
    const retcode = err.response?.data?.retcode;
    if (!retcode) throw err;
    data = err.response.data;
  }
  if (data?.retcode && !String(data.retcode).startsWith('MT_RET_OK')) {
    const error = new Error(`MT5 gateway answered ${data.retcode}.`);
    error.gateway = true;
    throw error;
  }
  return (Array.isArray(data?.symbols) ? data.symbols : [])
    .map(toRow)
    .filter((row) => row.symbol !== '');
}

module.exports = { fetchSymbols };
