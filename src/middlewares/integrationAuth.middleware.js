const crypto = require('crypto');
const net = require('net');
const { isReplay, parseSignatureHeader, verifySignature } = require('../utils/requestSignature');

/*
 * Authenticates the IB CRM, the only caller of /api/v1/integrations/ib. In order:
 *   1. HTTPS (production)    → 403 HTTPS_REQUIRED
 *   2. X-Api-Key valid       → 401 INVALID_API_KEY
 *   3. caller IP allowed     → 403 IP_NOT_ALLOWED
 *   4. X-Signature fresh, matching, not seen before → 401 INVALID_SIGNATURE / STALE_SIGNATURE / REPLAYED_REQUEST
 * With IB_CRM_API_KEY or IB_CRM_SIGNING_SECRET unset, every request is refused.
 */

function refuse(res, status, code, message) {
  return res.status(status).json({ success: false, code, message });
}

function keyMatches(given, expected) {
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function ipAllowed(ip, allowed) {
  if (allowed.length === 0) return true;
  if (!ip) return false;
  const address = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const family = net.isIPv6(address) ? 'ipv6' : 'ipv4';
  const list = new net.BlockList();
  for (const entry of allowed) {
    const [base, bits] = entry.split('/');
    const entryFamily = net.isIPv6(base) ? 'ipv6' : 'ipv4';
    if (bits) list.addSubnet(base, Number(bits), entryFamily);
    else list.addAddress(base, entryFamily);
  }
  return list.check(address, family);
}

function requireIbCrm(req, res, next) {
  const httpsRequired = process.env.NODE_ENV === 'production' && process.env.IB_CRM_ALLOW_HTTP !== 'true';
  if (httpsRequired && !req.secure) {
    return refuse(res, 403, 'HTTPS_REQUIRED', 'The integration API is only available over HTTPS.');
  }

  const apiKey = process.env.IB_CRM_API_KEY;
  const signingSecret = process.env.IB_CRM_SIGNING_SECRET;
  if (!apiKey || !signingSecret || !keyMatches(req.get('x-api-key') || '', apiKey)) {
    return refuse(res, 401, 'INVALID_API_KEY', 'Invalid API key.');
  }

  const allowed = (process.env.IB_CRM_ALLOWED_IPS || '').split(',').map((ip) => ip.trim()).filter(Boolean);
  if (!ipAllowed(req.ip, allowed)) {
    return refuse(res, 403, 'IP_NOT_ALLOWED', "This API key can't be used from this address.");
  }

  const header = req.get('x-signature');
  const check = verifySignature(header, signingSecret, req.method, req.originalUrl, req.rawBody || '');
  if (check === 'STALE') {
    return refuse(res, 401, 'STALE_SIGNATURE', "Request signature has expired. Check the caller's clock.");
  }
  if (check !== 'OK') {
    return refuse(res, 401, 'INVALID_SIGNATURE', 'Invalid request signature.');
  }
  if (isReplay(parseSignatureHeader(header).mac)) {
    return refuse(res, 401, 'REPLAYED_REQUEST', 'This request was already received.');
  }

  return next();
}

module.exports = { requireIbCrm };
