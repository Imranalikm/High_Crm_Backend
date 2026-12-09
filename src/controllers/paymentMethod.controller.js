const fs = require('fs');
const path = require('path');
const { PaymentMethod, PaymentMethodSetting, sequelize } = require('../models');
const { paymentQrUploadDir } = require('../config/upload');
const fx = require('../services/fxRate');

const TYPES = ['bank', 'upi', 'usdt'];
const REGIONS = ['IN', 'INTL'];
const USDT_NETWORKS = ['TRC20', 'ERC20', 'BEP20'];
const TYPE_SETTING_KEY = { bank: 'bankEnabled', upi: 'upiEnabled', usdt: 'usdtEnabled' };

// Allowed detail keys per type (anything else sent by the client is dropped)
const DETAIL_KEYS = {
  bank: ['accountName', 'bankName', 'accountNumber', 'ifsc', 'iban', 'swift', 'accountType', 'currency', 'bankCountry', 'branch'],
  upi: ['upiId', 'payeeName'],
  usdt: ['network', 'walletAddress']
};

// Labels shown to clients for bank fields, in display order
const BANK_FIELD_LABELS = [
  ['accountName', 'Account Name'],
  ['bankName', 'Bank Name'],
  ['accountNumber', 'Account Number'],
  ['ifsc', 'IFSC Code'],
  ['iban', 'IBAN'],
  ['swift', 'SWIFT / BIC'],
  ['accountType', 'Account Type'],
  ['currency', 'Currency'],
  ['bankCountry', 'Bank Country'],
  ['branch', 'Branch']
];

const NETWORK_LABELS = { TRC20: 'Tron (TRC20)', ERC20: 'Ethereum (ERC20)', BEP20: 'BNB Smart Chain (BEP20)' };

/* ────────────────────────────────────────────────────────────
   Helpers
   ─────────────────────────────────────────────────────────── */

async function getSettingsRecord() {
  let settings = await PaymentMethodSetting.findByPk(1);
  if (!settings) settings = await PaymentMethodSetting.create({ id: 1 });
  return settings;
}

function qrPathFromFile(file) {
  return file ? `/uploads/payment-qr/${file.filename}` : null;
}

// Remove a stored QR image from disk (ignores missing files and anything outside the QR folder)
function deleteQrFile(qrImage) {
  if (!qrImage || !qrImage.startsWith('/uploads/payment-qr/')) return;
  const filePath = path.join(paymentQrUploadDir, path.basename(qrImage));
  fs.promises.unlink(filePath).catch(() => {});
}

function parseDetails(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return {};
}

function parseBool(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

/**
 * Validate and normalise an admin payload for one payment method.
 * Returns { error } or { values }.
 */
function validatePayload(body, existing) {
  const type = existing ? existing.type : String(body.type || '').toLowerCase();
  if (!TYPES.includes(type)) return { error: 'Type must be bank, upi or usdt.' };

  const rawDetails = parseDetails(body.details);
  if (rawDetails === null) return { error: 'Details are not valid JSON.' };

  const details = {};
  DETAIL_KEYS[type].forEach((key) => {
    const source = rawDetails[key] !== undefined ? rawDetails[key] : existing?.details?.[key];
    if (source !== undefined && source !== null) {
      const value = String(source).trim();
      if (value) details[key] = value;
    }
  });

  const label = String(body.label ?? existing?.label ?? '').trim();
  if (!label) return { error: 'Display name is required.' };
  if (label.length > 100) return { error: 'Display name must be 100 characters or fewer.' };

  let region = null;
  if (type === 'bank') {
    region = String(body.region ?? existing?.region ?? '').toUpperCase();
    if (!REGIONS.includes(region)) return { error: 'Choose India or International for a bank account.' };
    if (!details.accountName) return { error: 'Account name is required.' };
    if (!details.bankName) return { error: 'Bank name is required.' };
    if (!details.accountNumber && !details.iban) return { error: 'Enter an account number or an IBAN.' };
    if (region === 'IN' && details.accountNumber && !details.ifsc) return { error: 'IFSC code is required for Indian bank accounts.' };
    if (details.ifsc) {
      details.ifsc = details.ifsc.toUpperCase();
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(details.ifsc)) return { error: 'IFSC code must look like ABCD0123456.' };
    }
    if (details.iban) details.iban = details.iban.replace(/\s+/g, '').toUpperCase();
    if (details.swift) details.swift = details.swift.toUpperCase();
    if (details.currency) details.currency = details.currency.toUpperCase();
  }

  if (type === 'upi') {
    if (!details.upiId) return { error: 'UPI ID is required.' };
    if (!/^[\w.-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,63}$/.test(details.upiId)) {
      return { error: 'UPI ID must look like name@bank.' };
    }
  }

  if (type === 'usdt') {
    details.network = String(details.network || '').toUpperCase();
    if (!USDT_NETWORKS.includes(details.network)) return { error: 'Network must be TRC20, ERC20 or BEP20.' };
    if (!details.walletAddress) return { error: 'Wallet address is required.' };
    const address = details.walletAddress;
    if (details.network === 'TRC20' && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) {
      return { error: 'A TRC20 address starts with "T" and is 34 characters long.' };
    }
    if (details.network !== 'TRC20' && !/^0x[a-fA-F0-9]{40}$/.test(address)) {
      return { error: `A ${details.network} address starts with "0x" followed by 40 hex characters.` };
    }
  }

  const values = { type, region, label, details };
  if (body.enabled !== undefined) values.enabled = parseBool(body.enabled);
  return { values };
}

/**
 * The shape the client deposit page renders for one method.
 */
function toClientView(method) {
  const d = method.details || {};
  const base = { id: method.id, type: method.type, label: method.label, qrImage: method.qrImage || null };

  if (method.type === 'bank') {
    return {
      ...base,
      region: method.region,
      currency: d.currency || (method.region === 'IN' ? 'INR' : 'USD'),
      fields: BANK_FIELD_LABELS.filter(([key]) => d[key]).map(([key, fieldLabel]) => ({ label: fieldLabel, value: d[key] }))
    };
  }
  if (method.type === 'upi') {
    return { ...base, upiId: d.upiId, payeeName: d.payeeName || '' };
  }
  return { ...base, network: d.network, networkLabel: NETWORK_LABELS[d.network] || d.network, walletAddress: d.walletAddress };
}

/**
 * Enabled methods for a client, grouped by type. Bank accounts are filtered to the client's region.
 */
async function getClientPaymentMethods(region) {
  const [settings, methods] = await Promise.all([
    getSettingsRecord(),
    PaymentMethod.findAll({ where: { enabled: true }, order: [['sortOrder', 'ASC'], ['id', 'ASC']] })
  ]);

  const result = { bank: [], upi: [], usdt: [] };
  methods.forEach((m) => {
    if (!settings[TYPE_SETTING_KEY[m.type]]) return;
    if (m.type === 'bank' && m.region !== region) return;
    result[m.type].push(toClientView(m));
  });
  return result;
}

/** INR per 1 USD currently set by the admin (0 = INR deposits off). */
async function getUsdInrRate() {
  return fx.getEffectiveRate();
}

// POST /payment-methods/refresh-rate: fetch the market rate now
async function refreshUsdInrRate(req, res) {
  try {
    const settings = await fx.refreshRate();
    return res.status(200).json({ success: true, data: { usdInrRate: Number(settings.usdInrRate) || 0, rateInfo: fx.describe(settings) } });
  } catch (error) {
    return res.status(502).json({ success: false, message: error.message });
  }
}

/**
 * Look up a method a client is allowed to pay into right now (enabled, type switched on, right region).
 */
async function findClientPaymentMethod(id, type, region) {
  const methods = await getClientPaymentMethods(region);
  return (methods[type] || []).find((m) => String(m.id) === String(id)) || null;
}

/**
 * First run only: copy the accounts that used to be hardcoded in config/paymentDetails.js.
 * The settings row doubles as the "already seeded" marker, so admins can delete every method
 * without them coming back on restart.
 */
async function seedDefaultPaymentMethods() {
  const existing = await PaymentMethodSetting.findByPk(1);
  if (existing) return;

  await PaymentMethodSetting.create({ id: 1 });
  if ((await PaymentMethod.count()) > 0) return;

  const seededQr = (filename) =>
    fs.existsSync(path.join(paymentQrUploadDir, filename)) ? `/uploads/payment-qr/${filename}` : null;

  await PaymentMethod.bulkCreate([
    {
      type: 'bank', region: 'IN', label: 'IDFC FIRST Bank (INR)', sortOrder: 1,
      details: {
        accountName: 'Spectron', bankName: 'IDFC FIRST Bank', accountNumber: '78657025214',
        ifsc: 'IDFB0080195', branch: 'Langford Road Branch', currency: 'INR'
      }
    },
    {
      type: 'bank', region: 'INTL', label: 'ADIB (USD)', sortOrder: 1,
      details: {
        accountName: 'ENAFTO', bankName: 'Abu Dhabi Islamic Bank (ADIB)', accountType: 'Current Account',
        currency: 'USD', iban: 'AE420500000000019703022', bankCountry: 'United Arab Emirates',
        branch: 'Deira Branch, Dubai, UAE'
      }
    },
    {
      type: 'upi', label: 'Spectron UPI', sortOrder: 1, qrImage: seededQr('seed_upi_qr.jpg'),
      details: { upiId: 'spectronreseach@idfcbank', payeeName: 'SPECTRON RESEARCH PRIVATE LIMITED' }
    },
    {
      type: 'usdt', label: 'USDT TRC20 Wallet', sortOrder: 1, qrImage: seededQr('seed_usdt_trc20_qr.jpg'),
      details: { network: 'TRC20', walletAddress: 'TP8eMW4tQriV3wS9ZRWQuasgLk3V64t89G' }
    }
  ]);
  console.log('[Payment Methods] Seeded default company payment accounts.');
}

/* ────────────────────────────────────────────────────────────
   Admin endpoints
   ─────────────────────────────────────────────────────────── */

async function listPaymentMethods(req, res, next) {
  try {
    const [settings, methods] = await Promise.all([
      getSettingsRecord(),
      PaymentMethod.findAll({ order: [['type', 'ASC'], ['sortOrder', 'ASC'], ['id', 'ASC']] })
    ]);
    return res.status(200).json({
      success: true,
      data: {
        settings: { bank: settings.bankEnabled, upi: settings.upiEnabled, usdt: settings.usdtEnabled },
        usdInrRate: Number(settings.usdInrRate) || 0,
        rateInfo: fx.describe(settings),
        methods
      }
    });
  } catch (error) {
    next(error);
  }
}

async function createPaymentMethod(req, res, next) {
  try {
    const { error, values } = validatePayload(req.body, null);
    if (error) {
      if (req.file) deleteQrFile(qrPathFromFile(req.file));
      return res.status(400).json({ success: false, message: error });
    }

    const maxOrder = (await PaymentMethod.max('sortOrder', { where: { type: values.type } })) || 0;
    const method = await PaymentMethod.create({
      ...values,
      enabled: values.enabled ?? true,
      sortOrder: maxOrder + 1,
      qrImage: qrPathFromFile(req.file),
      createdBy: req.user.id,
      updatedBy: req.user.id
    });

    return res.status(201).json({ success: true, message: 'Payment method added.', data: method });
  } catch (error) {
    if (req.file) deleteQrFile(qrPathFromFile(req.file));
    next(error);
  }
}

async function updatePaymentMethod(req, res, next) {
  try {
    const method = await PaymentMethod.findByPk(req.params.id);
    if (!method) {
      if (req.file) deleteQrFile(qrPathFromFile(req.file));
      return res.status(404).json({ success: false, message: 'Payment method not found.' });
    }

    const { error, values } = validatePayload(req.body, method);
    if (error) {
      if (req.file) deleteQrFile(qrPathFromFile(req.file));
      return res.status(400).json({ success: false, message: error });
    }

    const oldQr = method.qrImage;
    let qrImage = oldQr;
    if (req.file) qrImage = qrPathFromFile(req.file);
    else if (parseBool(req.body.removeQr)) qrImage = null;

    await method.update({ ...values, qrImage, updatedBy: req.user.id });
    if (oldQr && oldQr !== qrImage) deleteQrFile(oldQr);

    return res.status(200).json({ success: true, message: 'Payment method updated.', data: method });
  } catch (error) {
    if (req.file) deleteQrFile(qrPathFromFile(req.file));
    next(error);
  }
}

async function togglePaymentMethod(req, res, next) {
  try {
    const method = await PaymentMethod.findByPk(req.params.id);
    if (!method) return res.status(404).json({ success: false, message: 'Payment method not found.' });

    await method.update({ enabled: parseBool(req.body.enabled), updatedBy: req.user.id });
    return res.status(200).json({ success: true, data: method });
  } catch (error) {
    next(error);
  }
}

async function deletePaymentMethod(req, res, next) {
  try {
    const method = await PaymentMethod.findByPk(req.params.id);
    if (!method) return res.status(404).json({ success: false, message: 'Payment method not found.' });

    const qr = method.qrImage;
    await method.destroy();
    deleteQrFile(qr);
    return res.status(200).json({ success: true, message: 'Payment method deleted.' });
  } catch (error) {
    next(error);
  }
}

/**
 * Reorder one group of accounts: { ids: [3, 1, 7] } in display order.
 * A group is one type (and, for banks, one region), and the ids must be exactly that whole group.
 */
async function reorderPaymentMethods(req, res, next) {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : [];
    if (ids.length === 0 || ids.some((id) => !Number.isInteger(id)) || new Set(ids).size !== ids.length) {
      return res.status(400).json({ success: false, message: 'ids must be a list of unique payment method ids.' });
    }

    const first = await PaymentMethod.findByPk(ids[0]);
    if (!first) return res.status(404).json({ success: false, message: 'Payment method not found.' });

    const group = await PaymentMethod.findAll({
      where: first.type === 'bank' ? { type: 'bank', region: first.region } : { type: first.type },
      attributes: ['id']
    });
    const groupIds = new Set(group.map((m) => m.id));
    if (groupIds.size !== ids.length || ids.some((id) => !groupIds.has(id))) {
      return res.status(400).json({ success: false, message: 'The list changed since the page loaded. Please refresh and try again.' });
    }

    await sequelize.transaction(async (transaction) => {
      for (let i = 0; i < ids.length; i += 1) {
        await PaymentMethod.update({ sortOrder: i + 1, updatedBy: req.user.id }, { where: { id: ids[i] }, transaction });
      }
    });

    return res.status(200).json({ success: true, message: 'Order saved.' });
  } catch (error) {
    next(error);
  }
}

// Master on/off per type: { bank?: bool, upi?: bool, usdt?: bool }
async function updateTypeSettings(req, res, next) {
  try {
    const settings = await getSettingsRecord();
    const updates = { updatedBy: req.user.id };
    TYPES.forEach((type) => {
      if (req.body[type] !== undefined) updates[TYPE_SETTING_KEY[type]] = parseBool(req.body[type]);
    });
    if (req.body.usdInrMode !== undefined) {
      if (!['auto', 'manual'].includes(req.body.usdInrMode)) {
        return res.status(400).json({ success: false, message: 'Rate mode must be auto or manual.' });
      }
      updates.usdInrMode = req.body.usdInrMode;
    }
    if (req.body.usdInrMarginPct !== undefined) {
      const margin = Number(req.body.usdInrMarginPct);
      if (!Number.isFinite(margin) || margin < 0 || margin > 10) {
        return res.status(400).json({ success: false, message: 'Margin must be between 0 and 10 percent.' });
      }
      updates.usdInrMarginPct = Math.round(margin * 100) / 100;
    }
    if (req.body.usdInrRate !== undefined) {
      const rate = Number(req.body.usdInrRate);
      // manual rate; 0 switches INR deposits off
      if (!Number.isFinite(rate) || rate < 0 || (rate > 0 && (rate < 10 || rate > 1000))) {
        return res.status(400).json({ success: false, message: 'Enter a valid INR per 1 USD rate (or 0 to turn INR deposits off).' });
      }
      updates.usdInrRate = Math.round(rate * 10000) / 10000;
    }
    // In auto mode a manual rate is ignored: the rate always follows the market (+ margin)
    if ((updates.usdInrMode ?? settings.usdInrMode) === 'auto') delete updates.usdInrRate;
    await settings.update(updates);

    let warning;
    if (settings.usdInrMode === 'auto') {
      if (Number(settings.usdInrMarketRate) > 0) await fx.recomputeEffective(settings);
      if (updates.usdInrMode === 'auto' || !(Number(settings.usdInrMarketRate) > 0)) {
        try { await fx.refreshRate(); } catch (e) { warning = e.message; }
        await settings.reload();
      }
    }
    fx.publish(settings, { force: true });
    return res.status(200).json({
      success: true,
      warning,
      data: {
        bank: settings.bankEnabled, upi: settings.upiEnabled, usdt: settings.usdtEnabled,
        usdInrRate: Number(settings.usdInrRate) || 0,
        rateInfo: fx.describe(settings)
      }
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  listPaymentMethods,
  createPaymentMethod,
  updatePaymentMethod,
  togglePaymentMethod,
  deletePaymentMethod,
  reorderPaymentMethods,
  updateTypeSettings,
  getClientPaymentMethods,
  findClientPaymentMethod,
  getUsdInrRate,
  refreshUsdInrRate,
  seedDefaultPaymentMethods
};
