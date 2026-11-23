const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Audit trail for MT5 server profiles: created, updated, activated, deactivated, tested, deleted.
 * Never contains secrets; `details` holds changed field names, test results, etc.
 * The server label is copied so entries stay readable if the server row is deleted.
 */
const Mt5ServerLog = sequelize.define('Mt5ServerLog', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  serverId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  serverLabel: {
    type: DataTypes.STRING,
    allowNull: true
  },
  action: {
    type: DataTypes.STRING,
    allowNull: false
  },
  details: {
    type: DataTypes.JSONB,
    allowNull: true
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  userName: {
    type: DataTypes.STRING,
    allowNull: true
  }
}, {
  tableName: 'mt5_server_logs',
  timestamps: true,
  updatedAt: false
});

module.exports = Mt5ServerLog;
