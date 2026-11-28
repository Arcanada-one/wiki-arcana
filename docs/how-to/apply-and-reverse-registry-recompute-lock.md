# Apply and reverse the registry recompute lock

Migration `202611280001_serialize_registry_recompute` makes writers of
`knowledge_spaces` (insert, delete, parent change) and `space_grants` run one at
a time. Without it, two concurrent writers can fail with a duplicate key or a
deadlock while the derived tables are rebuilt.

Merging or deploying the service does not apply it. Migrations are applied
separately with `scripts/migrate.sh` (`prisma migrate deploy`).

The behaviour below was observed with Prisma 7.10.1 on a disposable
PostgreSQL 16 database. It was not measured on PostgreSQL 18 or on production.

## Apply

The file is one transaction and sets `lock_timeout = '5s'` for itself.

- Creating each trigger takes a `SHARE ROW EXCLUSIVE` lock on its table. Writes
  to that table wait; plain reads continue. Both locks are held until `COMMIT`.
- While the migration waits for an open writer, later writers queue behind it.
  `lock_timeout` limits each of the two waits.

## Recover from a failed apply

After a failure, for example a lock timeout, neither the function nor the
triggers exist. Prisma output is less helpful than usual:

- it prints `current transaction is aborted, commands ignored until end of
  transaction block`, not the first error. The first error is in the PostgreSQL
  server log (`canceling statement due to lock timeout` for a busy table);
- the row in `_prisma_migrations` stays unfinished, with empty `logs`;
- a plain retry fails with `P3009`.

Remove the cause (usually a long open transaction that wrote one of the two
tables), then mark the failed attempt and apply again:

```sh
pnpm prisma migrate resolve --rolled-back 202611280001_serialize_registry_recompute \
  --config prisma.migrate.config.ts
scripts/migrate.sh
```

`resolve` keeps the failed row, marked as rolled back; the successful apply adds
a second row.

## Reverse

Reversing brings the concurrent-writer failures back. It changes no data.

Run [`rollback.sql`](../../prisma/migrations/202611280001_serialize_registry_recompute/rollback.sql)
with the administrator connection. `prisma migrate` never runs this file.

```sh
psql "$STORAGE_ADMIN_DATABASE_URL" --set ON_ERROR_STOP=1 \
  --file prisma/migrations/202611280001_serialize_registry_recompute/rollback.sql
```

`psql` needs a connection URL without Prisma-only parameters such as `schema`.

- Dropping the triggers takes `ACCESS EXCLUSIVE` locks on both tables, so reads
  wait too. While the reversal waits for an open transaction, new readers queue
  behind it.
- It sets `lock_timeout = '2s'` for itself. On timeout nothing changes; run it
  again when the tables are free.
- A second run succeeds and only prints "does not exist, skipping" notices.

## The history row after a reversal

`rollback.sql` does not touch `_prisma_migrations`. The row still says the
migration is applied:

- `prisma migrate deploy` reports `No pending migrations to apply` although the
  protection is gone;
- `prisma migrate resolve --rolled-back` refuses it with `P3012`, because the
  migration is not in a failed state.

**Keep the row** while the reversal should stay in effect: a routine
`migrate deploy` then does not silently apply the migration again. Record the
reversal where you record production changes, because the database history does
not show it.

**To apply it again**, delete only this migration's row, then deploy:

```sql
DELETE FROM _prisma_migrations
WHERE migration_name = '202611280001_serialize_registry_recompute';
```

```sh
scripts/migrate.sh
```

## Limits

- The lock protects `READ COMMITTED` writers. A writer with an older transaction
  snapshot (`REPEATABLE READ`, `SERIALIZABLE`) is not covered.
- A transaction can still deadlock if it locks rows or takes a per-space lock
  first and then writes one of the two tables. Examples: `SELECT ... FOR UPDATE`
  followed by a write; an update of a non-parent column followed by a move; the
  storage write check followed by a registry write. The first two were observed
  in testing; the third follows from the lock order and was not tested. Write
  the registry first, or use a separate transaction.
- A transaction that holds the lock delays every other registry write until it
  ends. `lock_timeout` in the two files above does not limit this runtime wait.
