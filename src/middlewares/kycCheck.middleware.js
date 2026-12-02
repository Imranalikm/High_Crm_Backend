const { Kyc, IbAccountRef } = require('../models');

/**
 * Middleware to ensure the authenticated user has an APPROVED KYC verification status.
 * Admin users are allowed to bypass this check, and so are IBs approved in the IB CRM. That is
 * checked on the IB link, not the isIB flag, which staff can set by hand on any user.
 */
async function requireKycApproved(req, res, next) {
  try {
    // Bypass if user is an admin
    if (req.user && req.user.role && req.user.role.type === 'admin') {
      return next();
    }

    const approvedIb = await IbAccountRef.count({
      where: { userId: req.user.id, state: ['AWAITING_ACCOUNT', 'ACTIVE'] }
    });
    if (approvedIb > 0) {
      return next();
    }

    const kyc = await Kyc.findOne({ where: { userId: req.user.id } });
    
    if (!kyc || kyc.status !== 'approved') {
      return res.status(403).json({
        success: false,
        message: 'KYC identity verification is required to perform this action. Please complete your KYC documents and wait for compliance approval.',
        kycStatus: kyc ? kyc.status : 'not-started'
      });
    }

    next();
  } catch (error) {
    console.error('[KYC Check Middleware] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error during KYC validation.'
    });
  }
}

module.exports = requireKycApproved;
