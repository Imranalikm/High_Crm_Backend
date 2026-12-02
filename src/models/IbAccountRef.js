const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/*
 * One row per IB of the IB CRM, keyed on the IB CRM's id, so a retried request can never create
 * a second user:
 *
 *   new IB ──► AWAITING_ACCOUNT ──► (IB opens a live MT5 account) ACTIVE
 *
 *   email already a user ──► AWAITING_LINK ──► (staff confirm) AWAITING_ACCOUNT ──► …
 *                                          └─► (staff reject)  REJECTED
 */
const IbAccountRef = sequelize.define('IbAccountRef', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  ibId: {
    type: DataTypes.UUID,
    allowNull: false,
    unique: true
  },
  ibCode: {
    type: DataTypes.STRING(32),
    allowNull: false
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    unique: true
  },
  state: {
    type: DataTypes.STRING,
    allowNull: false
  },
  lastError: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  // When this user became an IB; only an account opened after this can be the payout account.
  linkedAt: {
    type: DataTypes.DATE,
    allowNull: true
  },
  payoutLogin: {
    type: DataTypes.STRING,
    allowNull: true
  },
  linkedExistingClient: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  }
}, {
  tableName: 'ib_account_refs',
  timestamps: true
});

module.exports = IbAccountRef;
