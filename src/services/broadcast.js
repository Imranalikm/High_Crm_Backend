// Manual notifications: one broadcast row plus one app_notifications row per recipient.
const { Op } = require('sequelize');
const socket = require('../config/socket');
const { sequelize, NotificationBroadcast, AppNotification, User } = require('../models');
const { resolveAudience } = require('./audience');

const TITLE_MAX = 120;
const MESSAGE_MAX = 1000;
const DUPLICATE_WINDOW_MS = 60 * 1000;
const BATCH = 500;

class BroadcastError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'BroadcastError';
    this.status = status;
  }
}

function text(value, label, max) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) throw new BroadcastError(`${label} is required.`);
  if (trimmed.length > max) throw new BroadcastError(`${label} can be at most ${max} characters.`);
  return trimmed;
}

async function sendBroadcast({ senderId, title, message, ...audience }) {
  const content = { title: text(title, 'Title', TITLE_MAX), message: text(message, 'Message', MESSAGE_MAX) };
  const { userIds, label, ref } = await resolveAudience(audience);
  if (!userIds.length) throw new BroadcastError('Nobody matches this audience.');

  const { broadcast, rows } = await sequelize.transaction(async (transaction) => {
    // One send at a time per sender, so a double click cannot slip past the duplicate check
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
      replacements: { key: `broadcast:${senderId}` },
      transaction,
    });
    const recent = await NotificationBroadcast.findAll({
      where: {
        sentBy: senderId,
        ...content,
        audienceType: audience.audienceType,
        withdrawnAt: null,
        createdAt: { [Op.gt]: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
      },
      transaction,
    });
    if (recent.some((r) => JSON.stringify(r.audienceRef) === JSON.stringify(ref))) {
      throw new BroadcastError('This message was just sent to the same audience.', 409);
    }

    const created = await NotificationBroadcast.create(
      { ...content, audienceType: audience.audienceType, audienceRef: ref, audienceLabel: label, recipientCount: userIds.length, sentBy: senderId },
      { transaction },
    );
    const deliveries = [];
    for (let i = 0; i < userIds.length; i += BATCH) {
      deliveries.push(...await AppNotification.bulkCreate(
        userIds.slice(i, i + BATCH).map((userId) => ({ userId, ...content, type: 'announcement', broadcastId: created.id, isRead: false })),
        { transaction, returning: true },
      ));
    }
    return { broadcast: created, rows: deliveries };
  });

  // Live delivery only after commit; a socket problem never fails the send
  for (const row of rows) {
    try {
      socket.getIo().to(`user_${row.userId}`).emit('new_notification', row.toJSON());
    } catch { /* socket not ready: the client picks it up on next load */ }
  }
  return broadcast;
}

async function unreadAnnouncements(userId) {
  return AppNotification.findAll({
    where: { userId, type: 'announcement', isRead: false },
    order: [['createdAt', 'ASC'], ['id', 'ASC']],
    limit: 50,
  });
}

async function listBroadcasts({ page, limit }) {
  const size = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const current = Math.max(parseInt(page, 10) || 1, 1);
  const { rows, count } = await NotificationBroadcast.findAndCountAll({
    include: [{ model: User, as: 'sender', attributes: ['name'] }],
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: size,
    offset: (current - 1) * size,
  });
  const reads = await AppNotification.count({
    where: { broadcastId: rows.map((r) => r.id), isRead: true },
    group: ['broadcastId'],
  });
  const readCounts = new Map(reads.map((r) => [r.broadcastId, Number(r.count)]));
  return {
    total: count,
    data: rows.map((r) => ({
      id: r.id,
      title: r.title,
      message: r.message,
      audienceType: r.audienceType,
      audienceLabel: r.audienceLabel,
      recipientCount: r.recipientCount,
      readCount: readCounts.get(r.id) || 0,
      senderName: r.sender?.name || '',
      sentAt: r.createdAt,
      withdrawnAt: r.withdrawnAt,
    })),
  };
}

/** Removes the copies nobody has read yet. Whoever already read it keeps it. */
async function withdrawBroadcast(rawId) {
  const id = Number(rawId);
  const valid = Number.isInteger(id) && id > 0 && id <= 2147483647;
  const broadcast = valid ? await NotificationBroadcast.findByPk(id) : null;
  if (!broadcast) throw new BroadcastError('Message not found.', 404);

  return sequelize.transaction(async (transaction) => {
    const [claimed] = await NotificationBroadcast.update(
      { withdrawnAt: new Date() },
      { where: { id, withdrawnAt: null }, transaction },
    );
    if (!claimed) throw new BroadcastError('This message was already withdrawn.', 409);
    return AppNotification.destroy({ where: { broadcastId: id, isRead: false }, transaction });
  });
}

module.exports = { sendBroadcast, unreadAnnouncements, listBroadcasts, withdrawBroadcast, BroadcastError };
