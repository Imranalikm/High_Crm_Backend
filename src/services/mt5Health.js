/**
 * MT5 connection health: is the gateway API login working, and is the MT5 manager login working?
 *
 * Signals:
 *   - every live getToken / connectManager call reports success or failure (utils/tokenFetch.js)
 *   - the live feed reporting "MT5 disconnected" (services/mt5Stream.js)
 *   - a background probe: every 5 min while healthy, every 1 min while something is down
 *
 * A failure from a live call is only a suspicion: it triggers an immediate probe (with timeouts),
 * and only a failed probe marks the component down. That keeps one network blip from alerting.
 *
 * On down / recovered:
 *   - history entry in mt5_server_logs (shown on Settings → MT5 servers)
 *   - in-app notification for every admin + "new_notification" (type mt5_alert) to admin_room
 *   - email to the alert recipients (Mt5AlertSetting; empty list = every Super Admin)
 *   - "mt5:health" snapshot to admin_room (drives the red banner + alarm sound in the admin UI)
 */
const mt5Config = require('../utils/mt5Config');

const COMPONENTS = ['api', 'manager'];
const NAMES = { api: 'MT5 gateway API', manager: 'MT5 manager login' };
const PROBE_OK_MS = 5 * 60 * 1000;
const PROBE_DOWN_MS = 60 * 1000;
const FIRST_PROBE_MS = 15 * 1000;
const CONFIRM_GAP_MS = 60 * 1000;     // at most one "confirm a suspicion" probe per minute
const EMAIL_REPEAT_MS = 30 * 60 * 1000; // a flapping component emails at most once per 30 min

const blank = () => ({ status: 'unknown', since: null, lastOkAt: null, lastFailAt: null, lastError: null });
let state = { api: blank(), manager: blank() };
let server = { id: null, label: null, address: null };
let checkedAt = null;
let probing = null;
let lastConfirmAt = 0;
let timer = null;
let started = false;
const lastDownEmailAt = { api: 0, manager: 0 };
const emailedIncident = { api: null, manager: null }; // `since` of the incident we emailed "down" for

const lazy = {
  io: () => { try { return require('../config/socket').getIo(); } catch { return null; } },
  models: () => require('../models'),
  tokenFetch: () => require('../utils/tokenFetch'),
  email: () => require('../utils/email.helper'),
};

/** Turn axios / network errors into one readable line (never includes passwords). */
function describeError(err) {
  const e = err?.cause || err;
  if (!e) return 'Unknown error';
  if (e.response) {
    const body = typeof e.response.data === 'string' ? e.response.data : JSON.stringify(e.response.data || '');
    return `HTTP ${e.response.status}${body && body !== '""' ? `: ${body.slice(0, 200)}` : ''}`;
  }
  let host = '';
  try { host = e.config?.url ? new URL(e.config.url).host : ''; } catch { /* not a URL */ }
  const at = host ? ` (${host})` : '';
  if (e.code === 'ECONNABORTED' || /timeout/i.test(e.message || '')) return `No response, timed out${at}`;
  if (e.code === 'ECONNREFUSED') return `Connection refused${at}`;
  if (e.code === 'ENOTFOUND') return `Host not found${at}`;
  if (e.code) return `${e.code}${at}`;
  return String(e.message || e).slice(0, 300);
}

function formatDuration(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'less than a minute';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${h} hour${h === 1 ? '' : 's'}${rest ? ` ${rest} min` : ''}`;
}

function snapshot() {
  return {
    components: JSON.parse(JSON.stringify(state)),
    server: { ...server },
    checkedAt,
    probing: Boolean(probing),
  };
}

function broadcast() {
  const io = lazy.io();
  if (io) io.to('admin_room').emit('mt5:health', snapshot());
}

/* ── Alert settings / recipients ── */
async function getAlertSettings() {
  const { Mt5AlertSetting } = lazy.models();
  const [row] = await Mt5AlertSetting.findOrCreate({ where: { id: 1 }, defaults: { id: 1, emailEnabled: true, emails: [] } });
  return row;
}

async function superAdminEmails() {
  const { User, Role } = lazy.models();
  const users = await User.findAll({
    attributes: ['email'],
    include: [{ model: Role, as: 'role', where: { key: 'super_admin' }, attributes: [] }],
  });
  return users.map((u) => u.email).filter(Boolean);
}

/** Who gets alert emails right now: the saved list, or every Super Admin if it is empty. */
async function alertRecipients(settings) {
  const s = settings || await getAlertSettings();
  const list = Array.isArray(s.emails) ? s.emails.filter(Boolean) : [];
  return list.length ? list : superAdminEmails();
}

/* ── Alerts ── */
async function notifyAdmins(title, message, severity) {
  try {
    const { User, Role, AppNotification } = lazy.models();
    const admins = await User.findAll({
      attributes: ['id'],
      include: [{ model: Role, as: 'role', where: { type: 'admin' }, attributes: [] }],
    });
    if (admins.length) {
      await AppNotification.bulkCreate(admins.map((a) => ({ userId: a.id, title, message, type: 'mt5_alert', isRead: false })));
    }
    const io = lazy.io();
    if (io) io.to('admin_room').emit('new_notification', { title, message, type: 'mt5_alert', severity, createdAt: new Date() });
  } catch (err) {
    console.warn('[MT5 Health] in-app notification failed:', err.message);
  }
}

async function addLog(action, details) {
  try {
    const { Mt5ServerLog } = lazy.models();
    await Mt5ServerLog.create({ serverId: server.id, serverLabel: server.label, action, details, userId: null, userName: 'System' });
  } catch (err) {
    console.warn('[MT5 Health] history entry failed:', err.message);
  }
}

async function sendEmail(kind, component, extra = {}) {
  try {
    const settings = await getAlertSettings();
    if (!settings.emailEnabled) return false;
    const to = await alertRecipients(settings);
    return lazy.email().sendMt5AlertEmail(to, {
      kind,
      component,
      serverLabel: server.label || '(not set)',
      address: component === 'api' ? server.address : server.serverIp,
      ...extra,
    });
  } catch (err) {
    console.warn('[MT5 Health] alert email failed:', err.message);
    return false;
  }
}

async function onDown(component) {
  const s = state[component];
  const name = NAMES[component];
  console.error(`[MT5 Health] ${name} is DOWN: ${s.lastError}`);
  await addLog('connection_lost', { component, error: s.lastError });
  await notifyAdmins(
    `${name} is failing`,
    component === 'manager'
      ? `The gateway can't log in to MT5 (${server.label || 'active server'}). Deposits, withdrawals and new accounts will fail. ${s.lastError}`
      : `The CRM can't log in to the MT5 gateway (${server.label || 'active server'}). All MT5 operations will fail. ${s.lastError}`,
    'critical'
  );
  if (Date.now() - lastDownEmailAt[component] >= EMAIL_REPEAT_MS) {
    lastDownEmailAt[component] = Date.now();
    emailedIncident[component] = s.since;
    sendEmail('down', component, { error: s.lastError, since: new Date(s.since) });
  }
}

async function onRecovered(component, downForMs) {
  const name = NAMES[component];
  const downFor = formatDuration(downForMs);
  console.log(`[MT5 Health] ${name} recovered after ${downFor}`);
  await addLog('connection_restored', { component, downForMs });
  await notifyAdmins(`${name} is working again`, `Recovered after ${downFor} on ${server.label || 'the active server'}.`, 'info');
  if (emailedIncident[component]) {
    emailedIncident[component] = null;
    sendEmail('recovered', component, { downFor });
  }
}

/* ── State changes ── */
function markOk(component) {
  const s = state[component];
  const now = Date.now();
  s.lastOkAt = now;
  if (s.status === 'ok') return;
  const wasDown = s.status === 'down';
  const downForMs = wasDown ? now - s.since : 0;
  s.status = 'ok';
  s.since = now;
  broadcast();
  if (wasDown) onRecovered(component, downForMs);
}

function markDown(component, error) {
  const s = state[component];
  const now = Date.now();
  s.lastFailAt = now;
  s.lastError = error;
  if (s.status === 'down') return;
  s.status = 'down';
  s.since = now;
  broadcast();
  onDown(component);
}

/* ── Probe ── */
async function runProbe() {
  const { getToken, connectManager } = lazy.tokenFetch();
  let cfg;
  try {
    cfg = await mt5Config.getMt5Config();
    server = { id: cfg.serverId, label: cfg.label, address: cfg.baseUrl, serverIp: cfg.serverIp };
  } catch (err) {
    markDown('api', describeError(err)); // e.g. saved passwords can't be decrypted
    return;
  }
  if (!cfg.baseUrl) {
    markDown('api', 'No gateway API URL is configured.');
    return;
  }

  let token;
  try {
    token = await getToken(cfg); // explicit config: has timeouts, doesn't re-report to us
    if (!token || typeof token !== 'string') throw new Error('Gateway did not return a token');
    markOk('api');
  } catch (err) {
    markDown('api', describeError(err));
    return; // can't check the manager without a token
  }

  try {
    await connectManager(token, cfg);
    markOk('manager');
  } catch (err) {
    markDown('manager', describeError(err));
  }
}

/** Run a probe now (shared if one is already running). */
function probe() {
  if (!probing) {
    probing = runProbe()
      .catch((err) => console.warn('[MT5 Health] probe crashed:', err.message))
      .finally(() => {
        probing = null;
        checkedAt = Date.now();
        broadcast();
        schedule();
      });
    broadcast();
  }
  return probing;
}

function schedule() {
  if (!started) return;
  clearTimeout(timer);
  const anyDown = COMPONENTS.some((c) => state[c].status === 'down');
  timer = setTimeout(probe, anyDown ? PROBE_DOWN_MS : PROBE_OK_MS);
  timer.unref?.();
}

/**
 * Called by live MT5 calls. Success is trusted straight away; a failure starts a confirming probe.
 * @param {'api'|'manager'} component
 */
function report(component, ok, err) {
  if (!started || !COMPONENTS.includes(component)) return;
  if (ok) {
    markOk(component);
    return;
  }
  const s = state[component];
  if (s.status === 'down') {
    s.lastFailAt = Date.now();
    s.lastError = describeError(err);
    return;
  }
  if (Date.now() - lastConfirmAt < CONFIRM_GAP_MS) return;
  lastConfirmAt = Date.now();
  console.warn(`[MT5 Health] ${NAMES[component]} call failed (${describeError(err)}), confirming…`);
  probe();
}

function start() {
  if (started) return;
  started = true;
  timer = setTimeout(probe, FIRST_PROBE_MS);
  timer.unref?.();

  // Switching servers starts a fresh picture for the new server
  mt5Config.events.on('change', () => {
    state = { api: blank(), manager: blank() };
    emailedIncident.api = null;
    emailedIncident.manager = null;
    broadcast();
    probe();
  });
}

/** Email a sample alert to the current recipients. Returns { sent, recipients }. */
async function sendTestAlert() {
  const settings = await getAlertSettings();
  const recipients = await alertRecipients(settings);
  if (!recipients.length) return { sent: false, recipients };
  const sent = await lazy.email().sendMt5AlertEmail(recipients, {
    kind: 'test',
    component: 'manager',
    serverLabel: server.label || '(not set)',
    address: server.address,
  });
  return { sent, recipients };
}

module.exports = {
  start,
  report,
  probe,
  snapshot,
  getAlertSettings,
  alertRecipients,
  superAdminEmails,
  sendTestAlert,
  describeError,
};
