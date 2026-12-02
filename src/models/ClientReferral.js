const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/*
 * The IB code a client signed up with. One row per user: the first code wins.
 * There is deliberately no foreign key to users: when a user is hard-deleted this row stays with
 * `deletedAt` set, so the IB CRM's change feed can announce the deletion.
 */
const ClientReferral = sequelize.define('ClientReferral', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    unique: true
  },
  referralCode: {
    type: DataTypes.STRING(32),
    allowNull: false
  },
  capturedAt: {
    type: DataTypes.DATE,
    allowNull: false
  },
  deletedAt: {
    type: DataTypes.DATE,
    allowNull: true
  }
}, {
  tableName: 'client_referrals',
  timestamps: true
});

module.exports = ClientReferral;
