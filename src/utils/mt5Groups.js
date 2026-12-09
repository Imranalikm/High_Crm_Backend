const { CrmGroup } = require('../models');

/*
 * Read-only: the account groups the CRM offers (crm_groups), for the IB CRM's commission rules.
 * `group` is the CRM group's name, which is what every account stores as its group, so it is what
 * a rule must match. `mt5Group` is the MT5 path behind it, shown as a hint. Deleted and inactive
 * groups are left out.
 */
async function fetchGroups() {
  const rows = await CrmGroup.findAll({
    where: { isDeleted: false, groupStatus: 'Active' },
    attributes: ['name', 'mt5GroupName', 'groupType'],
    order: [['name', 'ASC']],
    raw: true,
  });
  return rows
    .filter((row) => row.name && String(row.name).trim() !== '')
    .map((row) => ({
      group: String(row.name).trim(),
      mt5Group: row.mt5GroupName ? String(row.mt5GroupName) : '',
      type: row.groupType ? String(row.groupType) : '',
    }));
}

module.exports = { fetchGroups };
