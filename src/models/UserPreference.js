const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// One row per client: mailing address, locale and notification choices (My Account → Profile / Notifications)
const UserPreference = sequelize.define('UserPreference', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  userId: { type: DataTypes.INTEGER, allowNull: false, unique: true },
  displayName: { type: DataTypes.STRING(60), allowNull: true },
  secondaryEmail: { type: DataTypes.STRING(120), allowNull: true },
  street: { type: DataTypes.STRING(160), allowNull: true },
  city: { type: DataTypes.STRING(80), allowNull: true },
  state: { type: DataTypes.STRING(80), allowNull: true },
  zipCode: { type: DataTypes.STRING(20), allowNull: true },
  timezone: { type: DataTypes.STRING(40), allowNull: true },
  language: { type: DataTypes.STRING(8), allowNull: true },
  // MT5 login the client chose to feature on their dashboard
  primaryLogin: { type: DataTypes.STRING(32), allowNull: true },
  // { emailLogin, emailSecurity, emailTickets, emailMarketing, platformMaint, platformAnnounce, platformReport, tradeExecution, tradeMargin, dailyDigest }
  notifications: { type: DataTypes.JSONB, allowNull: true },
}, {
  tableName: 'user_preferences',
  timestamps: true,
});

module.exports = UserPreference;
