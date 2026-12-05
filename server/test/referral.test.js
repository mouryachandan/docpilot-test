import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dir = await mkdtemp(path.join(os.tmpdir(), 'docpilot-ref-'));
process.env.DB_PATH = path.join(dir, 'db.json');

const { buildSeed } = await import('../src/seedData.js');
const { createApp } = await import('../src/app.js');
const { resetDbCache } = await import('../src/db.js');

let server;
let base;

before(async () => {
  await writeFile(process.env.DB_PATH, JSON.stringify(buildSeed()));
  resetDbCache();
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
  return r;
}

test('existing users receive a 6-character referral code on /api/me', async () => {
  const { body } = await login('asha@test.com');
  assert.match(body.user.referralCode, /^[A-Z0-9]{6}$/);
  const me = await call('GET', '/api/me', { token: body.token });
  assert.equal(me.body.user.referralCode, body.user.referralCode);
});

test('signup without a referral still gets 3 credits and a unique code', async () => {
  const r = await call('POST', '/api/auth/signup', {
    body: { name: 'No Ref', email: 'noref@test.com', password: 'test1234' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.user.credits, 3);
  assert.match(r.body.user.referralCode, /^[A-Z0-9]{6}$/);
});

test('web app referralCode grants +5 to both users', async () => {
  const ashaBefore = (await login('asha@test.com')).body.user.credits;
  const r = await call('POST', '/api/auth/signup', {
    body: {
      name: 'Referred Web',
      email: 'webref@test.com',
      password: 'test1234',
      referralCode: 'asha01',
    },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.user.credits, 8);
  const ashaAfter = (await login('asha@test.com')).body.user.credits;
  assert.equal(ashaAfter, ashaBefore + 5);
});

test('old Android app field ref also grants the bonus', async () => {
  const raviBefore = (await login('ravi@test.com')).body.user.credits;
  const r = await call('POST', '/api/auth/signup', {
    body: { name: 'Android Ref', email: 'androidref@test.com', password: 'test1234', ref: 'RAVI02' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.user.credits, 8);
  const raviAfter = (await login('ravi@test.com')).body.user.credits;
  assert.equal(raviAfter, raviBefore + 5);
});

test('unknown referral code fails with 400 and does not create the user', async () => {
  const r = await call('POST', '/api/auth/signup', {
    body: { name: 'Bad Ref', email: 'badref@test.com', password: 'test1234', referralCode: 'NOPE99' },
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'INVALID_REFERRAL_CODE');
  const loginAttempt = await call('POST', '/api/auth/login', {
    body: { email: 'badref@test.com', password: 'test1234' },
  });
  assert.equal(loginAttempt.status, 401);
});

test('referrer is paid for at most 20 signups; the 21st still gets +5', async () => {
  const start = (await login('kiran@test.com')).body.user.credits;
  for (let i = 0; i < 20; i++) {
    const r = await call('POST', '/api/auth/signup', {
      body: {
        name: `Cap ${i}`,
        email: `cap${i}@test.com`,
        password: 'test1234',
        referralCode: 'KIRA04',
      },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.credits, 8);
  }
  const after20 = (await login('kiran@test.com')).body.user.credits;
  assert.equal(after20, start + 20 * 5);

  const twentyFirst = await call('POST', '/api/auth/signup', {
    body: {
      name: 'Over cap',
      email: 'overcap@test.com',
      password: 'test1234',
      referralCode: 'KIRA04',
    },
  });
  assert.equal(twentyFirst.status, 201);
  assert.equal(twentyFirst.body.user.credits, 8);
  const after21 = (await login('kiran@test.com')).body.user.credits;
  assert.equal(after21, after20);
});
