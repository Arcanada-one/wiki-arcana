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
      const deadline = Date.now() + 10_000;
      while (!settled) {
        const state = await pool.query<{ blocked: boolean }>(
          'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked',
          [pid],
        );
        if (state.rows[0]!.blocked) break;
        if (Date.now() > deadline) throw new Error('second writer neither blocked nor finished');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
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
