const express = require('express');
const router = express.Router();
const {
  getNotificationConfig,
  updateNotificationConfig,
  getTemplates,
  getTemplateById,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  getUnreadNotifications,
  getMyNotifications,
  markAsRead,
  markAllAsRead
} = require('../controllers/notification.controller');

const broadcast = require('../controllers/broadcast.controller');

const authenticateToken = require('../middlewares/auth.middleware');
const requirePermission = require('../middlewares/rbac.middleware');

// All settings routes require admin authentication
router.use(authenticateToken);

// Configurations endpoints
router.get('/config', requirePermission('platform_settings', 'view'), getNotificationConfig);
router.put('/config', requirePermission('platform_settings', 'edit'), updateNotificationConfig);

// Templates endpoints
router.get('/templates', requirePermission('platform_settings', 'view'), getTemplates);
router.get('/templates/:id', requirePermission('platform_settings', 'view'), getTemplateById);
router.post('/templates', requirePermission('platform_settings', 'edit'), createTemplate);
router.put('/templates/:id', requirePermission('platform_settings', 'edit'), updateTemplate);
router.delete('/templates/:id', requirePermission('platform_settings', 'edit'), deleteTemplate);

// Manual notifications (staff). Clients reach this router, so each route needs its guard.
router.post('/broadcasts', requirePermission('platform_settings', 'edit'), broadcast.send);
router.post('/broadcasts/preview', requirePermission('platform_settings', 'view'), broadcast.preview);
router.get('/broadcasts', requirePermission('platform_settings', 'view'), broadcast.history);
router.get('/broadcasts/options', requirePermission('platform_settings', 'view'), broadcast.options);
router.get('/broadcasts/clients', requirePermission('platform_settings', 'view'), broadcast.clients);
router.post('/broadcasts/:id/withdraw', requirePermission('platform_settings', 'edit'), broadcast.withdraw);

// App Notification endpoints
router.get('/announcements/unread', broadcast.unread);
router.get('/unread', getUnreadNotifications);
router.get('/my', getMyNotifications);
router.put('/mark-all-read', markAllAsRead);
router.put('/:id/read', markAsRead);

module.exports = router;
