# Part D — Answers

## RideRules.kt

### 1. What this code does

An Android accessibility service watches the ride app’s screen. When it sees an “Accept” button, it reads fare / pickup / drop text from the offer card, converts those strings into numbers, and taps Accept only if the fare is high enough, the pickup is close enough, and earnings per km meet the driver’s minimum.

### 2. `shouldAccept` today vs should

Rules: `minFare = 60`, `maxPickupKm = 2.0`, `minRatePerKm = 10.0`

| # | Today | Should | Why today is wrong |
|---|---|---|---|
| a | `false` | `true` | `parseAmount("₹1,250")` takes only the part before the comma → fare `1` |
| b | `false` | `true` | `"850 m"` is divided by **100** not **1000** → pickup `8.5` km |
| c | `true` (or crash) | `false` | drop `0` → `fare / drop` is `Infinity` in Kotlin, which passes the rate check |
| d | **throws** `NumberFormatException` | `true` | `"1.5 kms"` does not `endsWith("km")`; stripping `"m"` leaves `"1.5 ks"` |

### 3. Bugs / risks

- **Comma in INR amounts** — thousands separators drop the rest of the fare.
- **Metres converted with `/ 100`** — 850 m becomes 8.5 km, so nearby pickups are rejected.
- **`kms` / extra words** — `endsWith("km")` fails for `"1.5 kms"`, `"2 KM."`, etc., and `.toDouble()` crashes the service.
- **Zero / missing drop** — division by zero is `Infinity`; empty strings crash in `parseKm`.
- **`rootInActiveWindow` can be null** — `root.findAccessibilityNodeInfosByText` NPEs.
- **Clicks every accessibility event** — no debounce; can double-tap or fight the user.
- **Hard-coded view ids** from another app — break on any ride-app update.
- **Matching button by text `"Accept"`** — can click the wrong “Accept” (permissions, another card).
- **Accessibility services are heavy** — this work runs on the a11y event thread; parsing + tree walks can jank or ANR on a cheap phone.
- **No null-safe offer text** — empty fare/pickup/drop looks like a ₹0 / 0 km offer.
- **Rules never reload** — `currentRules` is a constant; driver cannot change them without a rebuild.

### 4. Fixed `parseAmount` and `parseKm`

```kotlin
fun parseAmount(text: String): Int {
    val cleaned = text
        .replace("₹", "", ignoreCase = true)
        .replace(",", "")
        .replace(" ", "")
        .trim()
    return cleaned.toDoubleOrNull()?.toInt() ?: 0
}

fun parseKm(text: String): Double {
    val t = text.lowercase().trim()
        .replace("kilometres", "km")
        .replace("kilometers", "km")
        .replace("kilometre", "km")
        .replace("kms", "km")
        .replace("metres", "m")
        .replace("meters", "m")
    return when {
        t.endsWith("km") -> t.removeSuffix("km").trim().toDoubleOrNull() ?: 0.0
        t.endsWith("m") -> (t.removeSuffix("m").trim().toDoubleOrNull() ?: 0.0) / 1000.0
        else -> t.toDoubleOrNull() ?: 0.0
    }
}
```

Also guard `shouldAccept`: if `drop <= 0` return `false`.

---

## listing_screen.dart

### 5. Empty hostel list

The query is `where('status', isEqualTo: 'Active')`. Live documents use lowercase `"active"`. Firestore equality is case-sensitive, so the query returns zero documents even though hostels exist.

### 6. Crash after fixing #5

`Listing.fromDoc` assumes every field is the exact Dart type:

- **`rent` as `4500.0`** (double from the admin panel) — assigning a `double` to `int rent` throws at runtime.
- **Missing `rating`** on documents older than 6 months — `m['rating']` is `null`, which cannot be assigned to `double rating`.
- **`title` null / missing** — same crash on `String title`.

Those old and admin-edited documents are the ones that blow up as soon as the query starts returning real data.

### 7. Other problems

- `setState` after `await` with no `mounted` check — crash if the user leaves the screen while loading.
- No loading, error, or empty UI.
- Pulls every matching listing (thousands) with no pagination / limit.
- Does not hide `"deleted"` / `"paused"` if the query is widened.
- `ListView` is the page root (no `Scaffold`, pull-to-refresh, or retry).
- Rating shown even when it was never set (should show “—” or a default).
- No indexes comment; a compound query later will fail until an index exists.

### 8. Fixed `Listing.fromDoc`

```dart
factory Listing.fromDoc(DocumentSnapshot doc) {
  final m = (doc.data() as Map<String, dynamic>?) ?? {};
  final rentRaw = m['rent'] ?? m['monthlyRent'];
  final ratingRaw = m['rating'];
  return Listing(
    id: doc.id,
    title: (m['title'] ?? '').toString(),
    rent: rentRaw is num ? rentRaw.round() : int.tryParse('${rentRaw ?? 0}') ?? 0,
    status: (m['status'] ?? '').toString().toLowerCase(),
    rating: ratingRaw is num ? ratingRaw.toDouble() : 0.0,
  );
}
```

And query `isEqualTo: 'active'`.

### 9. Renaming `rent` → `monthlyRent` while old apps are live

1. **Ship a new app** that **reads both** (`monthlyRent` then `rent`) and **writes both** on create/update.
2. Wait until that version is the Play Store minimum (or far enough through forced update).
3. **Backfill** existing docs: copy `rent` → `monthlyRent` (Cloud Function / one-off script). Keep `rent` in place.
4. Confirm old installed versions still work (they only read `rent`).
5. Once old versions are gone, stop writing `rent`, then delete it in a later migration.
6. Never flip the field in Firestore first — old binaries will see missing `rent` and crash or show ₹0.
