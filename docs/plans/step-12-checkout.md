# Step 12: Checkout and orders

**Status:** approved (2026-12-29); 12.1, 12.2 and 12.3 built. Technical choices made by Claude at the user's
request (scalable, robust, production grade); one product question at the end.

**What this builds:** the last Phase 1 stories. A shopper turns a cart into an order (R11). A merchant
sees the store's orders (R12) and moves each one through its life (R13). The `orders` and
`order_items` tables exist since Step 3. This step makes **one small database change**: an order
remembers which cart it came from (see "Pay twice, get one order").

This is the step the hard parts of Phase 1 were waiting for (N3):

| Must never happen | How this step prevents it |
|---|---|
| Two shoppers buy the last mug | One conditional `UPDATE` per line takes the stock |
| A double click on "Pay" makes two orders | An idempotency key, plus a lock on the cart |
| An order changes when the product changes | The order copies titles and prices (Step 3) |
| A cancelled order gives its stock back twice | The status change is a compare-and-set |

**Not in this step:**

| Left out | When | Why |
|---|---|---|
| Real payment (Stripe and the like) | Later | Phase 1 has a fake "Pay" that always succeeds (Step 1, Q1). The idempotency key built here is the same pattern a payment provider needs |
| Confirmation email, "order placed" events | Phase 2 (outbox, BullMQ) | Emails are Phase 2. An event must not be lost if the order commits, which is the outbox pattern |
| A shopper opening their order again later | With shopper accounts | The confirmation is the checkout answer; the website keeps it |
| Order status history (who shipped it, when) | Later | Not in the requirements; `updated_at` shows the last change |
| Refunds, partial shipping, editing an order | Later | Not in the requirements |
| Holding stock while the shopper types their address | Not planned | Stock is taken at "Pay" (R11). Holding it needs expiring holds (a job), which is a Phase 2 topic |

---

## In simple words

1. **Checkout is one database transaction.** Lock the cart, check it, take the stock, give the
   order a number, copy the lines into the order, delete the cart. Either all of it happens or none
   of it does. If the last mug is gone, nothing is saved and the shopper is told.
2. **Stock is taken with "only if there is enough".** `UPDATE … SET stock = stock - 2 WHERE stock >= 2`.
   Two shoppers buying the last mug at once: the database runs those two updates one after the
   other, the second finds 0 left and changes nothing, so its checkout is undone. This is the Step 10
   stock rule again.
3. **"Pay" carries a random key** (`Idempotency-Key`). The website makes it when the checkout page
   opens. If the same key comes twice, the second request gets **the same order back** instead of
   a new one. That covers a double click, a retry after a timeout, and a lost network answer.
4. **The order is a copy of the past.** Title, SKU and price are copied in. A price change tomorrow
   does not change last week's order.
5. **A status change says where it comes from.** "Ship it, *if it is still paid*." Two staff
   clicking "Cancel" at once: one cancels and puts the stock back, the other is told it is already
   cancelled. The stock comes back exactly once.

---

## The pieces, in order

| # | Piece | Endpoints | You can run and see |
|---|---|---|---|
| 12.1 | **Checkout** (R11) | `POST /storefront/{storeSlug}/carts/{cartId}/checkout` | Buy 2 mugs: order #1001, stock drops by 2, the cart is gone. Click "Pay" again: the same #1001 |
| 12.2 | **See orders** (R12) | `GET /stores/{storeId}/orders` · `GET /stores/{storeId}/orders/{orderId}` | The dashboard lists #1002, #1001 newest first; open one and see the old price after a price change |
| 12.3 | **Change status** (R13) | `PATCH /stores/{storeId}/orders/{orderId}` | Ship #1001, then deliver it; cancel #1002 and its stock comes back |

---

## Who may call what

| Route | Who | Protected by |
|---|---|---|
| Checkout | Anyone, no sign-in (`@Public()`, added to `PUBLIC_ROUTES`) | The cart id is the key (Step 11), and the store from the URL plus RLS |
| See orders | Store members with `orders:read` | Sign-in, permission, RLS |
| Change status | Store members with `orders:write` | Sign-in, permission, RLS |

Both permissions exist since Step 3, and the default roles have them (Owner: both).

---

## Decisions

### 12.1 Checkout (R11)

**The request:**

```http
POST /storefront/acme/carts/4f1c…/checkout
Idempotency-Key: 0d9a6c1e-…            (a UUID the website made when the checkout page opened)

{
  "email": "sam@example.com",
  "shippingAddress": { "name": "Sam Lee", "line1": "1 Main St", "line2": null,
                       "city": "Springfield", "region": "IL", "postalCode": "62701", "country": "US" },
  "expectedTotalCents": 2598
}
```

**The answer, 201:** the order confirmation:
`{ orderNumber, status, email, shippingAddress, currency, items: [{ productTitle, variantTitle, unitPriceCents, quantity, lineTotalCents }], totalCents, createdAt }`.
It has no SKU and no stock numbers (Step 11, answer 1).

| Decision | Why |
|---|---|
| The key goes in an **`Idempotency-Key` header**, and it must be a UUID. Missing or not a UUID → **400** | This is the standard name (IETF draft, used by Stripe). A UUID is long enough that two shoppers never pick the same one |
| **`expectedTotalCents`**: the total the shopper saw. If the real total is different → **409** "The total changed. Review your cart." | A price can change between the cart page and "Pay". We never charge a different amount than the one shown |
| A cart line that is not `ok` (unavailable, not enough stock) → **409** "Some items in your cart changed. Review your cart." Nothing is saved | The website then reloads the cart, and the Step 11 line statuses show what changed |
| An empty cart → **409** "Your cart is empty." | Nothing to order |
| An order total above **1,000,000,000 cents** → **409** "This order is too large." | `total_cents` is a 32-bit int (about 2.1 billion max). 50 lines × 99 × the top price would overflow it, and a 10-million guest order is not a real order |
| Email: trimmed, lowercased, at most 254 characters. Address: `country` is 2 capital letters (ISO 3166-1), `line2` and `region` optional, other fields 1–200 characters. A bad field → 400 with the field named | Step 3 already requires a lowercase email. One address shape for every country |
| After the order is made, the **cart is deleted** (its lines go by CASCADE) | It has been bought. A later "add to cart" starts a new cart |
| The order starts as **`paid`** | Fake payment (Step 1, Q1) |

**Inside the one transaction, in this order:**

```text
1. lock the cart row                         a second "Pay" for this cart waits here
2. key already used?  → answer as below
3. read the lines: titles, prices, stock     catalog, inside the same transaction
4. check: not empty, every line ok, total = expectedTotalCents, not too large
5. take the stock, one UPDATE per line,      0 rows changed → undo all, 409
   in variant-id order
6. delete the cart
7. next order number for the store           UPDATE stores … RETURNING
8. insert the order and its lines (copies)
```

**Why step 5 takes the stock "in variant-id order":** shopper A buys mug + cap, shopper B buys cap +
mug. If A locks the mug and waits for the cap while B holds the cap and waits for the mug, both
wait forever (a **deadlock**; Postgres kills one of them with an error). If everyone takes rows in
the same order (sorted by id), the second shopper simply waits for the first. This is the classic
rule against deadlocks: always lock in the same order.

**Why step 4 is not enough on its own:** step 4 reads stock, and the read can be out of date a
millisecond later, when another checkout takes the stock. Step 4 gives a clear message in the
normal case. Step 5 is the real guard: "only if there is enough" is checked by the database when it
writes the row, so no two checkouts can both pass it.

**Why the order number comes in step 7, at the end:** `UPDATE stores SET next_order_number = …`
locks that store's row until the transaction ends. Every checkout in the store waits for that lock,
so we take it as late as possible to hold it for the shortest time. Each store has its own row, so
checkouts in different stores never wait for each other. A rolled-back checkout also rolls back the
counter, so numbers have **no gaps**: #1001, #1002, #1003. Gaps are what you would get from a
database sequence. After it come only two inserts and the commit, so the lock is held for
about a millisecond or two.

**Is this a bottleneck?** (asked 2026-12-29) Yes, on purpose, and a small one: one store can
make roughly a few hundred orders a second this way, which is far more than any store needs in
Phase 1. In a flash sale the **stock row of the hot product** waits the same way, and that one cannot
be removed without changing how stock works. 12.1 measures it: many checkouts at once in one
store, and the plan records the result. If it is ever too slow, the change stays inside
`StoresService.nextOrderNumber`: a database sequence per store (no waiting, but numbers can skip).

### Pay twice, get one order (idempotency)

The case to handle: "Pay" is clicked twice, or the answer is lost and the website retries. The second
request has the **same key and the same cart**.

| What the request finds | Answer |
|---|---|
| The cart exists and the key is new | Normal checkout → **201** |
| The cart is gone, and an order with this key **came from this cart** | **Replay:** the same order again, **201**, with the header `Idempotent-Replayed: true` |
| The cart is gone, and no order with this key came from this cart | **404** "Cart not found." |
| The cart exists, but the key was already used for an order | **422** "This Idempotency-Key was already used for another order." (a website bug: it reused a key) |

Two "Pay" requests at the **same moment** for one cart: the second one waits at the cart lock (step
1). When the first commits, the cart is gone, so the second finds the order and replays it. The
`UNIQUE (store_id, idempotency_key)` index from Step 3 stays as the last guard. If it is ever hit,
the answer is the 422.

**The one database change:** `orders.cart_id` (uuid, not null, no foreign key, because the cart is
deleted). A replay needs **both** the key and the cart id. Why: Stripe looks keys up per signed-in
account. Here, every guest of a store shares one space of keys. If a website made weak keys, a stranger
who guessed one could read someone's confirmation, with their address in it. With the cart id required
too, they would also need the cart id, which is random (Step 11). It also tells a merchant later
which cart became which order.

### 12.2 See orders (R12)

| Decision | Why |
|---|---|
| `GET /stores/{storeId}/orders`: newest first, **50 per page**, `?after=` / `nextCursor` | The same paging as products (Step 10). The id is UUIDv7, so id order is time order |
| Optional `?status=paid` (or shipped, delivered, cancelled) | A merchant's daily question is "what do I still have to ship?" |
| Each row: `id`, `orderNumber`, `status`, `customerEmail`, `totalCents`, `currency`, `itemCount`, `createdAt` | Enough for the orders table in the dashboard |
| `GET /stores/{storeId}/orders/{orderId}`: everything, with the lines (including SKU) and the address | The merchant packs the box from this. SKU is internal, so merchants see it and shoppers do not |
| An unknown order, or another store's → **404** "Order not found." | As everywhere since Step 4 |

### 12.3 Change status (R13)

The allowed moves:

```text
paid ──► shipped ──► delivered
  │
  └────► cancelled        (puts the stock back)
```

| Decision | Why |
|---|---|
| `PATCH /stores/{storeId}/orders/{orderId}` `{ "status": "shipped" }` → **200** with the order | One field. The rules live in one small pure function, `orders/domain/order-status.ts`, with a unit test |
| A move that is not allowed (delivered → paid) → **409** "A delivered order cannot become paid." | R13 |
| Asking for the status it already has → **200**, nothing changes | A double click on "Ship" is harmless, the same "set" idea as the Step 11 quantity |
| The change is a **compare-and-set**: `UPDATE orders SET status = 'shipped' WHERE id = … AND status = 'paid'`. 0 rows → read again and answer as above | Two staff at once (one ships, one cancels): exactly one wins, the other gets the 409. The status itself acts as the version, so no `version` column is needed |
| **Cancel puts the stock back**, in the same transaction as the status change | Only the request that won the compare-and-set reaches the stock code, so stock comes back **exactly once** |
| Putting stock back may go above the 1,000,000 stock cap | That stock was there before the sale. Refusing a cancel because of a cap would be worse |

### Where the code goes

```text
modules/orders    new: owns orders and order_items
  api/            checkout.controller.ts (storefront), orders.controller.ts (dashboard), order.schemas.ts
  application/    checkout.service.ts, orders.service.ts
  domain/         order-status.ts (allowed moves), with a unit test
  infrastructure/ orders.repository.ts
modules/cart      + exports CheckoutCartService: lock, read lines, delete (inside the caller's tx)
modules/catalog   + exports OrderStockService: take(tx, lines), putBack(tx, lines)
                    (CartCatalogService, already exported, gives titles, SKU and prices)
modules/stores    + StoresService.nextOrderNumber(tx, storeId)
```

Module rule 2 holds: `orders` never queries `carts`, `product_variants` or `stores`. It asks their
owners, and passes its transaction (`tx`) along, as since Step 9. In plain Express this is one
function that calls `cart.lock(tx)`, `catalog.take(tx)` and `stores.nextNumber(tx)` in a row,
inside one `db.transaction(async (tx) => …)`.

Imports: `orders → cart, catalog, stores, access`. Nothing imports `orders`, so there are no
cycles.

---

## Tests

- **Checkout:** an order with number 1001, then 1002; prices and titles copied; stock lowered; the
  cart gone; a bad email, a bad country or a missing key → 400; an empty cart, a changed total, an
  unavailable line or not enough stock → 409, and **nothing changed** (stock, counter, cart).
- **Races (real Postgres, requests at the same moment):**
  - 10 shoppers, 10 carts, 1 mug left → exactly 1 order, stock 0, 9 × 409.
  - 5 × "Pay" with the same key and cart → 1 order, 5 identical answers.
  - Shopper A buys mug + cap while B buys cap + mug, many times → no deadlock error.
  - 20 checkouts in one store at once → numbers 1001–1020, no gaps, no repeats.
- **Idempotency:** replay → the same order with `Idempotent-Replayed: true`; the key with another
  cart → 422; the right key with the wrong cart id → 404.
- **Orders:** newest first, pages of 50, `?status=`; the old price shown after a price change; no
  sign-in → 401; no `orders:read` → 403.
- **Status:** each allowed move; each refused one → 409; the same status → 200; cancel puts the stock
  back; **2 cancels at once → stock back once**; ship and cancel at once → exactly one wins.
- **Isolation (N1):** bolt cannot list, open or change acme's orders; acme's cart through bolt's URL →
  404; `orders` and `order_items` rows of another store are invisible under RLS.
- **The route scan:** checkout is public and listed; the order routes need their permission.
- **Ordered products:** a product that was ordered cannot be deleted (409 from Step 10, now with a
  real order behind it).

---

## Answers (2026-12-29)

1. **Only a `paid` order can be cancelled.** A shipped one cannot (that is a return, later).
2. **Approved.** Asked first how the store-row lock for order numbers behaves under load; the
   answer is under "Is this a bottleneck?" above.

## Questions asked before approval

1. **Can a shipped order be cancelled?** My recommendation: **no, only a `paid` order can be
   cancelled.** Once the box is on its way, the stock is not on the shelf any more, so "putting it back"
   would be wrong. Getting it back is a return, which is a later feature. The other choice is to allow it
   from `shipped` too, and decide that stock comes back only from `paid`.
2. Is the plan **approved**? If so, I start with 12.1 (checkout).

## Decided while building

**12.1**
- **Measured (2026-12-29, this laptop: Windows, Postgres in Docker, one API process, 10 database
  connections):** 100 checkouts at once in **one store: about 70–95 a second**; split over **two
  stores: about 90–110 a second**. A single checkout with nobody waiting takes about 30 ms. During
  the burst the API process used **85–100% of one CPU core**, so the first limit is the API itself
  (Node runs our code on one thread), not the store's order-number lock, which costs another
  10–20%. Everyone buying the same mug was about as fast as different products. The fix for the
  first limit is to run more API processes (the API keeps no state between requests). The counter
  stays as planned.
- **Overload answers 503, not 500.** At 200 checkouts at once, some requests waited more than
  Prisma's 2 seconds for a free database connection and failed with a 500. `TenantDb` now turns
  that one error into **503 "The service is busy. Please try again in a moment."** with
  `Retry-After: 1` (every 503 gets it, from the error filter). Nothing is saved in that case. For
  checkout, retrying with the same Idempotency-Key is safe. The website's "Pay" button should
  do exactly that.
- **The order is built from what was written, not read back**: one query less while the store's
  order-number lock is held.
- **A replay is the same answer byte for byte**: the address fields are always sent in one order
  (Postgres's jsonb keeps keys in its own order).
- The answer for a missing or malformed key is a 400 with `{ in: "header", field: "Idempotency-Key" }`
  (`FieldError.in` gained `'header'`). Nest's pipes do not run on headers, so the controller checks
  it. The body is checked first.
- The stock UPDATE also requires the product to be **active**, checked as it writes. A product
  archived between reading the cart (step 3) and taking stock (step 5) is refused too.
- `CartCatalogService` now also gives the variant's SKU, for the order's copy. Shoppers still never
  see it.

**12.2**
- **`itemCount` counts units, not lines**: two mugs and a cap is 3, as a merchant counts what goes
  in the box. It comes from one grouped query for the whole page, as product stock does (Step 10).
- The detail also shows each line's **`variantId`**, so the dashboard can link to the product. It
  never shows the cart id or the Idempotency-Key, which only checkout needs. It shows `updatedAt`,
  which 12.3 changes on every status move.
- Paging uses the existing `(store_id, id)` unique index, read backwards. With `?status=` Postgres
  skips the rows of other statuses while it reads. That is fine for Phase 1. If one store ever has
  millions of orders and the filter gets slow, an index on `(store_id, status, id)` is the fix.

**12.3**
- **A change that loses the race reads the order again and is judged against the new status**, not
  answered 409 straight away. Two "Ship" clicks at once: both get 200 (the second finds it already
  shipped). Ship and cancel at once: the loser gets the 409 for the real situation ("A shipped order
  cannot become cancelled."). This loop always ends, because statuses only move forward.
- The same status answers 200 with the order **unchanged**, `updatedAt` included: no write happens.
- `putBack` locks variant rows in **id order**, as `take` does, so a cancel and a checkout of the same
  products cannot deadlock. A cancel locks the order row first, then the variants. Checkout never
  locks an existing order, so the two cannot wait for each other in a circle. Tested deterministically,
  as in 12.1.
- Stock comes back **whatever the product's status** (an archived product gets its units back too)
  and with no cap. A variant that was ordered cannot be deleted (foreign key), so a missing one
  is a bug (500), not a client error.
