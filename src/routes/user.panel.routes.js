const express = require('express');
const router = express.Router();
const { getDashboard, getProfile, updateProfile, getWallet } = require('../controllers/user.panel.controller');
const { getMyKyc, submitKyc } = require('../controllers/kyc.controller');
const account = require('../controllers/user.account.controller');
const trading = require('../controllers/user.trading.controller');
const { kycUpload } = require('../config/upload');

const authenticateToken = require('../middlewares/auth.middleware');
const requireUserPanel = require('../middlewares/panel.middleware');

// All user panel routes require authentication + user-type role
router.use(authenticateToken);
router.use(requireUserPanel);

// User Panel Routes
router.get('/dashboard', getDashboard);
router.get('/profile', getProfile);
router.put('/profile', updateProfile);
router.get('/wallet', getWallet);

// My Account: real profile / preferences / overview / activity
router.get('/preferences', account.getPreferences);
router.put('/preferences', account.updatePreferences);
router.put('/password', account.changePassword);
router.get('/overview', account.getOverview);
router.put('/primary-account', account.setPrimaryAccount);
router.get('/activity', account.getActivity);

// Trading details (read-only, own accounts only)
router.get('/trading/accounts', trading.getAccounts);
router.get('/trading/positions', trading.getPositions);
router.get('/trading/orders/pending', trading.getPendingOrders);
router.get('/trading/orders/history', trading.getOrderHistory);
router.get('/trading/history', trading.getTradeHistory);

// KYC Routes
router.get('/kyc', getMyKyc);
router.post('/kyc', kycUpload.fields([
  { name: 'idFrontImage', maxCount: 1 },
  { name: 'idBackImage', maxCount: 1 },
  { name: 'selfieImage', maxCount: 1 },
  { name: 'addressDocImage', maxCount: 1 }
]), submitKyc);

module.exports = router;
