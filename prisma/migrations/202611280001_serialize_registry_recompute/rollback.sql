-- Manual reversal of this migration. `prisma migrate` runs only migration.sql,
-- never this file. Read docs/how-to/apply-and-reverse-registry-recompute-lock.md
-- first: reversing brings the concurrent-writer failures back, takes ACCESS
-- EXCLUSIVE locks (reads wait too), and does not change the Prisma history row.

BEGIN;

SET LOCAL lock_timeout = '2s';

DROP TRIGGER IF EXISTS "knowledge_spaces_lock_recompute" ON "knowledge_spaces";
DROP TRIGGER IF EXISTS "space_grants_lock_recompute" ON "space_grants";
DROP FUNCTION IF EXISTS "lock_registry_recompute"();

COMMIT;
