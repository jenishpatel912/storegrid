# Step 7: Sign-up and sign-in

**Status:** approved (2026-12-23), including the split into Steps 7, 8 and 9. Technical choices made by Claude at the user's request
(scalable, robust, production grade).
**Built (2026-12-23):** pieces 7.1–7.4 on branch `step-07-signin`, each reviewed by the user. All
checks pass locally: lint, format, typecheck, build, 47 unit tests, 140 e2e tests.

**What this builds:** the first real features. A merchant signs up and gets a store (R1), signs in
and out (R2), stays signed in safely, and every route is locked unless marked public. Follows the
approved login plan (`step-05-auth.md`) and the multi-tenancy plan (`step-04-multi-tenancy.md`).

**Not in this step** (next steps, each with its own plan):

| Step | Builds |
|---|---|
| 8: Permissions | Store routes (`/stores/{storeId}/…`) with permission checks, `GET /me/stores` (R4), Super Admin seed command and admin routes (R15) |
| 9: Team | Invitations (R3), custom roles (R14) |
| 10+ | Catalog, cart, checkout, orders |

Splitting it this way keeps each step small enough to read and understand in one sitting.

---

## In simple words

1. **Sign-up** creates four things at once: the person, their store, the store's two starting roles
   (Owner and Staff), and "this person is Owner of this store". Either all four are saved or none are,
   so there is never a store without an owner.
2. **Passwords** are scrambled with Argon2id before saving. Even we cannot read them back.
3. **Sign-in** hands out the short key card (15-minute access token) and the voucher for new cards
   (refresh token in a cookie scripts cannot read), exactly as the Step 5 plan describes.
4. **Every door is locked by default.** Only sign-up, sign-in and the health checks are marked open.
   A test reads every route of the app and fails if one is neither open nor protected.
5. **Errors look the same everywhere**, with a request id, so a problem a user reports can be found in
   the logs in seconds.

---

## The pieces, in order

Each piece ends with something you can run, is explained, and is reviewed before it is committed.

| # | Piece | You can run and see |
|---|---|---|
| 7.1 | **API basics:** Zod validation for request bodies, one error format for every error, a request id on every response and log line | A bad request answers `400` with a clear list of what is wrong |
| 7.2 | **Stores module + sign-up (R1):** password hashing, `POST /auth/signup` creating user + store + Owner/Staff roles + membership in one transaction | Sign up with curl; see the rows in Prisma Studio. Same email or store address twice → `409` |
| 7.3 | **Tokens and sessions:** signing keys, `POST /auth/login`, `/auth/refresh` (rotation, theft detection, two-tab grace), `/auth/logout`, `/auth/logout-all` | Sign in, refresh, sign out; reuse an old refresh token and watch the session get cancelled |
| 7.4 | **Locked by default:** global `AuthGuard`, `@Public()`, `GET /me`, and the route-scan test | `/me` without a token → `401`, with one → your profile |

---

## Decisions

### Modules (folders created when their first file exists)

| Module | Owns tables | In this step |
|---|---|---|
| `modules/identity` | `users`, `sessions` | Sign-up, sign-in, tokens, `AuthGuard`, `@Public()`, `/me` |
| `modules/stores` **(new)** | `stores` | Create a store, check a store address is free. Later: storefront lookup by address |
| `modules/access` | `roles`, `role_permissions`, `memberships`, … | Create a new store's Owner and Staff roles and the owner's membership |

`stores` gets its own module because a store is used by everyone (identity at sign-up, the storefront,
admins), and module rule 2 says only one module may query a table.

**Sign-up spans three modules in one transaction.** The identity module's sign-up service calls the
other two through their exported services, handing them the same transaction (`tx`). No module reads
another module's tables. `TenantDb` gets one new method for this case (Step 4, section 5): start a
transaction, create the store, then set `app.store_id` to the new store for the rest of it.

### Requests and errors (7.1)

| Decision | Why |
|---|---|
| Request bodies validated with **Zod** through Nest's `StandardSchemaValidationPipe` (`@Body({ schema })`) | Same tool as our env validation; types come from the schema, no separate DTO classes |
| Unknown fields are **rejected**, not ignored | A typo like `pasword` fails loudly instead of being silently dropped |
| Every error uses **one format**: RFC 9457 "problem details" (`application/problem+json`): `type`, `title`, `status`, `detail`, `requestId`, and `errors` (field list) for validation | One shape for the frontend to handle; a published standard instead of our own invention |
| Unexpected errors answer `500` with **no internal details**; the full error goes to the log | Stack traces and SQL in responses help attackers, not users |
| **Request id:** taken from an incoming `X-Request-Id` header if valid, else generated; returned in the response header, written on every log line and in error bodies | Connects "my sign-up failed" to the exact log lines. Load balancers and later services pass it along (tracing in a later phase) |

### Sign-up (7.2)

| Decision | Why |
|---|---|
| Body: `email`, `password`, `storeName`, `storeSlug` (the address), `currency` | R1 and Q4 |
| Email trimmed + lowercased; password 12–128 characters (Step 5) | Matches the database CHECK rules, which stay as the last line of defence |
| Store address rules same as the database: 3–63 lowercase letters, digits, hyphens; plus a short **reserved list** (`www`, `api`, `admin`, `app`, `mail`, …) | Those addresses are needed for our own subdomains |
| Taken email or store address → **`409 Conflict`** naming the field | The sign-up form can show "this address is taken" next to the right field |
| Owner role gets **all store permissions**; Staff gets `products:read/write` and `orders:read/write` | R3: Staff manages products and orders, not people or settings |
| Argon2id via **`@node-rs/argon2`**, settings from OWASP (19 MiB memory, 2 passes, 1 lane) | Prebuilt for Windows, macOS and Linux, so no C++ compiler is needed; OWASP's recommended minimum |
| A successful sign-up **signs the user in** (same response as sign-in) | One step less for a new merchant |

A known gap, on purpose: answering "email already taken" tells an attacker that the email has an
account. Every sign-up form that says so has this gap. The usual fix is to confirm by email ("check
your inbox"), which needs emails (Phase 2). Rate limiting (Phase 2) slows down anyone trying many
emails. Until then we accept it, and the plan for Phase 2 says to revisit it.

### Tokens and sessions (7.3)

Exactly as the approved Step 5 plan: Ed25519-signed 15-minute access token (`jose`), refresh token
`sessionId.secret` in an `httpOnly`, `Secure`, `SameSite=Strict` cookie limited to `/auth`, rotation
on every refresh, 30-second grace for two tabs, reuse = theft = session revoked, 7-day idle and 30-day
absolute limits. Details settled now:

| Decision | Why |
|---|---|
| Keys in env as JWK (`AUTH_JWT_PRIVATE_KEY`, plus a key id); `pnpm auth:keys` generates a pair for `.env` | No key files lying around; the same variables work in CI and production secret stores |
| Access token claims: `sub`, `sid`, `iat`, `exp`, plus `iss` and `aud` (`storegrid-api`) | `iss`/`aud` stop a token made for another service from being accepted here |
| Refresh and logout check the **`Origin` header** against `WEB_ORIGINS` (new env var) | The CSRF protection from Step 5, section 2 |
| Refresh token hashes with SHA-256; compared in constant time | The token is random (256 bits), so a slow hash is not needed; constant time leaks nothing through timing |
| Session row updates in **one statement with a condition** (`… WHERE id = $1 AND token_hash = $2`) | Two refreshes at the same moment cannot both rotate the same session (optimistic locking again) |
| `Secure` cookie also locally | Browsers treat `http://localhost` as secure, so development works the same as production |

### Locked by default (7.4)

| Decision | Why |
|---|---|
| `AuthGuard` registered **globally** | A new controller is protected without anyone remembering to add it |
| `@Public()` marks the few open routes: health, sign-up, sign-in, refresh | Opening a route is a visible, reviewable line of code |
| `GET /me`: id, email, created date, `isPlatformStaff` | Step 5, section 3 |
| **Route-scan test**: starts the app, lists every route, fails unless each is `@Public()` or (from Step 8) has a permission rule | Forgetting to protect an endpoint is caught before merge |

---

## New settings (`.env.example`)

| Variable | Example | Purpose |
|---|---|---|
| `AUTH_JWT_PRIVATE_KEY` | `{"kty":"OKP","crv":"Ed25519",…}` | Signs access tokens (from `pnpm auth:keys`) |
| `AUTH_JWT_KEY_ID` | `2026-12-dev` | Which key signed a token, for rotation |
| `WEB_ORIGINS` | `http://localhost:5173` | Sites allowed to call refresh and logout |

All are validated at start-up like the existing settings.

---

## Tests

Unit tests for the small rules (password and address rules, token signing and checking, refresh
decisions). End-to-end tests against the real Postgres for every row of `step-05-auth.md`, section 6
that belongs to this step:

- Sign-up creates all four records in one transaction; a failure in the middle leaves nothing behind.
- Same email / same store address → `409`; reserved address → `400`; unknown field → `400`.
- Wrong password and unknown email → same error, similar time.
- Expired, tampered or wrong-key access token → `401`.
- Refresh rotates; the old refresh token after 30 s → `401` **and** the session is revoked;
  two refreshes at once both succeed.
- Logout, then refresh → `401`; logout-all ends every session.
- Refresh from a foreign `Origin` → `403`.
- Every error has the problem-details shape and a request id; a `500` shows no internals.
- Route scan: every route is public or protected.

---

## Questions for you

1. Approve this plan, so I can start with **7.1 (API basics)**?
2. Is splitting the login work into Step 7 (sign-up and sign-in), Step 8 (permissions) and Step 9
   (team) fine?

---

## Changes from this plan, made while building

| Piece | Change | Why |
|---|---|---|
| 7.3 | Built in two reviews: 7.3a (keys, tokens, login), 7.3b (refresh, logout) | Too much for one review |
| 7.3b | In the 30-second grace, refresh returns **a new access token only**, not "the current pair" (`step-05-auth.md`) | We keep only the hash of the current refresh token, so it cannot be sent again. The browser already has it: all tabs share one cookie |
| 7.3b | A refresh secret we **never issued** (a guess) is refused but does **not** end the session. Only the *previous* token coming back after the grace means theft | The session id is readable in every access token (`sid`); otherwise anyone who saw one could sign its owner out |
| 7.3b | `POST /auth/logout-all` proves who you are with the **refresh cookie** (like logout), not the access token | The sign-in guard comes only in 7.4; the cookie is sent to `/auth` anyway and is protected by the Origin check |
| 7.4 | The route-scan test calls every locked route and checks the 401 came from the `AuthGuard` (its `WWW-Authenticate` header), and lists the public routes exactly | Checking labels alone would pass if the guard were never registered; a route's own fallback check also hid that |
| 7.3b | No `Origin` header (curl, mobile apps, servers) is allowed; a foreign `Origin` is refused | Only browsers can be tricked into sending a cookie, and browsers always send `Origin` on POST |
