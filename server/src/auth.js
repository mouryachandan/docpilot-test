import crypto from 'node:crypto';
import { config } from './config.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(password, salt, 32);
  return crypto.timingSafeEqual(check, Buffer.from(hash, 'hex'));
}

export function issueToken(userId) {
  const payload = Buffer.from(userId, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', config.tokenSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function signaturesMatch(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'UNAUTHORIZED' });
  const parts = token.split('.');
  if (parts.length !== 2) return res.status(401).json({ error: 'UNAUTHORIZED' });
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', config.tokenSecret).update(payload).digest('base64url');
  if (!signaturesMatch(sig, expected)) {
    return res.status(401).json({ error: 'UNAUTHORIZED' });
  }
  const userId = Buffer.from(payload, 'base64url').toString('utf8');
  if (!userId) return res.status(401).json({ error: 'UNAUTHORIZED' });
  req.userId = userId;
  next();
}

export function hmacHex(secret, raw) {
  return crypto.createHmac('sha256', secret).update(raw).digest('hex');
}

export { signaturesMatch };
