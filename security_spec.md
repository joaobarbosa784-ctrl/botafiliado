# Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants

1. **Strict Ownership Isolation**: Every document in `/users/{userId}/configs/{configId}`, `/users/{userId}/private/{secretId}`, `/users/{userId}/offers/{offerId}`, and `/users/{userId}/custom_posts/{postId}` is strictly scoped to a verified Firebase Auth user (`request.auth.uid == userId && request.auth.token.email_verified == true`) and MUST assert `data.ownerUid == request.auth.uid && data.ownerUid == userId`.
2. **Credential & Session Vault Isolation**: `/users/{userId}/private/{secretId}` allows only `secretId in ['affiliate_session', 'whatsapp_session']`, denies all `list` operations, and enforces strict bounded ciphertext limits (`encryptedCookie.size() <= 8192` for `affiliate_session`; `encryptedBundle.size() <= 650000` and `1 <= fileCount <= 200` for `whatsapp_session`).
3. **Bounded Multi-Source Arrays & Operation Mode**: `UserCloudConfig` bounds `sourceGroupJids` and `sourceGroupNames` arrays to at most `20` items (`size() <= 20`) and enforces `operationMode in ['mirror', 'own_posts', 'both']`.
4. **Immutable Ownership & Timestamps**: `ownerUid` and `createdAt` are immutable across updates; `createdAt == request.time` on creation and `updatedAt == request.time` on creation and every update.
5. **No Shadow Fields**: Every collection validates `data.keys().hasAll([...]) && data.keys().hasOnly([...])` and every update restricts `affectedKeys().hasOnly([...])` to explicit action allowlists.
6. **Terminal State Lock on Published Offers & Custom Post Integrity**: Once `offers/{offerId}` reaches `publicationStatus == 'published'`, client updates are blocked. In `custom_posts/{postId}`, `ownerUid`, `clientId`, and `createdAt` are immutable and enums (`scheduleType`, `status`) are strictly enforced.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: `PERMISSION_DENIED`)

1. Unauthenticated read or write on `/users/uidA/configs/default` or `/users/uidA/custom_posts/post1`.
2. Unverified email (`email_verified: false`) writing `/users/uidA/configs/default`.
3. Cross-user read or write (`uidB` accessing `/users/uidA/configs/default` or `/users/uidA/custom_posts/post1`).
4. Cross-user access (`uidB` calling `get` on `/users/uidA/private/whatsapp_session`).
5. Calling `list` on `/users/uidA/private` or `/users/uidA/configs` (explicitly denied).
6. Identity spoofing: `uidA` creating `/users/uidA/custom_posts/post1` with `ownerUid: "uidB"`.
7. Shadow/ghost field injection: adding `isAdmin: true` to `/users/uidA/configs/default` or `/users/uidA/custom_posts/post1`.
8. Oversized array / string DoS ("Denial of Wallet"): `sourceGroupJids` with 25 entries (`> 20`), `encryptedCookie` `> 8192` chars, or `encryptedBundle` `> 650000` chars.
9. Invalid `operationMode` (e.g. `"auto"`), invalid `affiliateMode` (e.g. `"bypass"`), or invalid `scheduleType` / `status` on `custom_posts`.
10. Invalid `minIntervalMs` (`< 500`), negative `duplicateWindowHours`, or out-of-bounds `intervalHours` (`< 0` or `> 720`).
11. Client-forged `createdAt` or `updatedAt` timestamp not matching `request.time`.
12. Mutating `ownerUid`, `clientId`, or `createdAt` on update, or writing unknown `secretId` under `/private/`.
