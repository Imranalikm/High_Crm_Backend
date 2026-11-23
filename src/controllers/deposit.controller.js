const axios = require('axios');
const { Deposit, Mt5Account, User, sequelize, CrmGroup } = require('../models');
const { getToken, connectManager } = require('../utils/tokenFetch');
const { getBaseUrl } = require('../utils/mt5Config');
const { Op } = require('sequelize');
const geoip = require('geoip-lite');
const { emitFinanceUpdate } = require('../utils/financeEvents');
const { getClientPaymentMethods, findClientPaymentMethod } = require('./paymentMethod.controller');

// Deposit page method id → payment method type
const DEPOSIT_TYPE_TO_METHOD = { bank: 'bank', upi: 'upi', crypto: 'usdt' };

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
    const methods = await getClientPaymentMethods(region);
    res.json({
      success: true,
      data: {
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
   ─────────────────────────────────────────────────────────── */
const createDeposit = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const isAdmin = req.user?.role?.type === 'admin';
    const {
      accountId, amount, transactionId, note,
      comment, type, userId, paymentMethodId
    } = req.body;

    if (!accountId || !amount) {
      await transaction.rollback();
      return res.status(400).json({ message: 'accountId and amount are required.' });
    }

    const createdFor = isAdmin ? userId : req.user.id;
    if (!createdFor) {
      await transaction.rollback();
      return res.status(400).json({ message: 'userId is required when admin deposits for someone else.' });
    }

    const mt5Account = await Mt5Account.findOne({ where: { accountid: accountId.toString() }, transaction });
    if (!mt5Account) {
      await transaction.rollback();
      return res.status(404).json({ message: 'MT5 account not found.' });
    }

    if (mt5Account.status !== 'LIVE' || mt5Account.accountType === 'DEMO') {
      await transaction.rollback();
      return res.status(400).json({ message: 'Deposits are only allowed on live MT5 accounts.' });
    }

    if (!isAdmin && mt5Account.groupName) {
      const crmGroup = await CrmGroup.findOne({ where: { name: mt5Account.groupName }, transaction });
      if (crmGroup && crmGroup.minDeposit !== null && crmGroup.minDeposit !== undefined) {
        if (Number(amount) < Number(crmGroup.minDeposit)) {
          await transaction.rollback();
          return res.status(400).json({ message: `Minimum deposit for this account type is $${crmGroup.minDeposit}.` });
        }
      }
    }

    /* ── ADMIN: credit immediately ─────────────────────────── */
    let mt5DealId = null;
    if (isAdmin) {
      const token = await getToken();
      const mt5Url = `${await getBaseUrl()}/Home/balanceOP`;
      const payload = { loginid: Number(accountId), amount: Number(amount), txnType: 0, description: note || '', comment: comment || '' };
      
      let mt5Response;
      try {
        mt5Response = await axios.post(mt5Url, payload, {
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
        });
      } catch (err) {
        if (err.response && JSON.stringify(err.response.data).toLowerCase().includes('manager is not connected')) {
          console.log('Manager not connected. Attempting login...');
          await connectManager(token);
          mt5Response = await axios.post(mt5Url, payload, {
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
          });
        } else {
          throw err;
        }
      }
      console.log('🛠️ MT5 GATEWAY RESPONSE DATA (createDeposit):', mt5Response.data);
      mt5DealId = mt5Response.data?.dealID ? String(mt5Response.data.dealID) : null;
      mt5Account.balance = (parseFloat(mt5Account.balance) || 0) + Number(amount);
      await mt5Account.save({ transaction });
    }

    /* Record which company account the client paid into (must be one they are currently shown) */
    let userNote = note || '';
    let paymentMethod = null;
    const methodType = DEPOSIT_TYPE_TO_METHOD[type];
    if (!isAdmin && methodType) {
      if (!paymentMethodId) {
        await transaction.rollback();
        return res.status(400).json({ message: 'Please choose the account you paid into.' });
      }
      const { region } = resolveBankRegion(req);
      paymentMethod = await findClientPaymentMethod(paymentMethodId, methodType, region);
      if (!paymentMethod) {
        await transaction.rollback();
        return res.status(400).json({ message: 'This payment method is no longer available. Please refresh and choose another.' });
      }
      userNote = `${userNote} (${paymentMethod.label})`.trim();
    }

    /* Save deposit record */
    const deposit = await Deposit.create(
      {
        accountId: accountId.toString(),
        amount,
        type:          type,
        transactionId: !isAdmin && (type === 'bank' || type === 'upi' || type === 'online' || type === 'crypto') ? transactionId : null,
        mt5DealId:     mt5DealId,
        note:          !isAdmin ? userNote : undefined,
        comment:        isAdmin ? comment || '' : undefined,
        depositProof:  !isAdmin && req.file ? `/uploads/deposits/${req.file.filename}` : (!isAdmin ? '' : undefined),
        createdBy:     req.user.id,
        createdFor,
        paymentMethodId:       paymentMethod ? paymentMethod.id : null,
        paymentMethodSnapshot: paymentMethod,
        role:          isAdmin ? 'admin' : 'user',
        status:        isAdmin ? 'approved' : 'pending',
      },
      { transaction }
    );

    await transaction.commit();
    emitFinanceUpdate('deposit', deposit);

    res.status(201).json({
      message: isAdmin
        ? 'Deposit credited and approved.'
        : 'Deposit recorded and awaiting admin approval.',
      deposit,
    });
  } catch (err) {
    await transaction.rollback();
    console.error('createDeposit error:', err.response?.data || err.message || err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

/* ────────────────────────────────────────────────────────────
   APPROVE
   ─────────────────────────────────────────────────────────── */
const approveDeposit = async (req, res) => {
  if (req.user?.role?.type !== 'admin')
    return res.status(403).json({ message: 'Only admins can approve deposits.' });

  const { id } = req.params;
  const transaction = await sequelize.transaction();
  try {
    const deposit = await Deposit.findOne({ where: { id }, transaction });
    if (!deposit) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Deposit not found.' });
    }
    if (deposit.status !== 'pending') {
      await transaction.rollback();
      return res.status(400).json({ message: `Deposit already ${deposit.status}.` });
    }

    const mt5Account = await Mt5Account.findOne({ where: { accountid: deposit.accountId }, transaction });
    if (!mt5Account) {
      await transaction.rollback();
      return res.status(404).json({ message: 'MT5 account not found.' });
    }

    /* External credit */
    const token = await getToken();
    const mt5Url = `${await getBaseUrl()}/Home/balanceOP`;
    const payload = { loginid: Number(deposit.accountId), amount: Number(deposit.amount), txnType: 0, description: deposit.note || '', comment: deposit.comment || '' };
    
    console.log(`[approveDeposit] MT5 REQUEST deposit #${id} → POST ${mt5Url}`, payload);

    const logMt5Error = (err) => {
      console.error(`[approveDeposit] MT5 ERROR deposit #${id}:`, {
        httpStatus: err.response?.status,
        data: err.response?.data,
        message: err.message,
      });
    };

    let mt5Response;
    try {
      mt5Response = await axios.post(mt5Url, payload, {
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
      });
    } catch (err) {
      logMt5Error(err);
      if (err.response && JSON.stringify(err.response.data).toLowerCase().includes('manager is not connected')) {
        console.log('Manager not connected. Attempting login...');
        await connectManager(token);
        try {
          mt5Response = await axios.post(mt5Url, payload, {
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
          });
        } catch (retryErr) {
          logMt5Error(retryErr);
          throw retryErr;
        }
      } else {
        throw err;
      }
    }
    console.log('🛠️ MT5 GATEWAY RESPONSE DATA (approveDeposit):', mt5Response.data);

    mt5Account.balance = (parseFloat(mt5Account.balance) || 0) + Number(deposit.amount);
    await mt5Account.save({ transaction });
    
    deposit.status = 'approved';
    if (mt5Response.data?.dealID) {
      deposit.mt5DealId = String(mt5Response.data.dealID);
    }
    await deposit.save({ transaction });

    await transaction.commit();
    emitFinanceUpdate('deposit', deposit);

    res.json({ message: 'Deposit approved and balance updated.', deposit });
  } catch (err) {
    await transaction.rollback();
    console.error('approveDeposit error:', err.response?.data || err.message || err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

/* ────────────────────────────────────────────────────────────
   REJECT
   ─────────────────────────────────────────────────────────── */
const rejectDeposit = async (req, res) => {
  if (req.user?.role?.type !== 'admin')
    return res.status(403).json({ message: 'Only admins can reject deposits.' });

  const { id } = req.params;
  const { reason } = req.body || {};
  const transaction = await sequelize.transaction();
  try {
    const deposit = await Deposit.findOne({ where: { id }, transaction });
    if (!deposit) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Deposit not found.' });
    }
    if (deposit.status !== 'pending') {
      await transaction.rollback();
      return res.status(400).json({ message: `Deposit already ${deposit.status}.` });
    }

    deposit.status = 'rejected';
    if (reason) deposit.comment = reason;
    await deposit.save({ transaction });

    await transaction.commit();
    emitFinanceUpdate('deposit', deposit);

    res.json({ message: 'Deposit rejected.', deposit });
  } catch (err) {
    await transaction.rollback();
    console.error('rejectDeposit error:', err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

const flagDeposit = async (req, res) => {
  if (req.user?.role?.type !== 'admin')
    return res.status(403).json({ message: 'Only admins can flag deposits.' });

  const { id } = req.params;
  const { reason } = req.body || {};
  const transaction = await sequelize.transaction();
  try {
    const deposit = await Deposit.findOne({ where: { id }, transaction });
    if (!deposit) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Deposit not found.' });
    }
    if (deposit.status !== 'pending') {
      await transaction.rollback();
      return res.status(400).json({ message: `Cannot flag a deposit that is already ${deposit.status}.` });
    }

    deposit.status = 'flagged';
    if (reason) deposit.comment = reason;
    await deposit.save({ transaction });

    await transaction.commit();
    emitFinanceUpdate('deposit', deposit);

    res.json({ message: 'Deposit flagged.', deposit });
  } catch (err) {
    await transaction.rollback();
    console.error('flagDeposit error:', err);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};


const getDepositsForAdmin = async (req, res) => {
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
    const deposit = await Deposit.findOne({
      where: { id },
      include: [
        { model: User, as: 'creator',   attributes: ['id', 'name', 'email'] },
        { model: User, as: 'recipient', attributes: ['id', 'name', 'email'] },
        { model: Mt5Account, as: 'mt5Account', attributes: ['groupName'] }
      ],
    });

    if (!deposit) {
      return res.status(404).json({ message: 'Deposit not found.' });
    }

    res.json({ success: true, data: deposit });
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

    res.json({ success: true, data: deposits });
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
  getDepositsForAdmin,
  getDepositById,
  getDepositsByUserId
};
