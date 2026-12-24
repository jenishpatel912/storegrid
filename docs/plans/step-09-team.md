# Step 9: Team (invitations and custom roles)

**Status:** built (2026-12-24): pieces 9.1 to 9.4. Approved 2026-12-24. Technical choices made by Claude at the user's request
(scalable, robust, production grade); product answers at the end.

**What this builds:** an Owner builds a team. They make roles from the permission list (R14), invite
people by email with a role (R3), change someone's role or remove them, and the invited person joins
by opening the link. Follows `step-03-schema.md` (the tables already exist), `step-04-multi-tenancy.md`
(the invite link carries the store) and `step-05-auth.md` (same email, one `assertCanGrant` rule).

**Not in this step:**

| Left out | When | Why |
|---|---|---|
| Sending the invite by email | Phase 2 (queues) | R3: until then the link is written to the API log |
| Platform roles and inviting platform staff (R16) | Phase 1b | Same pattern, platform side; after the store side works |
| "Leave a store" button, transferring ownership | Later | An Owner can already make someone else Owner, then be removed |

---

## In simple words

1. **Roles.** Every store starts with Owner (everything, cannot be changed) and Staff. An Owner can add
   roles like "Packer" = see and update orders, by ticking permissions from the fixed list.
2. **One safety rule for everything: you can only hand out, or touch, what you have yourself.**
   A manager with "members and orders" cannot make a role with "store settings", cannot invite
   someone as Owner, and cannot demote or remove someone who has more permissions than they do.
   Without this rule, anyone allowed to manage people could make themselves all-powerful.
3. **Invitations.** "Invite bob@x.com as Packer" creates a one-time link that expires in 7 days. Only
   a scrambled copy (hash) of the link's secret is saved, like passwords and refresh tokens.
4. **Joining.** Bob opens the link and sees "Acme invites you as Packer". If he has an account he
   signs in and accepts; if not, he picks a password and his account is created with the invited
   email. Either way he lands in the store. The link then stops working.
5. **A store always has at least one Owner.** The last Owner cannot be demoted or removed.

---

## The pieces, in order

| # | Piece | Endpoints | You can run and see |
|---|---|---|---|
| 9.1 | **Roles** (R14) and the `assertCanGrant` rule | `GET /permissions` · `GET`, `POST /stores/{storeId}/roles` · `PATCH`, `DELETE /stores/{storeId}/roles/{roleId}` | Owner creates "Packer"; Staff cannot; the Owner role cannot be edited |
| 9.2 | **Members** | `GET /stores/{storeId}/members` · `PATCH`, `DELETE /stores/{storeId}/members/{userId}` | Change Sam from Staff to Packer; the last Owner cannot be removed |
| 9.3 | **Sending invitations** (R3) | `POST`, `GET /stores/{storeId}/invitations` · `DELETE /stores/{storeId}/invitations/{invitationId}` | Invite someone; the link appears in the API log |
| 9.4 | **Accepting** | `GET /invites/{storeId}/{token}` · `POST .../accept` (signed in) · `POST .../signup` (new account) | Open the link, accept, then `GET /me/stores` shows the new store |

---

## Database changes

The four tables already exist (Step 3), with Row-Level Security and grants (Step 4). One small
migration, because of a problem found while planning:

**Problem.** Step 3 keeps accepted invitations as history, and every invitation points to its role
with `RESTRICT` (like memberships). So a role that was ever used in an invite could **never** be
deleted, even when nobody holds it any more.

**Change: the invitations table holds only invites that are still waiting.** Accepting deletes the
row in the same transaction that adds the membership. The history (who invited whom, with which role,
and when it was accepted) goes to `audit_logs`, which nobody can change or erase.

| Migration | Why |
|---|---|
| Drop `accepted_at` from `store_invitations` and `platform_invitations` | Waiting invites only: it would always be empty |
| Replace the partial unique index `(store_id, email) WHERE accepted_at IS NULL` with a plain `UNIQUE (store_id, email)` (platform: `UNIQUE (email)`) | No "not accepted" condition left |

**Bug fix found in 9.1 (migration `20261224090000_own_rows_only_outside_store`).** The "your own
rows" policies (`own_memberships` from Step 4, `own_roles` and `own_role_permissions` from 8.2) were
meant for requests with no store set (`GET /me/stores`). Policies are combined with OR, so inside a
store they also showed the user's own rows from **other** stores: listing acme's roles showed the
Owner role of the caller's own shop, and "my permissions in acme" could include that Owner role's
permissions. Each policy now applies only when no store is set; inside a store, `store_isolation`
alone decides. An isolation test now checks every store table with a signed-in user who is also a
member of another store.

Then `RESTRICT` means exactly the rule we want: a role cannot be deleted while someone holds it or a
waiting invite uses it. The migration comes with piece 9.3 (the first code that writes invitations),
and the Step 3 schema plan is updated to match then.

---

## Who may call what

| Route | Rule | Notes |
|---|---|---|
| `GET /permissions` | `@SignedIn()` | The fixed list with descriptions, for the role editor's checkboxes |
| `GET /stores/{id}/roles` | `@RequireMembership()` | Role names and permissions are not secret inside the store |
| `POST`, `PATCH`, `DELETE` roles | `@RequirePermission('roles:manage')` | |
| `GET /stores/{id}/members` | `@RequirePermission('members:manage')` | Shows email addresses: personal data (question 1) |
| `PATCH`, `DELETE` members, all invitation routes | `@RequirePermission('members:manage')` | |
| `GET /invites/{storeId}/{token}`, `POST .../signup` | `@Public()` | The secret link is the proof |
| `POST /invites/{storeId}/{token}/accept` | `@SignedIn()` | The account's email must equal the invited email (Step 5) |

---

## Decisions

### The one safety rule (`assertCanGrant`)

A plain function in `modules/access/domain`, unit-tested on its own, used by every route that changes
roles, members or invitations:

```
mine = the permissions of my role in this store
creating or editing a role:   new permissions ⊆ mine,  and (when editing) old permissions ⊆ mine
inviting with a role:         that role's permissions ⊆ mine
changing someone's role:      their current role ⊆ mine,  and the new role ⊆ mine
removing someone:             their role ⊆ mine
```

| Decision | Why |
|---|---|
| "At or below my level" on **both** sides (what I give, and whom I touch) | Only checking what I give would still let a manager demote an Owner |
| Answer: **403** "You cannot grant permissions you do not have yourself." | The same kind of answer as any other missing permission |
| The Owner role (`is_system`) can never be edited or deleted: **409** | R3: Owner is everything, always |

### Roles

| Decision | Why |
|---|---|
| A role in use cannot be deleted: **409** "Assign these people another role first", also when an open invitation uses it | R14. The database refuses too (foreign keys RESTRICT): our check gives the friendly message, the database is the real guard |
| Role names are unique per store: **409** | Unique index `(store_id, name)` from Step 3 |
| Editing a role's permissions affects its holders at their **next request** | Permissions are read live (Step 8) |

### Members, and "always at least one Owner"

Two Owners demoting each other at the same moment could leave the store with none: the same
check-then-act race as in 8.3. So changing or removing an Owner runs in one transaction that first
takes a **lock for this store's Owners** (an advisory lock on the store id), then counts the Owners,
then changes. The second change waits, recounts, and is refused: **409** "A store needs at least one Owner."

Decided while building 9.2:

| Decision | Why |
|---|---|
| The members list comes whole, no pages | A store's team is the people who run it, not its customers: small. The `{ members }` shape leaves room for `nextCursor` later |
| The members lock is taken for **every** member change, not only for Owners | Simple and cheap (one store waits, others never do); no "is this an Owner change?" branch to get wrong |
| A role id in the body that this store does not have → **404** "Role not found." | The same answer as the role routes |
| In a race, the loser may get **403** instead of 409 | It waits for the lock, then finds it lost its own rights (demoted or removed). Either way exactly one change wins and one Owner is left |

### Invitations

| Decision | Why |
|---|---|
| Token: 32 random bytes (base64url); the table stores only its SHA-256 hash | A database leak gives no working links (Step 3) |
| Link: `<first WEB_ORIGINS>/invite/{storeId}/{token}` | The store is in the link because the invite table is under RLS: set the store, then look up the token (Step 4). A wrong store finds nothing |
| The link is written to the API log, never returned to the inviter (question 2) | R3. If the inviter got the link, they could open it themselves and create an account for someone else's email |
| An open invite for the same email already exists → **409**; revoke it first. An **expired** one is cleaned up automatically | Unique index: one waiting invite per person per store |
| Inviting someone who is already a member → **409** | |
| Revoking deletes the invite (and writes an audit row) | The table holds waiting invites only |
| Revoking also follows "at or below my level" (decided in 9.3) | Touch only what you have: a Lead cannot cancel an Owner's invite to another Owner |
| The link is logged **after** the transaction commits, and only outside production (decided in 9.3) | A refused or rolled-back invite never puts a link in the log. In production a log line with a working secret could be read by anyone with log access, so it says only that an invite was made; real delivery is Phase 2 |

### Accepting

| Decision | Why |
|---|---|
| Accept = one transaction: delete the invite **only if** it is still there and unexpired (one `DELETE … RETURNING`), add the membership, write the audit row | Two clicks at the same moment: only one gets the row, so exactly one wins (the same idea as refresh-token rotation in 7.3) |
| Signed in with another email → **403** "This invite is for a different email address." | Step 5 product decision |
| New person: `POST .../signup` with a password only; the email comes from the invite. If the email already has an account → **409** "Sign in to accept" | No store is created (merchant sign-up creates one; an invited person joins one) |
| Unknown, used, expired or revoked link → the same **404** "This invite link is not valid or has expired." | A stranger guessing links learns nothing |

### Audit log

Team changes are security-relevant, so each is recorded through `AuditLog.record` (Step 8) in the same
transaction: role created, changed or deleted; member's role changed; member removed; invitation
created, revoked or accepted.

### Where the code goes

```
modules/access   owns the tables: roles, role_permissions, memberships, store_invitations
                 + assertCanGrant, and services for the team module to call
modules/team     NEW: the routes and the steps of each use case
                 (needs access, identity and stores together; nothing imports team)
modules/identity exports a small service: find users by id or email, create an invited account
```

Why a new module: the members list needs emails (identity) and memberships (access), and joining
needs a new account (identity) plus a membership (access). Identity already imports access, so access
cannot import identity (no cycles, module rule 3). `team` sits above both, like a manager who talks to
two departments.

---

## Tests

- `assertCanGrant` unit tests: every row of its table above, both allowed and refused.
- Owner creates, edits, deletes a role; Staff (no `roles:manage`) → 403; a role in use → 409; the
  Owner role → 409.
- A manager with `members:manage` but not `store:settings`: cannot invite as Owner, cannot create a
  role with `store:settings`, cannot demote or remove an Owner → 403.
- The last Owner cannot be demoted or removed → 409; two Owners demoting each other at once → one 409.
- Invite → the log has the link; the database has only the hash; a second open invite → 409.
- Accept: works once; a second accept → 404; expired → 404; wrong store in the link → 404; wrong
  email → 403; two accepts at once → one membership.
- Signup from invite: creates the account with the invited email, joins the store, is signed in.
- After accepting, `GET /me/stores` shows the store with the invited role.
- Every change above writes exactly one audit row.
- A role that was used in an accepted invite, and that nobody holds any more, can be deleted.
- One store's roles, members and invitations are invisible to another store (RLS isolation).
- Route scan: the new routes each have exactly one rule; the public ones are listed in `PUBLIC_ROUTES`.

---

## Answers (2026-12-24)

1. **Member list:** only people with `members:manage`.
2. **Invite link:** written to the API log only (R3).
3. **Approved;** start with 9.1.
