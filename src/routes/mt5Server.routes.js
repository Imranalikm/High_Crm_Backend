const express = require('express');
const router = express.Router();
const controller = require('../controllers/mt5Server.controller');
const authenticateToken = require('../middlewares/auth.middleware');
const requirePermission = require('../middlewares/rbac.middleware');

/**
 * Changing MT5 credentials redirects every deposit, withdrawal and account operation,
 * so only Super Admins can add, edit, test, activate or delete servers.
 * Admins with platform settings access can view the list and history (passwords are never returned).
 */
function requireSuperAdmin(req, res, next) {
  if (req.user?.role?.key === 'super_admin') return next();
  return res.status(403).json({ success: false, message: 'Only a Super Admin can change MT5 server settings.' });
}

router.use(authenticateToken);

router.get('/', requirePermission('platform_settings', 'view'), controller.listServers);
router.get('/logs', requirePermission('platform_settings', 'view'), controller.listLogs);
router.get('/health', requirePermission('platform_settings', 'view'), controller.getHealth);
router.post('/health/check', requirePermission('platform_settings', 'view'), controller.checkHealth);
router.put('/alerts', requireSuperAdmin, controller.updateAlertSettings);
router.post('/alerts/test', requireSuperAdmin, controller.sendTestAlert);
router.post('/test', requireSuperAdmin, controller.testConnection);
router.post('/', requireSuperAdmin, controller.createServer);
router.put('/:id', requireSuperAdmin, controller.updateServer);
router.post('/:id/activate', requireSuperAdmin, controller.activateServer);
router.delete('/:id', requireSuperAdmin, controller.deleteServer);

module.exports = router;
