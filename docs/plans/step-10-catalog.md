# Step 10: Catalog (products, variants, stock)

**Status:** built (10.1 to 10.3, 2026-12-24), waiting for review. Approved 2026-12-24. Technical choices made by Claude at the user's request
(scalable, robust, production grade); the product answer is at the end.

**What this builds:** the merchant side of products (R5–R8). A merchant creates a product with its
variants, lists and edits products, sets stock, and is told when a colleague saved the same product
first instead of silently overwriting them. The tables exist since Step 3 (with Row-Level Security
since Step 4); **no database change is needed**.

**Not in this step:**

| Left out | When | Why |
|---|---|---|
| The storefront: shoppers browsing active products (R9) | Step 11, with the cart (R10) | Public routes with their own rules (no sign-in, the store from the address); best planned together with the cart |
| Search with typos and filters | Phase 3 (Elasticsearch) | The list filters by status; that is enough until then |
| Images, categories, CSV import | Later | Not in the Phase 1 requirements |
| Caching product pages, "product changed" events | Phase 2 (Redis), Phase 3 (Kafka) | Add when there is something to measure and someone to tell |

---

## In simple words

1. **A product is the page, a variant is what you buy.** "T-shirt" is the product; "Small / Blue"
   with its own SKU, price and stock is a variant. A simple mug has one variant called "Default".
   Every product has at least one variant (R6), so code never needs two paths.
2. **Products start as drafts.** Only `active` products will be visible to shoppers (Step 11).
   `archived` hides a product without deleting it.
3. **No silent overwrites (R8).** Every product carries a `version` number. When you save, you send
   the version you loaded. If a colleague saved in between, the version moved on, so your save is
   refused with **409** and you reload. Nobody waits and nothing is locked while people type.
4. **Stock is changed by "add or remove", not by "set to"** (answer 1). "+5 arrived" and "-1
   broken" are applied by the database in one step, so they never undo a sale or a colleague's change.

---

## The pieces, in order

| # | Piece | Endpoints | You can run and see |
|---|---|---|---|
| 10.1 | **Create and read** (R5, R6) | `POST`, `GET /stores/{storeId}/products` · `GET /stores/{storeId}/products/{productId}` | Create "Blue mug" with one variant, list products page by page, filter by status |
| 10.2 | **Edit without overwriting** (R8) | `PATCH /stores/{storeId}/products/{productId}` · `POST /…/{productId}/variants` · `PATCH`, `DELETE /…/{productId}/variants/{variantId}` | Two people edit the same product: the second gets 409 |
| 10.3 | **Stock and deleting** (R7, R5) | `POST /…/variants/{variantId}/stock-adjustments` · `DELETE /stores/{storeId}/products/{productId}` | "+5", then "-10" is refused (only 5 left); delete a product |

---

## Who may call what

| Route | Rule |
|---|---|
| `GET` products (list, one) | `@RequirePermission('products:read')` |
| Everything that changes products, variants or stock | `@RequirePermission('products:write')` |

Staff have both (Step 7); a custom role like "Picker" (`orders:read` only) sees no products.

---

## Decisions

### What a product looks like in the API

```json
{
  "id": "…", "title": "Blue mug", "slug": "blue-mug", "description": null,
  "status": "draft", "version": 3,
  "variants": [
    { "id": "…", "title": "Default", "sku": "MUG-BLUE", "priceCents": 1299, "stockQuantity": 12 }
  ],
  "createdAt": "…", "updatedAt": "…"
}
```

| Decision | Why |
|---|---|
| Money as integer cents (`priceCents`); the currency is the store's, never sent per product | CLAUDE.md conventions; one currency per store (Step 1, Q4) |
| `slug` is optional when creating: made from the title (`"Blue Mug!"` → `blue-mug`) and editable | Merchants rarely care; when two products would get the same slug, **409** on the `slug` field asks for another |
| A product is created **with** its variants, in one transaction | R6: a product with no variant must never exist, not even for a moment |
| Limits: title 200, description 5,000 characters, 1–100 variants, price 0–100,000,000 cents, stock 0–1,000,000 | Every input has bounds (N2); the database CHECKs (price and stock ≥ 0) stay the last line of defence |

### The list

| Decision | Why |
|---|---|
| Newest first, 50 per page, cursor paging (`?after=<id>`, answer has `nextCursor`) | The same pattern as the admin store list (Step 8). Ids are UUIDv7, which begin with their creation time, so "newest first" is "highest id first" and the cursor is "ids below the last one". The index `(store_id, id)` serves it directly, so it stays fast with 100,000 products (decided in 10.1; the plan first named the `created_at` index) |
| `?status=draft\|active\|archived` filter | The dashboard's tabs |
| Each list row has the variant count, lowest and highest price and total stock, not every variant | A list of 50 products stays small; the product page loads the variants |

### No silent overwrites: optimistic locking (R8)

```
Ana loads the mug (version 3)       Raj loads the mug (version 3)
Ana saves {version: 3, title: …}
  UPDATE … SET …, version = 4 WHERE id = mug AND version = 3   → 1 row: saved
                                     Raj saves {version: 3, price: …}
                                       UPDATE … WHERE version = 3 → 0 rows: 409
```

| Decision | Why |
|---|---|
| **One version for the whole product**, its variants included: adding, editing or deleting a variant also needs the version and moves it on | One simple rule for the merchant: "the product page you loaded is out of date". Variants are edited on the product page |
| The version is sent in the body (`"version": 3`); a stale one → **409** "This product was changed by someone else. Reload it to see the changes.", with the current version in the answer | Plain and visible. (HTTP's `If-Match` header does the same; a body field is easier to see and test) |
| **Stock is not part of the version** | Checkout (Step 12) will change stock with every sale. If stock moved the version, a merchant fixing a typo would get 409 after every sale |
| The last variant cannot be deleted: **409** | R6. Two people deleting the last two variants at once cannot both win: the version makes the second one stale |

### Stock (R7)

`POST /…/variants/{variantId}/stock-adjustments` with `{ "change": 5 }` or `{ "change": -1 }`:

```sql
UPDATE product_variants SET stock_quantity = stock_quantity + 5 WHERE id = … -- one step in the database
```

| Decision | Why |
|---|---|
| Add or remove, applied in one SQL statement, not read-then-write | Two adjustments at once both count: +5 and +3 give +8, never just one of them |
| Going below 0 → **409** "Only 4 in stock." | The database CHECK (`stock_quantity >= 0`) refuses it; we turn that into a clear message |
| The answer is the new stock | The page shows the real number, including changes by others |
| A new variant gets its starting stock when it is created | No adjustment needed for the first count |

### Deleting

| Decision | Why |
|---|---|
| Deleting a product deletes its variants (CASCADE, Step 3) and removes them from shoppers' carts | A deleted product cannot be bought |
| Once orders exist (Step 12), an **ordered** variant cannot be deleted (RESTRICT): **409** "This product has orders. Archive it instead." | Past orders keep pointing to what was sold (Step 3) |
| Deleting also needs the current version | Nobody deletes a product a colleague just changed without seeing it |

### Where the code goes

```
modules/catalog    owns products and product_variants (folders exist since Step 2)
  api/             products.controller.ts, product.schemas.ts
  application/     products.service.ts (the recipes), stock.service.ts
  domain/          slug.ts (title → slug)
  infrastructure/  products.repository.ts
```

It imports `access` (the guards) and nothing else. It exports nothing yet: the storefront (Step 11)
and checkout (Step 12) will ask for what they need, in their own plans.

---

## Tests

- Create with one and with several variants; the slug made from the title; a taken slug or SKU → 409
  on that field; a product with no variants → 400; prices and stock outside the limits → 400.
- List: newest first, pages of 50 with `nextCursor`, the status filter, the summary per row.
- Permissions: Staff can read and write; a role with only `products:read` can read but not write
  (403); another store → 403.
- R8: two edits from the same version, at the same moment → exactly one 200, one 409, and the
  winning change is kept whole. The same for variant edits, and for "delete the last two variants".
- Stock: +5 then -3 → 2; two adjustments at once both count; below 0 → 409 and unchanged; stock
  changes do not move the version.
- Delete: product and variants gone; a stale version → 409.
- RLS isolation: one store's products are invisible to another store, also by direct id.
- The route scan: every new route has exactly one rule.

---

## Answers (2026-12-24)

1. **Stock changes:** add or remove (`+5`, `-1`), the recommendation (approved with the plan).
2. **Approved;** start with 10.1.

## Decided while building

**10.1**
- Paging is on the UUIDv7 id (see the list row in Decisions), not on `created_at`.

**10.2**
- **Every change answers with the whole product**, the new version included, so the page can
  keep editing without reloading. So deleting a variant answers **200** with the product, not 204.
- **`DELETE` has no body:** its version comes in the query, `…/variants/{id}?version=3`. A stale
  one names the field `{ in: 'query', field: 'version' }`.
- **A refused change leaves the version where it was.** The version moves in the same transaction
  as the change, so a taken SKU or URL name, a 404 variant or "the last variant" undoes both.
- **The version update also locks the product row** until the transaction ends. So the variant
  limit (100) and "at least one variant" are counted while no one else can change the product.
- A variant of another product, through this product's URL: **404**, like an unknown one.
- A `PATCH` must change something: only `{ "version": 3 }` → 400.

**10.3**
- **The stock rule is in the UPDATE's WHERE** (`stock >= -change AND stock <= 1,000,000 - change`),
  not left to the database CHECK. Still one statement; when nothing matched, we read the stock to
  say why. A broken CHECK would abort the transaction; the CHECK stays as the last guard.
- **At most 1,000,000 in stock** (the create limit) → 409 "At most 1000000 can be in stock."
- `change` is a whole number from −1,000,000 to 1,000,000, never 0 (400).
- The adjustment answers **200** `{ variantId, stockQuantity }`, not 201: nothing new is stored.
- Deleting a product answers **204**. Two deletes at once: one 204, the other 404 (it is gone).
- **An ordered variant cannot be deleted either** (this applies to the 10.2 route too): 409
  "This variant has orders. Archive the product instead." The database's RESTRICT decides; we
  read its foreign-key error (`foreignKeyViolation`, next to `uniqueViolation`).
