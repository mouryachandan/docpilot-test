# Notes

## What I did

**Part A — customer bugs**

1. Tool runs used `credits < 0`, so 0 credits still ran and went to **-1**. Check is now `credits < 1`.
2. `isPlanActive` compared a **millisecond** expiry to `Date.now() / 1000` (seconds). Any stored `planExpiresAt` looked “in the future”. Compare ms to ms.
3. Payment webhook applied the pack on every retry. Skip credit/plan changes when `order.status === 'paid'`.
4. Job list used `slice(page * limit, …)`, so page 1 started at index 10. Offset is `(page - 1) * limit`.
5. Dashboard never updated `me.credits` after `runTool`. It now uses the `credits` field the API already returns.

**Part B — referrals**

- Every user (seeded + new) has a unique 6-character `A–Z0–9` code. Missing codes are filled on login / `/api/me`.
- Signup accepts `referralCode` (web) or `ref` (old Android).
- Valid code: new user **3 + 5**, referrer **+5**, unless the referrer already has **20** rewarded signups (new user still gets +5).
- Unknown / malformed code: `400 INVALID_REFERRAL_CODE`, no user row.
- Dashboard shows the code with Copy. Login screen can sign up with an optional code.

**Part C — security (fixed the worst)**

- Session token was `base64(userId)`. Anyone who guessed `u_asha` was Asha. Tokens are now HMAC-signed; API still returns `{ token, user }`.
- Webhook accepted a **missing** `x-signature` (`if (signature && signature !== expected)`). Signature is required and compared in constant time.
- `GET /api/files/:id` did not check owner (IDOR). It 404s unless you own the file.
- Tool runs and webhooks are serialized with a lock, and credits are deducted before work, so two parallel runs cannot both pass a “has 1 credit” check.

**Part D / E** — answers in `part-d-code-review/ANSWERS.md` and `part-e-incident/ANSWER.md`.

## What I did not finish / would do next

- Real auth: JWT with expiry, refresh, password reset, rate limits on login/signup/webhook.
- Replace the JSON file store with a real DB and unique constraints (email, referral code, paid `orderId`).
- Stronger referral abuse controls (below) — device / payment fingerprint, delay before bonus is spendable.
- Frontend tests (bug 5 is UI-only; covered by using the API `credits` field).
- Webhook retries with **different** `paymentId` for the same order are already ignored once `status === 'paid'`. A production system should also key on `paymentId` uniqueness.

## Assumptions

- Referral codes are case-insensitive (`asha01` == `ASHA01`).
- Empty / omitted referral is “no referral”, not an error.
- `publicUser` may include `referralCode`; it still omits `passwordHash`. Extra internal fields (`referredByUserId`, `referralRewardCount`) are not sent.
- Seeded codes: ASHA01, RAVI02, NEHA03, KIRA04.

## Part B — how people might abuse referrals

- **Farming:** one person creates many emails, refers them all, harvests 20 × 5 credits. Cap of 20 slows this; it does not stop it. Next: bonus only after the new user buys a pack or verifies email/phone.
- **Self-referral:** sign up, then a second account with your own code. Same as farming. Could block same IP / device for a cooling period (easy to bypass, still raises cost).
- **Guessing codes:** 6 chars A–Z0–9 is 36^6 (~2e9). Brute force via signup is the real risk, not guessing. Rate-limit signup and lock out after N `INVALID_REFERRAL_CODE`.
- **Typos / social engineering:** invalid codes already fail closed. Don’t return “code belongs to X”.
- **Race at the 20th reward:** two signups at the cap could both pay the referrer without a lock. Signup is inside `withLock`.
- **Changing code after signup** is not offered, so you cannot attach a referral later to steal a bonus.

## Part C — security findings

| Finding | Misuse | Severity | Status |
|---|---|---|---|
| Token = base64(userId) | `Authorization: Bearer` + `echo -n u_asha \| base64` becomes Asha | **Critical** | Fixed (HMAC) |
| Webhook signature optional | POST `/api/payments/webhook` with any `orderId` and grant packs for free | **Critical** | Fixed (signature required) |
| File GET without owner check | Logged-in user reads `/api/files/f_1001` (Asha’s resume) | **High** | Fixed (404) |
| Duplicate webhook | Retry doubles ₹9 pack to 20 credits | **High** (money) | Fixed in Part A |
| JSON DB read-modify-write | Two `/tools/run` with 1 credit both succeed | **Medium** | Mitigated (lock + deduct first) |
| No login rate limit | Stuff passwords (`test1234` is the seed password) | **Medium** | Not fixed (would keep API shape; add later) |
| Default secrets in source (`whsec_test_123`) | Anyone who can hit a misconfigured deploy forges webhooks | **High** in prod | Call out only; test app uses env overrides |
| `publicUser` used to spread whole user object | Future fields (PII) leak by default | **Low** | Internal referral fields stripped |
| No HTTPS / cookie flags | Out of scope for this local JSON API | n/a | — |
| Jobs/files IDs are guessable | Need auth + owner checks (files now; jobs are filtered by user) | **Low** after IDOR fix | OK |

I did not add CORS lockdown or body size limits; this is a local test API. I did not change response shapes the web app already uses (`token`, `user`, `credits`, `items`, `{ ok: true }` on webhook).
