const { QueryTypes } = require('sequelize');
const { sequelize } = require('../models');

/*
 * The CRM group each trading login belongs to (mt5_accounts."groupName"), so the IB CRM can pay
 * commission by account group. A login the CRM doesn't know gets an empty group.
 */
async function groupsByLogin(logins) {
  const unique = [...new Set(logins)];
  if (unique.length === 0) return new Map();
  const rows = await sequelize.query(
    `SELECT a.accountid AS login, a."groupName" AS "group"
     FROM mt5_accounts a
     WHERE a.accountid IN (:logins)`,
    { replacements: { logins: unique }, type: QueryTypes.SELECT }
  );
  return new Map(rows.map((row) => [String(row.login), row.group ? String(row.group) : '']));
}

async function withGroups(trades) {
  const groups = await groupsByLogin(trades.map((trade) => trade.loginId));
  return trades.map((trade) => ({ ...trade, group: groups.get(trade.loginId) || '' }));
}

module.exports = { withGroups };
