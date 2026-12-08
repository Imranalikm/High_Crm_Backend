const express = require('express');
const router = express.Router();
const controller = require('../controllers/paymentMethod.controller');
const authenticateToken = require('../middlewares/auth.middleware');
const requirePermission = require('../middlewares/rbac.middleware');
const { paymentQrUpload } = require('../config/upload');

// Turn multer errors (wrong file type, too large) into a 400 instead of a 500
function uploadQr(req, res, next) {
  paymentQrUpload.single('qrImage')(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, message: err.message || 'QR upload failed.' });
    next();
  });
}

// Company payment accounts are admin-only (clients read them via /deposits/payment-details)
router.use(authenticateToken);

router.get('/', requirePermission('platform_settings', 'view'), controller.listPaymentMethods);
router.put('/settings', requirePermission('platform_settings', 'edit'), controller.updateTypeSettings);
router.post('/refresh-rate', requirePermission('platform_settings', 'edit'), controller.refreshUsdInrRate);
router.put('/reorder', requirePermission('platform_settings', 'edit'), controller.reorderPaymentMethods);
router.post('/', requirePermission('platform_settings', 'edit'), uploadQr, controller.createPaymentMethod);
router.put('/:id', requirePermission('platform_settings', 'edit'), uploadQr, controller.updatePaymentMethod);
router.patch('/:id/toggle', requirePermission('platform_settings', 'edit'), controller.togglePaymentMethod);
router.delete('/:id', requirePermission('platform_settings', 'edit'), controller.deletePaymentMethod);

module.exports = router;
