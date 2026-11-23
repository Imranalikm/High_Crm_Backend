/**
 * Encrypts secrets stored in the database (e.g. MT5 gateway/manager passwords) with AES-256-GCM.
 *
 * Key: CONFIG_ENCRYPTION_KEY from .env (any long random string). If it is not set, a key is derived
 * from JWT_SECRET so existing installs keep working, but then changing JWT_SECRET makes stored
 * secrets unreadable (admins would have to re-enter them). Set CONFIG_ENCRYPTION_KEY in production.
 */
const crypto = require('crypto');

const PREFIX = 'enc:v1:';
let warned = false;

function getKey() {
  const source = process.env.CONFIG_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!source) throw new Error('CONFIG_ENCRYPTION_KEY (or JWT_SECRET) must be set to store secrets.');
  if (!process.env.CONFIG_ENCRYPTION_KEY && !warned) {
    warned = true;
    console.warn('[secretBox] CONFIG_ENCRYPTION_KEY is not set; deriving the encryption key from JWT_SECRET.');
  }
  return crypto.createHash('sha256').update(String(source)).digest();
}

function encrypt(plain) {
  if (plain === null || plain === undefined || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + [iv, tag, data].map((b) => b.toString('base64')).join('.');
}

function decrypt(stored) {
  if (!stored) return '';
  if (!String(stored).startsWith(PREFIX)) throw new Error('Stored secret is not in the expected format.');
  const [iv, tag, data] = String(stored).slice(PREFIX.length).split('.').map((s) => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

module.exports = { encrypt, decrypt };
