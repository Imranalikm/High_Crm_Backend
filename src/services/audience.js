// Who receives a manual notification. Recipients are always active client users, each once.
const { Op } = require('sequelize');
const { User, Role, CrmGroup, Mt5Account, ClientReferral, IbAccountRef } = require('../models');

class AudienceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AudienceError';
    this.status = 400;
  }
}

const escapeLike = (s) => String(s).replace(/[\\%_]/g, '\\$&');

const clientsOnly = { model: Role, as: 'role', where: { type: 'user' }, attributes: [] };

/** Active client ids; `ids` narrows the result to those users. */
async function activeClientIds(ids) {
  const where = { status: 'active' };
  if (ids) where.id = ids;
  const rows = await User.findAll({ where, include: [clientsOnly], attributes: ['id'], order: [['id', 'ASC']] });
  return rows.map((u) => u.id);
}

async function groupOwnerIds(group) {
  const names = [group.name];
  // Accounts are saved with either name; the MT5 name counts only if this group alone uses it.
  const sharing = await CrmGroup.count({ where: { mt5GroupName: group.mt5GroupName, isDeleted: false } });
  if (sharing === 1) names.push(group.mt5GroupName);
  const accounts = await Mt5Account.findAll({
    where: { accountType: 'LIVE', groupName: names, userId: { [Op.ne]: null } },
    attributes: ['userId'],
  });
  return accounts.map((x) => x.userId);
}

async function resolveAudience({ audienceType, userIds, groupId, ibCode } = {}) {
  if (audienceType === 'all') {
    return { userIds: await activeClientIds(), label: 'All clients', ref: null };
  }
  if (audienceType === 'users') {
    if (!Array.isArray(userIds) || !userIds.length || !userIds.every((id) => Number.isInteger(id) && id > 0)) {
      throw new AudienceError('Pick at least one client.');
    }
    const ids = await activeClientIds([...new Set(userIds)]);
    return { userIds: ids, label: `${ids.length} picked`, ref: { userIds: ids } };
  }
  if (audienceType === 'group') {
    const group = Number.isInteger(groupId)
      ? await CrmGroup.findOne({ where: { id: groupId, isDeleted: false } })
      : null;
    if (!group) throw new AudienceError('Choose a trading group.');
    const ids = await activeClientIds(await groupOwnerIds(group));
    return { userIds: ids, label: `Group: ${group.name}`, ref: { groupId: group.id } };
  }
  if (audienceType === 'ib') {
    const code = typeof ibCode === 'string' ? ibCode.trim() : '';
    if (!code) throw new AudienceError('Choose an IB.');
    const referrals = await ClientReferral.findAll({
      where: { deletedAt: null, referralCode: { [Op.iLike]: escapeLike(code) } },
      attributes: ['userId'],
    });
    const ids = await activeClientIds(referrals.map((r) => r.userId));
    return { userIds: ids, label: `IB: ${code}`, ref: { ibCode: code } };
  }
  throw new AudienceError('Choose who to send to.');
}

async function listAudienceOptions() {
  const [groups, refs] = await Promise.all([
    CrmGroup.findAll({ where: { isDeleted: false }, attributes: ['id', 'name'], order: [['name', 'ASC']] }),
    IbAccountRef.findAll({ attributes: ['ibCode', 'userId'], order: [['ibCode', 'ASC']] }),
  ]);
  const owners = await User.findAll({ where: { id: refs.map((r) => r.userId) }, attributes: ['id', 'name'] });
  const names = new Map(owners.map((u) => [u.id, u.name]));
  return {
    groups: groups.map((g) => ({ id: g.id, name: g.name })),
    ibs: refs.map((r) => ({ ibCode: r.ibCode, name: names.get(r.userId) || '' })),
  };
}

async function searchClients(q) {
  const term = String(q ?? '').trim();
  const like = { [Op.iLike]: `%${escapeLike(term)}%` };
  const rows = await User.findAll({
    where: { status: 'active', ...(term ? { [Op.or]: [{ name: like }, { email: like }] } : {}) },
    include: [clientsOnly],
    attributes: ['id', 'name', 'email'],
    order: [['name', 'ASC']],
    limit: 20,
  });
  return rows.map((u) => ({ id: u.id, name: u.name, email: u.email }));
}

module.exports = { resolveAudience, listAudienceOptions, searchClients, AudienceError };
