const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * MT5 gateway + manager connection profiles (Settings → MT5 Servers).
 * Exactly one row is active at a time; all MT5 calls and the live feed use it.
 * Rows are never removed once they have been active, so they form the history of servers used.
 * Passwords are stored encrypted (utils/secretBox).
 */
const Mt5Server = sequelize.define('Mt5Server', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  label: {
    type: DataTypes.STRING,
    allowNull: false
  },
  // Gateway REST API, e.g. http://1.2.3.4:6969
  baseUrl: {
    type: DataTypes.STRING,
    allowNull: false
  },
  apiUsername: {
    type: DataTypes.STRING,
    allowNull: false
  },
  apiPasswordEnc: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  // MT5 manager login used by the gateway
  managerId: {
    type: DataTypes.STRING,
    allowNull: false
  },
  managerPasswordEnc: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  serverIp: {
    type: DataTypes.STRING,
    allowNull: false
  },
  // Server name saved on new MT5 accounts and shown to clients (e.g. in credential emails)
  serverName: {
    type: DataTypes.STRING,
    allowNull: false
  },
  // Live feed websocket, e.g. ws://1.2.3.4:6969/ws/accounts (blank = derived from baseUrl)
  wsUrl: {
    type: DataTypes.STRING,
    allowNull: true
  },
  notes: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  isActive: {
    type: DataTypes.BOOLEAN,
    defaultValue: false
  },
  lastActivatedAt: {
    type: DataTypes.DATE,
    allowNull: true
  },
  lastDeactivatedAt: {
    type: DataTypes.DATE,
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
  tableName: 'mt5_servers',
  timestamps: true
});

module.exports = Mt5Server;
