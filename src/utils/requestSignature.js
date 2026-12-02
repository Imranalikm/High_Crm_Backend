const crypto = require('crypto');

/*
 * HMAC request signing for the IB CRM, on top of its API key:
 *   X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(signingSecret, canonical)>
 *   canonical  = `${t}.${METHOD}.${path with query}.${hex SHA-256(raw body)}`
 * The secret never travels with the request, so a logged request can't be used to make new calls.
 */

const MAX_CLOCK_SKEW_SECONDS = 300;

function signRequest(signingSecret, timestamp, method, pathWithQuery, rawBody) {
  const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  const canonical = `${timestamp}.${method.toUpperCase()}.${pathWithQuery}.${bodyHash}`;
  const mac = crypto.createHmac('sha256', signingSecret).update(canonical).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

function parseSignatureHeader(header) {
  const parts = Object.fromEntries(
    header.split(',').map((part) => {
      const [key, ...value] = part.trim().split('=');
      return [key, value.join('=')];
    })
  );
  const timestamp = Number(parts.t);
  if (!Number.isInteger(timestamp) || !/^[0-9a-f]{64}$/.test(parts.v1 || '')) return null;
  return { timestamp, mac: parts.v1 };
}

/** Returns 'OK', 'MALFORMED', 'STALE' or 'MISMATCH'. */
function verifySignature(header, signingSecret, method, pathWithQuery, rawBody, nowSeconds = Math.floor(Date.now() / 1000)) {
  const parsed = header ? parseSignatureHeader(header) : null;
  if (!parsed) return 'MALFORMED';
  if (Math.abs(nowSeconds - parsed.timestamp) > MAX_CLOCK_SKEW_SECONDS) return 'STALE';

  const expected = signRequest(signingSecret, parsed.timestamp, method, pathWithQuery, rawBody).split('v1=')[1];
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(parsed.mac, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? 'OK' : 'MISMATCH';
}

// Remembers accepted signatures so a request can't be replayed inside its freshness window.
// Per process, which suits a single PM2 instance; the operations behind it are idempotent anyway.
const seen = new Map();

function isReplay(mac, nowMs = Date.now()) {
  for (const [key, expiresAt] of seen) {
    if (expiresAt > nowMs) break;
    seen.delete(key);
  }
  if (seen.has(mac)) return true;
  seen.set(mac, nowMs + MAX_CLOCK_SKEW_SECONDS * 2 * 1000);
  return false;
}

module.exports = { signRequest, parseSignatureHeader, verifySignature, isReplay };
