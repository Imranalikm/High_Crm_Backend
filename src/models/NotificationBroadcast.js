const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/*
 * One manual notification sent by staff. The per-client copies are app_notifications rows
 * carrying its id; createdAt is the time it was sent.
 */
const NotificationBroadcast = sequelize.define('NotificationBroadcast', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  title: { type: DataTypes.STRING(120), allowNull: false },
  message: { type: DataTypes.TEXT, allowNull: false },
  audienceType: { type: DataTypes.STRING, allowNull: false }, // all | users | group | ib
  audienceRef: { type: DataTypes.JSONB, allowNull: true },
  audienceLabel: { type: DataTypes.STRING, allowNull: false },
  recipientCount: { type: DataTypes.INTEGER, allowNull: false },
  sentBy: { type: DataTypes.INTEGER, allowNull: false },
  withdrawnAt: { type: DataTypes.DATE, allowNull: true },
}, {
  tableName: 'notification_broadcasts',
  timestamps: true,
});

module.exports = NotificationBroadcast;
