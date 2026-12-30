-- Step 12 (docs/plans/step-12-checkout.md, "Pay twice, get one order"): the cart an order came
-- from. A replayed "Pay" must name both the Idempotency-Key and this cart. No foreign key: the
-- cart is deleted at checkout. No orders exist before Step 12, so NOT NULL needs no default.
ALTER TABLE "orders" ADD COLUMN "cart_id" UUID NOT NULL;
