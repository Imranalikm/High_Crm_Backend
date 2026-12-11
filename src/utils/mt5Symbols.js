const { gatewayRead } = require('./mt5Gateway');
const { CrmGroup } = require('../models');

/*
 * Read-only: the symbols our CRM groups can trade, for the IB CRM's asset classes. Goes through
 * mt5Gateway, so it uses the active MT5 server and can only ever call read-only endpoints.
 *
 * The details of each symbol come from the gateway's getSymbolInfo endpoint. Which symbols are
 * listed comes from getManagerSymbolGroup: only symbols that appear in the symbol list of an
 * active, non-demo CRM group (crm_groups.mt5GroupName) are returned. The gateway lists a group's symbols by
 * path, and a trailing `*` (e.g. `Markets\Stocks\*`) covers everything under that folder.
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

const norm = (value) => asText(value).trim().replace(/\//g, '\\').toLowerCase();

/** A gateway read; a body the gateway sent with an error status is still checked for its retcode. */
async function read(path) {
  let data;
  try {
    data = await gatewayRead('get', path);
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
  return data;
}

/**
 * The paths each of our CRM groups may trade, as `{ exact: Set, prefixes: [] }`. Groups the CRM
 * doesn't offer (inactive, deleted, or unknown to it) are ignored.
 */
async function fetchCrmGroupPaths() {
  const crmGroups = await CrmGroup.findAll({
    where: { isDeleted: false, groupStatus: 'Active' },
    attributes: ['mt5GroupName', 'groupType'],
    raw: true,
  });
  // Demo groups never count: they are not for real trading, so they add no asset classes.
  const isDemo = (row) =>
    asText(row.groupType).trim().toLowerCase() === 'demo' ||
    norm(row.mt5GroupName).split('\\').pop() === 'demo';
  const wanted = new Set(
    crmGroups
      .filter((row) => !isDemo(row))
      .map((row) => norm(row.mt5GroupName))
      .filter(Boolean),
  );

  const data = await read('/Home/getManagerSymbolGroup?groupname=*');
  const exact = new Set();
  const prefixes = [];
  const matched = [];
  for (const group of Array.isArray(data?.groups) ? data.groups : []) {
    if (!wanted.has(norm(group.groupname))) continue;
    matched.push(`${group.groupname} (${Array.isArray(group.symbols) ? group.symbols.length : 0})`);
    for (const entry of Array.isArray(group.symbols) ? group.symbols : []) {
      const path = norm(entry);
      if (path.endsWith('*')) prefixes.push(path.slice(0, -1));
      else if (path) exact.add(path);
    }
  }
  console.log(
    `[IB CRM symbols] CRM groups wanted: ${wanted.size}; matched on the gateway: ${matched.join(', ') || 'none'}`,
  );
  return { exact, prefixes };
}

async function fetchSymbols() {
  const allowed = await fetchCrmGroupPaths();
  const data = await read('/Home/getSymbolInfo/*');

  const inCrmGroups = (row) => {
    const path = norm(row.path);
    return allowed.exact.has(path) || allowed.prefixes.some((prefix) => path.startsWith(prefix));
  };
  return (Array.isArray(data?.symbols) ? data.symbols : [])
    .map(toRow)
    .filter((row) => row.symbol !== '' && inCrmGroups(row));
}

module.exports = { fetchSymbols };
