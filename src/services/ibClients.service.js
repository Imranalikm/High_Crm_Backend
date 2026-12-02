const { QueryTypes } = require('sequelize');
const { sequelize } = require('../models');

/*
 * Referred clients for the IB CRM, as a change feed ordered by (changed_at, id). A client is
 * listed from registration, with no logins until they open an MT5 account.
 *
 * mt5_accounts counts by updatedAt, not createdAt: an account is saved as PENDING first and only
 * gets its login afterwards, so a sync between the two would otherwise never see the login.
 * changed_at is truncated to milliseconds so the cursor round-trips through a JS Date exactly.
 *
 * Never selects password, OTP or MT5 passwords.
 */

class InvalidCursorError extends Error {}

const BASE_SQL = `
  SELECT * FROM (
    SELECT cr."userId" AS id, u.name, u.email, u.country, u.status,
           COALESCE(u."createdAt", cr."createdAt") AS created_at,
           k.status AS kyc_status,
           CASE WHEN k.status = 'approved' THEN k."reviewedAt" END AS kyc_approved_at,
           cr."referralCode" AS referral_code, cr."capturedAt" AS referral_captured_at,
           cr."deletedAt" AS deleted_at,
           date_trunc('milliseconds', GREATEST(
             u."updatedAt", cr."updatedAt", cr."deletedAt", k."updatedAt",
             (SELECT MAX(a."updatedAt") FROM mt5_accounts a
               WHERE a."userId" = cr."userId" AND a."accountType" = 'LIVE')
           )) AS changed_at
    FROM client_referrals cr
    LEFT JOIN users u ON u.id = cr."userId"
    LEFT JOIN kyc k ON k."userId" = cr."userId"
  ) c`;

function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ t: row.changed_at.toISOString(), id: row.id })).toString('base64url');
}

function decodeCursor(value) {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (typeof parsed.t === 'string' && !Number.isNaN(Date.parse(parsed.t)) && Number.isInteger(parsed.id)) {
      return parsed;
    }
  } catch {
    // fall through
  }
  throw new InvalidCursorError('Invalid cursor.');
}

/** Live accounts with a real login; an IB's commission account isn't one of their trading accounts. */
async function loginsFor(rows) {
  const logins = new Map(rows.map((row) => [row.id, []]));
  if (rows.length === 0) return logins;
  const accounts = await sequelize.query(
    `SELECT a."userId" AS user_id, a.accountid
     FROM mt5_accounts a
     WHERE a."userId" IN (:ids) AND a."accountType" = 'LIVE' AND a.status = 'LIVE'
       AND a.accountid NOT LIKE 'PENDING-%'
       AND NOT EXISTS (SELECT 1 FROM ib_account_refs r WHERE r."payoutLogin" = a.accountid)
     ORDER BY a."createdAt" ASC`,
    { replacements: { ids: rows.map((row) => row.id) }, type: QueryTypes.SELECT }
  );
  for (const account of accounts) logins.get(account.user_id)?.push(account.accountid);
  return logins;
}

/** The CRM stores one name; the IB CRM stores two parts. */
function splitName(name) {
  const [firstName = '', ...rest] = String(name || '').trim().split(/\s+/);
  return { firstName, lastName: rest.join(' ') };
}

function toIbClient(row, logins) {
  const deleted = row.deleted_at !== null || row.email === null;
  return {
    id: String(row.id),
    ...splitName(row.name),
    email: row.email || '',
    country: row.country,
    status: deleted ? 'DELETED' : String(row.status).toUpperCase(),
    kycStatus: row.kyc_status,
    kycApprovedAt: row.kyc_approved_at,
    referralCode: row.referral_code,
    referralCapturedAt: row.referral_captured_at,
    // MT5 has no user id apart from its logins.
    platformUserId: null,
    platformLogins: logins,
    createdAt: row.created_at,
    changedAt: row.changed_at,
    deleted,
  };
}

async function listIbClients(cursor, limit) {
  const after = cursor ? decodeCursor(cursor) : null;
  const rows = await sequelize.query(
    `${BASE_SQL}
     ${after ? 'WHERE (c.changed_at, c.id) > (CAST(:t AS timestamptz), CAST(:id AS integer))' : ''}
     ORDER BY c.changed_at ASC, c.id ASC
     LIMIT :limit`,
    { replacements: { t: after?.t ?? null, id: after?.id ?? null, limit: limit + 1 }, type: QueryTypes.SELECT }
  );

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const logins = await loginsFor(page);
  const last = page[page.length - 1];
  return {
    items: page.map((row) => toIbClient(row, logins.get(row.id) || [])),
    // Set even on the last page, so the caller can resume from here next time.
    nextCursor: last ? encodeCursor(last) : (cursor ?? null),
    hasMore,
  };
}

async function getIbClient(id) {
  if (!/^\d{1,10}$/.test(id)) return null;
  const rows = await sequelize.query(`${BASE_SQL} WHERE c.id = :id`, {
    replacements: { id: Number(id) },
    type: QueryTypes.SELECT,
  });
  if (!rows[0]) return null;
  const logins = await loginsFor(rows);
  return toIbClient(rows[0], logins.get(rows[0].id) || []);
}

module.exports = { listIbClients, getIbClient, InvalidCursorError };
