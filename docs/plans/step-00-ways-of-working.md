# Step 0: Ways of working

**Status:** approved (2026-12-22).

**Decisions:** git = branch + pull request per step (A) · lint/format = ESLint + Prettier ·
module public API = Nest module `exports` instead of `index.ts` · `CLAUDE.md` contents as proposed (no changes requested).

**Already settled** (no decision needed):
- How each step runs: plan → explain → you question → you approve → build in small pieces → explain.
- Skills: added in `.claude/skills/` (see `THIRD_PARTY.md`).
- Backend folders: `docs/plans/step-02-backend-structure.md`.

The four decisions below are now settled.

---

## 1. `CLAUDE.md`

The file Claude Code reads at the start of every session. It makes every future session follow
the same rules without you repeating them.

Proposed contents (short, under ~100 lines):

1. **What this project is:** a learning project; understanding matters more than speed.
2. **Workflow rules:** no code without an approved plan; build in small pieces; explain each piece
   (`explain` skill); stop and ask when something unexpected comes up.
3. **Where things are:** `docs/ARCHITECTURE.md` (draft), `docs/plans/` (one plan per step), folder rules.
4. **Conventions:** strict TypeScript, ESM, Zod for validation, money in cents, UUIDv7 ids, UTC dates.
5. **Commands:** install, run, test (filled in once the app exists).
6. **Done means:** builds, tests pass (`verification-before-completion` skill), explained to you.

New sections get added when later steps decide them (database rules after the schema step, etc.).

---

## 2. Git habits

| Option | How | Good for |
|---|---|---|
| **A. Branch + pull request per step** (recommended) | `step-01-requirements` branch → PR on GitHub → you review the diff and merge | Practising the real team workflow; CI runs on each PR later |
| B. Commit straight to `main` | No branches | Speed |

Also:
- **Commit messages:** Conventional Commits: `feat(catalog): add product list`, `docs: ...`, `fix: ...`.
- **Line endings:** add `.gitattributes` (`* text=auto eol=lf`). Today git converts files to Windows
  line endings on checkout, which breaks shell scripts (`.sh`) and causes noisy diffs.

---

## 3. Lint and format

| Option | Notes |
|---|---|
| **ESLint + Prettier** (recommended) | What most companies use; the most help online |
| Biome | One fast tool, fewer rules |
| oxlint + Prettier | Nest 12's default, very fast, less common in companies |

Installed together with the app setup, not now.

---

## 4. Testing

| Level | What | Rule |
|---|---|---|
| Unit | Business rules, pure functions | Fast, no database |
| Integration | Repositories, real Postgres | Never mock the database for data-access tests |
| E2E | The API over HTTP | One happy path + main error per endpoint |

Plus one rule for this project: **every tenant table gets a test that one store cannot see another store's data.**

---

## What gets built after approval

1. `.gitattributes`
2. `CLAUDE.md` (sections 1–6 above)

Nothing else.

