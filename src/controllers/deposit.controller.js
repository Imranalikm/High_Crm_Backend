const { Deposit, DepositAuditLog, Mt5Account, User, sequelize, CrmGroup } = require('../models');
const { mt5BalanceOperation, TXN } = require('../utils/mt5Balance');
const mt5Stream = require('../services/mt5Stream');
const { Op } = require('sequelize');
const geoip = require('geoip-lite');
const { emitFinanceUpdate } = require('../utils/financeEvents');
const { getClientPaymentMethods, findClientPaymentMethod, getUsdInrRate } = require('./paymentMethod.controller');

// Deposit page method id → payment method type
const DEPOSIT_TYPE_TO_METHOD = { bank: 'bank', upi: 'upi', crypto: 'usdt' };

const DEPOSIT_TYPES = ['bank', 'upi', 'crypto', 'cash', 'card', 'online'];
const MAX_DEPOSIT = 10000000;

const isAdminUser = (req) => req.user?.role?.type === 'admin';
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Real MT5 balance from the live feed; falls back to the CRM copy
const availableBalance = (mt5Account) => {
  const live = mt5Stream.liveBalance(mt5Account.accountid);
  return live !== null ? live : (parseFloat(mt5Account.balance) || 0);
};

const gatewayMessage = (err) => {
  const data = err.response?.data;
  if (typeof data === 'string') return data.slice(0, 200);
  if (data) return String(data.message || data.error || JSON.stringify(data)).slice(0, 200);
  return err.message;
};

/** Record what happened to a deposit (runs inside the caller's transaction). */
const audit = (depositId, action, { from, to, amount, actorId, note, details } = {}, transaction) =>
  DepositAuditLog.create({
    depositId, action, fromStatus: from || null, toStatus: to || null,
    amount: amount ?? null, actorId: actorId || null, note: note || null, details: details || null,
  }, { transaction });

/**
 * "First deposit" = the account has no approved deposit yet. Only then does the group's
 * minimum first deposit apply; later deposits have no minimum.
 * Returns an error message, or null when the amount is fine.
 */
async function checkMinFirstDeposit(mt5Account, usdAmount, transaction) {
  if (!mt5Account.groupName) return null;
  const group = await CrmGroup.findOne({ where: { name: mt5Account.groupName }, transaction });
  const min = Number(group?.minFirstDeposit) || 0;
  if (!min) return null;
  const approved = await Deposit.count({ where: { accountId: String(mt5Account.accountid), status: 'approved' }, transaction });
  if (approved > 0) return null;
  return usdAmount < min ? `The minimum first deposit for this account type is $${min}.` : null;
}

const INDIA_NAMES = ['in', 'ind', 'india'];

/**
 * Decide which company bank account a client should see.
 * IP country first; if that can't be resolved, the country on the client's profile;
 * otherwise the international account.
 */
function resolveBankRegion(req) {
  const ip = (req.ip || '').replace(/^::ffff:/, '');
  const geo = ip ? geoip.lookup(ip) : null;
  if (geo && geo.country) {
    return { region: geo.country === 'IN' ? 'IN' : 'INTL', country: geo.country, source: 'ip' };
  }

  const profileCountry = (req.user?.country || '').trim();
  if (profileCountry) {
    return {
      region: INDIA_NAMES.includes(profileCountry.toLowerCase()) ? 'IN' : 'INTL',
      country: profileCountry,
      source: 'profile'
    };
  }

  return { region: 'INTL', country: null, source: 'default' };
}

/* ────────────────────────────────────────────────────────────
   PAYMENT DETAILS (company accounts shown on the deposit page)
   ─────────────────────────────────────────────────────────── */
const getPaymentDetails = async (req, res) => {
  try {
    const { region, country, source } = resolveBankRegion(req);
    const [methods, usdInrRate] = await Promise.all([getClientPaymentMethods(region), getUsdInrRate()]);
    res.json({
      success: true,
      data: {
        usdInrRate,
        region,
        detectedCountry: country,
        detectedFrom: source,
        methods
      }
    });
  } catch (err) {
    console.error('getPaymentDetails error:', err.message || err);
    res.status(500).json({ success: false, message: 'Failed to load payment details.' });
  }
};

/* ────────────────────────────────────────────────────────────
   CREATE
   Client deposits start `pending`. Admin deposits are credited to MT5 straight away.
   `amount` is always USD. A client can pay in INR (UPI / Indian bank): the server
   converts at the admin-set rate and keeps the INR figure and the rate on the record.
   ─────────────────────────────────────────────────────────── */
const createDeposit = async (req, res) => {
  const transaction = await sequelize.transaction();
  const fail = async (status, message) => {
    await transaction.rollback();
    return res.status(status).json({ message });
  };
  try {
    const isAdmin = isAdminUser(req);
    const { accountId, transactionId, note, comment, type, userId, paymentMethodId } = req.body;

    const entered = Number(req.body.amount);
    if (!accountId || !Number.isFinite(entered) || entered <= 0 || entered > MAX_DEPOSIT) {
      return fail(400, 'A valid account and an amount greater than 0 are required.');
    }
    if (!DEPOSIT_TYPES.includes(type)) return fail(400, 'Invalid deposit method.');

    const createdFor = isAdmin ? Number(userId) : req.user.id;
    if (!createdFor) return fail(400, 'userId is required when admin deposits for someone else.');

    const mt5Account = await Mt5Account.findOne({ where: { accountid: accountId.toString() }, transaction });
    if (!mt5Account) return fail(404, 'MT5 account not found.');
    if (Number(mt5Account.userId) !== Number(createdFor)) return fail(403, 'This MT5 account does not belong to that user.');
    if (mt5Account.status !== 'LIVE' || mt5Account.accountType === 'DEMO') {
      return fail(400, 'Deposits are only allowed on live MT5 accounts.');
    }

    /* Which company account the client paid into (must be one they are currently shown) */
    let userNote = note || '';
    let paymentMethod = null;
    const methodType = DEPOSIT_TYPE_TO_METHOD[type];
    if (!isAdmin && methodType) {
      if (!paymentMethodId) return fail(400, 'Please choose the account you paid into.');
      const { region } = resolveBankRegion(req);
      paymentMethod = await findClientPaymentMethod(paymentMethodId, methodType, region);
      if (!paymentMethod) return fail(400, 'This payment method is no longer available. Please refresh and choose another.');
      userNote = `${userNote} (${paymentMethod.label})`.trim();
    }

    /* Currency: USD by default; INR for UPI and Indian bank transfers (admins: UPI or bank) */
    const currency = String(req.body.currency || 'USD').toUpperCase() === 'INR' ? 'INR' : 'USD';
    let usdAmount = round2(entered);
    let originalAmount = null;
    let exchangeRate = null;
    if (currency === 'INR') {
      const inrAllowed = type === 'upi' || (type === 'bank' && (isAdmin || paymentMethod?.region === 'IN'));
      if (!inrAllowed) return fail(400, 'INR is only available for UPI and Indian bank transfers.');
      const rate = await getUsdInrRate();
      if (!rate) return fail(400, 'INR deposits are not available right now. Please pay in USD.');
      // The client sends the rate it displayed; if the live rate has moved more than 0.3% since, ask for a fresh confirmation
      const shown = Number(req.body.expectedRate);
      if (shown > 0 && Math.abs(rate - shown) / shown > 0.003) {
        return fail(409, `The exchange rate just changed to ₹${rate} per $1. Please review the amount and submit again.`);
      }
      originalAmount = round2(entered);
      exchangeRate = rate;
      usdAmount = round2(originalAmount / rate);
      if (usdAmount <= 0) return fail(400, 'Amount is too small.');
    }

    const minError = await checkMinFirstDeposit(mt5Account, usdAmount, transaction);
    if (minError) return fail(400, minError);

    const deposit = await Deposit.create({
      accountId: accountId.toString(),
      amount: usdAmount,
      currency,
      originalAmount,
      exchangeRate,
      type,
      transactionId: !isAdmin && ['bank', 'upi', 'online', 'crypto'].includes(type) ? (transactionId || null) : null,
      note:          !isAdmin ? userNote : (note || null),
      comment:        isAdmin ? comment || '' : undefined,
      depositProof:  !isAdmin && req.file ? `/uploads/deposits/${req.file.filename}` : (!isAdmin ? '' : undefined),
      createdBy:     req.user.id,
      createdFor,
      paymentMethodId:       paymentMethod ? paymentMethod.id : null,
      paymentMethodSnapshot: paymentMethod,
      role:          isAdmin ? 'admin' : 'user',
      status:        'pending',
    }, { transaction });

    await audit(deposit.id, 'created', {
      to: 'pending', amount: usdAmount, actorId: req.user.id,
      details: currency === 'INR' ? { currency, originalAmount, exchangeRate } : null,
    }, transaction);

    /* ADMIN: credit MT5 inside the same transaction; if MT5 refuses, nothing is saved */
    if (isAdmin) {
      // Write everything first, call MT5 last: if MT5 refuses we roll back; a DB error can't follow the credit
      mt5Account.balance = (parseFloat(mt5Account.balance) || 0) + usdAmount;
      await mt5Account.save({ transaction });
      deposit.status = 'approved';
      deposit.reviewedBy = req.user.id;
      deposit.reviewedAt = new Date();
      await deposit.save({ transaction });
      const auditRow = await audit(deposit.id, 'approved', { from: 'pending', to: 'approved', amount: usdAmount, actorId: req.user.id, note: 'Credited by admin' }, transaction);
      let dealId;
      try {
        ({ dealId } = await mt5BalanceOperation(accountId, usdAmount, `Deposit #${deposit.id}`, TXN.DEPOSIT));
      } catch (err) {
        await transaction.rollback();
        console.error('[createDeposit] MT5 rejected admin deposit:', gatewayMessage(err));
        return res.status(502).json({ message: `MT5 rejected the deposit: ${gatewayMessage(err)}` });
      }
      deposit.mt5DealId = dealId;
      await deposit.save({ transaction });
      await auditRow.update({ details: { mt5DealId: dealId } }, { transaction });
    }

    try {
      await transaction.commit();
    } catch (err) {
      if (isAdmin) console.error(`[createDeposit] CRITICAL: MT5 was credited for deposit #${deposit.id} (${usdAmount} on ${accountId}) but the database commit failed:`, err.message);
      throw err;
    }
    emitFinanceUpdate('deposit', deposit);

    res.status(201).json({
      message: isAdmin ? 'Deposit credited and approved.' : 'Deposit recorded and awaiting admin approval.',
      deposit,
    });
  } catch (err) {
    if (!transaction.finished) await transaction.rollback();
    console.error('createDeposit error:', err.response?.data || err.message || err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

/* Loads a deposit row-locked so two admins can't act on it at once. */
const lockDeposit = (id, transaction) =>
  Deposit.findOne({ where: { id }, transaction, lock: transaction.LOCK.UPDATE });

/* ────────────────────────────────────────────────────────────
   APPROVE  (pending or flagged → approved, credits MT5)
   ─────────────────────────────────────────────────────────── */
const approveDeposit = async (req, res) => {
  if (!isAdminUser(req)) return res.status(403).json({ message: 'Only admins can approve deposits.' });

  const { id } = req.params;
  const transaction = await sequelize.transaction();
  try {
    const deposit = await lockDeposit(id, transaction);
    if (!deposit) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Deposit not found.' });
    }
    if (!['pending', 'flagged'].includes(deposit.status)) {
      await transaction.rollback();
      return res.status(400).json({ message: `Deposit already ${deposit.status}.` });
    }

    const mt5Account = await Mt5Account.findOne({ where: { accountid: deposit.accountId }, transaction });
    if (!mt5Account) {
      await transaction.rollback();
      return res.status(404).json({ message: 'MT5 account not found.' });
    }

    const previous = deposit.status;
    const amount = Number(deposit.amount);

    // Write everything first, call MT5 last: if MT5 refuses we roll back; a DB error can't follow the credit
    mt5Account.balance = (parseFloat(mt5Account.balance) || 0) + amount;
    await mt5Account.save({ transaction });

    deposit.status = 'approved';
    deposit.reviewedBy = req.user.id;
    deposit.reviewedAt = new Date();
    deposit.updatedBy = req.user.id;
    await deposit.save({ transaction });
    const auditRow = await audit(deposit.id, 'approved', { from: previous, to: 'approved', amount, actorId: req.user.id }, transaction);

    let dealId;
    try {
      ({ dealId } = await mt5BalanceOperation(deposit.accountId, amount, `Deposit #${deposit.id}`, TXN.DEPOSIT));
    } catch (err) {
      await transaction.rollback();
      console.error(`[approveDeposit] MT5 error deposit #${id}:`, gatewayMessage(err));
      return res.status(502).json({ message: `MT5 rejected the deposit: ${gatewayMessage(err)}` });
    }
    if (dealId) {
      deposit.mt5DealId = dealId;
      await deposit.save({ transaction });
    }
    await auditRow.update({ details: { mt5DealId: dealId } }, { transaction });

    try {
      await transaction.commit();
    } catch (err) {
      console.error(`[approveDeposit] CRITICAL: MT5 was credited for deposit #${id} (${amount} on ${deposit.accountId}) but the database commit failed:`, err.message);
      throw err;
    }
    emitFinanceUpdate('deposit', deposit);

    res.json({ message: 'Deposit approved and balance updated.', deposit });
  } catch (err) {
    if (!transaction.finished) await transaction.rollback();
    console.error('approveDeposit error:', err.response?.data || err.message || err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

/* ────────────────────────────────────────────────────────────
   REJECT / FLAG
   ─────────────────────────────────────────────────────────── */
const reviewWithoutCredit = (action, toStatus, allowedFrom, doneMessage) => async (req, res) => {
  if (!isAdminUser(req)) return res.status(403).json({ message: `Only admins can ${action} deposits.` });

  const { id } = req.params;
  const reason = String(req.body?.reason || '').trim();
  const transaction = await sequelize.transaction();
  try {
    const deposit = await lockDeposit(id, transaction);
    if (!deposit) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Deposit not found.' });
    }
    if (!allowedFrom.includes(deposit.status)) {
      await transaction.rollback();
      return res.status(400).json({ message: `Cannot ${action} a deposit that is ${deposit.status}.` });
    }

    const previous = deposit.status;
    deposit.status = toStatus;
    if (reason) deposit.comment = reason;
    deposit.reviewedBy = req.user.id;
    deposit.reviewedAt = new Date();
    deposit.updatedBy = req.user.id;
    await deposit.save({ transaction });
    await audit(deposit.id, toStatus, { from: previous, to: toStatus, amount: deposit.amount, actorId: req.user.id, note: reason }, transaction);

    await transaction.commit();
    emitFinanceUpdate('deposit', deposit);
    res.json({ message: doneMessage, deposit });
  } catch (err) {
    if (!transaction.finished) await transaction.rollback();
    console.error(`${action}Deposit error:`, err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

const rejectDeposit = reviewWithoutCredit('reject', 'rejected', ['pending', 'flagged'], 'Deposit rejected.');
const flagDeposit = reviewWithoutCredit('flag', 'flagged', ['pending'], 'Deposit flagged.');

/* ────────────────────────────────────────────────────────────
   EDIT  (admin)
   - pending/flagged: amount (or INR amount), method and transaction ID can change; nothing has hit MT5 yet
   - any status: the public note and internal comment can change (never touches MT5)
   To change the amount of an approved deposit, revert it and create a new one.
   ─────────────────────────────────────────────────────────── */
const updateDeposit = async (req, res) => {
  if (!isAdminUser(req)) return res.status(403).json({ message: 'Only admins can edit deposits.' });

  const { id } = req.params;
  const body = req.body || {};
  const transaction = await sequelize.transaction();
  const fail = async (status, message) => {
    await transaction.rollback();
    return res.status(status).json({ message });
  };
  try {
    const deposit = await lockDeposit(id, transaction);
    if (!deposit) return fail(404, 'Deposit not found.');

    const editable = ['pending', 'flagged'].includes(deposit.status);
    const wantsMoneyChange = ['amount', 'originalAmount', 'type', 'transactionId'].some((k) => body[k] !== undefined);
    if (wantsMoneyChange && !editable) {
      return fail(400, `A ${deposit.status} deposit can only have its notes edited. To change the amount, revert it and create a new deposit.`);
    }

    const before = {
      amount: Number(deposit.amount), originalAmount: deposit.originalAmount !== null ? Number(deposit.originalAmount) : null,
      type: deposit.type, transactionId: deposit.transactionId, note: deposit.note, comment: deposit.comment,
    };

    if (editable) {
      if (body.type !== undefined) {
        if (!DEPOSIT_TYPES.includes(body.type)) return fail(400, 'Invalid deposit method.');
        if (deposit.currency === 'INR' && !(body.type === 'upi' || body.type === 'bank')) {
          return fail(400, 'An INR deposit can only be UPI or bank.');
        }
        deposit.type = body.type;
      }
      if (body.transactionId !== undefined) deposit.transactionId = String(body.transactionId || '').trim() || null;

      // INR deposits are edited in INR and re-converted at the rate locked when they were created
      const rawAmount = deposit.currency === 'INR' ? (body.originalAmount ?? body.amount) : body.amount;
      if (rawAmount !== undefined) {
        const value = Number(rawAmount);
        if (!Number.isFinite(value) || value <= 0 || value > MAX_DEPOSIT) return fail(400, 'Amount must be greater than 0.');
        if (deposit.currency === 'INR') {
          deposit.originalAmount = round2(value);
          deposit.amount = round2(deposit.originalAmount / Number(deposit.exchangeRate));
        } else {
          deposit.amount = round2(value);
        }
        if (Number(deposit.amount) <= 0) return fail(400, 'Amount is too small.');

        const mt5Account = await Mt5Account.findOne({ where: { accountid: deposit.accountId }, transaction });
        if (!mt5Account) return fail(404, 'MT5 account not found.');
        const minError = await checkMinFirstDeposit(mt5Account, Number(deposit.amount), transaction);
        if (minError) return fail(400, minError);
      }
    }
    if (body.note !== undefined) deposit.note = String(body.note || '').trim();
    if (body.comment !== undefined) deposit.comment = String(body.comment || '').trim();

    if (!deposit.changed()) return fail(400, 'Nothing to change.');
    deposit.updatedBy = req.user.id;
    await deposit.save({ transaction });

    const after = {
      amount: Number(deposit.amount), originalAmount: deposit.originalAmount !== null ? Number(deposit.originalAmount) : null,
      type: deposit.type, transactionId: deposit.transactionId, note: deposit.note, comment: deposit.comment,
    };
    const changes = {};
    Object.keys(after).forEach((k) => { if (after[k] !== before[k]) changes[k] = { from: before[k], to: after[k] }; });
    await audit(deposit.id, 'edited', { from: deposit.status, to: deposit.status, amount: deposit.amount, actorId: req.user.id, details: changes }, transaction);

    await transaction.commit();
    emitFinanceUpdate('deposit', deposit, { notify: false });
    res.json({ message: 'Deposit updated.', deposit });
  } catch (err) {
    if (!transaction.finished) await transaction.rollback();
    console.error('updateDeposit error:', err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

/* ────────────────────────────────────────────────────────────
   REVERT APPROVAL  (approved → reverted, withdraws the credit from MT5)
   ─────────────────────────────────────────────────────────── */
const revertDeposit = async (req, res) => {
  if (!isAdminUser(req)) return res.status(403).json({ message: 'Only admins can revert deposits.' });

  const { id } = req.params;
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return res.status(400).json({ message: 'A reason is required to revert an approved deposit.' });

  const transaction = await sequelize.transaction();
  try {
    const deposit = await lockDeposit(id, transaction);
    if (!deposit) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Deposit not found.' });
    }
    if (deposit.status !== 'approved') {
      await transaction.rollback();
      return res.status(400).json({ message: `Only an approved deposit can be reverted (this one is ${deposit.status}).` });
    }

    const mt5Account = await Mt5Account.findOne({ where: { accountid: deposit.accountId }, transaction });
    if (!mt5Account) {
      await transaction.rollback();
      return res.status(404).json({ message: 'MT5 account not found.' });
    }

    const amount = Number(deposit.amount);
    const balance = availableBalance(mt5Account);
    if (balance < amount) {
      await transaction.rollback();
      return res.status(400).json({
        message: `Cannot revert: the account balance ($${balance.toFixed(2)}) is lower than this deposit ($${amount.toFixed(2)}).`,
      });
    }

    // Write everything first, call MT5 last: if MT5 refuses we roll back; a DB error can't follow the debit
    mt5Account.balance = (parseFloat(mt5Account.balance) || 0) - amount;
    await mt5Account.save({ transaction });

    deposit.status = 'reverted';
    deposit.revertedBy = req.user.id;
    deposit.revertedAt = new Date();
    deposit.revertReason = reason;
    deposit.updatedBy = req.user.id;
    await deposit.save({ transaction });
    const auditRow = await audit(deposit.id, 'reverted', { from: 'approved', to: 'reverted', amount, actorId: req.user.id, note: reason }, transaction);

    let dealId;
    try {
      ({ dealId } = await mt5BalanceOperation(deposit.accountId, -amount, `Revert deposit #${deposit.id}`, TXN.WITHDRAWAL));
    } catch (err) {
      await transaction.rollback();
      console.error(`[revertDeposit] MT5 error deposit #${id}:`, gatewayMessage(err));
      return res.status(502).json({ message: `MT5 rejected the reversal: ${gatewayMessage(err)}` });
    }
    deposit.revertDealId = dealId;
    await deposit.save({ transaction });
    await auditRow.update({ details: { revertDealId: dealId } }, { transaction });

    try {
      await transaction.commit();
    } catch (err) {
      console.error(`[revertDeposit] CRITICAL: MT5 was debited for deposit #${id} (${amount} on ${deposit.accountId}) but the database commit failed:`, err.message);
      throw err;
    }
    emitFinanceUpdate('deposit', deposit);

    res.json({ message: 'Approval reverted and the amount withdrawn from the MT5 account.', deposit });
  } catch (err) {
    if (!transaction.finished) await transaction.rollback();
    console.error('revertDeposit error:', err.response?.data || err.message || err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

const getDepositsForAdmin = async (req, res) => {
  if (!isAdminUser(req)) return res.status(403).json({ message: 'Admin access required.' });
  try {
    const { status, from, to, method } = req.query;

    /* ── build where clause ─────────────────────── */
    const where = {};
    if (status && status !== 'ALL') where.status = status.toLowerCase();
    if (method && method !== 'ALL') where.type  = method.toLowerCase();
    if (req.query.userId) where.createdFor = Number(req.query.userId);

    /* optional date / time span */
    if (from || to) {
      const fromDate = from ? new Date(from) : null;
      const toDate   = to   ? new Date(to)   : null;

      if ((from && isNaN(fromDate)) || (to && isNaN(toDate)))
        return res.status(400).json({ message: 'Dates must be ISO strings (YYYY-MM-DD or full ISO-8601).' });

      // normalise time bounds (00:00:00 ➜ 23:59:59.999)
      if (fromDate) fromDate.setHours(0, 0, 0, 0);
      if (toDate)   toDate.setHours(23, 59, 59, 999);

      if (from && to)      where.createdAt = { [Op.between]: [fromDate, toDate] };
      else if (from)       where.createdAt = { [Op.gte]: fromDate };
      else if (to)         where.createdAt = { [Op.lte]: toDate };
    }

    /* ── query ───────────────────────────────────── */
    const deposits = await Deposit.findAll({
      where,
      order: [['createdAt', 'DESC']],
      include: [
        { model: User, as: 'creator',   attributes: ['id', 'name', 'email'] },
        { model: User, as: 'recipient', attributes: ['id', 'name', 'email'] },
        { model: Mt5Account, as: 'mt5Account', attributes: ['groupName'] }
      ],
    });

    res.json({ success: true, data: deposits });
  } catch (err) {
    console.error('getDepositsForAdmin error:', err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};


const getDepositById = async (req, res) => {
  try {
    const { id } = req.params;
    const admin = isAdminUser(req);
    const deposit = await Deposit.findOne({
      where: { id },
      include: [
        { model: User, as: 'creator',   attributes: ['id', 'name', 'email'] },
        { model: User, as: 'recipient', attributes: ['id', 'name', 'email'] },
        { model: Mt5Account, as: 'mt5Account', attributes: ['groupName'] }
      ],
    });

    if (!deposit || (!admin && deposit.createdFor !== req.user.id)) {
      return res.status(404).json({ message: 'Deposit not found.' });
    }

    const data = deposit.toJSON();
    if (admin) {
      const logs = await DepositAuditLog.findAll({
        where: { depositId: deposit.id },
        include: [{ model: User, as: 'actor', attributes: ['id', 'name', 'email'] }],
        order: [['createdAt', 'ASC'], ['id', 'ASC']],
      });
      data.auditLogs = logs;
      const reviewerIds = [deposit.reviewedBy, deposit.revertedBy].filter(Boolean);
      if (reviewerIds.length) {
        const users = await User.findAll({ where: { id: reviewerIds }, attributes: ['id', 'name'] });
        const nameOf = (uid) => users.find((u) => u.id === uid)?.name || null;
        data.reviewerName = nameOf(deposit.reviewedBy);
        data.reverterName = nameOf(deposit.revertedBy);
      }
    } else {
      delete data.comment; // internal admin comment
    }

    res.json({ success: true, data });
  } catch (err) {
    console.error('getDepositById error:', err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

/* ────────────────────────────────────────────────────────────
   LIST FOR A USER (self-service history)
   ─────────────────────────────────────────────────────────── */
const getDepositsByUserId = async (req, res) => {
  try {
    // If not admin, restrict to own id
    const userId = req.user.id;
    const { from, to } = req.query;

    const where = { createdFor: userId };

    /* optional date range */
    if (from || to) {
      const fromDate = from ? new Date(from) : null;
      const toDate   = to   ? new Date(to)   : null;

      if ((from && isNaN(fromDate)) || (to && isNaN(toDate)))
        return res.status(400).json({ message: 'Dates must be ISO strings (YYYY-MM-DD).' });

      if (fromDate) fromDate.setHours(0, 0, 0, 0);
      if (toDate)   toDate.setHours(23, 59, 59, 999);

      if (from && to)      where.createdAt = { [Op.between]: [fromDate, toDate] };
      else if (from)       where.createdAt = { [Op.gte]: fromDate };
      else if (to)         where.createdAt = { [Op.lte]: toDate };
    }

    const deposits = await Deposit.findAll({
      where,
      order: [['createdAt', 'DESC']],
      include: [
        { model: User, as: 'creator',   attributes: ['id', 'name', 'email'] },
        { model: User, as: 'recipient', attributes: ['id', 'name', 'email'] },
        { model: Mt5Account, as: 'mt5Account', attributes: ['groupName'] }
      ],
    });

    // The internal admin comment, review details and revert reason stay admin-only
    const data = deposits.map((d) => {
      const o = d.toJSON();
      ['comment', 'reviewedBy', 'reviewedAt', 'revertedBy', 'revertReason', 'revertDealId', 'updatedBy'].forEach((k) => delete o[k]);
      return o;
    });

    res.json({ success: true, data });
  } catch (err) {
    console.error('getDepositsByUserId error:', err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

module.exports = {
  getPaymentDetails,
  resolveBankRegion,
  createDeposit,
  approveDeposit,
  rejectDeposit,
  flagDeposit,
  updateDeposit,
  revertDeposit,
  getDepositsForAdmin,
  getDepositById,
  getDepositsByUserId
};
