-- Hand-written (Step 9, piece 9.1). Keep this file ASCII-only.
--
-- Bug fix. The "your own rows" policies (own_memberships from Step 4, own_roles and
-- own_role_permissions from 8.2) are for requests with NO store set, such as GET /me/stores.
-- Policies of one kind are combined with OR, so inside a store they ADDED the user's rows from
-- their other stores: a member of stores A and B, working in A, also saw their own membership,
-- role and permissions of B. Listing A's roles then showed B's Owner role too.
--
-- Now each one applies only when no store is set. Inside a store, store_isolation alone decides:
-- you see exactly that store. Outside a store, nothing changes.

ALTER POLICY own_memberships ON memberships
  USING (app_current_store_id() IS NULL AND user_id = app_current_user_id());

ALTER POLICY own_roles ON roles
  USING (app_current_store_id() IS NULL AND EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.store_id = roles.store_id
      AND m.user_id = app_current_user_id()
      AND m.role_id = roles.id
  ));

ALTER POLICY own_role_permissions ON role_permissions
  USING (app_current_store_id() IS NULL AND EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.store_id = role_permissions.store_id
      AND m.user_id = app_current_user_id()
      AND m.role_id = role_permissions.role_id
  ));
