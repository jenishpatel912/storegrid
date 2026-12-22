# Step 2a: Backend folder structure

**Status:** approved (2026-12-21). Rule 1 changed on 2026-12-22: module `exports` instead of `index.ts`.

**Principle:** keep it simple. Start with the folders we need now; add new ones only when a feature
needs them, and decide that in that feature's plan.

---

## 1. Top level

```
apps/api/src/
├─ main.ts           # starts the API
├─ app.module.ts     # connects all modules
├─ config/           # environment variables, checked at startup
├─ platform/         # technical plumbing: database, Redis, queues ... (no business rules)
├─ common/           # small helpers every module uses: guards, error filters, decorators
└─ modules/          # business features: one folder per feature
```

| Folder | Put here | Never put here |
|---|---|---|
| `platform/` | Connections to infrastructure (Postgres, later Redis, Kafka) | Anything about products, orders, tenants' business |
| `common/` | Small helpers used by 2+ modules | Business logic, or something only one module uses |
| `modules/` | All business features | Infrastructure setup |

We start with only what Phase 1 needs:

```
platform/database/
modules/identity/     # users, stores (tenants), login
modules/catalog/      # products
```

---

## 2. Inside a module

```
modules/catalog/
├─ catalog.module.ts       # Nest module; its `exports` list is what other modules may use
├─ api/                    # controllers + request/response validation
├─ application/            # services: the use cases (createProduct, updateProduct ...)
├─ domain/                 # business rules as plain functions (only if the module has rules)
└─ infrastructure/         # repositories: database queries
```

How a request flows:

```
controller  →  service  →  repository  →  database
 (api/)      (application/)  (infrastructure/)
                 │
                 └→ domain/ rules, when there are any
```

Create a folder only when there is a file to put in it.

---

## 3. Four rules

1. Other modules may use **only what a module lists in its Nest `exports`** (and import that module).
   No `index.ts` barrel files: the NestJS team warns they make circular imports easy, which show up
   as `undefined` providers at startup.
2. A module's **tables are queried only by its own repositories**.
3. **No circular imports** between modules.
4. `platform/` and `common/` **never import from `modules/`**.

These keep each feature independent, so any of them can become a separate service later.
A tool checks them automatically (set up when we add CI).

---

## 4. Naming and tests

| Thing | Rule | Example |
|---|---|---|
| Files | `kebab-case` + role | `products.controller.ts`, `products.service.ts`, `products.repository.ts` |
| Classes | PascalCase + role | `ProductsService` |
| Unit tests | next to the file | `products.service.spec.ts` |
| E2E tests | `test/` folder | `test/catalog.e2e-spec.ts` |

---

## 5. Claude skill

`nest-module`: creates a new module in the shape above and reminds us of the four rules.
Not created yet: written when we set up the NestJS app, so it matches the real code.
The official `nestjs-feature` skill is installed and covers controllers, services and validation.

---

## Decided later (not now)

Background worker, events, shared packages, API versioning, extra folders: each one is decided
in the plan of the feature that needs it.
