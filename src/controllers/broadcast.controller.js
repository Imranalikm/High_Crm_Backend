const { resolveAudience, listAudienceOptions, searchClients } = require('../services/audience');
const broadcasts = require('../services/broadcast');

/** Expected refusals (4xx) answer directly; anything else goes to the error handler. */
const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error.status && error.status < 500) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    next(error);
  }
};

const send = handle(async (req, res) => {
  const { title, message, audienceType, userIds, groupId, ibCode } = req.body;
  const b = await broadcasts.sendBroadcast({ senderId: req.user.id, title, message, audienceType, userIds, groupId, ibCode });
  res.status(201).json({ success: true, data: { id: b.id, recipientCount: b.recipientCount } });
});

const preview = handle(async (req, res) => {
  const { userIds } = await resolveAudience(req.body);
  res.json({ success: true, data: { count: userIds.length } });
});

const unread = handle(async (req, res) => {
  res.json({ success: true, data: await broadcasts.unreadAnnouncements(req.user.id) });
});

const history = handle(async (req, res) => {
  res.json({ success: true, ...(await broadcasts.listBroadcasts(req.query)) });
});

const withdraw = handle(async (req, res) => {
  res.json({ success: true, data: { removed: await broadcasts.withdrawBroadcast(req.params.id) } });
});

const options = handle(async (req, res) => {
  res.json({ success: true, data: await listAudienceOptions() });
});

const clients = handle(async (req, res) => {
  res.json({ success: true, data: await searchClients(req.query.q) });
});

module.exports = { send, preview, unread, history, withdraw, options, clients };
