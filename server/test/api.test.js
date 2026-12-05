import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dir = await mkdtemp(path.join(os.tmpdir(), 'docpilot-'));
process.env.DB_PATH = path.join(dir, 'db.json');

const { buildSeed } = await import('../src/seedData.js');
const { createApp } = await import('../src/app.js');

let server;
let base;

before(async () => {
  await writeFile(process.env.DB_PATH, JSON.stringify(buildSeed()));
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function call(method, url, { token, body } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

async function login(email) {
  const r = await call('POST', '/api/auth/login', { body: { email, password: 'test1234' } });
  assert.equal(r.status, 200);
  return r.body.token;
}

async function sendWebhook(event, times = 1) {
  const raw = JSON.stringify(event);
  const signature = crypto.createHmac('sha256', 'whsec_test_123').update(raw).digest('hex');
  const results = [];
  for (let i = 0; i < times; i++) {
    const res = await fetch(base + '/api/payments/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signature': signature },
      body: raw,
    });
    results.push({ status: res.status, body: await res.json() });
  }
  return results;
}

test('login works with the right password', async () => {
  const r = await call('POST', '/api/auth/login', { body: { email: 'asha@test.com', password: 'test1234' } });
  assert.equal(r.status, 200);
  assert.ok(r.body.token);
  assert.equal(r.body.user.passwordHash, undefined);
});

test('login fails with a wrong password', async () => {
  const r = await call('POST', '/api/auth/login', { body: { email: 'asha@test.com', password: 'nope123' } });
  assert.equal(r.status, 401);
});

test('forged base64 user id is not accepted as a session token', async () => {
  const fake = Buffer.from('u_asha').toString('base64');
  const r = await call('GET', '/api/me', { token: fake });
  assert.equal(r.status, 401);
});

test('cannot read another user file by id', async () => {
  const token = await login('ravi@test.com');
  const r = await call('GET', '/api/files/f_1001', { token });
  assert.equal(r.status, 404);
});

test('payment webhook without a valid signature is rejected', async () => {
  const res = await fetch(base + '/api/payments/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'payment.captured', data: { orderId: 'order_x' } }),
  });
  assert.equal(res.status, 401);
});

test('file list shows only my files', async () => {
  const token = await login('asha@test.com');
  const r = await call('GET', '/api/files', { token });
  assert.equal(r.status, 200);
  assert.ok(r.body.items.every((f) => f.ownerId === 'u_asha'));
});

test('running a tool uses one credit', async () => {
  const token = await login('asha@test.com');
  const before = (await call('GET', '/api/me', { token })).body.user.credits;
  const r = await call('POST', '/api/tools/run', { token, body: { tool: 'compress', fileId: 'f_1001' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.credits, before - 1);
});

test('job history page 1 is newest first and includes the latest run', async () => {
  const token = await login('asha@test.com');
  const all = await call('GET', '/api/jobs?page=1&limit=50', { token });
  assert.ok(all.body.total >= 14);
  const newest = all.body.items.reduce((a, b) => (a.createdAt >= b.createdAt ? a : b));
  const page1 = await call('GET', '/api/jobs?page=1&limit=10', { token });
  assert.equal(page1.status, 200);
  assert.equal(page1.body.items.length, 10);
  assert.equal(page1.body.items[0].id, newest.id);
  for (let i = 1; i < page1.body.items.length; i++) {
    assert.ok(page1.body.items[i - 1].createdAt >= page1.body.items[i].createdAt);
  }
});

test('duplicate payment webhook does not grant credits twice', async () => {
  const token = await login('kiran@test.com');
  const before = (await call('GET', '/api/me', { token })).body.user.credits;
  const created = await call('POST', '/api/payments/create-order', { token, body: { pack: 'pack10' } });
  assert.equal(created.status, 201);
  const orderId = created.body.order.id;
  const hits = await sendWebhook(
    { type: 'payment.captured', data: { orderId, paymentId: 'pay_dup_test' } },
    2,
  );
  assert.equal(hits[0].status, 200);
  assert.equal(hits[1].status, 200);
  const after = (await call('GET', '/api/me', { token })).body.user.credits;
  assert.equal(after, before + 10);
});

test('expired weekly plan is not treated as unlimited', async () => {
  const token = await login('neha@test.com');
  const me = await call('GET', '/api/me', { token });
  assert.equal(me.body.user.planActive, false);
  assert.equal(me.body.user.credits, 0);
  const r = await call('POST', '/api/tools/run', { token, body: { tool: 'ocr', fileId: 'f_1004' } });
  assert.equal(r.status, 402);
  assert.equal(r.body.error, 'NO_CREDITS');
});

test('user with 0 credits cannot run a tool and credits stay at 0', async () => {
  const token = await login('ravi@test.com');
  const before = (await call('GET', '/api/me', { token })).body.user.credits;
  assert.equal(before, 0);
  const r = await call('POST', '/api/tools/run', { token, body: { tool: 'compress', fileId: 'f_1003' } });
  assert.equal(r.status, 402);
  assert.equal(r.body.error, 'NO_CREDITS');
  const after = (await call('GET', '/api/me', { token })).body.user.credits;
  assert.equal(after, 0);
});
