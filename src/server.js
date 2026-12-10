const http = require('http');
const app = require('./app');
const { sequelize } = require('./models');
const seedDatabase = require('./seeders/dbSeeder');
require('dotenv').config();
const { initSocket } = require('./config/socket');

const PORT = process.env.PORT || 5000;

async function startServer() {
  try {
    console.log('[Server] Connecting to database...');
    // Authenticate database connection
    await sequelize.authenticate();
    console.log('[Database] Connection has been established successfully.');

    // Sync database schema.
    // In development mode, { alter: true } matches the database columns to the models.
    // Ensure new attachments column exists on ticket_messages table (avoids buggy sequelize sync alter)
    try {
      await sequelize.query('ALTER TABLE "ticket_messages" ADD COLUMN IF NOT EXISTS "attachments" JSONB;');
      await sequelize.query('ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "attachments" JSONB;');
      // Dashboard primary account (table itself is created by sync on first start)
      try { await sequelize.query('ALTER TABLE IF EXISTS "user_preferences" ADD COLUMN IF NOT EXISTS "primaryLogin" VARCHAR(32);'); } catch (e) { console.warn('[DB] primaryLogin column:', e.message); }
      
      // Add editStatus to bank_accounts
      try {
        await sequelize.query(`ALTER TABLE "bank_accounts" ADD COLUMN IF NOT EXISTS "editStatus" VARCHAR(255) DEFAULT 'none';`);
      } catch(e) {}

      // Demo account support on mt5_accounts
      try {
        await sequelize.query('ALTER TABLE "mt5_accounts" ALTER COLUMN "userId" DROP NOT NULL;');
        await sequelize.query(`ALTER TABLE "mt5_accounts" ADD COLUMN IF NOT EXISTS "accountType" VARCHAR(255) DEFAULT 'LIVE';`);
        await sequelize.query('ALTER TABLE "mt5_accounts" ADD COLUMN IF NOT EXISTS "contactName" VARCHAR(255);');
        await sequelize.query('ALTER TABLE "mt5_accounts" ADD COLUMN IF NOT EXISTS "contactEmail" VARCHAR(255);');
        await sequelize.query('ALTER TABLE "mt5_accounts" ADD COLUMN IF NOT EXISTS "contactPhone" VARCHAR(255);');
        await sequelize.query('ALTER TABLE "mt5_accounts" ADD COLUMN IF NOT EXISTS "contactCountry" VARCHAR(255);');
      } catch(e) {
        console.warn('[Database] mt5_accounts demo columns warning:', e.message);
      }

      // Which company payment account a deposit was paid into
      try {
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "paymentMethodId" INTEGER;');
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "paymentMethodSnapshot" JSONB;');
      } catch(e) {
        console.warn('[Database] deposits payment method columns warning:', e.message);
      }

      // Deposit review/revert tracking, INR→USD conversion, and the 'reverted' status
      try {
        await sequelize.query(`ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "currency" VARCHAR(3) NOT NULL DEFAULT 'USD';`);
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "originalAmount" DECIMAL(15,2);');
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "exchangeRate" DECIMAL(12,4);');
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "reviewedBy" INTEGER;');
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP WITH TIME ZONE;');
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "revertedBy" INTEGER;');
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "revertedAt" TIMESTAMP WITH TIME ZONE;');
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "revertReason" TEXT;');
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "revertDealId" VARCHAR(255);');
        await sequelize.query('ALTER TABLE "deposits" ADD COLUMN IF NOT EXISTS "updatedBy" INTEGER;');
        await sequelize.query('ALTER TABLE "payment_method_settings" ADD COLUMN IF NOT EXISTS "usdInrRate" DECIMAL(12,4) NOT NULL DEFAULT 0;');
        await sequelize.query(`ALTER TABLE "payment_method_settings" ADD COLUMN IF NOT EXISTS "usdInrMode" VARCHAR(10) NOT NULL DEFAULT 'auto';`);
        await sequelize.query('ALTER TABLE "payment_method_settings" ADD COLUMN IF NOT EXISTS "usdInrMarketRate" DECIMAL(12,4);');
        await sequelize.query('ALTER TABLE "payment_method_settings" ADD COLUMN IF NOT EXISTS "usdInrMarginPct" DECIMAL(5,2) NOT NULL DEFAULT 0;');
        await sequelize.query('ALTER TABLE "payment_method_settings" ADD COLUMN IF NOT EXISTS "usdInrRateUpdatedAt" TIMESTAMP WITH TIME ZONE;');
        await sequelize.query('ALTER TABLE "payment_method_settings" ADD COLUMN IF NOT EXISTS "usdInrRateSource" VARCHAR(255);');
        // minDeposit is replaced by minFirstDeposit: carry old values over once (idempotent; the old columns stay unused)
        await sequelize.query(`UPDATE "crm_groups" SET "minFirstDeposit" = "minDeposit", "minDeposit" = 0 WHERE COALESCE("minFirstDeposit", 0) = 0 AND COALESCE("minDeposit", 0) > 0;`);
      } catch(e) {
        console.warn('[Database] deposits review/currency columns warning:', e.message);
      }
      // Separate try: a failure here must not skip the column changes above (and vice versa)
      try {
        await sequelize.query(`ALTER TYPE "enum_deposits_status" ADD VALUE IF NOT EXISTS 'reverted';`);
      } catch(e) {
        console.warn("[Database] could not add 'reverted' to enum_deposits_status:", e.message);
      }

      console.log('[Database] Checked columns on tickets, bank_accounts and mt5_accounts.');
    } catch (e) {
      console.warn('[Database] Optional sync warning:', e.message);
    }

    // Manual notifications: sync() never adds a column to an existing table
    try {
      await sequelize.query('ALTER TABLE IF EXISTS "app_notifications" ADD COLUMN IF NOT EXISTS "broadcastId" INTEGER;');
    } catch (e) {
      console.warn('[Database] app_notifications.broadcastId warning:', e.message);
    }

    await sequelize.sync({ alter: false });
    console.log('[Database] Models synchronized with schema.');
    await sequelize.query('CREATE INDEX IF NOT EXISTS "app_notifications_broadcast_id" ON "app_notifications" ("broadcastId");');

    // Seed database with initial roles, modules, permissions matrix and default Super Admin user
    await seedDatabase();

    // First run only: move the previously hardcoded company payment accounts into the database
    await require('./controllers/paymentMethod.controller').seedDefaultPaymentMethods();

    // First run only: import the MT5 gateway/manager settings from .env as the active MT5 server
    await require('./controllers/mt5Server.controller').seedMt5ServerFromEnv();

    // Create HTTP server
    const server = http.createServer(app);
    
    // Initialize Socket.io
    initSocket(server);

    // Bridge the MT5 live account feed (balance/equity/margin) to Socket.IO
    require('./services/mt5Stream').start().catch((e) =>
      console.error('[MT5 Stream] Failed to start:', e.message)
    );

    // Watch the MT5 gateway API + manager login; alerts admins (email, in-app, sound) on failure
    require('./services/mt5Health').start();

    // Keep the USD/INR rate for INR deposits fresh from the FX API (hourly)
    require('./services/fxRate').start();

    // Start Express server listening
    server.listen(PORT, () => {
      console.log(`[Server] Server is running on port ${PORT} in ${process.env.NODE_ENV || 'development'} mode.`);
      console.log(`[Server] API endpoints available at 2: http://localhost:${PORT}/api`);
    });
  } catch (error) {
    console.error('[Server] Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
// Trigger nodemon restart
