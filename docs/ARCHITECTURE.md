# StoreGrid: Multi-Tenant Commerce Platform

> **Status: draft.** Nothing here is approved yet. Each section is reviewed and decided step by step
> (see the plan in the project discussion). The early prototype code lives on the `prototype` branch.

Architecture blueprint for a learning project focused on advanced system design.
Stack: React, NestJS, PostgreSQL, Tailwind, Redis, Kafka, Elasticsearch, BullMQ.

---

## 1. What we are building

A SaaS platform where **merchants (tenants)** sign up, create a store, add products, and sell to
**shoppers** on their own storefront (`{store}.storegrid.local`).

| Actor | App | What they do |
|---|---|---|
| Shopper | Storefront (Next.js, SSR) | Browse, search, cart, checkout, track orders |
| Merchant staff | Merchant dashboard (React + Vite) | Products, inventory, orders, analytics, webhooks, API keys |
| Platform admin | Admin console (React + Vite) | Tenants, plans, usage, feature flags, abuse control |
| Merchant developers | Public REST API | Integrate via API keys, receive webhooks |

**A Shopify-style platform, not a marketplace** (decided 2026-12-28, Step 11). Every store is its
own shop with its own cart: a shopper buying from two stores keeps two carts and checks out twice,
as with two brands' own websites. One order then has one seller, one currency, one stock and one
shipment. A marketplace (one cart across stores, split into one order per store at checkout, the
payment split between sellers) would be a later plan of its own; orders already belong to one
store, so it would add to this design rather than replace it.

### Non-functional targets (set them early so the design has something to meet)

| Target | Value |
|---|---|
| Availability | 99.9% for checkout path |
| Storefront p95 latency | < 200 ms (cached), < 500 ms (uncached) |
| Search p95 latency | < 150 ms |
| Flash sale | 10k concurrent shoppers on one product, **zero overselling** |
| Tenants | Design for 10k tenants, one noisy tenant must not hurt others |
| Data | No order lost, even if Kafka or a service is down (outbox pattern) |

---

## 2. Key decisions

| Decision | Choice | Why |
|---|---|---|
| Repo layout | **Turborepo + pnpm workspaces** | One repo, shared types between Nest and React, simpler than Nx |
| Architecture start | **Modular monolith → extract services** | Learn domain boundaries first, then split where it pays off |
| Tenancy model | **Now:** shared DB, shared schema, `tenant_id` + Postgres RLS. **Later:** dedicated DB per tenant (hybrid) | Start cheap and simple; design the data layer so moving a tenant to its own DB needs no code change (section 4) |
| ORM | **Prisma 7** (`@prisma/adapter-pg`) | Mature migrations and DX. RLS via `withTenant()`: an interactive transaction that runs `set_config` first. Raw SQL (`$queryRaw`) for `SKIP LOCKED`, partitions and similar |
| IDs | **UUIDv7** | Time-ordered (index-friendly), safe to expose, generated anywhere |
| Money | **Integer minor units** (`price_cents`) + currency code | Never use floats for money |
| Sync messaging | REST (public) + internal HTTP | Simple, debuggable |
| Async events | **Kafka** (KRaft, no ZooKeeper) | Durable, replayable event log; fan-out to many consumers |
| Background jobs | **BullMQ (Redis)** | Retries, delays, cron, priorities: right tool for *tasks*, Kafka is for *events* |
| Search | **Elasticsearch** | Facets, fuzzy, autocomplete, per-tenant relevance |
| Auth | JWT access (15 min) + rotating refresh tokens (DB, hashed) | Stateless API, revocable sessions |
| Storefront rendering | **Next.js** (SSR/ISR) | SEO + CDN caching for public pages |
| Dashboard | **React + Vite + TanStack Query + Tailwind** | Fast dev, server-state caching |
| Observability | OpenTelemetry → Jaeger/Tempo, Prometheus, Grafana, Pino logs | Trace one order across HTTP + Kafka hops |
| Local infra | Docker Compose | Postgres, Redis, Kafka, Elasticsearch, Kibana, Mailpit, Jaeger |

> **Kafka vs BullMQ rule of thumb:** "Something happened" (`order.created`) → Kafka.
> "Please do this job" (`send-email`, `resize-image`) → BullMQ.

---

## 3. System overview

```mermaid
flowchart LR
  subgraph Clients
    SF[Storefront - Next.js]
    MD[Merchant Dashboard - React]
    AC[Admin Console - React]
    API3[3rd-party apps]
  end

  CDN[CDN / Nginx] --> GW
  SF --> CDN
  MD --> GW
  AC --> GW
  API3 --> GW

  GW[API Gateway<br/>tenant resolve, auth, rate limit]

  GW --> ID[Identity & Tenant]
  GW --> CAT[Catalog]
  GW --> SRCH[Search]
  GW --> CART[Cart & Checkout]
  GW --> ORD[Orders]

  CART --> PAY[Payments - mock gateway]
  ORD --> PG[(Postgres primary)]
  CAT --> PG
  ID --> PG
  PG --> RR[(Read replica)]

  CART --> R[(Redis)]
  GW --> R

  ORD -- outbox relay --> K{{Kafka}}
  CAT -- outbox relay --> K
  K --> SRCH
  K --> NOTIF[Notifications]
  K --> ANA[Analytics]
  K --> INV[Inventory]
  K --> WH[Webhook dispatcher]

  SRCH --> ES[(Elasticsearch)]
  NOTIF --> Q[[BullMQ]]
  WH --> Q
  CAT --> Q
```

### Modules / services

| Module | Owns | Phase it becomes a separate service |
|---|---|---|
| `identity` | users, tenants, memberships, roles, API keys, sessions | stays in core |
| `catalog` | products, variants, categories, media, CSV import | stays in core |
| `inventory` | stock levels, reservations | 4 (flash sale) |
| `cart-checkout` | carts (Redis), checkout sessions, idempotency | 3 |
| `orders` | order state machine, saga orchestration, outbox | stays in core |
| `payments` | payment intents, mock gateway (random failures/timeouts) | 3 |
| `search` | ES indexes, search/autocomplete API, Kafka indexer | 3 |
| `notifications` | email/in-app/WebSocket | 3 |
| `webhooks` | merchant endpoints, signed delivery, retries | 3 |
| `analytics` | sales aggregates, dashboards | 3 |
| `billing` | plans, usage metering, quotas | 4 |

---

## 4. Multi-tenancy

### Tenant resolution (every request)
1. Storefront: subdomain `acme.storegrid.local` → `tenant_id` (cached in Redis, `tenant:slug:acme`).
2. Dashboard: JWT claim `tid` (user picks active tenant after login).
3. Public API: API key `sg_live_...` → hashed lookup → `tenant_id`.

A Nest middleware puts `tenantId` into **AsyncLocalStorage** (`TenantContext`), so every layer can read it
without passing it around.

### Isolation with Row-Level Security
Every tenant-owned table has `tenant_id uuid not null` and a policy:

```sql
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON products
  USING (tenant_id = current_setting('app.tenant_id')::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);
```

Each request runs DB work inside a transaction that first calls
`SELECT set_config('app.tenant_id', $1, true)`. Forgetting a `WHERE tenant_id = ...` can no longer leak data:
**defense in depth**. The app connects as a non-owner role (`app_user`) so RLS cannot be bypassed;
migrations run as `app_owner`.

### Noisy-neighbor protection
- Per-tenant rate limits by plan (section 7).
- Per-tenant BullMQ concurrency (group/partition by tenant) so one huge CSV import does not block everyone.
- Kafka partition key = `tenant_id` (ordering per tenant) and hot tenants can get dedicated topics later.
- Per-tenant cache key prefixes: `t:{tenantId}:...`.

### Indexes
Composite indexes always **start with `tenant_id`**: `(tenant_id, created_at DESC)`, `(tenant_id, sku)` unique.

### Future: dedicated database per tenant (hybrid model)
Goal: small tenants stay in the shared DB; big/enterprise tenants get their own Postgres database.

Prepare for it from day one:
1. **Keep `tenant_id` + RLS in every table, even in dedicated DBs.** Same schema and migrations everywhere.
2. **Never import a global DB client.** All data access goes through `TenantDbResolver.get(tenantId)`,
   which returns the right connection. In Phase 1 it always returns the shared DB.
3. **Control-plane DB** (platform data: `tenants`, `users`, `plans`, `tenant_databases`) stays shared.
   `tenant_databases` holds `tenant_id`, `strategy` (`shared` | `dedicated`), connection secret reference, status.
4. **Connection pools are created lazily per DB** and evicted when idle (LRU), behind PgBouncer.
5. **Migrations run across all tenant DBs**: a script loops over `tenant_databases` and runs `prisma migrate deploy` against each one (each DB keeps its own `_prisma_migrations` table).
6. **One `PrismaClient` per dedicated DB**, cached in the resolver; keep each client's pool small (`max`), since many clients means many connections.
7. **Tenant move tool:** copy data → switch to read-only → final sync → flip `tenant_databases.strategy` → invalidate cache.
8. Kafka, Redis keys and Elasticsearch already carry `tenant_id`, so they do not change.

---

## 5. Core data model (Phase 1)

```mermaid
erDiagram
  TENANTS ||--o{ MEMBERSHIPS : has
  USERS ||--o{ MEMBERSHIPS : has
  TENANTS ||--o{ PRODUCTS : owns
  PRODUCTS ||--o{ VARIANTS : has
  VARIANTS ||--|| INVENTORY : stock
  TENANTS ||--o{ ORDERS : owns
  ORDERS ||--o{ ORDER_ITEMS : contains
  ORDERS ||--o{ PAYMENTS : paid_by
  TENANTS ||--o{ OUTBOX : emits
  TENANTS ||--o{ API_KEYS : has
  TENANTS }o--|| PLANS : subscribes
```

| Table | Key columns | Notes |
|---|---|---|
| `tenants` | id, slug (unique), name, plan_id, status | not RLS-protected (platform table) |
| `users` | id, email (unique), password_hash | global identity |
| `memberships` | tenant_id, user_id, role (`owner/admin/staff`) | RBAC |
| `products` | tenant_id, id, title, slug, status, attributes jsonb, version | `version` for optimistic locking |
| `variants` | tenant_id, id, product_id, sku, price_cents, currency | unique (tenant_id, sku) |
| `inventory` | tenant_id, variant_id, on_hand, reserved | `CHECK (reserved <= on_hand)` |
| `orders` | tenant_id, id, number, status, total_cents, customer_email, idempotency_key | partitioned by month in Phase 4 |
| `order_items` | tenant_id, order_id, variant_id, qty, unit_price_cents | price snapshot at purchase |
| `payments` | tenant_id, id, order_id, status, provider_ref, amount_cents | |
| `outbox` | id, tenant_id, aggregate, event_type, payload jsonb, created_at, published_at | written in same tx as business change |
| `processed_events` | consumer, event_id | consumer-side idempotency |
| `api_keys` | tenant_id, id, prefix, key_hash, scopes, last_used_at | show full key only once |
| `audit_log` | tenant_id, actor, action, entity, diff jsonb, at | append-only |

### Order state machine
```
PENDING → AWAITING_PAYMENT → PAID → FULFILLING → SHIPPED → DELIVERED
             │                 │
             └→ PAYMENT_FAILED └→ REFUNDED
PENDING/AWAITING_PAYMENT → CANCELLED (reservation released)
```
Transitions are validated in one place; illegal transitions throw.

---

## 6. Events (Kafka)

### Topics (partition key = `tenant_id`)

| Topic | Producers | Consumers |
|---|---|---|
| `catalog.product.v1` | catalog | search indexer, analytics, webhooks |
| `inventory.v1` | inventory | search (in-stock flag), notifications (low stock) |
| `orders.v1` | orders | payments, inventory, notifications, analytics, webhooks |
| `payments.v1` | payments | orders (saga), notifications |
| `*.dlq` | any consumer after N failures | ops dashboard / replay tool |

### Event envelope
```json
{
  "eventId": "0193...uuidv7",
  "type": "order.created",
  "version": 1,
  "tenantId": "0192...",
  "occurredAt": "2026-12-21T10:00:00Z",
  "traceId": "otel-trace-id",
  "data": { "orderId": "...", "totalCents": 4999, "items": [] }
}
```

### Reliability patterns
- **Transactional outbox:** business row + `outbox` row in one Postgres transaction; a relay polls
  (`FOR UPDATE SKIP LOCKED`) and publishes, then marks `published_at`. Later: swap relay for Debezium CDC.
- **At-least-once + idempotent consumers:** consumers insert into `processed_events` in the same tx as their work.
- **Retries:** retry topic with backoff → DLQ after N attempts.
- **Schema evolution:** `version` field; only additive changes inside a version.

### Checkout saga (orchestrated by `orders`)
1. `order.created` → inventory **reserves** stock (TTL 15 min).
2. `inventory.reserved` → payments charges.
3. `payment.succeeded` → order `PAID`, inventory **commits** reservation.
4. `payment.failed` / reservation timeout → order `CANCELLED`, inventory **releases** (compensation).

---

## 7. Redis usage

| Use | Key pattern | Structure / TTL |
|---|---|---|
| Tenant lookup cache | `tenant:slug:{slug}` | string, 10 min |
| Product cache (cache-aside) | `t:{tid}:product:{id}` | string JSON, 5 min + jitter |
| Cart | `t:{tid}:cart:{cartId}` | hash, 7 days |
| Rate limit | `rl:{tid}:{route}:{window}` | Lua token bucket |
| Idempotency | `t:{tid}:idem:{key}` | string (response), 24 h |
| Flash-sale stock | `t:{tid}:fs:{variantId}:stock` | integer, decremented by Lua |
| Waiting room | `t:{tid}:fs:{saleId}:queue` | sorted set (score = arrival time) |
| Distributed lock | `lock:{resource}` | `SET NX PX` (single instance; know Redlock caveats) |
| Sessions / refresh denylist | `sess:{jti}` | TTL = token lifetime |
| Pub/Sub for WebSockets | `ws:t:{tid}` | fan-out across Nest instances |

**Cache stampede protection:** TTL jitter + single-flight lock on miss.
**Invalidation:** on `catalog.product.v1` event, delete keys + purge CDN path.

### Rate limiting

| Layer | Limit | Algorithm |
|---|---|---|
| Per IP (anonymous) | 100 req/min | sliding window |
| Login | 5 attempts / 15 min per email+IP | fixed window + lockout |
| Per tenant API (Free / Pro / Enterprise) | 60 / 600 / 6000 req/min | token bucket (burst friendly) |
| Checkout | 10 req/min per shopper | token bucket |

Return `429` with `Retry-After` and `X-RateLimit-*` headers.

---

## 8. Elasticsearch

- **One shared index** `products-v1` with `tenant_id` field, routed by `_routing = tenant_id`
  (all of a tenant's docs on one shard → faster queries). Alias `products` → `products-v1` for zero-downtime reindex.
- Every query wraps a `filter: { term: { tenant_id } }`, enforced in the search service, never from the client.
- Mappings: `title` (text + `search_as_you_type` + keyword), `price_cents` (long), `categories` (keyword),
  `attributes` (flattened), `in_stock` (boolean), `created_at`.
- Features: facets (aggregations), fuzzy matching, synonyms per tenant (Phase 4), "did you mean".
- Postgres is the **source of truth**; ES is a projection rebuilt any time by replaying Kafka or a backfill job.

---

## 9. Background jobs (BullMQ)

| Queue | Job | Notes |
|---|---|---|
| `email` | order confirmation, password reset | Mailpit locally |
| `media` | resize/thumbnail images | sharp, store in MinIO (S3-compatible) |
| `import` | CSV product import (100k rows) | chunked, progress reporting, per-tenant concurrency 1 |
| `webhooks` | deliver signed (HMAC) POST to merchant URL | exponential backoff, 8 attempts, then disable endpoint |
| `scheduled` | release expired reservations, nightly aggregates | repeatable jobs |

---

## 10. Flash sale (the hardest feature, Phase 4)

1. Merchant schedules a sale → stock preloaded into Redis.
2. Shoppers hit a **virtual waiting room** (sorted set); a ticker admits N per second, issuing a signed pass token.
3. Admitted shopper's "buy" runs a **Lua script**: check stock > 0 → decrement → record reservation. Atomic, no oversell.
4. Reservation publishes to Kafka → order created asynchronously; UI polls/WebSocket for result.
5. Postgres reconciles from events; `CHECK` constraints are the final safety net.
6. Load-test with k6 at 10k virtual users and prove: zero oversell, p95 within target.

---

## 11. High availability & resilience

- Stateless Nest instances behind a load balancer; state lives in Postgres/Redis/Kafka.
- Health endpoints: `/health/live` and `/health/ready` (checks DB, Redis, Kafka) via `@nestjs/terminus`.
- Graceful shutdown: stop accepting requests, finish in-flight, commit Kafka offsets, close pools.
- Timeouts everywhere; **circuit breaker** (opossum) around payment gateway and webhooks.
- Postgres: PgBouncer, read replica for analytics/storefront reads, monthly partitions for `orders`.
- Degradation: if ES is down, fall back to basic Postgres search; if Redis is down, bypass cache (not carts).
- Chaos drills: kill a consumer mid-batch, stop Kafka, slow the payment mock: verify no lost orders.

---

## 12. Repository layout

```
storegrid/
├─ apps/
│  ├─ api/                  # NestJS modular monolith (core)
│  ├─ worker/               # NestJS: Kafka consumers + BullMQ processors
│  ├─ storefront/           # Next.js + Tailwind
│  ├─ dashboard/            # React + Vite + Tailwind (merchant)
│  └─ admin/                # React + Vite + Tailwind (platform)
├─ packages/
│  ├─ contracts/            # shared DTOs, zod schemas, event types
│  ├─ db/                   # Prisma schema, migrations, RLS policies, withTenant()
│  ├─ ui/                   # shared Tailwind components
│  └─ config/               # eslint, tsconfig, tailwind presets
├─ infra/
│  ├─ docker-compose.yml    # postgres, redis, kafka, elasticsearch, kibana, mailpit, minio, jaeger
│  ├─ k8s/                  # Phase 5
│  └─ k6/                   # load tests
└─ docs/
   ├─ ARCHITECTURE.md
   └─ adr/                  # one file per architecture decision
```

---

## 13. Roadmap with milestones

### Phase 1: Modular monolith (foundation)
- [ ] Monorepo + Docker Compose + CI (lint, typecheck, test)
- [ ] Postgres schema, migrations, RLS policies, tenant context (AsyncLocalStorage)
- [ ] Auth: signup → create tenant, login, refresh rotation, RBAC guards
- [ ] Catalog CRUD with optimistic locking, cursor pagination
- [ ] Orders with state machine (synchronous for now)
- [ ] Dashboard: login, tenant switcher, products, orders
- [ ] Storefront: subdomain routing, product list/detail, cart, checkout
- [ ] **Test:** tenant A can never read tenant B data (integration test that tries)

### Phase 2: Performance layer
- [ ] Redis cache-aside + invalidation, stampede protection
- [ ] Rate limiting (per IP, per tenant/plan, login)
- [ ] Idempotency keys on checkout and public API
- [ ] BullMQ: email, image resize, CSV import with progress
- [ ] API keys + public API docs (Swagger)

### Phase 3: Event-driven
- [ ] Kafka + outbox relay + idempotent consumers + DLQ
- [ ] Checkout saga with payments mock and compensations
- [ ] Elasticsearch indexer + search/autocomplete/facets
- [ ] Webhooks (HMAC signed, retries) + notifications + WebSockets via Redis pub/sub
- [ ] Analytics consumer + dashboard charts
- [ ] OpenTelemetry tracing across HTTP → Kafka → worker

### Phase 4: Scale & resilience
- [ ] Flash sale: waiting room, Lua inventory, k6 test at 10k VUs
- [ ] Read replica routing, PgBouncer, `orders` partitioning
- [ ] Circuit breakers, timeouts, degradation paths, chaos drills
- [ ] Plans, usage metering, quota enforcement

### Phase 5: Operations
- [ ] Kubernetes manifests (HPA, probes, PodDisruptionBudgets)
- [ ] Prometheus + Grafana dashboards, alert rules (SLO burn rate)
- [ ] Blue/green or canary deploy, zero-downtime migrations (expand → migrate → contract)
- [ ] Write-up: load-test results and what broke

---

## 14. Learning checklist (concepts you will have practiced)

Multi-tenancy & RLS · AsyncLocalStorage context · RBAC · JWT rotation · optimistic & pessimistic locking ·
cursor pagination · cache-aside & invalidation · stampede protection · token bucket / sliding window ·
idempotency keys · transactional outbox · at-least-once delivery · saga & compensation · DLQ & retries ·
CQRS read models (ES, analytics) · zero-downtime reindex · distributed locks · Lua atomicity ·
waiting rooms · circuit breakers · graceful shutdown · read replicas · partitioning · connection pooling ·
distributed tracing · load testing · SLOs.
