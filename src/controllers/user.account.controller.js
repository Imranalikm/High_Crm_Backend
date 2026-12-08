/**
 * "My Account" data for the signed-in client: profile + preferences, overview, activity, password.
 * Everything is read from / saved to the database; nothing here is placeholder data.
 */
const { Op, fn, col, literal } = require('sequelize');
const {
  User, UserPreference, Kyc, Mt5Account, Deposit, Withdrawal, BalanceOperation,
} = require('../models');
const mt5Stream = require('../services/mt5Stream');
const { OPERATION_TYPES } = require('./balanceOperation.controller');

const NOTIFICATION_KEYS = [
  'emailLogin', 'emailSecurity', 'emailTickets', 'emailMarketing',
  'platformMaint', 'platformAnnounce', 'platformReport',
  'tradeExecution', 'tradeMargin', 'dailyDigest',
];
const NOTIFICATION_DEFAULTS = {
  emailLogin: true, emailSecurity: true, emailTickets: true, emailMarketing: false,
  platformMaint: true, platformAnnounce: false, platformReport: true,
  tradeExecution: true, tradeMargin: true, dailyDigest: false,
};
const LANGUAGES = ['en', 'hi', 'ar', 'es', 'fr', 'de', 'pt', 'ru', 'zh', 'ur', 'ml', 'ta'];

const num = (v) => Number(v) || 0;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const clean = (v, max) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};

/** Real, provisioned accounts of this user (no PENDING-/failed rows). */
const ownAccounts = (userId) => Mt5Account.findAll({
  where: { userId, status: 'LIVE', accountid: { [Op.notLike]: 'PENDING-%' } },
  order: [['createdAt', 'ASC']],
});

const accountView = (acc) => {
  const o = mt5Stream.withLive(acc.toJSON());
  return {
    login: String(o.accountid),
    groupName: o.groupName,
    accountType: o.accountType || 'LIVE',
    leverage: o.leverage,
    balance: num(o.balance),
    equity: o.isLive ? num(o.equity) : num(o.balance),
    credit: num(o.credit),
    margin: num(o.margin),
    marginFree: o.isLive ? num(o.marginFree) : num(o.balance),
    marginLevel: num(o.marginLevel),
    floating: num(o.floating ?? o.profit),
    isLive: !!o.isLive,
    createdAt: o.createdAt,
  };
};

const prefsView = (user, prefs, kyc) => {
  const p = prefs ? prefs.toJSON() : {};
  return {
    profile: {
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      country: user.country || '',
      displayName: p.displayName || '',
      secondaryEmail: p.secondaryEmail || '',
      street: p.street || '',
      city: p.city || '',
      state: p.state || '',
      zipCode: p.zipCode || '',
      memberSince: user.createdAt,
    },
    // Address on the verified KYC record, shown for reference
    kycAddress: kyc ? {
      street: kyc.streetAddress || '', city: kyc.city || '', zipCode: kyc.postalCode || '', country: kyc.country || '',
    } : null,
    settings: {
      timezone: p.timezone || '',
      language: p.language || 'en',
      notifications: { ...NOTIFICATION_DEFAULTS, ...(p.notifications || {}) },
    },
  };
};

/** GET /panel/preferences */
async function getPreferences(req, res, next) {
  try {
    const [user, prefs, kyc] = await Promise.all([
      User.findByPk(req.user.id),
      UserPreference.findOne({ where: { userId: req.user.id } }),
      Kyc.findOne({ where: { userId: req.user.id }, order: [['createdAt', 'DESC']] }),
    ]);
    return res.json({ success: true, data: prefsView(user, prefs, kyc?.status === 'approved' ? kyc : null) });
  } catch (err) { next(err); }
}

/** PUT /panel/preferences  { phone?, country?, displayName?, secondaryEmail?, street?, city?, state?, zipCode?, timezone?, language?, notifications? } */
async function updatePreferences(req, res, next) {
  try {
    const b = req.body || {};
    const userUpdates = {};
    const prefUpdates = {};

    if (b.name !== undefined) {
      const name = clean(b.name, 120);
      if (!name) return res.status(400).json({ success: false, message: 'Name cannot be empty.' });
      userUpdates.name = name;
    }
    if (b.phone !== undefined) userUpdates.phone = clean(b.phone, 30);
    if (b.country !== undefined) userUpdates.country = clean(b.country, 80);

    if (b.secondaryEmail !== undefined) {
      const e = clean(b.secondaryEmail, 120);
      if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
        return res.status(400).json({ success: false, message: 'Enter a valid secondary email address.' });
      }
      prefUpdates.secondaryEmail = e;
    }
    [['displayName', 60], ['street', 160], ['city', 80], ['state', 80], ['zipCode', 20], ['timezone', 40]].forEach(([k, max]) => {
      if (b[k] !== undefined) prefUpdates[k] = clean(b[k], max);
    });
    if (b.language !== undefined) {
      if (!LANGUAGES.includes(b.language)) return res.status(400).json({ success: false, message: 'Unsupported language.' });
      prefUpdates.language = b.language;
    }

    const [user, existing] = await Promise.all([
      User.findByPk(req.user.id),
      UserPreference.findOne({ where: { userId: req.user.id } }),
    ]);

    if (b.notifications !== undefined) {
      if (!b.notifications || typeof b.notifications !== 'object') {
        return res.status(400).json({ success: false, message: 'Invalid notification settings.' });
      }
      const merged = { ...NOTIFICATION_DEFAULTS, ...(existing?.notifications || {}) };
      NOTIFICATION_KEYS.forEach((k) => { if (typeof b.notifications[k] === 'boolean') merged[k] = b.notifications[k]; });
      prefUpdates.notifications = merged;
    }

    if (Object.keys(userUpdates).length) await user.update({ ...userUpdates, updatedBy: req.user.id });
    let prefs = existing;
    if (Object.keys(prefUpdates).length) {
      prefs = existing ? await existing.update(prefUpdates) : await UserPreference.create({ userId: req.user.id, ...prefUpdates });
    }

    const kyc = await Kyc.findOne({ where: { userId: req.user.id, status: 'approved' }, order: [['createdAt', 'DESC']] });
    return res.json({ success: true, message: 'Saved.', data: prefsView(user, prefs, kyc) });
  } catch (err) { next(err); }
}

/** PUT /panel/password  { currentPassword, newPassword } */
async function changePassword(req, res, next) {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Current and new password are required.' });
    }
    if (String(newPassword).length < 8) {
      return res.status(400).json({ success: false, message: 'The new password must be at least 8 characters.' });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({ success: false, message: 'The new password must be different from the current one.' });
    }
    const user = await User.findByPk(req.user.id);
    if (!(await user.comparePassword(currentPassword))) {
      return res.status(400).json({ success: false, message: 'Current password is incorrect.' });
    }
    user.password = newPassword; // hashed by the model hook
    await user.save();
    return res.json({ success: true, message: 'Password updated.' });
  } catch (err) { next(err); }
}

/** GET /panel/overview: balances, accounts, KYC and finance totals for the signed-in client */
async function getOverview(req, res, next) {
  try {
    const userId = req.user.id;
    const [user, accountRows, kyc, depTotals, wdTotals, monthlyDeposits, monthlyWithdrawals, pendingOps, pref] = await Promise.all([
      User.findByPk(userId, { attributes: ['id', 'name', 'email', 'country', 'wallet_balance', 'createdAt'] }),
      ownAccounts(userId),
      Kyc.findOne({ where: { userId }, order: [['createdAt', 'DESC']], attributes: ['status', 'rejectionReason', 'reviewedAt'] }),
      Deposit.findAll({ where: { createdFor: userId }, attributes: ['status', [fn('SUM', col('amount')), 'total'], [fn('COUNT', col('id')), 'count']], group: ['status'], raw: true }),
      Withdrawal.findAll({ where: { createdFor: userId }, attributes: ['status', [fn('SUM', col('amount')), 'total'], [fn('COUNT', col('id')), 'count']], group: ['status'], raw: true }),
      Deposit.findAll({
        where: { createdFor: userId, status: 'approved', createdAt: { [Op.gte]: literal("NOW() - INTERVAL '6 months'") } },
        attributes: [[fn('to_char', fn('date_trunc', 'month', col('createdAt')), 'YYYY-MM'), 'month'], [fn('SUM', col('amount')), 'total']],
        group: [literal('1')], order: [[literal('1'), 'ASC']], raw: true,
      }),
      Withdrawal.findAll({
        where: { createdFor: userId, status: 'approved', createdAt: { [Op.gte]: literal("NOW() - INTERVAL '6 months'") } },
        attributes: [[fn('to_char', fn('date_trunc', 'month', col('createdAt')), 'YYYY-MM'), 'month'], [fn('SUM', col('amount')), 'total']],
        group: [literal('1')], order: [[literal('1'), 'ASC']], raw: true,
      }),
      BalanceOperation.count({ where: { userId, status: 'completed' } }),
      UserPreference.findOne({ where: { userId }, attributes: ['primaryLogin'] }),
    ]);

    const accounts = accountRows.map(accountView);
    const live = accounts.filter((a) => a.accountType !== 'DEMO');
    const sum = (list, k) => round2(list.reduce((s, a) => s + a[k], 0));

    const totalsOf = (rows) => {
      const by = Object.fromEntries(rows.map((r) => [r.status, { total: round2(num(r.total)), count: num(r.count) }]));
      const get = (s) => by[s] || { total: 0, count: 0 };
      return { approved: get('approved'), pending: get('pending'), rejected: get('rejected') };
    };

    const logins = accounts.map((a) => a.login);
    const openPositions = mt5Stream.positionsForLogins(logins);
    const wallet = round2(num(user.wallet_balance));
    // Chosen primary if the client still owns it, otherwise the first live account, else the first account
    const primaryLogin = (accounts.find((a) => a.login === pref?.primaryLogin)
      || live[0] || accounts[0])?.login || null;

    // Last 6 calendar months, filled with 0 where there was nothing
    const months = [];
    const now = new Date();
    for (let i = 5; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    const series = (rows) => Object.fromEntries(rows.map((r) => [r.month, round2(num(r.total))]));
    const dep = series(monthlyDeposits);
    const wd = series(monthlyWithdrawals);

    return res.json({
      success: true,
      data: {
        user: { name: user.name, email: user.email, country: user.country, memberSince: user.createdAt },
        kyc: kyc ? { status: kyc.status, rejectionReason: kyc.rejectionReason, reviewedAt: kyc.reviewedAt } : { status: 'not_submitted' },
        balances: {
          wallet,
          mt5Balance: sum(live, 'balance'),
          mt5Equity: sum(live, 'equity'),
          floating: sum(live, 'floating'),
          portfolio: round2(wallet + sum(live, 'balance')),
        },
        accounts,
        primaryLogin,
        primaryIsDefault: !accounts.some((a) => a.login === pref?.primaryLogin),
        trading: {
          openPositions: openPositions.length,
          floatingProfit: round2(openPositions.reduce((s, p) => s + num(p.profit), 0)),
          liveFeed: mt5Stream.positionsLive(),
        },
        finance: {
          deposits: totalsOf(depTotals),
          withdrawals: totalsOf(wdTotals),
          balanceOperations: pendingOps,
          monthly: months.map((m) => ({ month: m, deposits: dep[m] || 0, withdrawals: wd[m] || 0 })),
        },
      },
    });
  } catch (err) { next(err); }
}

/** GET /panel/activity: the client's own account events, newest first */
async function getActivity(req, res, next) {
  try {
    const userId = req.user.id;
    const limit = Math.min(Number(req.query.limit) || 100, 300);
    const [deposits, withdrawals, ops, kycs] = await Promise.all([
      Deposit.findAll({ where: { createdFor: userId }, order: [['updatedAt', 'DESC']], limit }),
      Withdrawal.findAll({ where: { createdFor: userId }, order: [['updatedAt', 'DESC']], limit }),
      BalanceOperation.findAll({ where: { userId, status: 'completed' }, order: [['createdAt', 'DESC']], limit }),
      Kyc.findAll({ where: { userId }, order: [['updatedAt', 'DESC']], limit: 10 }),
    ]);

    const usd = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const events = [];
    deposits.forEach((d) => events.push({
      id: `dep-${d.id}`, category: 'Deposit', status: d.status, at: d.updatedAt,
      title: `Deposit ${d.status}`, detail: `${usd(d.amount)} to MT5 ${d.accountId}${d.currency === 'INR' && d.originalAmount ? ` (paid ₹${Number(d.originalAmount).toLocaleString('en-IN')})` : ''}`,
    }));
    withdrawals.forEach((w) => events.push({
      id: `wd-${w.id}`, category: 'Withdrawal', status: w.status, at: w.updatedAt,
      title: `Withdrawal ${w.status}`, detail: `${usd(w.amount)} from MT5 ${w.accountId}`,
    }));
    ops.forEach((o) => events.push({
      id: `op-${o.id}`, category: 'Balance', status: 'completed', at: o.createdAt,
      title: OPERATION_TYPES[o.type] || 'Balance operation', detail: `${usd(o.amount)} on MT5 ${o.accountId}${o.comment ? ` · ${o.comment}` : ''}`,
    }));
    kycs.forEach((k) => events.push({
      id: `kyc-${k.id}`, category: 'KYC', status: k.status, at: k.updatedAt,
      title: `Identity verification ${k.status}`, detail: k.rejectionReason || '',
    }));

    events.sort((a, b) => new Date(b.at) - new Date(a.at));
    return res.json({ success: true, data: events.slice(0, limit) });
  } catch (err) { next(err); }
}

/** PUT /panel/primary-account  { login } */
async function setPrimaryAccount(req, res, next) {
  try {
    const login = String(req.body?.login || '').trim();
    if (!login) return res.status(400).json({ success: false, message: 'Choose an account.' });
    const owned = (await ownAccounts(req.user.id)).some((a) => String(a.accountid) === login);
    if (!owned) return res.status(404).json({ success: false, message: 'Account not found.' });
    const existing = await UserPreference.findOne({ where: { userId: req.user.id } });
    if (existing) await existing.update({ primaryLogin: login });
    else await UserPreference.create({ userId: req.user.id, primaryLogin: login });
    return res.json({ success: true, message: 'Primary account updated.', data: { primaryLogin: login } });
  } catch (err) { next(err); }
}

module.exports = { setPrimaryAccount, getPreferences, updatePreferences, changePassword, getOverview, getActivity, ownAccounts, accountView };
