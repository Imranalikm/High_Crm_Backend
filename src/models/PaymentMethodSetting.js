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
  // INR per 1 USD, set by admin. 0 = INR deposits switched off.
  usdInrRate: {
    type: DataTypes.DECIMAL(12, 4),
    allowNull: false,
    defaultValue: 0
  },
  // 'auto': rate comes from the FX API (+ margin); 'manual': usdInrRate is typed by an admin
  usdInrMode: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'auto' },
  usdInrMarketRate: { type: DataTypes.DECIMAL(12, 4), allowNull: true },
  usdInrMarginPct: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
  usdInrRateUpdatedAt: { type: DataTypes.DATE, allowNull: true },
  usdInrRateSource: { type: DataTypes.STRING, allowNull: true },
  updatedBy: {
    type: DataTypes.INTEGER,
    allowNull: true
  }
}, {
  tableName: 'payment_method_settings',
  timestamps: true
});

module.exports = PaymentMethodSetting;
