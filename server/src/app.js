import express from 'express';
import { readDb, writeDb, newId, withLock } from './db.js';
import { hashPassword, verifyPassword, issueToken, requireAuth, hmacHex, signaturesMatch } from './auth.js';
import { PACKS, DAY_MS, isPlanActive } from './plans.js';
import { config } from './config.js';
import {
  REFERRAL_BONUS,
  MAX_REFERRAL_REWARDS,
  REFERRAL_CODE_RE,
  uniqueReferralCode,
  ensureReferralCode,
  readSignupReferral,
} from './referrals.js';

export const TOOLS = ['compress', 'merge', 'split', 'ocr', 'convert'];
const FREE_CREDITS_ON_SIGNUP = 3;

function publicUser(user) {
  const { passwordHash, referredByUserId, referralRewardCount, ...rest } = user;
  return { ...rest, planActive: isPlanActive(user) };
}

// Pretend to do the real file work (compress, OCR ...). Takes a little time.
function processFile(tool, file) {
  return new Promise((resolve) => setTimeout(() => resolve({ tool, fileId: file.id }), 300));
}

export function createApp() {
  const app = express();

  // Webhook needs the raw body to check the signature.
  app.use('/api/payments/webhook', express.raw({ type: '*/*' }));
  app.use(express.json());

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  // ---------- Auth ----------
  app.post('/api/auth/signup', async (req, res) => {
    const { name, email, password } = req.body || {};
    if (!name || !email || !password) return res.status(400).json({ error: 'MISSING_FIELDS' });
    if (String(password).length < 6) return res.status(400).json({ error: 'WEAK_PASSWORD' });

    const referralCode = readSignupReferral(req.body);
    if (referralCode && !REFERRAL_CODE_RE.test(referralCode)) {
      return res.status(400).json({ error: 'INVALID_REFERRAL_CODE' });
    }

    try {
      const result = await withLock(async () => {
        const db = await readDb();
        const cleanEmail = String(email).trim().toLowerCase();
        if (db.users.some((u) => u.email === cleanEmail)) {
          const err = new Error('EMAIL_TAKEN');
          err.status = 409;
          err.code = 'EMAIL_TAKEN';
          throw err;
        }

        let referrer = null;
        if (referralCode) {
          referrer = db.users.find((u) => u.referralCode === referralCode);
          if (!referrer) {
            const err = new Error('INVALID_REFERRAL_CODE');
            err.status = 400;
            err.code = 'INVALID_REFERRAL_CODE';
            throw err;
          }
        }

        const user = {
          id: newId('u'),
          name: String(name).trim(),
          email: cleanEmail,
          passwordHash: hashPassword(String(password)),
          credits: FREE_CREDITS_ON_SIGNUP + (referrer ? REFERRAL_BONUS : 0),
          plan: null,
          planExpiresAt: null,
          createdAt: Date.now(),
          referralCode: uniqueReferralCode(db.users),
          referralRewardCount: 0,
          referredByUserId: referrer ? referrer.id : null,
        };

        if (referrer) {
          if ((referrer.referralRewardCount || 0) < MAX_REFERRAL_REWARDS) {
            referrer.credits += REFERRAL_BONUS;
            referrer.referralRewardCount = (referrer.referralRewardCount || 0) + 1;
          }
        }

        db.users.push(user);
        await writeDb(db);
        return user;
      });

      res.status(201).json({ token: issueToken(result.id), user: publicUser(result) });
    } catch (err) {
      if (err.code === 'EMAIL_TAKEN' || err.code === 'INVALID_REFERRAL_CODE') {
        return res.status(err.status).json({ error: err.code });
      }
      throw err;
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const { email, password } = req.body || {};
    const db = await readDb();
    const user = db.users.find((u) => u.email === String(email || '').trim().toLowerCase());
    if (!user || !verifyPassword(String(password || ''), user.passwordHash)) {
      return res.status(401).json({ error: 'INVALID_LOGIN' });
    }
    if (ensureReferralCode(db, user)) await writeDb(db);
    res.json({ token: issueToken(user.id), user: publicUser(user) });
  });

  app.get('/api/me', requireAuth, async (req, res) => {
    const db = await readDb();
    const user = db.users.find((u) => u.id === req.userId);
    if (!user) return res.status(401).json({ error: 'UNAUTHORIZED' });
    if (ensureReferralCode(db, user)) await writeDb(db);
    res.json({ user: publicUser(user) });
  });

  // ---------- Files ----------
  app.get('/api/files', requireAuth, async (req, res) => {
    const db = await readDb();
    res.json({ items: db.files.filter((f) => f.ownerId === req.userId) });
  });

  app.get('/api/files/:id', requireAuth, async (req, res) => {
    const db = await readDb();
    const file = db.files.find((f) => f.id === req.params.id && f.ownerId === req.userId);
    if (!file) return res.status(404).json({ error: 'FILE_NOT_FOUND' });
    res.json({ file });
  });

  // ---------- Tools ----------
  app.post('/api/tools/run', requireAuth, async (req, res) => {
    const { tool, fileId } = req.body || {};
    if (!TOOLS.includes(tool)) return res.status(400).json({ error: 'UNKNOWN_TOOL' });

    try {
      const payload = await withLock(async () => {
        const db = await readDb();
        const user = db.users.find((u) => u.id === req.userId);
        if (!user) {
          const err = new Error('UNAUTHORIZED');
          err.status = 401;
          err.code = 'UNAUTHORIZED';
          throw err;
        }
        const file = db.files.find((f) => f.id === fileId && f.ownerId === user.id);
        if (!file) {
          const err = new Error('FILE_NOT_FOUND');
          err.status = 404;
          err.code = 'FILE_NOT_FOUND';
          throw err;
        }

        const unlimited = isPlanActive(user);
        if (!unlimited && user.credits < 1) {
          const err = new Error('NO_CREDITS');
          err.status = 402;
          err.code = 'NO_CREDITS';
          throw err;
        }

        // Charge before work so two overlapping requests cannot both pass a "has credits" check.
        if (!unlimited) user.credits -= 1;
        const job = {
          id: newId('j'),
          userId: user.id,
          fileId: file.id,
          tool,
          status: 'done',
          usedCredit: !unlimited,
          createdAt: Date.now(),
        };
        db.jobs.push(job);
        await writeDb(db);
        return { job, credits: user.credits, file };
      });

      await processFile(tool, payload.file);
      res.json({ job: payload.job, credits: payload.credits });
    } catch (err) {
      if (err.code) return res.status(err.status).json({ error: err.code });
      throw err;
    }
  });

  app.get('/api/jobs', requireAuth, async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const db = await readDb();
    const all = db.jobs
      .filter((j) => j.userId === req.userId)
      .sort((a, b) => b.createdAt - a.createdAt);
    const items = all.slice((page - 1) * limit, page * limit);
    res.json({ items, page, limit, total: all.length });
  });

  // ---------- Payments ----------
  app.get('/api/packs', (req, res) => res.json({ packs: PACKS }));

  app.post('/api/payments/create-order', requireAuth, async (req, res) => {
    const { pack } = req.body || {};
    if (!PACKS[pack]) return res.status(400).json({ error: 'UNKNOWN_PACK' });
    const db = await readDb();
    const order = {
      id: newId('order'),
      userId: req.userId,
      pack,
      amount: PACKS[pack].price,
      status: 'created',
      createdAt: Date.now(),
    };
    db.orders.push(order);
    await writeDb(db);
    res.status(201).json({ order });
  });

  // Called by the payment gateway (server to server), not by our app.
  app.post('/api/payments/webhook', async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    const signature = req.get('x-signature');
    const expected = hmacHex(config.webhookSecret, raw);
    if (!signaturesMatch(signature, expected)) {
      return res.status(401).json({ error: 'BAD_SIGNATURE' });
    }

    let event;
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'BAD_JSON' });
    }
    if (event.type !== 'payment.captured') return res.json({ ok: true, ignored: true });

    try {
      await withLock(async () => {
        const { orderId, paymentId } = event.data || {};
        const db = await readDb();
        const order = db.orders.find((o) => o.id === orderId);
        if (!order) {
          const err = new Error('ORDER_NOT_FOUND');
          err.status = 404;
          err.code = 'ORDER_NOT_FOUND';
          throw err;
        }

        // Gateways retry the same event. Applying credit only on the first capture
        // keeps a ₹9 pack at 10 credits instead of doubling it.
        if (order.status === 'paid') {
          return;
        }

        const user = db.users.find((u) => u.id === order.userId);
        const pack = PACKS[order.pack];
        if (pack.credits) user.credits += pack.credits;
        if (pack.days) {
          user.plan = order.pack;
          user.planExpiresAt = Date.now() + pack.days * DAY_MS;
        }
        order.status = 'paid';
        order.paymentId = paymentId;
        db.payments.push({ id: paymentId, orderId, amount: order.amount, at: Date.now() });
        await writeDb(db);
      });
      res.json({ ok: true });
    } catch (err) {
      if (err.code === 'ORDER_NOT_FOUND') return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
      throw err;
    }
  });

  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  });

  return app;
}
