# Step 6: First code: project setup and database

**Status:** approved (2026-12-22). Docker Desktop installed by the user.
**Built (2026-12-23):** pieces 6.1–6.8 on branch `step-06-setup`, each reviewed by the user.
All checks pass locally: lint, format, typecheck, build, 6 unit tests, 69 e2e tests.

**Changes from this plan, made while building:**
- `/health` became two endpoints: `/health/live` (process only) and `/health/ready` (also the
  database), so a database outage never makes every API instance restart at once.
- Added a `storegrid_shadow` database (Prisma's `migrate dev` needs one, and `app_owner` may not
  create databases), the `pnpm db:check` command (migrations must match the schema, also in CI),
  and a test that fails if any table with a `store_id` lacks RLS.

**What this builds:** the empty-but-real foundation. A monorepo, Postgres in Docker, a NestJS app that
starts, all 19 tables with their constraints, Row-Level Security, the `TenantDb` helper, and the tests
that prove store isolation. **No features yet**: no sign-in, no products API. Those are Step 7+.

Follows the approved plans: folders (Step 2), schema (Step 3), multi-tenancy (Step 4). Sign-in code
(Step 5) is Step 7.

---

## In simple words

Before we build rooms, we pour the **foundation** and test that it holds:

1. **The workshop:** one repository that holds the backend now and the frontend later, with shared
   tools (formatting, linting, tests).
2. **The database in a box:** Postgres runs in Docker, so one command starts it, the same on every
   computer, and deleting it leaves nothing behind.
3. **The app skeleton:** a NestJS server that starts and answers "I'm healthy, and so is the database".
4. **The tables:** all 19 tables from the schema plan, created by migrations (versioned scripts, like git
   for the database).
5. **The guards:** Row-Level Security switched on, and the two database users (owner and app).
6. **The proof:** tests that try to read and change another store's data, and must fail.

Each piece ends with something you can **run and see**, and is explained before the next one starts.

---

## The pieces, in order

| # | Piece | You can run and see |
|---|---|---|
| 6.1 | **Monorepo root:** `package.json`, `pnpm-workspace.yaml`, Turborepo, `.gitignore`, `.editorconfig`, Node version pin, ESLint + Prettier | `pnpm install`, `pnpm lint`, `pnpm format` |
| 6.2 | **Postgres in Docker:** `docker-compose.yml`, an init script that creates the database and the `app_owner` / `app_user` roles, `.env.example` | `docker compose up -d`, then connect and see the empty database |
| 6.3 | **NestJS app:** created with the Nest CLI (`--no-observe`), ESM + Vitest, config validated with Zod at start-up, `GET /health` that also checks the database | `pnpm dev`, open `http://localhost:3000/health` |
| 6.4 | **Tables (Prisma):** `schema.prisma` with the 19 tables, composite store-scoped foreign keys, indexes; first migration | `pnpm db:migrate`, then `pnpm db:studio` to browse the tables |
| 6.5 | **What Prisma cannot write (SQL migration):** `CHECK` constraints, the partial unique indexes, RLS `ENABLE` / `FORCE` and the policies on the 10 store tables, grants (`audit_logs` append-only), the permission catalog rows | Try in SQL: insert a negative stock → refused; read a store table with no store set → 0 rows |
| 6.6 | **Database access in code:** `platform/database/` with the Prisma client (connects as `app_user`), the request store context (nestjs-cls) and `TenantDb.run()` | Unit tests for `TenantDb` |
| 6.7 | **Isolation tests:** a separate test database, migrated automatically; every test from Step 4 section 7, for all 10 store tables | `pnpm test:e2e`, all green |
| 6.8 | **CI:** a GitHub Actions workflow that runs lint, build and all tests against a real Postgres on every pull request | A green check on the pull request |

Each piece is a separate commit on `step-06-setup`. The whole step is one pull request.

---

## Decisions

| Decision | Why |
|---|---|
| **pnpm workspaces + Turborepo** | pnpm is fast and strict about dependencies; Turborepo runs tasks (build, test) across apps and caches results. The frontend joins as `apps/web` later |
| **Postgres in Docker Compose**, pinned to the latest stable major version | Same database on every machine and in CI; one command to start (N5). Versions are checked when the file is written |
| **Two connection strings:** `DATABASE_URL_OWNER` (migrations only) and `DATABASE_URL` (the app, as `app_user`) | Step 4: the app must never be the table owner, or RLS is skipped |
| **Prisma for tables, plain SQL for the rest**, both as migrations | Prisma writes most of the schema and types; RLS, `CHECK` and partial indexes are written by hand in SQL migrations, kept in the same migration history |
| **Permission catalog seeded by migration**, not by a seed script | Code checks these keys, so they must exist in every environment, including production |
| **Tests use a real Postgres** (CLAUDE.md) | Isolation is a database feature; a mocked database would prove nothing |
| **Config validated at start-up** | A missing or wrong env var stops the app immediately with a clear message, instead of failing later on the first request |
| **The `nest-module` project skill** is written in 6.3 | It describes how we add a module (folders, exports, rules) once a real app exists, as planned in Step 2 |

**Lessons from the archived prototype** (read, not copied): on Windows, keep SQL files ASCII-only
(a database with a non-UTF8 encoding rejected box-drawing characters), and allow Prisma's install
scripts in `pnpm-workspace.yaml`.

---

## What the repository looks like afterwards

```
storegrid/
  package.json  pnpm-workspace.yaml  turbo.json  docker-compose.yml  .env.example
  docker/postgres/init.sql           ← creates app_owner and app_user
  .github/workflows/ci.yml
  apps/api/
    prisma/schema.prisma
    prisma/migrations/...
    prisma.config.ts
    src/main.ts  app.module.ts
    src/config/            ← env validation
    src/platform/database/ ← Prisma client, store context, TenantDb
    src/modules/health/    ← GET /health
    test/                  ← isolation tests
  docs/  .claude/  CLAUDE.md
```

Feature folders (`modules/identity`, `modules/access`, `modules/catalog` ...) appear in the steps that
build them. The empty `modules/identity` and `modules/catalog` skeleton folders stay until then.

---

## Commands after this step

| Command | Does |
|---|---|
| `docker compose up -d` | Start Postgres |
| `pnpm install` | Install everything |
| `pnpm dev` | Run the API with reload |
| `pnpm db:migrate` | Apply migrations |
| `pnpm db:studio` | Browse the database in the browser |
| `pnpm lint`, `pnpm format`, `pnpm build` | Code quality and build |
| `pnpm test`, `pnpm test:e2e` | Unit tests; tests against the real database |

They are added to the "Commands" section of `CLAUDE.md`.

---

## What you need to do first

**Install Docker Desktop for Windows** (it needs WSL 2, which its installer sets up). It is not on this
computer yet. Without it, 6.2 and everything after cannot run.

---

## Questions for you

1. Can you install **Docker Desktop**? (The alternative is installing Postgres directly on Windows; it
   works, but it is harder to reset and differs from CI and production.)
2. Approve this plan, so I can start with **6.1**?
