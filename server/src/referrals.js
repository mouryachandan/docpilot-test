import crypto from 'node:crypto';

export const REFERRAL_BONUS = 5;
export const MAX_REFERRAL_REWARDS = 20;
export const REFERRAL_CODE_RE = /^[A-Z0-9]{6}$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export function normalizeReferralCode(value) {
  if (value == null) return '';
  return String(value).trim().toUpperCase();
}

export function generateReferralCode() {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  }
  return code;
}

export function uniqueReferralCode(users) {
  const taken = new Set(users.map((u) => u.referralCode).filter(Boolean));
  for (let i = 0; i < 100; i++) {
    const code = generateReferralCode();
    if (!taken.has(code)) return code;
  }
  throw new Error('Could not allocate a unique referral code');
}

export function ensureReferralCode(db, user) {
  if (user.referralCode && REFERRAL_CODE_RE.test(user.referralCode)) return false;
  user.referralCode = uniqueReferralCode(db.users);
  return true;
}

export function readSignupReferral(body) {
  if (!body || typeof body !== 'object') return '';
  if (body.referralCode != null && String(body.referralCode).trim() !== '') {
    return normalizeReferralCode(body.referralCode);
  }
  if (body.ref != null && String(body.ref).trim() !== '') {
    return normalizeReferralCode(body.ref);
  }
  return '';
}
