-- Hand-written (Step 9, piece 9.3; plan step-09-team.md, "Database changes"). ASCII only.
--
-- The invitation tables now hold only invites that are still WAITING. Accepting an invite deletes
-- its row in the same transaction that adds the membership; the history (who invited whom, with
-- which role, and when it was accepted) is in audit_logs, which nobody can change or erase.
--
-- Why: every invitation points to its role with ON DELETE RESTRICT. Kept forever as history, an
-- accepted invite would block deleting its role forever, even when nobody holds the role.
-- Now RESTRICT means exactly the rule we want: a role cannot be deleted while someone holds it
-- or a waiting invite uses it.
--
-- No code has written invitations before this step, so no accepted rows exist to move.

-- The partial indexes ("one OPEN invite per email") depend on accepted_at: drop them first.
DROP INDEX store_invitations_one_open_per_email;
DROP INDEX platform_invitations_one_open_per_email;

ALTER TABLE store_invitations DROP COLUMN accepted_at;
ALTER TABLE platform_invitations DROP COLUMN accepted_at;

-- Every row is waiting now, so a plain unique index says "one waiting invite per person".
CREATE UNIQUE INDEX "store_invitations_store_id_email_key" ON "store_invitations"("store_id", "email");
CREATE UNIQUE INDEX "platform_invitations_email_key" ON "platform_invitations"("email");
