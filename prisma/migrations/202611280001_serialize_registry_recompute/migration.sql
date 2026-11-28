-- Serialize the writers that rebuild the derived registry tables.
--
-- The AFTER triggers on knowledge_spaces and space_grants delete every row of
-- space_closure and effective_permissions and insert them again. Under READ
-- COMMITTED, a second writer's DELETE cannot see the rows the first writer has
-- not committed yet. After the first commits, the second inserts the same keys
-- (SQLSTATE 23505), or the two deadlock while deleting (40P01).
--
-- A transaction-scoped advisory lock lets one such writer run at a time. It is
-- taken BEFORE ... FOR EACH STATEMENT, so a writer holds it before the
-- statement locks any row, including rows reached by cascades. The statements
-- inside the rebuild functions take new snapshots after the wait, so they see
-- what the previous writer committed. This applies to READ COMMITTED writers;
-- a writer with an older transaction snapshot is not covered.
--
-- Lock order: this lock, then the per-space locks of
-- lock_space_grant_mutation() (a row trigger, which fires after statement
-- triggers). Storage writes take only a per-space lock and never write these
-- two tables, so they do not wait for this one.
--
-- The two-key form is a separate lock space from the single bigint keys used
-- for per-space locks, so the two cannot collide.
--
-- The file is one explicit transaction: without it, Prisma 7.10.1 applies the
-- statements one by one, and a failure part-way leaves some of the objects in
-- place. Creating a trigger waits for open writers of that table, and later
-- writers queue behind the waiting statement. lock_timeout bounds each such
-- wait, so on a busy database the apply fails cleanly instead of stalling
-- writers. Both table locks are then held until COMMIT.
--
-- Recovery and reversal: docs/how-to/apply-and-reverse-registry-recompute-lock.md

BEGIN;

SET LOCAL lock_timeout = '5s';

-- LOCK-ORDER RULE (accepted limit). A transaction that writes knowledge_spaces
-- or space_grants must do so before it takes any other row or advisory lock, or
-- it must take the registry lock itself first:
--   SELECT pg_advisory_xact_lock(
--     hashtext('wiki_arcana'), hashtext('registry_recompute'));
-- Statements that fire no lock trigger still take row locks: an update of a
-- column other than parent_id, and SELECT ... FOR UPDATE. A transaction that
-- starts with one of them and writes later needs the explicit lock first.
-- Otherwise it can deadlock (40P01) with another registry writer; PostgreSQL
-- then aborts one of the two transactions.
CREATE FUNCTION "lock_registry_recompute"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('wiki_arcana'),
    pg_catalog.hashtext('registry_recompute')
  );
  RETURN NULL;
END;
$$;

CREATE TRIGGER "knowledge_spaces_lock_recompute"
BEFORE INSERT OR UPDATE OF parent_id OR DELETE ON "knowledge_spaces"
FOR EACH STATEMENT EXECUTE FUNCTION "lock_registry_recompute"();

CREATE TRIGGER "space_grants_lock_recompute"
BEFORE INSERT OR UPDATE OR DELETE ON "space_grants"
FOR EACH STATEMENT EXECUTE FUNCTION "lock_registry_recompute"();

REVOKE EXECUTE ON FUNCTION "lock_registry_recompute"() FROM PUBLIC;

COMMIT;
