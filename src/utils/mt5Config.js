/**
 * The MT5 connection settings in use right now.
 *
 * Source: the active row in mt5_servers (Settings → MT5 Servers). If no server is active
 * (fresh install before the first seed), falls back to the EXTERNAL_API_* / MT5_* values in .env.
 *
 * Cached in memory; invalidate() is called whenever a server is saved or activated, and the
 * cache also expires after CACHE_MS so other processes pick up changes.
 */
const { EventEmitter } = require('events');
const { decrypt } = require('./secretBox');

const CACHE_MS = 30 * 1000;
const events = new EventEmitter(); // emits 'change' when the active server changes

let cache = null;
let cacheAt = 0;

function deriveWsUrl(baseUrl) {
  if (!baseUrl) return '';
  return `${String(baseUrl).replace(/\/+$/, '').replace(/^http/i, 'ws')}/ws/accounts`;
}

function fromEnv() {
  return {
    source: 'env',
    serverId: null,
    label: '.env',
    baseUrl: (process.env.EXTERNAL_API_BASE_URL || '').replace(/\/+$/, ''),
    apiUsername: process.env.EXTERNAL_API_USERNAME || '',
    apiPassword: process.env.EXTERNAL_API_PASSWORD || '',
    managerId: process.env.EXTERNAL_API_MNG_ID || '',
    managerPassword: process.env.EXTERNAL_API_MNG_PWD || '',
    serverIp: process.env.EXTERNAL_API_SRV_IP || '',
    serverName: process.env.MT5_SERVER_NAME || 'Agile',
    wsUrl: process.env.MT5_WS_URL || deriveWsUrl(process.env.EXTERNAL_API_BASE_URL)
  };
}

/** Build a usable config from an Mt5Server row (decrypts the passwords). */
function fromServer(server) {
  let apiPassword;
  let managerPassword;
  try {
    apiPassword = decrypt(server.apiPasswordEnc);
    managerPassword = decrypt(server.managerPasswordEnc);
  } catch {
    throw new Error(
      `Saved passwords for MT5 server "${server.label}" can't be decrypted (was CONFIG_ENCRYPTION_KEY or JWT_SECRET changed?). Re-enter them in Settings → MT5 Servers.`
    );
  }
  return {
    source: 'db',
    serverId: server.id,
    label: server.label,
    baseUrl: String(server.baseUrl).replace(/\/+$/, ''),
    apiUsername: server.apiUsername,
    apiPassword,
    managerId: server.managerId,
    managerPassword,
    serverIp: server.serverIp,
    serverName: server.serverName,
    wsUrl: server.wsUrl || deriveWsUrl(server.baseUrl)
  };
}

async function getMt5Config() {
  if (cache && Date.now() - cacheAt < CACHE_MS) return cache;
  // Required lazily: models/index → … → this file would otherwise be a circular import
  const { Mt5Server } = require('../models');
  const active = await Mt5Server.findOne({ where: { isActive: true } });
  const next = active ? fromServer(active) : fromEnv();

  const changed = cache && (cache.serverId !== next.serverId || cache.wsUrl !== next.wsUrl);
  cache = next;
  cacheAt = Date.now();
  if (changed) events.emit('change', next);
  return cache;
}

/** Call after a server is saved/activated so the next MT5 call uses the new settings. */
async function invalidate() {
  cache = null;
  cacheAt = 0;
  try {
    const next = await getMt5Config();
    events.emit('change', next);
  } catch (err) {
    console.error('[MT5 Config] Reload failed:', err.message);
  }
}

/** Shortcuts used across controllers */
const getBaseUrl = async () => (await getMt5Config()).baseUrl;
const getServerName = async () => (await getMt5Config()).serverName;

module.exports = { getMt5Config, invalidate, getBaseUrl, getServerName, fromServer, deriveWsUrl, events };
