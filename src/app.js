const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
require('dotenv').config();

const swaggerUi = require('swagger-ui-express');
const swaggerDocument = require('./config/swagger.json');

const apiRoutes = require('./routes');
const errorHandler = require('./middlewares/error.middleware');

const app = express();

// Behind a reverse proxy, read the client IP from X-Forwarded-For (number of trusted proxy hops).
// Set TRUST_PROXY=0 in .env if the app is ever exposed directly, so clients cannot spoof their IP.
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));

// Security Middlewares
// Disabling contentSecurityPolicy allows the Swagger UI assets (CSS/JS) to render correctly.
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: false
}));
app.use(cors({
  origin: function (origin, callback) {
    const allowedOrigins = process.env.CORS_ORIGIN
      ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
      : [];

    // Allow requests with no origin (Postman, curl, server-to-server)
    // or if origin is in the allowed list, or if no CORS_ORIGIN is set (allow all)
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true
}));

// Serve Swagger API documentation
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));

// Logging Middleware
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

// Request parsing
app.use(express.json({
  // The IB CRM signs the exact bytes it sends.
  verify: (req, res, buffer) => {
    if (req.originalUrl.startsWith('/api/v1/integrations/')) req.rawBody = buffer;
  }
}));
app.use(express.urlencoded({ extended: true }));

// Serve uploaded files (login + ownership/admin check required)
const path = require('path');
const requireUploadAccess = require('./middlewares/uploadAccess.middleware');
app.use('/uploads', requireUploadAccess, express.static(path.join(process.cwd(), 'uploads')));

// Health Check Endpoint
app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development'
  });
});

// API Router mounted at /api
app.use('/api', apiRoutes);

// Catch-all route for unmatched paths (404)
app.use((req, res, next) => {
  res.status(404).json({
    success: false,
    message: `API endpoint not found: ${req.method} ${req.originalUrl}`
  });
});

// Global Error Handler Middleware
app.use(errorHandler);

module.exports = app;
