---
name: nest-module
description: How to add or change a module in the StoreGrid API (apps/api) so it follows the approved folder structure and module rules. Use when creating a new feature module, adding a provider another module needs, or deciding where a file goes.
---

# Adding a module to the StoreGrid API

Source of truth: `docs/plans/step-02-backend-structure.md` and the module rules in `CLAUDE.md`.
If this skill and those disagree, they win.

## Where code goes

```
apps/api/src/
  main.ts, app.module.ts   start-up and the root module
  config/                  env validation (ENV token)
  platform/                technical building blocks: database, later cache, queues
  common/                  small helpers with no business meaning
  modules/<feature>/
    <feature>.module.ts
    api/                   controllers, request/response schemas (HTTP only)
    application/           services: one use case per method
    domain/                business rules with no framework code (only when there are rules)
    infrastructure/        repositories: the only place that queries this module's tables
```

Create a sub-folder only when the first file for it exists. `modules/health` has only `api/`.

## Rules (from CLAUDE.md)

1. Other modules use only what a module lists in its `exports`. No `index.ts` barrels.
2. A module's tables are queried only by its own repositories.
3. No circular imports between modules.
4. `platform/` and `common/` never import from `modules/`.

## Steps

1. The module is in an approved plan in `docs/plans/`. If not, stop and ask.
2. Create `modules/<feature>/<feature>.module.ts`. Import `DatabaseModule` (or later the module that
   gives `TenantDb`) if it needs the database. `AppConfigModule` is global: inject `ENV` directly.
3. Add files in the layer folders above. Relative imports end in `.js` (ESM).
4. Register the module in `app.module.ts`.
5. Export only what another module needs, and say why in the plan.
6. Tests: unit tests next to the file (`*.spec.ts`); e2e tests in `apps/api/test/`, against the real
   Postgres. A module with store tables gets an isolation test (CLAUDE.md, Testing).
7. Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:e2e` and show the output
   (`verification-before-completion`).
8. Explain the piece with the `explain` skill before continuing.

## Injection patterns used so far

- Settings: `@Inject(ENV) private readonly env: Env` (`config/config.module.ts`).
- Postgres pool: `@Inject(PG_POOL) private readonly pool: Pool` (`platform/database/database.module.ts`).
  From piece 6.6 on, store data goes through `TenantDb` instead (Step 4 plan).
- Never `import type` a class that is injected by its type: Nest needs it at run time.

## HTTP conventions (from piece 7.1)

- Request bodies: a Zod `z.strictObject()` schema in `api/`, used as `@Body({ schema })`. Unknown
  fields are errors. Path and query values get a schema too: `@Param('id', { schema: z.uuid() })`.
- Errors: throw Nest's exceptions (`ConflictException('...')`). The global `ProblemDetailsFilter`
  turns every error into RFC 9457 problem details with the request id. Never build error bodies by hand.
- e2e tests that start the HTTP app call `setUpApp(app)` (`src/app.setup.ts`) before `app.init()`.
- Every route needs a valid access token (global `AuthGuard`, identity module). Open one only with
  `@Public()` (`src/common/public.decorator.ts`), and add it to `PUBLIC_ROUTES` in
  `test/auth-guard.e2e-spec.ts`. The signed-in user's id: `StoreContext.userId`.
- Every locked route has exactly one access rule (the route-scan test checks it):
  `@RequirePermission('products:write')` or `@RequireMembership()` for `stores/:storeId/...` routes
  (`modules/access/api/store-access.decorators.ts`; import `AccessModule`), or `@SignedIn()` for
  routes about the caller (`/me`). In a store route read the store with
  `StoreContext.requireStoreId()`, never from the URL: it is the store the guard checked.
- StoreGrid staff routes: `@RequirePlatformPermission('stores:read')` (`modules/access/api/platform-access.decorators.ts`),
  under `/admin/...` only. Record every admin access with `AuditLog.record(tx, action, { storeId })`
  (import `AuditModule`) inside the same transaction as the read or change.
