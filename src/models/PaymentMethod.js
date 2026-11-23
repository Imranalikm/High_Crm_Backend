const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Company receiving accounts shown to clients on the deposit page.
 * Managed by admins under Settings → Payment Methods.
 *
 * type    bank | upi | usdt
 * region  bank only: IN (clients in India) or INTL (everyone else)
 * details type-specific fields:
 *   bank: accountName, bankName, accountNumber, ifsc, iban, swift, accountType, currency, bankCountry, branch
 *   upi:  upiId, payeeName
 *   usdt: network, walletAddress
 */
const PaymentMethod = sequelize.define('PaymentMethod', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  type: {
    type: DataTypes.STRING,
    allowNull: false
  },
  region: {
    type: DataTypes.STRING,
    allowNull: true
  },
  label: {
    type: DataTypes.STRING,
    allowNull: false
  },
  enabled: {
    type: DataTypes.BOOLEAN,
    defaultValue: true
  },
  sortOrder: {
    type: DataTypes.INTEGER,
    defaultValue: 0
  },
  details: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: {}
  },
  qrImage: {
    type: DataTypes.STRING,
    allowNull: true
  },
  createdBy: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  updatedBy: {
    type: DataTypes.INTEGER,
    allowNull: true
  }
}, {
  tableName: 'payment_methods',
  timestamps: true
});

module.exports = PaymentMethod;
