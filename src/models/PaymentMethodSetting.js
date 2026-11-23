const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// Single-row (id=1) master switches: turn a whole payment type on/off for clients
const PaymentMethodSetting = sequelize.define('PaymentMethodSetting', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    defaultValue: 1
  },
  bankEnabled: {
    type: DataTypes.BOOLEAN,
    defaultValue: true
  },
  upiEnabled: {
    type: DataTypes.BOOLEAN,
    defaultValue: true
  },
  usdtEnabled: {
    type: DataTypes.BOOLEAN,
    defaultValue: true
  },
  updatedBy: {
    type: DataTypes.INTEGER,
    allowNull: true
  }
}, {
  tableName: 'payment_method_settings',
  timestamps: true
});

module.exports = PaymentMethodSetting;
