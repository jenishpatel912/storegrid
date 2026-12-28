-- Step 11: a cart id is the shopper's key to the cart (whoever knows it can see and change the
-- cart), so it must be impossible to guess. UUIDv7 begins with the time it was made; UUIDv4 is
-- 122 random bits. Carts are never sorted or paged, so they lose nothing that v7 gives.
ALTER TABLE "carts" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
