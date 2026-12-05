# Part E — Production incident

## 1. Cause

The new Firestore rule allows **read on `/bookings/{id}` only if `isAdmin()`**.

The mobile app still queries `bookings where userId == <signed-in uid>`. That query is a **read**. After the deploy, ordinary users no longer match the rule, so Firestore returns `PERMISSION_DENIED`. The app surfaces that as a blank list or “Something went wrong”. Payments already succeeded; the documents are still in the database. The admin panel works because those sessions have `request.auth.token.admin == true`.

This is not a client bug and not lost data. It is an over-tightened read rule that dropped the owner path.

## 2. First 15 minutes

1. **Say so internally** — “bookings reads for customers are failing after the 7:05 rules deploy; payments are not the issue.” One person owns the incident.
2. **Revert live rules immediately** to the previous version (`firebase deploy --only firestore:rules` of the last known-good file, or Firebase console history). Do **not** debug the new admin panel first.
3. **Watch** Firestore error rate / support WhatsApp. Confirm `PERMISSION_DENIED` on `userId ==` queries stops.
4. **Do not** tell people to reinstall, pay again, or “clear cache” — that wastes time and can cause duplicate bookings.
5. **Do not** open the database to `allow read: if true` as a shortcut.
6. After revert is confirmed, write the correct combined rule (below) in a branch, review it, deploy to a **staging** project, then production.
7. Tell support what to say (section 5) as soon as the revert is out.

## 3. Correct rule

```
function isAdmin() {
  return request.auth != null && request.auth.token.admin == true;
}

match /bookings/{bookingId} {
  allow read: if isAdmin()
              || (request.auth != null
                  && resource.data.userId == request.auth.uid);
  allow create: if request.auth != null
                && request.resource.data.userId == request.auth.uid;
  allow update, delete: if isAdmin();
}
```

Admins can list everything. A customer can only read their own booking. Create/update stay as they were.

## 4. How we confirm the fix

- From a **non-admin** test account: open My Bookings, see the existing paid booking (not blank, not error).
- Phone log: the `userId==…` listen succeeds (no `PERMISSION_DENIED`).
- Admin panel still lists all bookings.
- A second account must **not** see the first account’s booking.
- Support volume of this complaint stops for new messages; sample 2–3 of the original reporters.

## 5. Message to support / customers

> Bookings are in the system — nothing was cancelled and no payment needs to be done again. A permission change at 7:05 PM briefly blocked the app from reading your booking. That is reverted. Please open the app again (or pull to refresh). If a booking is still missing after that, send us the phone number used to pay and we will check it directly. Sorry for the scare.

## 6. So this does not happen again

**Process**

- Never `firebase deploy` rules straight to prod from a laptop, especially Friday evening.
- Rules PRs need a review and a **staging project** check: one admin user, one normal user, one “other user” (IDOR).
- Keep the previous rules file in git so revert is one deploy.
- Change window + rollback owner named before deploy.

**Tools**

- Firebase Rules unit tests (`@firebase/rules-unit-testing`) for: owner read, other user denied, admin read, create as self.
- Deploy rules via CI with those tests gating the pipeline.
- Alert on a spike of `PERMISSION_DENIED` from the mobile app (Crashlytics / breadcrumb on the bookings listener).
- Feature-flag or delayed admin-panel rollout so a rules change is not the first time a new read path is used in production.
