require('dotenv').config();
const { sequelize } = require('../models');
const service = require('../services/ibAccounts.service');

/*
 * Staff actions on IB users the IB CRM couldn't finish alone. Run from highcrm-backend:
 *   node src/scripts/ibAccounts.js list [STATE]
 *   node src/scripts/ibAccounts.js confirm <ibId>     the email really is this IB
 *   node src/scripts/ibAccounts.js reject <ibId>      the email is someone else's
 */

async function main() {
  const [command, ibIdOrState] = process.argv.slice(2);
  switch (command) {
    case 'list':
      return service.listIbAccounts(ibIdOrState);
    case 'confirm':
      return service.confirmIbLink(ibIdOrState);
    case 'reject':
      return service.rejectIbLink(ibIdOrState);
    default:
      throw new Error('Usage: list [STATE] | confirm <ibId> | reject <ibId>');
  }
}

main()
  .then((result) => console.log(JSON.stringify(result, null, 2)))
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => sequelize.close());
