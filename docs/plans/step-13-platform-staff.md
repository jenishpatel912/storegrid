# Step 13: Platform staff (platform roles and invitations)

**Status:** approved (2026-12-30); 13.1 to 13.4 built. Technical choices made by Claude at the user's
request (scalable, robust, production grade); the product answer is at the end.

**What this builds:** R16, the last Phase 1 story ("Phase 1b"). A Super Admin creates platform
roles (for example "Support" = see stores only), invites people to work for StoreGrid with one of
them, and changes or removes their role later. The invited person joins by opening the link.

It is **Step 9 again, on the platform side**. Same tables shape, same rules, same tests. The four
tables exist since Step 3 (`platform_roles`, `platform_role_permissions`, `platform_members`,
`platform_invitations`), with their grants (Step 4). **No migration.**

**Not in this step:**

| Left out | When | Why |
|---|---|---|
| Sending the invite by email | Phase 2 (queues) | As in Step 9: the link is written to the API log outside production |
| The admin console website | The frontend steps | This step builds the API it will call |
| Suspending stores, billing, reports | Later | Not in the Phase 1 requirements (Step 1) |
| Two-factor sign-in for staff | Later | Worth it for staff accounts, but not in the requirements. Noted for the security phase |

---

## In simple words

1. **Platform roles.** The platform starts with one role, **Super Admin** (every platform permission,
   cannot be changed). A Super Admin can add roles like "Support" by ticking platform permissions.
   There are three: `stores:read`, `platform_members:manage`, `platform_roles:manage`.
2. **The same safety rule as Step 9: you can only hand out, or touch, what you have yourself.**
   A "Staff manager" with `platform_members:manage` cannot invite someone as Super Admin and cannot
   remove a Super Admin.
3. **Invitations.** "Invite lee@storegrid.dev as Support" makes a one-time link that expires in 7
   days. Only a hash of its secret is saved.
4. **Joining.** Lee opens the link, signs in (or picks a password if new) and is platform staff. One
   account can be both a merchant and platform staff: what you may do comes from your rows in
   `memberships` and `platform_members`, never from an "account type" (Step 3).
5. **The platform always has at least one Super Admin.** The last one cannot be demoted or removed.

---

## The pieces, in order

| # | Piece | Endpoints | You can run and see |
|---|---|---|---|
| 13.1 | **Platform roles** | `GET /admin/permissions` · `GET`, `POST /admin/roles` · `PATCH`, `DELETE /admin/roles/{roleId}` | The Super Admin creates "Support"; the Super Admin role cannot be edited |
| 13.2 | **Platform staff** | `GET /admin/staff` · `PATCH`, `DELETE /admin/staff/{userId}` | Change Lee from Support to Super Admin; the last Super Admin cannot be removed |
| 13.3 | **Sending invitations** | `POST`, `GET /admin/invitations` · `DELETE /admin/invitations/{invitationId}` | Invite someone; the link appears in the API log |
| 13.4 | **Accepting** | `GET /staff-invites/{token}` · `POST .../accept` (signed in) · `POST .../signup` (new account) | Open the link, accept, then `GET /me` says `isPlatformStaff: true` |

The 13.2 to 13.4 tests need staff other than the seeded Super Admin, so the pieces go in this order,
as in Step 9.

---

## Who may call what

| Route | Rule | Notes |
|---|---|---|
| `GET /admin/permissions` | any platform staff | The three platform permissions with descriptions, for the role editor |
| `GET /admin/roles` | any platform staff | An inviter must see the roles to pick one. Not secret inside StoreGrid |
| `POST`, `PATCH`, `DELETE /admin/roles...` | `platform_roles:manage` | |
| `GET /admin/staff`, `PATCH`, `DELETE /admin/staff...`, all `/admin/invitations` routes | `platform_members:manage` | The staff list shows email addresses |
| `GET /staff-invites/{token}`, `POST .../signup` | `@Public()` | The secret link is the proof |
| `POST /staff-invites/{token}/accept` | `@SignedIn()` | The account's email must equal the invited email |

"Any platform staff" is new: `@RequirePlatformStaff()`, the platform twin of `@RequireMembership()`
(Step 9). It passes `permission: null` to the existing platform guard.

**Why the invite links are not under `/admin`:** the route scan (Step 8) requires every `/admin`
route to need a platform permission, and every other route not to. The person opening an invite is not
staff yet, so the link lives at `/staff-invites/...`, as store invites live at `/invites/...`.

In Express terms, nothing new: the same `requireAuth` for every route, then a
`requirePlatformPerm('platform_roles:manage')` middleware on the admin routes, which looks up
`platform_members` instead of `memberships`.

---

## Decisions

### Same as Step 9 (copied, not re-decided)

| Rule | Platform answer |
|---|---|
| You can only hand out, or touch, what you have (both sides of a change) | **403** "You cannot grant permissions you do not have yourself." |
| The system role cannot be edited or deleted | Super Admin → **409** |
| A role in use (staff or a waiting invite) cannot be deleted | **409**, and `RESTRICT` foreign keys refuse too |
| Role names are unique | **409** (`platform_roles.name` is UNIQUE) |
| Token: 32 random bytes, only its SHA-256 hash stored, 7 days, works once | The same code path |
| The link is logged after commit, and the whole link only outside production | The same |
| One waiting invite per email; an expired one is cleaned up automatically; already staff → **409** | `UNIQUE (email)` |
| Revoking follows "at or below my level" | The same |
| Accept = one `DELETE … RETURNING` of the still-valid invite, then add the member, in one transaction | Two clicks at once: exactly one wins |
| Wrong email → **403**; unknown, used, expired or revoked link → the same **404** | The same |
| Signup from the invite: password only, the email comes from the invite; an existing account → **409** "Sign in to accept" | No store is created |
| Permission changes take effect at the next request | Platform permissions are read live (Step 8) |
| Every change writes exactly one audit row, in the same transaction | `audit_logs` with `store_id` NULL; actions `platform.role.created`, `platform.staff.removed`, `platform.invitation.accepted` and so on |

### What is different on the platform side

| Decision | Why |
|---|---|
| **No RLS, no store in the URL.** Platform tables are protected by the guard only, as since Step 4 | They belong to no store. The guard is the one door, and the route scan checks that every `/admin` route has it |
| **"At least one Super Admin"**: every platform staff change takes **one platform-wide lock** (a Postgres advisory lock), then counts Super Admins, then changes | The same race as two Owners demoting each other (Step 9). One lock for the whole platform is fine: staff changes are rare (a few a month), so nobody waits in practice |
| An invite link has no store part: `<first WEB_ORIGINS>/staff-invite/{token}` | Store invites carry the store because their table is under RLS (Step 9). This table is not, so the token alone finds it |
| Accepting adds a `platform_members` row with `invited_by` = the inviter | The column exists for this since Step 3 (NULL only for the seeded Super Admin) |
| A person can hold **one** platform role (`platform_members.user_id` is the key) | Step 3. To change it, change the role; there is no second row |
| `canGrant` becomes generic: it works for store or platform permission lists | One rule, one function, one unit test. A store list and a platform list can still never mix: the types keep them apart, and the database too (`scope`) |

### Where the code goes

```text
modules/access          owns the four platform tables (as it owns the store ones)
  application/          + platform-roles.service.ts, platform-staff.service.ts, platform-invitations.service.ts
  infrastructure/       + platform-roles.repository.ts, platform-invitations.repository.ts
                        (platform-members.repository.ts grows: list, change role, remove, lock)
  api/                  + @RequirePlatformStaff()
  domain/can-grant.ts   generic over the permission type
modules/platform-team   NEW: the routes and the steps of each use case
  api/                  admin-roles, admin-staff, admin-invitations, staff-invites controllers
  application/          one service per use case, as in modules/team
```

`platform-team` is the platform twin of `team` (Step 9): it needs access (platform tables), identity
(emails, creating an invited account) and audit together. Imports:
`platform-team → access, identity, audit`. Nothing imports it, so there are no cycles.

**Considered:** putting these routes inside `modules/team`. Not chosen: `team` is a store's team,
every one of its services starts from a store. Mixing in the platform side would make each service
ask "store or platform?", which is exactly where an escalation bug hides (Step 3 kept the tables
apart for the same reason).

---

## Tests

- `canGrant` unit tests still pass, plus platform lists.
- Roles: the Super Admin creates, edits and deletes a role; a "Support" person (no
  `platform_roles:manage`) → 403; a store Owner → 403; no sign-in → 401; a role in use → 409; the Super
  Admin role → 409; a duplicate name → 409.
- A "Staff manager" (`platform_members:manage` only): cannot invite as Super Admin, cannot change or
  remove a Super Admin → 403; can invite as Support.
- The last Super Admin cannot be demoted or removed → 409; **two Super Admins demoting each other at
  once → one 409, one Super Admin left**.
- Invite → the log has the link; the database only the hash; a second waiting invite → 409; already
  staff → 409.
- Accept: works once; a second accept → 404; expired → 404; wrong email → 403; **two accepts at once →
  one platform member**.
- Signup from invite: creates the account with the invited email, makes them staff, signs them in.
- After accepting: `GET /me` says platform staff, and `GET /admin/stores` works with `stores:read`.
- An account that is a merchant and platform staff: each side still sees only what its own rows allow
  (the store Owner role gives nothing under `/admin`, the platform role gives nothing under `/stores`).
- Every change writes exactly one audit row.
- The route scan: the new `/admin` routes need a platform rule; `/staff-invites` routes are listed as
  public or signed-in.

---

## Answers (2026-12-30)

1. **Super Admins can demote or remove each other, as long as one is left**, the same as store Owners.
2. **Approved.**

## Questions asked before approval

1. **Can Super Admins demote or remove each other?** My recommendation: **yes, as long as one is
   left**, the same as store Owners (Step 9). It keeps one rule for both sides, and a Super Admin who
   leaves the company can be removed without a server command. The other choice: no Super Admin can
   touch another, and only a command on the server can. That is safer against one rogue Super Admin,
   but then removing one always needs someone with server access.
2. Is the plan **approved**? If so, I start with 13.1 (platform roles).

## Decided while building

**13.1**
- The role list says `memberCount` (how many staff hold the role), the same name as the store's
  role list, so one role editor in the frontend can serve both.
- Platform use cases run in `TenantDb.runOnPlatform` (no store, no user set in the database), as the
  admin store list does since Step 8. Store tables show nothing there, so a bug cannot reach them.
- **The test database reset now puts platform roles back as the migration made them** (only Super
  Admin, with every platform permission). It keeps `platform_roles`, because the migration fills it.
  A mutation check that let the Super Admin role be renamed left it renamed for every later run.

**13.2**
- `GET /admin/staff` answers `{ staff: [...] }`, everyone at once: StoreGrid's own staff is small.
  Each row: `userId`, `email`, `role` (id and name), `joinedAt`, the same as the store members list.
- In a race, the loser may get **403** instead of 409, as on the store side (Step 9): it waits for the
  lock, then finds it was demoted itself. Either way exactly one change wins and one Super Admin is left.
- A store role's id given as a platform role → **404** "Role not found.": the two kinds of role never mix.

**13.3**
- A store Owner can be invited to the platform staff: one account can be both (Step 3). Only someone
  who is **already** platform staff → 409 "This person is already platform staff."
- A new test makes the transaction fail at its very end (after every step ran) and checks that no
  invite is saved and **no link is logged**. Without it, a mutation that logged the link inside the
  transaction survived. The store side (Step 9) has the same structure but no such test yet.

**13.4**
- Accepting answers `{ role }` (the platform role with its permissions); signing up from the link
  answers like sign-up (access token, refresh cookie, `user`) plus `role`. No store is created.
- Someone who became platform staff another way before accepting → **409** "You are already platform
  staff." The invite is not used up (the transaction is undone), so it can still be revoked.
- Two mutation checks survive, both by design: dropping the second read of the invite in sign-up, and
  dropping the token shape check. In both cases another step gives the same answer (using up the
  invite refuses a revoked one; a malformed token matches no hash), so they only save work.

**Also done in this step (asked 2027-01-02)**
- Step 9's store invitations got the same "fails at its very end" test as 13.3: nothing saved, no
  link logged. Test only, no code change. The schema diagram now shows `platform_invitations` as in
  use since Step 13.
