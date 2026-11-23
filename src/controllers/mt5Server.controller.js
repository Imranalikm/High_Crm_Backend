const { Mt5Server, Mt5ServerLog, sequelize } = require('../models');
const { encrypt } = require('../utils/secretBox');
const mt5Config = require('../utils/mt5Config');
const { getToken, connectManager } = require('../utils/tokenFetch');

const TEXT_FIELDS = ['label', 'baseUrl', 'apiUsername', 'managerId', 'serverIp', 'serverName', 'wsUrl', 'notes'];

/* ────────────────────────────────────────────────────────────
   Helpers
   ─────────────────────────────────────────────────────────── */

// Never send passwords (or their ciphertext) to the browser
function toSafe(server) {
  const s = server.get ? server.get({ plain: true }) : server;
  const { apiPasswordEnc, managerPasswordEnc, ...rest } = s;
  return {
    ...rest,
    hasApiPassword: Boolean(apiPasswordEnc),
    hasManagerPassword: Boolean(managerPasswordEnc),
    effectiveWsUrl: s.wsUrl || mt5Config.deriveWsUrl(s.baseUrl)
  };
}

async function addLog(server, action, req, details, transaction) {
  await Mt5ServerLog.create({
    serverId: server ? server.id : null,
    serverLabel: server ? server.label : null,
    action,
    details: details || null,
    userId: req?.user?.id || null,
    userName: req?.user?.name || req?.user?.email || (req ? null : 'System')
  }, { transaction });
}

const isHttpUrl = (v) => /^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(v);
const isWsUrl = (v) => /^wss?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(v);

/**
 * Validate an admin payload. On update, blank passwords mean "keep the saved one".
 * Returns { error } or { values } (values hold encrypted passwords only when changed).
 */
function validatePayload(body, existing) {
  const values = {};
  TEXT_FIELDS.forEach((key) => {
    const raw = body[key] !== undefined ? body[key] : existing?.[key];
    values[key] = raw === undefined || raw === null ? '' : String(raw).trim();
  });
  values.baseUrl = values.baseUrl.replace(/\/+$/, '');

  if (!values.label) return { error: 'Name is required.' };
  if (values.label.length > 100) return { error: 'Name must be 100 characters or fewer.' };
  if (!isHttpUrl(values.baseUrl)) return { error: 'Gateway API URL must start with http:// or https://' };
  if (!values.apiUsername) return { error: 'API username is required.' };
  if (!/^\d+$/.test(values.managerId)) return { error: 'Manager ID must be a number.' };
  if (!values.serverIp) return { error: 'MT5 server IP / host is required.' };
  if (!values.serverName) return { error: 'Server name (shown to clients) is required.' };
  if (values.wsUrl && !isWsUrl(values.wsUrl)) return { error: 'Live feed URL must start with ws:// or wss://' };
  if (!values.wsUrl) values.wsUrl = null;
  if (!values.notes) values.notes = null;

  const apiPassword = typeof body.apiPassword === 'string' ? body.apiPassword : '';
  const managerPassword = typeof body.managerPassword === 'string' ? body.managerPassword : '';
  if (!existing && !apiPassword) return { error: 'API password is required.' };
  if (!existing && !managerPassword) return { error: 'Manager password is required.' };
  if (apiPassword) values.apiPasswordEnc = encrypt(apiPassword);
  if (managerPassword) values.managerPasswordEnc = encrypt(managerPassword);

  return { values, passwordsChanged: { apiPassword: Boolean(apiPassword), managerPassword: Boolean(managerPassword) } };
}

/** Try the gateway token + manager login with a full (decrypted) config. */
async function runConnectionTest(config) {
  const started = Date.now();
  const result = { ok: false, tokenOk: false, managerOk: false, message: '', ms: 0 };
  try {
    const token = await getToken(config);
    if (!token || typeof token !== 'string') throw new Error('Gateway did not return a token');
    result.tokenOk = true;
    await connectManager(token, config);
    result.managerOk = true;
    result.ok = true;
    result.message = 'Connected: gateway login and MT5 manager login both succeeded.';
  } catch (err) {
    result.message = result.tokenOk
      ? 'Gateway login worked, but the MT5 manager login failed. Check manager ID, manager password and server IP.'
      : 'Could not log in to the gateway. Check the API URL, username and password, and that the gateway is reachable.';
    result.error = err.message;
  }
  result.ms = Date.now() - started;
  return result;
}

/* ────────────────────────────────────────────────────────────
   Endpoints
   ─────────────────────────────────────────────────────────── */

async function listServers(req, res, next) {
  try {
    const servers = await Mt5Server.findAll({ order: [['isActive', 'DESC'], ['lastActivatedAt', 'DESC NULLS LAST'], ['id', 'DESC']] });
    let activeSource = 'env';
    try {
      activeSource = (await mt5Config.getMt5Config()).source;
    } catch {
      activeSource = 'error';
    }
    return res.status(200).json({ success: true, data: { servers: servers.map(toSafe), activeSource } });
  } catch (error) {
    next(error);
  }
}

async function listLogs(req, res, next) {
  try {
    const where = {};
    if (req.query.serverId) where.serverId = Number(req.query.serverId);
    const logs = await Mt5ServerLog.findAll({ where, order: [['createdAt', 'DESC'], ['id', 'DESC']], limit: 200 });
    return res.status(200).json({ success: true, data: logs });
  } catch (error) {
    next(error);
  }
}

async function createServer(req, res, next) {
  try {
    const { error, values } = validatePayload(req.body, null);
    if (error) return res.status(400).json({ success: false, message: error });

    const server = await Mt5Server.create({ ...values, isActive: false, createdBy: req.user.id, updatedBy: req.user.id });
    await addLog(server, 'created', req, { baseUrl: values.baseUrl, serverName: values.serverName });
    return res.status(201).json({ success: true, message: 'MT5 server saved. Test it, then activate it when ready.', data: toSafe(server) });
  } catch (error) {
    next(error);
  }
}

async function updateServer(req, res, next) {
  try {
    const server = await Mt5Server.findByPk(req.params.id);
    if (!server) return res.status(404).json({ success: false, message: 'MT5 server not found.' });

    const { error, values, passwordsChanged } = validatePayload(req.body, server);
    if (error) return res.status(400).json({ success: false, message: error });

    const changed = TEXT_FIELDS.filter((k) => String(server[k] ?? '') !== String(values[k] ?? ''));
    if (passwordsChanged.apiPassword) changed.push('apiPassword');
    if (passwordsChanged.managerPassword) changed.push('managerPassword');
    if (changed.length === 0) return res.status(200).json({ success: true, message: 'No changes.', data: toSafe(server) });

    await server.update({ ...values, updatedBy: req.user.id });
    await addLog(server, 'updated', req, { changed });
    if (server.isActive) await mt5Config.invalidate();

    return res.status(200).json({
      success: true,
      message: server.isActive ? 'Active MT5 server updated. New settings are in use now.' : 'MT5 server updated.',
      data: toSafe(server)
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Test a connection. Body holds the form values; blank passwords are taken from `serverId` (if given).
 * Nothing is saved except a history entry when testing a saved server.
 */
async function testConnection(req, res, next) {
  try {
    const existing = req.body.serverId ? await Mt5Server.findByPk(req.body.serverId) : null;
    if (req.body.serverId && !existing) return res.status(404).json({ success: false, message: 'MT5 server not found.' });

    const { error, values } = validatePayload(req.body, existing);
    if (error) return res.status(400).json({ success: false, message: error });

    let config;
    try {
      config = mt5Config.fromServer({
        ...values,
        id: existing?.id,
        apiPasswordEnc: values.apiPasswordEnc || existing?.apiPasswordEnc,
        managerPasswordEnc: values.managerPasswordEnc || existing?.managerPasswordEnc
      });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }

    const result = await runConnectionTest(config);
    if (existing) await addLog(existing, 'tested', req, { ok: result.ok, tokenOk: result.tokenOk, managerOk: result.managerOk, ms: result.ms });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
}

/**
 * Make a server the active one. Runs a connection test first; pass { force: true } to activate anyway.
 */
async function activateServer(req, res, next) {
  try {
    const server = await Mt5Server.findByPk(req.params.id);
    if (!server) return res.status(404).json({ success: false, message: 'MT5 server not found.' });
    if (server.isActive) return res.status(400).json({ success: false, message: 'This server is already active.' });

    let test = null;
    if (!req.body.force) {
      let config;
      try {
        config = mt5Config.fromServer(server);
      } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
      }
      test = await runConnectionTest(config);
      await addLog(server, 'tested', req, { ok: test.ok, tokenOk: test.tokenOk, managerOk: test.managerOk, ms: test.ms, beforeActivation: true });
      if (!test.ok) {
        return res.status(409).json({ success: false, code: 'TEST_FAILED', message: `Not activated. ${test.message}`, data: test });
      }
    }

    const now = new Date();
    await sequelize.transaction(async (transaction) => {
      const current = await Mt5Server.findAll({ where: { isActive: true }, transaction, lock: transaction.LOCK.UPDATE });
      for (const prev of current) {
        await prev.update({ isActive: false, lastDeactivatedAt: now, updatedBy: req.user.id }, { transaction });
        await addLog(prev, 'deactivated', req, { replacedBy: server.label }, transaction);
      }
      await server.update({ isActive: true, lastActivatedAt: now, updatedBy: req.user.id }, { transaction });
      await addLog(server, 'activated', req, {
        previous: current.map((p) => p.label),
        forced: Boolean(req.body.force),
        serverName: server.serverName
      }, transaction);
    });

    await mt5Config.invalidate();
    return res.status(200).json({
      success: true,
      message: `"${server.label}" is now the active MT5 server. All MT5 operations and the live feed use it from now on.`,
      data: toSafe(server)
    });
  } catch (error) {
    next(error);
  }
}

// Only servers that were never used can be deleted; anything that was active stays as history
async function deleteServer(req, res, next) {
  try {
    const server = await Mt5Server.findByPk(req.params.id);
    if (!server) return res.status(404).json({ success: false, message: 'MT5 server not found.' });
    if (server.isActive || server.lastActivatedAt) {
      return res.status(400).json({ success: false, message: 'Servers that have been active are kept as history and cannot be deleted.' });
    }
    await addLog(server, 'deleted', req, { baseUrl: server.baseUrl });
    await server.destroy();
    return res.status(200).json({ success: true, message: 'MT5 server deleted.' });
  } catch (error) {
    next(error);
  }
}

/**
 * First run only: import the EXTERNAL_API_* values from .env as the active server,
 * so nothing changes for a running install and the history starts with it.
 */
async function seedMt5ServerFromEnv() {
  if ((await Mt5Server.count()) > 0) return;
  const env = process.env;
  if (!env.EXTERNAL_API_BASE_URL || !env.EXTERNAL_API_USERNAME) {
    console.warn('[MT5 Servers] No servers configured and no EXTERNAL_API_* values in .env. Add one in Settings → MT5 Servers.');
    return;
  }
  const now = new Date();
  const server = await Mt5Server.create({
    label: `${env.MT5_SERVER_NAME || 'MT5'} (imported from .env)`,
    baseUrl: env.EXTERNAL_API_BASE_URL.replace(/\/+$/, ''),
    apiUsername: env.EXTERNAL_API_USERNAME,
    apiPasswordEnc: encrypt(env.EXTERNAL_API_PASSWORD || ''),
    managerId: String(env.EXTERNAL_API_MNG_ID || '0'),
    managerPasswordEnc: encrypt(env.EXTERNAL_API_MNG_PWD || ''),
    serverIp: env.EXTERNAL_API_SRV_IP || '',
    serverName: env.MT5_SERVER_NAME || 'Agile',
    wsUrl: env.MT5_WS_URL || null,
    isActive: true,
    lastActivatedAt: now
  });
  await addLog(server, 'created', null, { source: '.env' });
  await addLog(server, 'activated', null, { source: '.env' });
  await mt5Config.invalidate();
  console.log('[MT5 Servers] Imported MT5 connection from .env as the active server.');
}

/* ────────────────────────────────────────────────────────────
   Connection health + failure alerts
   ─────────────────────────────────────────────────────────── */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function alertSettingsView() {
  const mt5Health = require('../services/mt5Health');
  const settings = await mt5Health.getAlertSettings();
  const emails = Array.isArray(settings.emails) ? settings.emails : [];
  return {
    emailEnabled: settings.emailEnabled,
    emails,
    // Who actually gets the email (the list above, or every Super Admin when it is empty)
    recipients: await mt5Health.alertRecipients(settings),
    usingSuperAdmins: emails.length === 0,
  };
}

async function getHealth(req, res, next) {
  try {
    const mt5Health = require('../services/mt5Health');
    return res.status(200).json({ success: true, data: { ...mt5Health.snapshot(), alerts: await alertSettingsView() } });
  } catch (error) {
    next(error);
  }
}

async function checkHealth(req, res, next) {
  try {
    const mt5Health = require('../services/mt5Health');
    await mt5Health.probe();
    return res.status(200).json({ success: true, data: { ...mt5Health.snapshot(), alerts: await alertSettingsView() } });
  } catch (error) {
    next(error);
  }
}

async function updateAlertSettings(req, res, next) {
  try {
    const mt5Health = require('../services/mt5Health');
    const settings = await mt5Health.getAlertSettings();
    const updates = { updatedBy: req.user.id };
    if (req.body.emailEnabled !== undefined) updates.emailEnabled = Boolean(req.body.emailEnabled);
    if (req.body.emails !== undefined) {
      if (!Array.isArray(req.body.emails)) return res.status(400).json({ success: false, message: 'emails must be a list.' });
      const emails = [...new Set(req.body.emails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
      const bad = emails.find((e) => !EMAIL_RE.test(e) || e.length > 254);
      if (bad) return res.status(400).json({ success: false, message: `"${bad}" is not a valid email address.` });
      if (emails.length > 20) return res.status(400).json({ success: false, message: 'Add at most 20 alert emails.' });
      updates.emails = emails;
    }
    await settings.update(updates);
    await addLog(null, 'alerts_updated', req, { emailEnabled: settings.emailEnabled, emails: settings.emails.length });
    return res.status(200).json({ success: true, message: 'Alert settings saved.', data: await alertSettingsView() });
  } catch (error) {
    next(error);
  }
}

async function sendTestAlert(req, res, next) {
  try {
    const { sent, recipients } = await require('../services/mt5Health').sendTestAlert();
    if (!recipients.length) return res.status(400).json({ success: false, message: 'There is no one to email. Add an alert email first.' });
    if (!sent) return res.status(502).json({ success: false, message: 'The email could not be sent. Check the SMTP settings in .env.' });
    return res.status(200).json({ success: true, message: `Test alert sent to ${recipients.join(', ')}.`, data: { recipients } });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getHealth,
  checkHealth,
  updateAlertSettings,
  sendTestAlert,
  listServers,
  listLogs,
  createServer,
  updateServer,
  testConnection,
  activateServer,
  deleteServer,
  seedMt5ServerFromEnv
};
