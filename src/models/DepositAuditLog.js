const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// Append-only history of what happened to a deposit (who, what, when)
const DepositAuditLog = sequelize.define('DepositAuditLog', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  depositId: { type: DataTypes.INTEGER, allowNull: false },
  action: { type: DataTypes.STRING, allowNull: false }, // created | approved | rejected | flagged | edited | reverted
  fromStatus: { type: DataTypes.STRING, allowNull: true },
  toStatus: { type: DataTypes.STRING, allowNull: true },
  amount: { type: DataTypes.DECIMAL(15, 2), allowNull: true },
  actorId: { type: DataTypes.INTEGER, allowNull: true },
  note: { type: DataTypes.TEXT, allowNull: true },
  details: { type: DataTypes.JSONB, allowNull: true },
}, {
  tableName: 'deposit_audit_logs',
  timestamps: true,
  updatedAt: false,
  indexes: [{ fields: ['depositId'] }],
});

module.exports = DepositAuditLog;
