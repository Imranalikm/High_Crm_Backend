const nodemailer = require('nodemailer');
const path = require('path');
require('dotenv').config();

// Create transporter using custom SMTP server
const smtpPort = Number(process.env.SMTP_PORT) || 465;
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'mail.smatams.com',
  port: smtpPort,
  secure: smtpPort === 465, // SSL on 465, STARTTLS on 587
  // Reuse one connection: the SMTP host throttles concurrent connections per IP
  pool: true,
  maxConnections: 1,
  // The host is slow to greet (~12s), so allow headroom without nodemailer's 2 min default
  connectionTimeout: 30000,
  greetingTimeout: 30000,
  socketTimeout: 60000,
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  }
});

/**
 * Send OTP Verification Email
 * @param {string} toEmail - Recipient email
 * @param {string} otp - The 6-digit verification code
 */
async function sendOtpEmail(toEmail, otp) {
  const mailOptions = {
    from: `"Smatams" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: 'Smatams - Your OTP Code',
    html: `
      <div style="font-family: 'Inter', sans-serif; color: #334155; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
        <div style="text-align: center; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #f1f5f9;">
          <a href="https://account.smatams.com" target="_blank" style="text-decoration: none; border: none; outline: none; display: inline-block;">
            <img src="cid:logo" alt="Smatams Logo" style="height: 40px; object-fit: contain; border: none;" />
          </a>
        </div>
        <h2 style="color: #0f172a; margin-top: 0;">Email Verification</h2>
        <p style="font-size: 16px; line-height: 1.6;">Your OTP is <b style="font-size: 18px; color: #3b82f6;">${otp}</b>. It is valid for 5 minutes.</p>
        <p style="font-size: 13px; color: #94a3b8; margin-top: 24px; border-top: 1px solid #f1f5f9; padding-top: 16px;">&copy; ${new Date().getFullYear()} Smatams. All rights reserved.</p>
      </div>
    `,
    attachments: [{
      filename: 'logo.png',
      path: path.join(__dirname, 'logo.png'),
      cid: 'logo',
      contentDisposition: 'inline'
    }]
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[Email] OTP sent to ${toEmail}. Message ID: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error(`[Email Error] Failed to send email to ${toEmail}:`, error.message);
    console.log(`\n🔑 [DEVELOPMENT FALLBACK] >>> OTP for ${toEmail} is: ${otp} <<<\n`);
    return false;
  }
}

/**
 * Send OTP Verification Success Email
 * @param {string} toEmail - Recipient email
 * @param {string} name - Recipient name
 */
async function sendVerificationSuccessEmail(toEmail, name) {
  const portalUrl = process.env.CLIENT_PORTAL_URL || 'http://localhost:5173';
  const mailOptions = {
    from: `"Smatams" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: 'Smatams - Account Verified Successfully!',
    html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>Account Verified Successfully</title>
        <style>
          body {
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            background-color: #f4f6f9;
            color: #334155;
            margin: 0;
            padding: 0;
            -webkit-font-smoothing: antialiased;
          }
          .wrapper {
            width: 100%;
            table-layout: fixed;
            background-color: #f4f6f9;
            padding: 40px 0;
          }
          .container {
            max-width: 600px;
            margin: 0 auto;
            background-color: #ffffff;
            border-radius: 12px;
            overflow: hidden;
            box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -1px rgba(0, 0, 0, 0.03);
            border: 1px solid #e2e8f0;
          }
          .header {
            background-color: #284cf4;
            padding: 24px;
            text-align: center;
          }
          .content {
            padding: 40px 32px;
          }
          .success-icon {
            font-size: 48px;
            text-align: center;
            margin-bottom: 24px;
          }
          .content h2 {
            font-size: 20px;
            color: #0f172a;
            margin-top: 0;
            margin-bottom: 16px;
            font-weight: 600;
          }
          .content p {
            font-size: 16px;
            line-height: 1.6;
            color: #475569;
            margin-bottom: 24px;
          }
          .button-container {
            text-align: center;
            margin: 32px 0 16px 0;
          }
          .btn {
            display: inline-block;
            background-color: #3b82f6;
            color: #ffffff !important;
            text-decoration: none;
            padding: 12px 32px;
            font-weight: 600;
            border-radius: 8px;
            font-size: 16px;
          }
          .footer {
            background-color: #f8fafc;
            padding: 24px 32px;
            text-align: center;
            border-top: 1px solid #e2e8f0;
            font-size: 13px;
            color: #94a3b8;
          }
        </style>
      </head>
      <body>
        <div class="wrapper">
          <div class="container">
            <div class="header">
              <a href="https://account.smatams.com" target="_blank" style="text-decoration: none; border: none; outline: none; display: inline-block; margin-bottom: 8px;">
                <img src="cid:logo" alt="Smatams Logo" style="height: 40px; object-fit: contain; border: none;" />
              </a>
              <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.5px;">Smatams</h1>
            </div>
            <div class="content">
              <div class="success-icon">🎉</div>
              <h2>Verification Successful!</h2>
              <p>Hello ${name || 'Trader'},</p>
              <p>Your email verification is complete, and your account has been successfully activated. You now have full access to our Smatams client area and trading features.</p>
              <p>Click the button below to log in and get started on your trading journey.</p>
              <div class="button-container">
                <a href="${portalUrl}" class="btn" target="_blank">Access Client Portal</a>
              </div>
            </div>
            <div class="footer">
              <p>&copy; ${new Date().getFullYear()} Smatams. All rights reserved.</p>
              <p>If you did not register for this account, please contact our support team immediately.</p>
            </div>
          </div>
        </div>
      </body>
      </html>
    `,
    attachments: [{
      filename: 'logo.png',
      path: path.join(__dirname, 'logo.png'),
      cid: 'logo',
      contentDisposition: 'inline'
    }]
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[Email] Verification success email sent to ${toEmail}. Message ID: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error(`[Email Error] Failed to send verification success email to ${toEmail}:`, error.message);
    return false;
  }
}

/**
 * Send MT5 Trading Account Credentials Email
 * @param {string} toEmail - Recipient email
 * @param {string} name - Recipient name
 * @param {string} login - MT5 Account Login ID
 * @param {string} mPassword - Master Password
 * @param {string} iPassword - Investor Password
 * @param {string} groupName - CRM/MT5 Group Name
 * @param {string} leverage - Leverage
 * @param {string} server - MT5 Server name
 * @param {boolean} [isDemo=false] - Whether this is a demo account
 */
async function sendMt5CredentialsEmail(toEmail, name, login, mPassword, iPassword, groupName, leverage, server, isDemo = false) {
  const accountLabel = isDemo ? 'MT5 Demo Account' : 'MT5 Trading Account';
  const portalUrl = process.env.CLIENT_PORTAL_URL || 'http://localhost:5173';
  const mailOptions = {
    from: `"Smatams" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: `Smatams - Your ${accountLabel} Credentials`,
    html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>Your MT5 Account Credentials</title>
        <style>
          body {
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            background-color: #f4f6f9;
            color: #334155;
            margin: 0;
            padding: 0;
            -webkit-font-smoothing: antialiased;
          }
          .wrapper {
            width: 100%;
            table-layout: fixed;
            background-color: #f4f6f9;
            padding: 40px 0;
          }
          .container {
            max-width: 600px;
            margin: 0 auto;
            background-color: #ffffff;
            border-radius: 12px;
            overflow: hidden;
            box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -1px rgba(0, 0, 0, 0.03);
            border: 1px solid #e2e8f0;
          }
          .header {
            background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
            padding: 24px;
            text-align: center;
          }
          .content {
            padding: 40px 32px;
          }
          .content h2 {
            font-size: 20px;
            color: #0f172a;
            margin-top: 0;
            margin-bottom: 16px;
            font-weight: 600;
          }
          .content p {
            font-size: 16px;
            line-height: 1.6;
            color: #475569;
            margin-bottom: 24px;
          }
          .cred-card {
            background-color: #f8fafc;
            border: 1px solid #e2e8f0;
            border-radius: 8px;
            padding: 24px;
            margin-bottom: 24px;
          }
          .cred-title {
            font-size: 14px;
            color: #64748b;
            text-transform: uppercase;
            font-weight: 600;
            letter-spacing: 0.5px;
            margin-bottom: 16px;
            border-bottom: 1px solid #e2e8f0;
            padding-bottom: 8px;
          }
          .warning-box {
            background-color: #fffbeb;
            border-left: 4px solid #f59e0b;
            padding: 16px;
            border-radius: 4px;
            margin-bottom: 24px;
          }
          .warning-box p {
            color: #78350f;
            font-size: 14px;
            line-height: 1.5;
            margin: 0;
          }
          .button-container {
            text-align: center;
            margin: 32px 0 16px 0;
          }
          .btn {
            display: inline-block;
            background-color: #10b981;
            color: #ffffff !important;
            text-decoration: none;
            padding: 12px 32px;
            font-weight: 600;
            border-radius: 8px;
            font-size: 16px;
          }
          .footer {
            background-color: #f8fafc;
            padding: 24px 32px;
            text-align: center;
            border-top: 1px solid #e2e8f0;
            font-size: 13px;
            color: #94a3b8;
          }
        </style>
      </head>
      <body>
        <div class="wrapper">
          <div class="container">
            <div class="header">
              <a href="https://account.smatams.com" target="_blank" style="text-decoration: none; border: none; outline: none; display: inline-block; margin-bottom: 8px;">
                <img src="cid:logo" alt="Smatams Logo" style="height: 40px; object-fit: contain; border: none;" />
              </a>
              <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.5px;">Smatams Trading</h1>
            </div>
            <div class="content">
              <h2>Your ${accountLabel} is Ready!</h2>
              <p>Hello ${name || 'Trader'},</p>
              <p>Your MetaTrader 5 (MT5) ${isDemo ? 'demo' : 'trading'} account has been successfully created. Here are your account credentials and connection details:</p>
              
              <div class="cred-card">
                <div class="cred-title">Account Details</div>
                
                <table style="width: 100%; border-collapse: collapse;">
                  <tr>
                    <td style="padding: 8px 0; color: #64748b; font-weight: 500;">MT5 Login ID:</td>
                    <td style="padding: 8px 0; text-align: right; color: #0f172a; font-weight: bold; font-family: monospace; font-size: 16px;">${login}</td>
                  </tr>
                  <tr>
                    <td style="padding: 12px 0; color: #64748b; font-weight: 500;">Master Password:</td>
                    <td style="padding: 12px 0; text-align: right; font-family: monospace; font-size: 16px;">
                      <span style="color: #ef4444; font-weight: bold; background-color: #fee2e2; padding: 6px 10px; border-radius: 6px; border: 1px solid #fecaca; user-select: all; -webkit-user-select: all;">${mPassword}</span>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding: 12px 0; color: #64748b; font-weight: 500;">Investor Password:</td>
                    <td style="padding: 12px 0; text-align: right; font-family: monospace; font-size: 16px;">
                      <span style="color: #0f172a; font-weight: bold; background-color: #e2e8f0; padding: 6px 10px; border-radius: 6px; border: 1px solid #cbd5e1; user-select: all; -webkit-user-select: all;">${iPassword}</span>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding: 8px 0; color: #64748b; font-weight: 500;">Server:</td>
                    <td style="padding: 8px 0; text-align: right; color: #0f172a; font-weight: 600;">${server || process.env.MT5_SERVER_NAME || 'Agile'}</td>
                  </tr>
                  <tr>
                    <td style="padding: 8px 0; color: #64748b; font-weight: 500;">Account Type (Group):</td>
                    <td style="padding: 8px 0; text-align: right; color: #0f172a; font-weight: 600;">${groupName}</td>
                  </tr>
                  <tr>
                    <td style="padding: 8px 0; color: #64748b; font-weight: 500;">Leverage:</td>
                    <td style="padding: 8px 0; text-align: right; color: #0f172a; font-weight: 600;">${leverage}</td>
                  </tr>
                </table>
              </div>

              <div class="warning-box">
                <p><strong>⚠️ Security Notice:</strong> The Master Password grants complete trading access to your account. Keep these credentials confidential. Smatams staff will never ask for your passwords.</p>
              </div>

              <p>To start trading, download the MetaTrader 5 platform on your device and connect using the login details and server listed above.</p>
              
              <div class="button-container">
                <a href="${portalUrl}" class="btn" target="_blank">Launch Client Area</a>
              </div>
            </div>
            <div class="footer">
              <p>&copy; ${new Date().getFullYear()} Smatams. All rights reserved.</p>
              <p>For assistance, please reply to this email or contact support in your client area.</p>
            </div>
          </div>
        </div>
      </body>
      </html>
    `,
    attachments: [{
      filename: 'logo.png',
      path: path.join(__dirname, 'logo.png'),
      cid: 'logo',
      contentDisposition: 'inline'
    }]
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[Email] MT5 credentials email sent to ${toEmail}. Message ID: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error(`[Email Error] Failed to send MT5 credentials email to ${toEmail}:`, error.message);
    return false;
  }
}

/**
 * Send Password Reset OTP Email
 * @param {string} toEmail - Recipient email
 * @param {string} otp - The 6-digit reset code
 */
async function sendPasswordResetEmail(toEmail, otp) {
  const mailOptions = {
    from: `"Smatams" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: 'Smatams - Password Reset Code',
    html: `
      <div style="font-family: 'Inter', sans-serif; color: #334155; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
        <div style="text-align: center; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #f1f5f9;">
          <a href="https://account.smatams.com" target="_blank" style="text-decoration: none; border: none; outline: none; display: inline-block;">
            <img src="cid:logo" alt="Smatams Logo" style="height: 40px; object-fit: contain; border: none;" />
          </a>
        </div>
        <h2 style="color: #0f172a; margin-top: 0;">Password Reset</h2>
        <p style="font-size: 16px; line-height: 1.6;">Your password reset code is <b style="font-size: 18px; color: #ef4444;">${otp}</b>. It is valid for 5 minutes.</p>
        <p style="font-size: 15px; line-height: 1.6; color: #64748b;">If you did not request this, please ignore this email.</p>
        <p style="font-size: 13px; color: #94a3b8; margin-top: 24px; border-top: 1px solid #f1f5f9; padding-top: 16px;">&copy; ${new Date().getFullYear()} Smatams. All rights reserved.</p>
      </div>
    `,
    attachments: [{
      filename: 'logo.png',
      path: path.join(__dirname, 'logo.png'),
      cid: 'logo',
      contentDisposition: 'inline'
    }]
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[Email] Password reset code sent to ${toEmail}. Message ID: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error(`[Email Error] Failed to send email to ${toEmail}:`, error.message);
    console.log(`\n🔑 [DEVELOPMENT FALLBACK] >>> Password Reset OTP for ${toEmail} is: ${otp} <<<\n`);
    return false;
  }
}

/**
 * Send MT5 Password Update Email
 * @param {string} toEmail - Recipient email
 * @param {string} name - Recipient name
 * @param {string} login - MT5 Account Login ID
 * @param {string} mPassword - New Master Password
 * @param {string} iPassword - New Investor Password
 */
async function sendMt5PasswordUpdateEmail(toEmail, name, login, mPassword, iPassword) {
  const mailOptions = {
    from: `"Smatams" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: 'Smatams - MT5 Passwords Updated',
    html: `
      <div style="font-family: 'Inter', sans-serif; color: #334155; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
        <div style="text-align: center; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #f1f5f9;">
          <a href="https://account.smatams.com" target="_blank" style="text-decoration: none; border: none; outline: none; display: inline-block;">
            <img src="cid:logo" alt="Smatams Logo" style="height: 40px; object-fit: contain; border: none;" />
          </a>
        </div>
        <h2 style="color: #0f172a; margin-top: 0;">MT5 Passwords Updated</h2>
        <p>Hello ${name || 'Trader'},</p>
        <p>The passwords for your MT5 account <b>${login}</b> have been successfully updated.</p>
        <div style="background-color: #f8fafc; padding: 20px; border-radius: 8px; border: 1px solid #e2e8f0; margin-bottom: 20px;">
          <p style="margin: 0 0 16px 0; display: flex; justify-content: space-between; align-items: center;">
            <strong>Master Password:</strong> 
            <span style="font-family: monospace; color: #ef4444; font-weight: bold; background-color: #fee2e2; padding: 6px 10px; border-radius: 6px; border: 1px solid #fecaca; user-select: all; -webkit-user-select: all; font-size: 16px;">${mPassword}</span>
          </p>
          <p style="margin: 0; display: flex; justify-content: space-between; align-items: center;">
            <strong>Investor Password:</strong> 
            <span style="font-family: monospace; color: #0f172a; font-weight: bold; background-color: #e2e8f0; padding: 6px 10px; border-radius: 6px; border: 1px solid #cbd5e1; user-select: all; -webkit-user-select: all; font-size: 16px;">${iPassword}</span>
          </p>
        </div>
        <p style="font-size: 15px; color: #64748b;">Please keep these credentials safe.</p>
        <p style="font-size: 13px; color: #94a3b8; margin-top: 24px; border-top: 1px solid #f1f5f9; padding-top: 16px;">&copy; ${new Date().getFullYear()} Smatams. All rights reserved.</p>
      </div>
    `,
    attachments: [{
      filename: 'logo.png',
      path: path.join(__dirname, 'logo.png'),
      cid: 'logo',
      contentDisposition: 'inline'
    }]
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[Email] MT5 password update email sent to ${toEmail}. Message ID: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error(`[Email Error] Failed to send MT5 password update email to ${toEmail}:`, error.message);
    return false;
  }
}

/**
 * Send KYC Approval Success Email
 * @param {string} toEmail - Recipient email
 * @param {string} name - Recipient name
 */
async function sendKycApprovalEmail(toEmail, name) {
  const mailOptions = {
    from: `"Smatams" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: 'Smatams - KYC Verification Approved',
    html: `
      <div style="font-family: 'Inter', sans-serif; color: #334155; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
        <div style="text-align: center; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #f1f5f9;">
          <a href="https://account.smatams.com" target="_blank" style="text-decoration: none; border: none; outline: none; display: inline-block;">
            <img src="cid:logo" alt="Smatams Logo" style="height: 40px; object-fit: contain; border: none;" />
          </a>
        </div>
        <h2 style="color: #0f172a; margin-top: 0; text-align: center;">KYC Verification Complete</h2>
        <p>Hello ${name || 'Trader'},</p>
        <p style="font-size: 16px; line-height: 1.6; color: #475569;">
          We are pleased to inform you that your KYC verification is successfully completed.
        </p>
        <p style="font-size: 16px; line-height: 1.6; color: #475569;">
          Your account is now fully approved.
        </p>
        <p style="font-size: 13px; color: #94a3b8; margin-top: 24px; border-top: 1px solid #f1f5f9; padding-top: 16px; text-align: center;">&copy; ${new Date().getFullYear()} Smatams. All rights reserved.</p>
      </div>
    `,
    attachments: [{
      filename: 'logo.png',
      path: path.join(__dirname, 'logo.png'),
      cid: 'logo',
      contentDisposition: 'inline'
    }]
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[Email] KYC approval email sent to ${toEmail}. Message ID: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error(`[Email Error] Failed to send KYC approval email to ${toEmail}:`, error.message);
    return false;
  }
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * MT5 connection alert for admins (gateway API or manager login failed / recovered).
 * @param {string[]} recipients
 * @param {{ kind: 'down'|'recovered'|'test', component: 'api'|'manager', serverLabel: string,
 *           address?: string, error?: string, since?: Date, downFor?: string }} a
 */
async function sendMt5AlertEmail(recipients, a) {
  if (!recipients?.length) return false;
  const adminUrl = String(process.env.ADMIN_PORTAL_URL || process.env.CLIENT_PORTAL_URL || 'http://localhost:5173').replace(/\/+$/, '');
  const what = a.component === 'manager' ? 'MT5 manager login' : 'MT5 gateway API';
  const isDown = a.kind === 'down';
  const isTest = a.kind === 'test';
  const color = isDown ? '#dc2626' : isTest ? '#2563eb' : '#16a34a';
  const subject = isTest
    ? 'Smatams - Test MT5 alert'
    : isDown
      ? `Smatams - ALERT: ${what} is failing`
      : `Smatams - Resolved: ${what} is working again`;
  const heading = isTest ? 'This is a test alert' : isDown ? `${what} is failing` : `${what} is working again`;
  const intro = isTest
    ? 'MT5 failure alerts reach this address. You will get an email like this if the gateway API or the manager login stops working.'
    : isDown
      ? (a.component === 'manager'
        ? 'The CRM can reach the gateway, but the gateway cannot log in to the MT5 server with the manager account. Deposits, withdrawals, balance operations and new accounts will fail until this is fixed.'
        : 'The CRM cannot log in to the MT5 gateway API. Deposits, withdrawals, balance operations, new accounts and the live feed will fail until this is fixed.')
      : `The connection recovered${a.downFor ? ` after ${escapeHtml(a.downFor)}` : ''}. MT5 operations are going through again.`;

  const row = (label, value) => (value
    ? `<tr><td style="padding:6px 12px 6px 0;color:#64748b;font-size:13px;white-space:nowrap;vertical-align:top;">${label}</td><td style="padding:6px 0;color:#0f172a;font-size:13px;font-family:Consolas,monospace;word-break:break-all;">${escapeHtml(value)}</td></tr>`
    : '');

  const mailOptions = {
    from: `"Smatams" <${process.env.EMAIL_USER}>`,
    to: recipients.join(','),
    subject,
    html: `
      <div style="font-family: 'Inter', sans-serif; color: #334155; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
        <div style="text-align: center; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #f1f5f9;">
          <img src="cid:logo" alt="Smatams Logo" style="height: 40px; object-fit: contain; border: none;" />
        </div>
        <div style="border-left: 4px solid ${color}; padding: 4px 0 4px 14px; margin-bottom: 18px;">
          <h2 style="color: ${color}; margin: 0; font-size: 20px;">${heading}</h2>
        </div>
        <p style="font-size: 15px; line-height: 1.6; color: #475569;">${intro}</p>
        <table style="border-collapse: collapse; margin: 16px 0;">
          ${row('Server', a.serverLabel)}
          ${row('Address', a.address)}
          ${row(isDown ? 'Failing since' : 'Time', (a.since || new Date()).toUTCString())}
          ${row('Error', a.error)}
        </table>
        ${isDown ? '<p style="font-size: 14px; line-height: 1.6; color: #475569;">Check that the gateway is running and the credentials in Settings &rarr; MT5 servers are still valid. You will get another email when it recovers.</p>' : ''}
        <p style="margin: 22px 0;"><a href="${adminUrl}/admin/settings/mt5-servers" style="background:#0f172a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px;font-weight:600;">Open MT5 servers</a></p>
        <p style="font-size: 13px; color: #94a3b8; margin-top: 24px; border-top: 1px solid #f1f5f9; padding-top: 16px; text-align: center;">Automatic alert from the Smatams CRM. Change who receives it in Settings &rarr; MT5 servers.</p>
      </div>
    `,
    attachments: [{
      filename: 'logo.png',
      path: path.join(__dirname, 'logo.png'),
      cid: 'logo',
      contentDisposition: 'inline'
    }]
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[Email] MT5 ${a.kind} alert sent to ${recipients.length} recipient(s). Message ID: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error('[Email Error] Failed to send MT5 alert email:', error.message);
    return false;
  }
}

/**
 * Tells a newly approved IB how to reach their CRM user, which has no password of its own yet.
 */
async function sendIbWelcomeEmail(toEmail, name) {
  const portalUrl = process.env.CLIENT_PORTAL_URL || 'http://localhost:5173';
  await transporter.sendMail({
    from: `"Smatams" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: 'Smatams - Your account is ready',
    html: `
      <div style="font-family: 'Inter', sans-serif; color: #334155; max-width: 600px; margin: 0 auto; padding: 20px;">
        <p>Hello ${name.replace(/[<>&"]/g, '')},</p>
        <p>You have been approved as an introducing broker, and your Smatams account is ready.</p>
        <p>To sign in the first time, open <a href="${portalUrl}">${portalUrl}</a>, choose <strong>Forgot password</strong> and enter this email address.</p>
        <p>If you want to receive commission on MT5, open a live trading account after signing in. The first one you open becomes your payout account.</p>
      </div>
    `
  });
}

module.exports = {
  sendIbWelcomeEmail,
  sendMt5AlertEmail,
  sendOtpEmail,
  sendVerificationSuccessEmail,
  sendMt5CredentialsEmail,
  sendPasswordResetEmail,
  sendMt5PasswordUpdateEmail,
  sendKycApprovalEmail
};
