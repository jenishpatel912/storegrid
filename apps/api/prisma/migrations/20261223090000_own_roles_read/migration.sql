-- Hand-written (Step 8 plan, piece 8.2: GET /me/stores). Keep this file ASCII-only.
--
-- "Which stores am I in, and what may I do there?" runs with no store set. own_memberships
-- (previous migration) already shows a user their own memberships in every store; these two
-- policies add the role each membership points to, and that role's permissions.
--
-- Read-only (FOR SELECT), and narrower than what the user already sees inside the store:
-- only the role they hold, not the store's other roles. Policies of one kind are combined with
-- OR, so inside a store store_isolation still decides as before.
--
-- The subquery reads memberships, which is itself under RLS: own_memberships lets it see the
-- user's rows. memberships' policies never read roles, so there is no loop between policies.
-- It is a primary-key lookup: memberships (store_id, user_id).

CREATE POLICY own_roles ON roles
  FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.store_id = roles.store_id
      AND m.user_id = app_current_user_id()
      AND m.role_id = roles.id
  ));

CREATE POLICY own_role_permissions ON role_permissions
  FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.store_id = role_permissions.store_id
      AND m.user_id = app_current_user_id()
      AND m.role_id = role_permissions.role_id
  ));
