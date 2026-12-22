-- Hand-written: everything Prisma's schema language cannot express.
-- Plans: docs/plans/step-03-schema.md (rules), step-04-multi-tenancy.md (RLS, grants, audit log).
-- Keep this file ASCII-only.
--
-- 1. CHECK constraints       the database refuses impossible values
-- 2. Partial unique indexes  uniqueness only for some rows
-- 3. Permission catalog      the fixed list the code checks, and the Super Admin role
-- 4. Row-Level Security      store isolation on the 10 store tables
-- 5. Grants                  what app_user (the running API) may do


-- =============================================================================
-- 1. CHECK constraints
-- =============================================================================

-- Emails are stored lowercase and trimmed, so "Ana@x.com " and "ana@x.com" are one person.
ALTER TABLE users ADD CONSTRAINT users_email_normalized
  CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254);
ALTER TABLE store_invitations ADD CONSTRAINT store_invitations_email_normalized
  CHECK (email = lower(btrim(email)));
ALTER TABLE platform_invitations ADD CONSTRAINT platform_invitations_email_normalized
  CHECK (email = lower(btrim(email)));

-- Store address: becomes a subdomain (acme.storegrid.local), so only DNS-safe characters.
ALTER TABLE stores ADD CONSTRAINT stores_slug_format
  CHECK (slug ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$' AND length(slug) BETWEEN 3 AND 63);
ALTER TABLE stores ADD CONSTRAINT stores_currency_format CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE stores ADD CONSTRAINT stores_next_order_number_positive CHECK (next_order_number > 0);

ALTER TABLE products ADD CONSTRAINT products_slug_format
  CHECK (slug ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$' AND length(slug) <= 200);
ALTER TABLE products ADD CONSTRAINT products_version_positive CHECK (version >= 1);

-- Money and stock. stock_quantity >= 0 is the last line of defence against overselling (R11).
ALTER TABLE product_variants ADD CONSTRAINT product_variants_price_cents_non_negative
  CHECK (price_cents >= 0);
ALTER TABLE product_variants ADD CONSTRAINT product_variants_stock_quantity_non_negative
  CHECK (stock_quantity >= 0);

ALTER TABLE cart_items ADD CONSTRAINT cart_items_quantity_positive CHECK (quantity > 0);

ALTER TABLE orders ADD CONSTRAINT orders_total_cents_non_negative CHECK (total_cents >= 0);
ALTER TABLE orders ADD CONSTRAINT orders_currency_format CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE orders ADD CONSTRAINT orders_customer_email_normalized
  CHECK (customer_email = lower(btrim(customer_email)));

ALTER TABLE order_items ADD CONSTRAINT order_items_quantity_positive CHECK (quantity > 0);
ALTER TABLE order_items ADD CONSTRAINT order_items_unit_price_cents_non_negative
  CHECK (unit_price_cents >= 0);

-- With the (permission_key, scope) foreign keys, these make it impossible for a store role
-- to hold a platform permission, or the other way round.
ALTER TABLE role_permissions ADD CONSTRAINT role_permissions_scope_is_store
  CHECK (scope = 'store');
ALTER TABLE platform_role_permissions ADD CONSTRAINT platform_role_permissions_scope_is_platform
  CHECK (scope = 'platform');


-- =============================================================================
-- 2. Partial unique indexes
-- =============================================================================

-- At most one OPEN invite per person per store. Accepted invites stay as history.
CREATE UNIQUE INDEX store_invitations_one_open_per_email
  ON store_invitations (store_id, email) WHERE accepted_at IS NULL;
CREATE UNIQUE INDEX platform_invitations_one_open_per_email
  ON platform_invitations (email) WHERE accepted_at IS NULL;

-- Each store has exactly one system role (Owner), and the platform one (Super Admin).
CREATE UNIQUE INDEX roles_one_system_role_per_store
  ON roles (store_id) WHERE is_system;
CREATE UNIQUE INDEX platform_roles_one_system_role
  ON platform_roles ((true)) WHERE is_system;


-- =============================================================================
-- 3. Permission catalog and the Super Admin role
-- =============================================================================
-- These rows must exist in every environment, because code checks these keys.
-- A later migration that adds a permission must also give it to the system roles
-- (every store's Owner role and Super Admin).

INSERT INTO permissions (key, scope, description) VALUES
  ('products:read',           'store',    'See products and variants'),
  ('products:write',          'store',    'Create, edit and delete products, variants and stock'),
  ('orders:read',             'store',    'See orders'),
  ('orders:write',            'store',    'Change order status and cancel orders'),
  ('members:manage',          'store',    'Invite people and change or remove their role'),
  ('roles:manage',            'store',    'Create, edit and delete roles'),
  ('store:settings',          'store',    'Change store name and settings'),
  ('stores:read',             'platform', 'See all stores and their data'),
  ('platform_members:manage', 'platform', 'Invite platform staff and change or remove their role'),
  ('platform_roles:manage',   'platform', 'Create, edit and delete platform roles');

INSERT INTO platform_roles (name, is_system) VALUES ('Super Admin', true);

INSERT INTO platform_role_permissions (role_id, permission_key)
SELECT r.id, p.key
FROM platform_roles r CROSS JOIN permissions p
WHERE r.is_system AND p.scope = 'platform';


-- =============================================================================
-- 4. Row-Level Security
-- =============================================================================
-- Each transaction of the API sets the current store with
--   SELECT set_config('app.store_id', '<uuid>', true);   -- true = this transaction only
-- and Postgres then shows and accepts only that store's rows.
--
-- Why nullif(..., ''): once a transaction-local setting ends, Postgres leaves it as '' (empty
-- string) on that connection, not NULL. ''::uuid would raise an error; NULL simply matches
-- nothing. Either way, no store set = no rows: it fails closed.

CREATE FUNCTION app_current_store_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.store_id', true), '')::uuid $$;

CREATE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- The same policy on every table that has a store_id.
-- USING:      which existing rows are visible, and may be updated or deleted.
-- WITH CHECK: which rows may be written (an insert or update into another store fails).
-- FORCE:      applies the policy to the table owner too, not only to app_user.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'memberships', 'roles', 'role_permissions', 'store_invitations',
    'products', 'product_variants', 'carts', 'cart_items', 'orders', 'order_items'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY store_isolation ON %I
         USING (store_id = app_current_store_id())
         WITH CHECK (store_id = app_current_store_id())', t);
  END LOOP;
END
$$;

-- R4 "which stores am I in?": you may also READ your own memberships in every store.
-- Policies of the same kind are combined with OR, so a membership row is visible if it is in
-- the current store OR it is yours. FOR SELECT only: you cannot change rows in other stores.
CREATE POLICY own_memberships ON memberships
  FOR SELECT
  USING (user_id = app_current_user_id());


-- =============================================================================
-- 5. Grants for app_user (the running API)
-- =============================================================================
-- Explicit per table, no blanket default: a new table is unusable by the API until its
-- migration grants access, which is a loud error instead of a silent hole.

GRANT EXECUTE ON FUNCTION app_current_store_id(), app_current_user_id() TO app_user;

-- Store tables: full use, limited by RLS.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  memberships, roles, role_permissions, store_invitations,
  products, product_variants, carts, cart_items, orders, order_items
TO app_user;

-- Platform tables: protected by the API's guards (Step 5), not by RLS.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  platform_roles, platform_role_permissions, platform_members, platform_invitations, sessions
TO app_user;

-- Stores and users are never deleted in Phase 1.
GRANT SELECT, INSERT, UPDATE ON stores, users TO app_user;

-- The permission catalog is changed by migrations only.
GRANT SELECT ON permissions TO app_user;

-- Append-only: the API can add and read audit entries, never change or erase them.
GRANT SELECT, INSERT ON audit_logs TO app_user;
