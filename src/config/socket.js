const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { User, Role } = require('../models');

let io;

const initSocket = (server) => {
  io = new Server(server, {
    cors: {
      origin: '*', // Should match CORS settings in app.js for production
      methods: ['GET', 'POST']
    }
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || socket.handshake.query?.token;
      if (!token) {
        return next(new Error('Authentication error: Token missing'));
      }

      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findByPk(decoded.id, {
        include: [{ model: Role, as: 'role' }]
      });
      
      if (!user) {
        return next(new Error('Authentication error: User not found'));
      }

      socket.user = user;
      next();
    } catch (err) {
      console.error('[Socket.io] Auth error:', err.message);
      next(new Error('Authentication error'));
    }
  });

  io.on('connection', (socket) => {
    console.log(`[Socket.io] User connected: ${socket.user.id} (${socket.user.name})`);

    // Personal room (live MT5 account updates for this user's own accounts)
    socket.join(`user_${socket.user.id}`);

    // Join admin_room if applicable
    if (socket.user.role && socket.user.role.type !== 'user') {
      socket.join('admin_room');
      console.log(`[Socket.io] User ${socket.user.id} joined admin_room`);
    }

    // Staff: current MT5 connection health (drives the admin failure banner + alarm)
    socket.on('mt5:health:snapshot', () => {
      if (!socket.user.role || socket.user.role.type === 'user') return;
      socket.emit('mt5:health', require('../services/mt5Health').snapshot());
    });

    // Client asks for the current live MT5 snapshot (filtered to what it may see)
    socket.on('mt5:snapshot', () => {
      const mt5Stream = require('../services/mt5Stream'); // lazy: avoids circular require
      socket.emit('mt5:accounts', mt5Stream.snapshotFor(socket.user));
      socket.emit('mt5:status', mt5Stream.status());
    });

    // Admin asks for the full list of open MT5 positions
    socket.on('mt5:positions:snapshot', () => {
      if (!socket.user.role || socket.user.role.type === 'user') return;
      const mt5Stream = require('../services/mt5Stream');
      socket.emit('mt5:positions', { reset: true, upsert: mt5Stream.positionsSnapshotFor(socket.user), remove: [] });
      socket.emit('mt5:status', mt5Stream.status());
    });

    // Users and admins can join specific ticket rooms to receive real-time updates
    socket.on('join_ticket', (ticketId) => {
      socket.join(`ticket_${ticketId}`);
      console.log(`[Socket.io] User ${socket.user.id} joined room ticket_${ticketId}`);
    });

    socket.on('leave_ticket', (ticketId) => {
      socket.leave(`ticket_${ticketId}`);
      console.log(`[Socket.io] User ${socket.user.id} left room ticket_${ticketId}`);
    });

    socket.on('disconnect', () => {
      console.log(`[Socket.io] User disconnected: ${socket.user.id}`);
    });
  });

  return io;
};

const getIo = () => {
  if (!io) {
    throw new Error('Socket.io not initialized!');
  }
  return io;
};

module.exports = {
  initSocket,
  getIo
};
