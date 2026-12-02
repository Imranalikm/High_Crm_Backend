const axios = require('axios');
const { signRequest } = require('../utils/requestSignature');

/*
 * Tells the IB CRM, within seconds, that referred clients closed trades, so it syncs them now
 * instead of on its next 5-minute run:
 *
 *   positions feed: position closed / partly closed ──► queue login ──(2 s)──► signed POST
 *     { "logins": ["12345", ...] }  to IB_CRM_WEBHOOK_URL
 *
 * Only a hint: no trade data is sent, and the IB CRM still reads the orders from MT5 history. A
 * push that fails is dropped after a few tries; the IB CRM's scheduled sync picks the trade up.
 * Signed like the IB CRM signs its requests to us (X-Api-Key + X-Signature, same key and secret).
 * Off while IB_CRM_WEBHOOK_URL, IB_CRM_API_KEY or IB_CRM_SIGNING_SECRET is unset.
 */

const BATCH_MS = 2000;
const REFERRALS_REFRESH_MS = 60 * 1000;
const MAX_LOGINS = 500;
const RETRY_DELAYS_MS = [5000, 30000];
const TIMEOUT_MS = 10000;

const pending = new Set();
let timer = null;
let referredUsers = new Set();
let referralsLoadedAt = 0;
let refreshing = null;

function config() {
  const url = process.env.IB_CRM_WEBHOOK_URL;
  const apiKey = process.env.IB_CRM_API_KEY;
  const secret = process.env.IB_CRM_SIGNING_SECRET;
  return url && apiKey && secret ? { url, apiKey, secret } : null;
}

async function refreshReferrals() {
  // Lazy: models/index loads services that load this file
  const { ClientReferral } = require('../models');
  const rows = await ClientReferral.findAll({ attributes: ['userId'], where: { deletedAt: null }, raw: true });
  referredUsers = new Set(rows.map((row) => row.userId));
  referralsLoadedAt = Date.now();
}

async function referred(userId) {
  if (Date.now() - referralsLoadedAt > REFERRALS_REFRESH_MS) {
    refreshing = refreshing || refreshReferrals().finally(() => { refreshing = null; });
    try {
      await refreshing;
    } catch (err) {
      console.error('[IB notify] Failed to load referrals:', err.message);
    }
  }
  return referredUsers.has(userId);
}

async function send(cfg, logins, attempt = 0) {
  const body = JSON.stringify({ logins });
  const target = new URL(cfg.url);
  const signature = signRequest(cfg.secret, Math.floor(Date.now() / 1000), 'POST', target.pathname + target.search, body);
  try {
    await axios.post(cfg.url, body, {
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': cfg.apiKey, 'X-Signature': signature },
      timeout: TIMEOUT_MS,
    });
  } catch (err) {
    const status = err.response?.status;
    // 4xx other than 429 means the IB CRM refused it for good (bad key, unknown integration)
    const retryable = !status || status === 429 || status >= 500;
    if (retryable && attempt < RETRY_DELAYS_MS.length) {
      setTimeout(() => send(cfg, logins, attempt + 1), RETRY_DELAYS_MS[attempt]).unref();
      return;
    }
    console.warn(`[IB notify] Dropped trade notice for ${logins.length} login(s): ${status || err.message}`);
  }
}

function flush() {
  timer = null;
  const cfg = config();
  if (!cfg || pending.size === 0) return pending.clear();
  const logins = [...pending];
  pending.clear();
  for (let i = 0; i < logins.length; i += MAX_LOGINS) send(cfg, logins.slice(i, i + MAX_LOGINS));
}

/** Called by the positions feed when a position on `login` closes fully or partly. */
function tradeClosed(login, userId) {
  if (!userId || !config()) return;
  referred(userId).then((yes) => {
    if (!yes) return;
    pending.add(String(login));
    if (!timer) timer = setTimeout(flush, BATCH_MS);
  });
}

module.exports = { tradeClosed };
