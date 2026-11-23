const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Single row (id=1): who is emailed when the MT5 gateway API or manager login fails.
 * An empty `emails` list means "every Super Admin".
 */
const Mt5AlertSetting = sequelize.define('Mt5AlertSetting', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    defaultValue: 1
  },
  emailEnabled: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true
  },
  emails: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: []
  },
  updatedBy: {
    type: DataTypes.INTEGER,
    allowNull: true
  }
}, {
  tableName: 'mt5_alert_settings',
  timestamps: true
});

module.exports = Mt5AlertSetting;
