const express = require('express');
const { requireIbCrm } = require('../middlewares/integrationAuth.middleware');
const controller = require('../controllers/ibIntegration.controller');

// Server-to-server API for the IB CRM. Authenticated by API key and signature, never by a login.
const router = express.Router();

router.use(requireIbCrm);
router.post('/ib-accounts', controller.postIbAccount);
router.get('/ib-accounts/:ibId', controller.fetchIbAccount);
router.get('/clients', controller.getClients);
router.get('/clients/:id', controller.getClient);
router.post('/trades', controller.postTrades);
router.get('/symbols', controller.getSymbols);
router.get('/groups', controller.getGroups);
router.get('/positions', controller.getPositions);
router.get('/unreferred-accounts', controller.getUnreferredAccounts);
router.post('/clients/:id/referral', controller.postClientReferral);

module.exports = router;
