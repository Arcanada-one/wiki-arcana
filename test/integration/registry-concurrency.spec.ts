// Concurrent writers to knowledge_spaces and space_grants. Both tables have
// triggers that delete and re-insert the derived tables (space_closure,
// effective_permissions), so writers on separate connections must not collide.
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const databaseUrl = process.env.TEST_REGISTRY_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;
const ROOT = '01981c60-0000-7000-8000-000000000001';
const SLUG_PREFIX = 'cc-race-';
const SUBJECT_PREFIX = 'cc-race-subject-';

describeDatabase('concurrent registry writers', () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 10 });

  const insertSpace = (client: Pool | PoolClient, id: string, parent: string = ROOT) => client.query(
    `INSERT INTO knowledge_spaces (id, slug, name, parent_id, required_level)
     VALUES ($1, $2, 'Concurrency fixture', $3, 'public')`,
    [id, `${SLUG_PREFIX}${id}`, parent],
  );

  const insertGrant = (client: Pool | PoolClient, spaceId: string, subject: string) => client.query(
    `INSERT INTO space_grants (id, space_id, subject_type, subject_id, effect, capability)
     VALUES (gen_random_uuid(), $1, 'user', $2, 'allow', 'read')`,
    [spaceId, `${SUBJECT_PREFIX}${subject}`],
  );

  const waitUntilBlocked = async (pid: number, finished: () => boolean): Promise<void> => {
    const deadline = Date.now() + 10_000;
    while (!finished()) {
      const state = await pool.query<{ blocked: boolean }>(
        'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked',
        [pid],
      );
      if (state.rows[0]!.blocked) return;
      if (Date.now() > deadline) throw new Error('second writer neither blocked nor finished');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  /**
   * Runs `first` inside an open transaction, starts `second` on another
   * connection, waits until it is blocked (or already finished), then commits.
   * This fixes the interleaving, so the outcome does not depend on timing.
   */
  const overlap = async (
    first: (client: PoolClient) => Promise<unknown>,
    second: (client: PoolClient) => Promise<unknown>,
  ): Promise<PromiseSettledResult<unknown>> => {
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      const pid = (await b.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await a.query('BEGIN');
      await first(a);
      let settled = false;
      const pending = Promise.allSettled([second(b)]).then(([result]) => {
        settled = true;
        return result!;
      });
      await waitUntilBlocked(pid, () => settled);
      await a.query('COMMIT');
      return await pending;
    } finally {
      await a.query('ROLLBACK');
      a.release();
      b.release();
    }
  };

  const codeOf = (result: PromiseSettledResult<unknown>): string => (
    result.status === 'fulfilled' ? 'ok' : `${(result.reason as { code?: string }).code}: ${String(result.reason)}`
  );

  const expectDerivedRowsConsistent = async (): Promise<void> => {
    const orphanClosure = await pool.query<{ missing: number }>(
      `SELECT count(*)::int AS missing FROM knowledge_spaces ks
       WHERE ks.slug LIKE $1
         AND NOT EXISTS (SELECT 1 FROM space_closure c WHERE c.ancestor_id = ks.id AND c.descendant_id = ks.id)`,
      [`${SLUG_PREFIX}%`],
    );
    expect(orphanClosure.rows[0]!.missing).toBe(0);
    const missingAllow = await pool.query<{ missing: number }>(
      `SELECT count(*)::int AS missing FROM space_grants g
       WHERE g.subject_id LIKE $1 AND g.effect = 'allow'
         AND NOT EXISTS (SELECT 1 FROM effective_permissions e
           WHERE e.space_id = g.space_id AND e.subject_id = g.subject_id AND e.capability = g.capability)`,
      [`${SUBJECT_PREFIX}%`],
    );
    expect(missingAllow.rows[0]!.missing).toBe(0);
  };

  const cleanup = async (): Promise<void> => {
    await pool.query('DELETE FROM space_grants WHERE subject_id LIKE $1', [`${SUBJECT_PREFIX}%`]);
    // One statement: parent and child rows leave together.
    await pool.query('DELETE FROM knowledge_spaces WHERE slug LIKE $1', [`${SLUG_PREFIX}%`]);
  };

  beforeAll(cleanup);
  afterEach(cleanup);
  afterAll(async () => {
    await pool.end();
  });

  it('keeps space_closure writable for two overlapping space inserts', async () => {
    const second = await overlap(
      (client) => insertSpace(client, randomUUID()),
      (client) => insertSpace(client, randomUUID()),
    );
    expect(codeOf(second)).toBe('ok');
    await expectDerivedRowsConsistent();
  });

  it('keeps effective_permissions writable for two overlapping grants', async () => {
    const [left, right] = [randomUUID(), randomUUID()];
    await insertSpace(pool, left);
    await insertSpace(pool, right);
    await insertGrant(pool, left, 'existing');
    const second = await overlap(
      (client) => insertGrant(client, left, 'first'),
      (client) => insertGrant(client, right, 'second'),
    );
    expect(codeOf(second)).toBe('ok');
    await expectDerivedRowsConsistent();
  });

  it('survives a space delete that overlaps a grant change', async () => {
    const [doomed, kept] = [randomUUID(), randomUUID()];
    await insertSpace(pool, doomed);
    await insertSpace(pool, kept);
    await insertGrant(pool, doomed, 'doomed');
    await insertGrant(pool, kept, 'existing');
    const second = await overlap(
      (client) => client.query('DELETE FROM knowledge_spaces WHERE id = $1', [doomed]),
      (client) => insertGrant(client, kept, 'second'),
    );
    expect(codeOf(second)).toBe('ok');
    await expectDerivedRowsConsistent();
  });

  it('still rejects a cycle built by two overlapping moves', async () => {
    const [left, right] = [randomUUID(), randomUUID()];
    await insertSpace(pool, left);
    await insertSpace(pool, right);
    const move = (id: string, parent: string) => (client: PoolClient) => (
      client.query('UPDATE knowledge_spaces SET parent_id = $2 WHERE id = $1', [id, parent])
    );
    const second = await overlap(move(left, right), move(right, left));
    expect(codeOf(second)).toMatch(/knowledge space hierarchy contains a cycle/);
    await pool.query('UPDATE knowledge_spaces SET parent_id = $2 WHERE id = $1', [left, ROOT]);
  });

  // The accepted limit of the registry lock: a transaction that already holds
  // another lock and only then writes a registry table can deadlock with a
  // writer that holds the registry lock and waits for that other lock.
  // PostgreSQL aborts one of the two. If these cases change, revisit the
  // lock-order rule in docs/how-to/apply-and-reverse-registry-recompute-lock.md.
  describe('lock order', () => {
    // The key taken by lock_registry_recompute().
    const takeRegistryLock = (client: PoolClient) => client.query(
      "SELECT pg_advisory_xact_lock(hashtext('wiki_arcana'), hashtext('registry_recompute'))",
    );
    // The per-space key of the storage write check and lock_space_grant_mutation().
    const takeSpaceLock = (client: PoolClient, spaceId: string) => client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))',
      [spaceId],
    );

    interface Scenario {
      /** What the transaction locks before its registry write. */
      readonly holdFirst: (client: PoolClient) => Promise<unknown>;
      /** A single-statement registry writer on another connection. */
      readonly other: (client: PoolClient) => Promise<unknown>;
      /** The transaction's later registry write. */
      readonly thenWrite: (client: PoolClient) => Promise<unknown>;
    }
    interface Fixture { readonly target: string; readonly elsewhere: string; readonly grant: string }

    const scenarios: ReadonlyArray<readonly [string, (fixture: Fixture) => Scenario]> = [
      ['an update of a non-parent column, then a grant', ({ target, elsewhere }) => ({
        holdFirst: (t) => t.query("UPDATE knowledge_spaces SET name = 'Renamed' WHERE id = $1", [target]),
        other: (u) => u.query('DELETE FROM knowledge_spaces WHERE id = $1', [target]),
        thenWrite: (t) => insertGrant(t, elsewhere, 'later'),
      })],
      ['a per-space lock, then a grant', ({ target, elsewhere }) => ({
        holdFirst: (t) => takeSpaceLock(t, target),
        other: (u) => insertGrant(u, target, 'other'),
        thenWrite: (t) => insertGrant(t, elsewhere, 'later'),
      })],
      ['SELECT ... FOR UPDATE, then a grant', ({ elsewhere, grant }) => ({
        holdFirst: (t) => t.query('SELECT 1 FROM space_grants WHERE id = $1 FOR UPDATE', [grant]),
        other: (u) => u.query('DELETE FROM space_grants WHERE id = $1', [grant]),
        thenWrite: (t) => insertGrant(t, elsewhere, 'later'),
      })],
    ];

    const prepare = async (): Promise<Fixture> => {
      const fixture = { target: randomUUID(), elsewhere: randomUUID(), grant: randomUUID() };
      await insertSpace(pool, fixture.target);
      await insertSpace(pool, fixture.elsewhere);
      await pool.query(
        `INSERT INTO space_grants (id, space_id, subject_type, subject_id, effect, capability)
         VALUES ($1, $2, 'user', $3, 'allow', 'read')`,
        [fixture.grant, fixture.elsewhere, `${SUBJECT_PREFIX}existing`],
      );
      return fixture;
    };

    const run = async ({ holdFirst, other, thenWrite }: Scenario) => {
      const t = await pool.connect();
      const u = await pool.connect();
      try {
        // A missing deadlock report must fail the case, not hang it.
        await t.query("SET statement_timeout = '15s'");
        await u.query("SET statement_timeout = '15s'");
        const pid = (await u.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        await t.query('BEGIN');
        await holdFirst(t);
        let settled = false;
        const pending = Promise.allSettled([other(u)]).then(([result]) => {
          settled = true;
          return result!;
        });
        await waitUntilBlocked(pid, () => settled);
        const [write] = await Promise.allSettled([thenWrite(t)]);
        await t.query(write!.status === 'fulfilled' ? 'COMMIT' : 'ROLLBACK');
        return { transaction: codeOf(write!).slice(0, 5), other: codeOf(await pending).slice(0, 5) };
      } finally {
        await t.query('ROLLBACK');
        await t.query('RESET statement_timeout');
        t.release();
        await u.query('RESET statement_timeout');
        u.release();
      }
    };

    const expectNoWrongPermissions = async (): Promise<void> => {
      // Allow rows must equal what the committed grants and hierarchy imply.
      const difference = await pool.query<{ rows: number }>(
        `WITH expected AS (
           SELECT DISTINCT scope.descendant_id AS space_id, granted.subject_id, granted.capability
           FROM space_grants granted
           JOIN space_closure scope ON scope.ancestor_id = granted.space_id
           WHERE granted.effect = 'allow' AND granted.subject_id LIKE $1
             AND NOT EXISTS (SELECT 1 FROM space_grants denied
               JOIN space_closure denied_scope ON denied_scope.ancestor_id = denied.space_id
               WHERE denied_scope.descendant_id = scope.descendant_id AND denied.effect = 'deny'
                 AND denied.subject_id = granted.subject_id AND denied.capability = granted.capability)
         ), actual AS (
           SELECT space_id, subject_id, capability FROM effective_permissions WHERE subject_id LIKE $1
         )
         SELECT count(*)::int AS rows FROM (
           (SELECT * FROM expected EXCEPT SELECT * FROM actual)
           UNION ALL (SELECT * FROM actual EXCEPT SELECT * FROM expected)
         ) AS difference`,
        [`${SUBJECT_PREFIX}%`],
      );
      expect(difference.rows[0]!.rows).toBe(0);
    };

    const laterGrantCount = async (): Promise<number> => (await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM space_grants WHERE subject_id = $1',
      [`${SUBJECT_PREFIX}later`],
    )).rows[0]!.count;

    it.each(scenarios)('accepted limit: deadlocks after %s', async (_name, scenario) => {
      const outcome = await run(scenario(await prepare()));
      // PostgreSQL chooses the victim; exactly one side must be it.
      expect([outcome.transaction, outcome.other].sort()).toEqual(['40P01', 'ok']);
      // The aborted side leaves nothing behind.
      expect(await laterGrantCount()).toBe(outcome.transaction === 'ok' ? 1 : 0);
      await expectNoWrongPermissions();
    });

    it.each(scenarios)('registry lock first avoids it for %s', async (_name, scenario) => {
      const steps = scenario(await prepare());
      const outcome = await run({
        ...steps,
        holdFirst: async (t) => {
          await takeRegistryLock(t);
          await steps.holdFirst(t);
        },
      });
      expect(outcome).toEqual({ transaction: 'ok', other: 'ok' });
      expect(await laterGrantCount()).toBe(1);
      await expectNoWrongPermissions();
    });
  });

  it('completes unordered parallel writers without duplicate keys or deadlocks', async () => {
    const failures: string[] = [];
    for (let round = 0; round < 5; round += 1) {
      const results = await Promise.allSettled(Array.from({ length: 8 }, async (_, writer) => {
        const parent = randomUUID();
        const child = randomUUID();
        await insertSpace(pool, parent);
        await insertSpace(pool, child, parent);
        await insertGrant(pool, parent, `${round}-${writer}`);
        await pool.query('UPDATE knowledge_spaces SET parent_id = $2 WHERE id = $1', [child, ROOT]);
        await pool.query('DELETE FROM knowledge_spaces WHERE id = $1', [child]);
        await insertGrant(pool, parent, `${round}-${writer}-again`);
      }));
      failures.push(...results.filter((result) => result.status === 'rejected').map(codeOf));
      await expectDerivedRowsConsistent();
      await cleanup();
    }
    expect(failures).toEqual([]);
  });
});
