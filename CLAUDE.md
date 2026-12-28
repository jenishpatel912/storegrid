# StoreGrid

A multi-tenant commerce platform (merchants run their own stores), built as a **learning project**
for advanced system design. Stack: React, NestJS, PostgreSQL (Prisma), Tailwind; later Redis,
BullMQ, Kafka, Elasticsearch.

**The goal is that the developer understands every part. Understanding matters more than speed.**

## Workflow rules

1. **No code without an approved plan.** Every step or feature starts as a plan in `docs/plans/`:
   the problem, options with trade-offs, a recommendation. Explain it, answer questions, and wait
   for the user to say it is approved.
2. **Approval covers only that plan.** Agreeing to a direction is not approval to build something else.
3. **Keep plans simple.** Decide only what the current step needs. Folders, tools and patterns are
   added when a feature needs them, in that feature's plan.
4. **Build in small pieces**, a few files at a time. After each piece, explain it with the
   `explain` skill and let the user ask questions before continuing.
5. **Stop and ask** when something comes up that the plan did not decide. Do not decide it silently.
6. **One branch per step** (`step-NN-<topic>`), opened as a pull request. The user reviews and merges;
   Claude never merges.

## Where things are

| Path | What |
|---|---|
| `docs/plans/` | One plan per step. `step-00` ways of working, `step-02` backend folders |
| `docs/ARCHITECTURE.md` | Big-picture design. **Draft:** a section counts only once its step is approved |
| `apps/api/` | NestJS backend (folder rules: `docs/plans/step-02-backend-structure.md`) |
| `.claude/skills/` | Project skills. Third-party ones and their changes: `.claude/skills/THIRD_PARTY.md` |
| `prototype` branch | Early code built before planning. Reference only: never merge or copy from it without a plan |

## Backend module rules

1. Other modules use only what a module lists in its Nest `exports`. No `index.ts` barrel files.
2. A module's tables are queried only by its own repositories.
3. No circular imports between modules.
4. `platform/` and `common/` never import from `modules/`.

## Conventions

- TypeScript `strict`, ESM (relative imports end in `.js`).
- Validation with Zod at every input boundary (HTTP, env vars, later messages).
- Money as integer minor units (`priceCents`) plus a currency code. Never floats.
- IDs: UUIDv7, except ids that act as a key (carts: UUIDv4, not guessable; Step 11). Dates:
  `timestamptz`, UTC in the API.
- Files `kebab-case` with a role suffix (`products.service.ts`); classes PascalCase (`ProductsService`).
- Comments explain *why*, not *what*.
- Lint and format: ESLint + Prettier (set up with the app).
- Commit messages: Conventional Commits (`feat(catalog): ...`, `docs: ...`, `fix: ...`).

## Testing

- Unit tests next to the file (`*.spec.ts`); e2e tests in `apps/api/test/`.
- Never mock the database for data-access tests: use a real Postgres.
- Every tenant table gets a test that one store cannot see another store's data.

## Done means

1. It builds and the tests pass, shown by running them (`verification-before-completion` skill).
2. The plan in `docs/plans/` is updated.
3. It has been explained to the user, and their questions answered.

## Commands

Run from the repository root. First time: `cp .env.example .env`, then `pnpm install`.

| Command | Does |
|---|---|
| `pnpm db:up` / `pnpm db:down` | Start / stop Postgres (Docker) |
| `pnpm db:reset` | Delete all data and start Postgres fresh |
| `pnpm db:psql` | SQL prompt as the Postgres admin |
| `pnpm db:migrate` | Create and apply a migration after changing `apps/api/prisma/schema.prisma` (development) |
| `pnpm db:deploy` | Apply existing migrations only (CI, production) |
| `pnpm db:studio` | Browse the tables in the browser (Prisma Studio) |
| `pnpm db:check` | Fails if `schema.prisma` changed without a migration (also runs in CI) |
| `pnpm dev` | Run the API with reload (`http://localhost:3000/health/ready`) |
| `pnpm auth:keys` | New key pair for signing access tokens, as `.env` lines (`.env.example` has a dev-only key) |
| `pnpm seed:super-admin` | Make the first Super Admin: asks for email and password, or reads `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD`. Refuses (exit code 2) once one exists |
| `pnpm build`, `pnpm typecheck` | Compile; type-check only |
| `pnpm lint`, `pnpm format` | ESLint; Prettier |
| `pnpm test` | Unit tests |
| `pnpm test:e2e` | Tests against the real Postgres (needs `pnpm db:up`) |

Adding a module: `nest-module` skill.
