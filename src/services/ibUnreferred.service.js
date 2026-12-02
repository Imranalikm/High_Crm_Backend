const { QueryTypes } = require('sequelize');
const sequelize = require('../config/database');
const { ClientReferral, User } = require('../models');
const { getIbClient } = require('./ibClients.service');

/*
 * For the IB CRM's "unmapped accounts": live MT5 accounts whose owner signed up without an IB
 * referral code (so the IB CRM never sees them or their trades), and setting a client's referral
 * code when staff assign them to an IB. The referral row is the only thing written here.
 */

const MAX_ROWS = 1000;
const CODE = /^[A-Za-z0-9_-]{1,32}$/;

class ReferralError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Live trading accounts (not IB payout accounts) of CRM users with no referral code. */
async function listUnreferredAccounts() {
  const rows = await sequelize.query(
    `SELECT a.accountid AS login, a."groupName" AS "group", a."createdAt" AS opened_at,
            u.id AS user_id, u.name, u.email, u.country, u."createdAt" AS registered_at
     FROM mt5_accounts a
     JOIN users u ON u.id = a."userId"
     WHERE a."accountType" = 'LIVE' AND a.status = 'LIVE'
       AND a.accountid NOT LIKE 'PENDING-%'
       AND NOT EXISTS (SELECT 1 FROM ib_account_refs r WHERE r."payoutLogin" = a.accountid)
       AND NOT EXISTS (SELECT 1 FROM client_referrals cr WHERE cr."userId" = a."userId")
     ORDER BY a."createdAt" DESC
     LIMIT :limit`,
    { replacements: { limit: MAX_ROWS + 1 }, type: QueryTypes.SELECT }
  );
  const truncated = rows.length > MAX_ROWS;
  return {
    accounts: rows.slice(0, MAX_ROWS).map((row) => ({
      login: String(row.login),
      group: row.group || '',
      openedAt: row.opened_at,
      clientId: String(row.user_id),
      name: row.name || '',
      email: row.email || '',
      country: row.country || null,
      registeredAt: row.registered_at,
    })),
    truncated,
  };
}

/**
 * Sets a client's IB referral code. `expectedCurrent` is the code the IB CRM last saw (null for
 * none); if the stored code differs, nothing is written and REFERRAL_CHANGED is returned, so a
 * code is never overwritten unseen. The row's updatedAt moves, so the client feed sends it again.
 */
async function setClientReferral(userId, referralCode, expectedCurrent) {
  if (!/^\d{1,10}$/.test(String(userId))) throw new ReferralError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
  if (!CODE.test(referralCode || '')) {
    throw new ReferralError(422, 'VALIDATION_ERROR', 'referralCode must be 1 to 32 letters, digits, - or _.');
  }
  await sequelize.transaction(async (transaction) => {
    const user = await User.findByPk(Number(userId), { transaction });
    if (!user) throw new ReferralError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
    const row = await ClientReferral.findOne({
      where: { userId: user.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const current = row ? row.referralCode : null;
    if ((current || null) !== (expectedCurrent || null)) {
      throw new ReferralError(409, 'REFERRAL_CHANGED', 'The client’s referral code changed meanwhile. Reload and try again.');
    }
    if (row) {
      await row.update({ referralCode, capturedAt: new Date(), deletedAt: null }, { transaction });
    } else {
      await ClientReferral.create({ userId: user.id, referralCode, capturedAt: new Date() }, { transaction });
    }
  });
  return getIbClient(String(userId));
}

module.exports = { listUnreferredAccounts, setClientReferral, ReferralError };
