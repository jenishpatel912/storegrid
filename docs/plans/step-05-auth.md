# Step 5: Login and permissions

**Status:** approved (2026-12-22). Technical choices made by Claude at the user's request
(scalable, robust, production grade). Product answers: password reset waits for Phase 2; invites must
be accepted by an account with the same email.

**What this decides:** how people sign up, sign in and stay signed in (authentication), and how every
request is checked against roles and permissions (authorization). Uses the approved schema (Step 3) and
store context (Step 4). Covers R1–R4, R14–R16 and N2.

---

## In simple words

Think of a **hotel**.

1. **Signing in = checking in at the front desk.** You show your password once. The hotel never stores
   your password, only a scrambled fingerprint of it (a hash).
2. **You get a key card that works for 15 minutes** (the *access token*). Every door checks the card
   quickly, without phoning the front desk.
3. **You also get a voucher for new key cards** (the *refresh token*), kept in a safe place the
   website's scripts cannot reach (an `httpOnly` cookie). When the key card expires, the voucher gets you
   a new card *and* a new voucher; the old voucher stops working.
4. **If someone copies your voucher**, the second time it is used the hotel notices and cancels it,
   which signs the thief (and you) out.
5. **Each door asks the hotel's list, every time, what your card may open** (roles and permissions are
   checked live). If the owner removes you from a store, you are out on your very next request, not when
   your card expires.
6. **Every door is locked unless marked otherwise.** A new endpoint without a permission rule fails a test,
   so nobody can forget to protect one.

---

## 1. Passwords

| Decision | Why |
|---|---|
| Hash with **Argon2id** (OWASP's first choice) | Deliberately slow and memory-hungry, so stolen hashes are very expensive to crack on GPUs. bcrypt is the older choice; Argon2id is the current standard |
| Minimum 12 characters, maximum 128, no other rules | Length matters most (NIST guidance). The maximum stops someone sending a 10 MB "password" to make the server hash it |
| Email stored lowercase and trimmed | `Ana@x.com` and `ana@x.com` are one person |
| Wrong email and wrong password give **the same error**, and take **the same time** | If unknown emails answered faster, an attacker could find out who has an account. For an unknown email we still hash the password against a dummy hash |

---

## 2. Staying signed in: access token + refresh token

### The two tokens

| | Access token | Refresh token |
|---|---|---|
| What | A signed **JWT** holding only `sub` (user id) and `sid` (session id) | A random 256-bit secret, `<sessionId>.<secret>` |
| Lives | **15 minutes** | 7 days without use, **30 days at most** |
| Kept by the browser | In memory (a JavaScript variable), **not** `localStorage` | In an `httpOnly`, `Secure`, `SameSite=Strict` cookie, sent only to `/auth/refresh` and `/auth/logout` |
| Sent | `Authorization: Bearer …` on every API call | Only when asking for a new access token |
| Stored by us | Nowhere (checked by its signature) | **Only its hash**, in `sessions` |

**Why two tokens?** The access token is checked without the database, so it is fast and scales to any
number of API servers. Because it cannot be cancelled, it is kept short. The refresh token *can* be
cancelled (it is in the database), so it can live longer.

**Why not `localStorage`?** Any injected script (XSS) can read `localStorage`. Scripts cannot read an
`httpOnly` cookie, and an access token in memory is gone when the tab closes.

**Why does the token not hold roles?** Roles are per store and can change at any moment. They are read
live on each request (section 4), so the token stays small and never out of date.

### Signing the access token

- Signed with **Ed25519 (EdDSA)**: a private key signs, a public key verifies. Later services (workers,
  other apps) can verify tokens with only the public key, so the private key stays in one place.
- Each key has an id (`kid`) in the token header, so keys can be **rotated** without signing everyone out:
  new tokens use the new key, and the old public key is kept until its last token expires.
- Keys come from environment variables (validated with Zod at start-up); later from a secrets manager.
- Library: `jose` (well-maintained, supports EdDSA). No Passport: one small guard is easier to read.

### Refresh, with theft detection

```
POST /auth/refresh   (cookie: sessionId.secret)
  find session by id → not found, revoked or expired → 401
  hash(secret) == current hash   → rotate: new secret, new access token          ✔
  hash(secret) == previous hash, rotated < 30 s ago → return the current pair   ✔ (two tabs at once)
  anything else                  → token reuse = theft: revoke the session → 401 ✘
```

The **30-second grace** handles a real-life case: two browser tabs refresh at the same moment, and the
second one arrives with the voucher the first just replaced. Without the grace, normal users would be
signed out randomly.

### New table: `sessions` (platform table, no RLS) → 19 tables

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | The `sid` in the access token, and the first part of the refresh token |
| `user_id` | uuid FK → users | |
| `token_hash` | text | Hash of the current refresh secret (SHA-256: the secret is random, so a slow hash is not needed) |
| `previous_token_hash` | text, nullable | For the 30-second grace |
| `rotated_at` | timestamptz | |
| `expires_at` | timestamptz | Absolute end: created + 30 days |
| `last_used_at` | timestamptz | For the 7-day idle limit |
| `revoked_at` | timestamptz, nullable | Set on sign-out or theft |
| `user_agent`, `ip` | text | So a "your devices" page can come later |
| `created_at` | timestamptz | |

Index `sessions (user_id)` for "sign out everywhere". Expired sessions are deleted by a cleanup job
(Phase 2, queues).

### Signing out

- **Sign out:** revoke this session, clear the cookie.
- **Sign out everywhere:** revoke all of the user's sessions.
- An access token already issued still works until it expires (at most 15 minutes). Accepted trade-off:
  permissions are checked live anyway, so a removed staff member loses store access immediately.

### CSRF (a site tricking your browser into sending your cookie)

The cookie is only used by `/auth/refresh` and `/auth/logout`, it is `SameSite=Strict`, and those
endpoints also check the `Origin` header against our own sites. Every other endpoint uses the
`Authorization` header, which a foreign site cannot make your browser send.

---

## 3. Endpoints

| Endpoint | Who | Does |
|---|---|---|
| `POST /auth/signup` | Anyone | R1: creates user + store + Owner and Staff roles + owner membership, in **one transaction** (Step 4, section 5), then signs in |
| `POST /auth/login` | Anyone | R2: returns the access token, sets the refresh cookie |
| `POST /auth/refresh` | Cookie | New token pair (section 2) |
| `POST /auth/logout`, `POST /auth/logout-all` | Signed in | Revoke sessions |
| `GET /me` | Signed in | My profile, and whether I am platform staff |
| `GET /me/stores` | Signed in | R4: my stores and my role in each (Step 4's `app.user_id` policy) |
| `GET /invites/{storeId}/{token}` | Anyone | Shows "acme invites you as Staff" |
| `POST /invites/{storeId}/{token}/accept` | Signed in (or right after signup) | R3: joins the store; the invite email must match the account email |

The first Super Admin: `pnpm seed:super-admin` on the server asks for an email and password (R15).

---

## 4. Checking every request

Three checks, in this order:

```
1. AuthGuard        Is there a valid access token?  → no: 401
                    (skipped only for routes marked @Public())
2. Store context    Step 4: which store is this for? (from the URL)
3. PermissionGuard  @RequirePermission('products:write')
                      store route:  memberships + role_permissions in this store  → no: 403
                    @RequirePlatformPermission('stores:read')
                      admin route:  platform_members + platform_role_permissions  → no: 403
```

On a controller it looks like:

```ts
@Patch(':productId')
@RequirePermission('products:write')
update(...) { ... }
```

| Decision | Why |
|---|---|
| **Locked by default** | `AuthGuard` runs on every route. A route is open only if marked `@Public()` |
| **A test lists every route** and fails if one has neither `@Public()` nor a permission rule | Forgetting to protect an endpoint is caught before merge, not in production |
| Permission keys are a TypeScript union generated from one list, the same list the migration seeds | A typo like `'prodcuts:write'` does not compile |
| Not a member of the store → **403**, same as missing a permission | One rule, simple to test |
| Permissions read live from the database on each request | Instant effect of role changes. Phase 2 caches them in Redis and clears the cache when a role changes |
| Privilege-escalation rule (Step 3) in one function, `assertCanGrant(...)`, used by roles, invites and membership changes | One place to get right and test |

---

## 5. Where the code goes (folders created when built)

| Module | Owns | Exports |
|---|---|---|
| `modules/identity` | `users`, `sessions`: signup, login, refresh, logout, `/me`, passwords, tokens | `AuthGuard`, `@Public()`, current-user access |
| `modules/access` | `permissions`, `roles`, `role_permissions`, `memberships`, `store_invitations`, `platform_*` | `PermissionGuard`, `@RequirePermission`, `@RequirePlatformPermission`, `assertCanGrant` |

Signup needs both modules (user + store + membership in one transaction). It goes through the exported
services of each, never by reading the other module's tables (module rule 2).

---

## 6. Tests that prove it

| Test | Expected |
|---|---|
| Wrong password, unknown email | Same error, similar time |
| Expired, tampered or wrong-key access token | 401 |
| Refresh rotates; the old refresh token used again after 30 s | 401 **and** the session is revoked |
| Two refreshes at the same moment | Both succeed (grace) |
| Logout, then refresh | 401 |
| Staff without `products:write` edits a product | 403 |
| Member of acme calls a bolt route | 403 |
| Removed from the store, then calls with a still-valid access token | 403 |
| Create a role with a permission you do not have | 403 |
| Store Owner calls `/admin/...` | 403 |
| Route scan: every route is `@Public()` or has a permission rule | Passes |

---

## 7. Not in Phase 1

| Left out | When | Why |
|---|---|---|
| Rate limiting sign-in attempts | Phase 2 (Redis) | Needs a shared counter across API servers; already planned there |
| Password reset, email verification | Phase 2 (emails) | Need email sending |
| Two-factor login (MFA) | Later; first for platform staff | Strongly recommended for Super Admins before any real launch |
| "Sign in with Google" | Later, maybe | Not needed to learn the system |

---

## Decisions (product)

1. **Password reset** waits for Phase 2 (needs email).
2. **Invites** must be accepted by an account with **the same email** they were sent to.
