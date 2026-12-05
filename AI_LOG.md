# AI log

## Tools

- **Cursor** (agent, Grok 4.6) for reading the repo, editing, running tests, and git commits.
- No ChatGPT / Copilot / Claude Code in a separate window.

## Important prompts (this session)

1. Start the Lapak DocPilot practical test from `README.md` and solve it.
2. Implicit task split: Part A bugs with tests + one commit each, then referral, security, Parts D–E, `NOTES.md` / `AI_LOG.md`.
3. Follow the README: `git init` + `start` commit first; do not invent API shapes the web app depends on.
4. Use Node’s `node:test` for regressions (0 credits, expired plan, webhook twice, history order, referral rules).
5. Write short Part D / Part E answers from the Kotlin, Dart, and Firestore-rules files without running them.

## Where the model was wrong or incomplete (and how that was caught)

1. **`config.js` imported at the top of `api.test.js`.** After adding webhook tests I statically imported `config` for `webhookSecret`. ESM imports run *before* `process.env.DB_PATH = …` in the same file. `config.dbPath` would freeze to `data/db.json` instead of the temp DB. Caught by re-reading the original test’s dynamic `import('../src/app.js')` after setting `DB_PATH`. Webhook HMAC in tests now uses the known test secret string, not `config`.

2. **Plan-expiry “fix” that still mixes units.** An easy incomplete fix is `> Date.now() / 1000` remaining, or converting expiry *to* seconds. Seed data uses `now - 3 * DAY_MS` (ms). I checked `seedData.js` and `Date.now()` writes in the webhook before changing `isPlanActive` to compare milliseconds to milliseconds. The Neha test (`planActive === false` and tool run → 402) would fail if units were still mixed, because an ms timestamp is always `>` unix seconds.

3. **Webhook “idempotency” without requiring a signature.** Only skipping `status === 'paid'` still leaves “no `x-signature` header ⇒ process anyway” (`if (signature && …)`). Caught by reading the `if` condition, not the comment about HMAC. Added a test that POSTs a captured event with no header and expects 401.

4. **Kotlin `parseKm("1.5 kms")`.** A skim reads `endsWith("km")` as matching `"kms"`. It does not (`"kms".endsWith("km")` is false); `removeSuffix("m")` then blows up on `"1.5 ks"`. Caught by evaluating the four table rows by hand, not by trusting a “strip units” summary.

I re-ran `npm test` in `server/` after the referral + security edits: **17 passed, 0 failed**.
