const crypto = require('crypto');
const { Op, UniqueConstraintError } = require('sequelize');
const { sequelize, User, Role, Mt5Account, IbAccountRef } = require('../models');
const { sendIbWelcomeEmail } = require('../utils/email.helper');

/*
 * IB users requested by the IB CRM once its staff approve an IB. Only the CRM user is created
 * here, never an MT5 account: the IB opens a trading account themselves if they want to be paid
 * on MT5, without KYC, and the first one they open becomes their payout account.
 */

const AWAITING_ACCOUNT_REASON = 'The CRM user exists. The IB has not opened a trading account yet.';

class IbAccountError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function findRef(ibId) {
  return IbAccountRef.findOne({ where: { ibId } });
}

async function requireRef(ibId) {
  const ref = await findRef(ibId);
  if (!ref) throw new IbAccountError(404, 'NOT_FOUND', 'IB account not found.');
  return ref;
}

/** Pins the IB's first live account opened since they became an IB; it never changes after. */
async function pinPayoutAccount(ref) {
  if (ref.state !== 'AWAITING_ACCOUNT') return;
  const account = await Mt5Account.findOne({
    where: {
      userId: ref.userId,
      accountType: 'LIVE',
      status: 'LIVE',
      accountid: { [Op.notLike]: 'PENDING-%' },
      createdAt: { [Op.gte]: ref.linkedAt },
    },
    order: [['createdAt', 'ASC']],
  });
  if (account) await ref.update({ state: 'ACTIVE', payoutLogin: account.accountid, lastError: null });
}

async function toIbAccount(ref) {
  await pinPayoutAccount(ref);
  const user = await User.findByPk(ref.userId, { attributes: ['id', 'email', 'status'] });
  if (!user) throw new IbAccountError(404, 'NOT_FOUND', 'IB account not found.');
  const disabled = user.status === 'blocked';
  return {
    ibId: ref.ibId,
    ibCode: ref.ibCode,
    userId: String(user.id),
    email: user.email,
    status: disabled ? 'DISABLED' : ref.state,
    statusReason: disabled ? 'The user is blocked in the CRM.' : ref.lastError,
    payoutAccountId: ref.state === 'ACTIVE' ? ref.payoutLogin : null,
    linkedExistingClient: ref.linkedExistingClient,
    updatedAt: ref.updatedAt,
  };
}

async function createNewIbUser(input) {
  const role = await Role.findOne({ where: { key: 'user' } });
  const user = await sequelize.transaction(async (transaction) => {
    const created = await User.create(
      {
        name: `${input.firstName} ${input.lastName}`.trim(),
        email: input.email,
        // Unknown to anyone: the IB sets their own through the forgot-password page.
        password: crypto.randomBytes(32).toString('base64url').slice(0, 40),
        status: 'active',
        roleId: role ? role.id : null,
        isIB: true,
      },
      { transaction }
    );
    await IbAccountRef.create(
      {
        ibId: input.ibId,
        ibCode: input.ibCode,
        userId: created.id,
        state: 'AWAITING_ACCOUNT',
        linkedAt: new Date(),
        lastError: AWAITING_ACCOUNT_REASON,
      },
      { transaction }
    );
    return created;
  });
  sendIbWelcomeEmail(user.email, user.name).catch((err) => {
    console.error(`[IB account] Welcome email failed for ${input.ibCode}:`, err.message);
  });
}

/** IB CRM sign-ups don't prove the email is theirs, so an existing user waits for staff to confirm. */
async function requestLink(existing, input) {
  const role = existing.roleId ? await Role.findByPk(existing.roleId) : null;
  if (role && role.type === 'admin') {
    throw new IbAccountError(409, 'EMAIL_BELONGS_TO_STAFF', "This email belongs to a staff account and can't be used for an IB.");
  }
  await IbAccountRef.create({
    ibId: input.ibId,
    ibCode: input.ibCode,
    userId: existing.id,
    state: 'AWAITING_LINK',
    linkedExistingClient: true,
    lastError: 'This email belongs to an existing CRM user. Staff must confirm it is the same person.',
  });
}

/** Safe to call any number of times for the same IB. */
async function createIbAccount(input) {
  let ref = await findRef(input.ibId);

  // The IB signed up again with a different email after a rejected link: start over.
  if (ref && ref.state === 'REJECTED') {
    const rejected = await User.findByPk(ref.userId, { attributes: ['email'] });
    if (!rejected || rejected.email !== input.email) {
      await ref.destroy();
      ref = null;
    }
  }

  let created = false;
  if (!ref) {
    const existing = await User.findOne({ where: { email: input.email } });
    try {
      if (existing) await requestLink(existing, input);
      else await createNewIbUser(input);
      created = true;
    } catch (err) {
      // A concurrent request for the same IB won the race: use its row.
      if (!(err instanceof UniqueConstraintError)) throw err;
    }
    ref = await findRef(input.ibId);
    if (!ref) throw new IbAccountError(409, 'USER_ALREADY_LINKED', 'This user is already linked to another IB.');
  }
  return { account: await toIbAccount(ref), created };
}

async function getIbAccount(ibId) {
  return toIbAccount(await requireRef(ibId));
}

// ── Staff actions, run through src/scripts/ibAccounts.js ─────────────────────

async function listIbAccounts(state) {
  const refs = await IbAccountRef.findAll({ where: state ? { state } : {}, order: [['updatedAt', 'DESC']], limit: 500 });
  return Promise.all(refs.map(toIbAccount));
}

async function requireAwaitingLink(ibId) {
  const ref = await requireRef(ibId);
  if (ref.state !== 'AWAITING_LINK') {
    throw new IbAccountError(409, 'INVALID_STATE', `This IB isn't waiting for a link (it is ${ref.state}).`);
  }
  return ref;
}

/** Their existing trading accounts stay theirs: only one opened from now on becomes the payout account. */
async function confirmIbLink(ibId) {
  const ref = await requireAwaitingLink(ibId);
  const user = await User.findByPk(ref.userId);
  if (!user || user.status !== 'active') {
    throw new IbAccountError(409, 'CLIENT_NOT_ACTIVE', 'Only active users can be linked as an IB.');
  }
  await sequelize.transaction(async (transaction) => {
    await user.update({ isIB: true }, { transaction });
    await ref.update({ state: 'AWAITING_ACCOUNT', linkedAt: new Date(), lastError: AWAITING_ACCOUNT_REASON }, { transaction });
  });
  return toIbAccount(ref);
}

async function rejectIbLink(ibId) {
  const ref = await requireAwaitingLink(ibId);
  await ref.update({
    state: 'REJECTED',
    lastError: 'Staff confirmed this email belongs to a different person. The IB must sign up with their own email.',
  });
  return toIbAccount(ref);
}

module.exports = {
  IbAccountError,
  createIbAccount,
  getIbAccount,
  listIbAccounts,
  confirmIbLink,
  rejectIbLink,
};
