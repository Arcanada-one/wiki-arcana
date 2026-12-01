import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, '../../scripts/verify-production-db-evidence.sh');
const repository = { full_name: 'example/wiki' };
const backupId = 101;
const schemaId = 102;
const backupJob = 'verify-production-backup-restore';
const schemaJob = 'verify-production-schema-v0';
const evidenceSha = 'a'.repeat(40);
const deploymentSha = 'b'.repeat(40);

function timestamp(hoursAgo: number) {
  return new Date(Date.now() - hoursAgo * 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const backup = {
  id: backupId,
  repository,
  head_repository: repository,
  head_branch: 'main',
  head_sha: evidenceSha,
  name: 'Production backup',
  path: '.github/workflows/production-backup.yml@main',
  event: 'schedule',
  status: 'completed',
  conclusion: 'success',
  created_at: timestamp(1),
  run_attempt: 2,
};
const schema = {
  ...backup,
  id: schemaId,
  name: 'Production schema v0',
  path: '.github/workflows/production-schema-v0.yml',
  event: 'workflow_dispatch',
  created_at: timestamp(720),
  run_attempt: 3,
};

function job(name: string, run_id: number) {
  return { name, run_id, status: 'completed', conclusion: 'success' };
}

function checkEvidence({
  backupRef = String(backupId),
  schemaRef = String(schemaId),
  backupRun = backup,
  schemaRun = schema,
  backupJobs = [job(backupJob, backupId)],
  schemaJobs = [job(schemaJob, schemaId)],
  comparison = { status: 'ahead', merge_base_commit: { sha: evidenceSha } },
} = {}) {
  return spawnSync('bash', ['-c', `
    curl() {
      local endpoint
      for endpoint; do :; done
      cat >/dev/null
      case "$endpoint" in
        'https://api.github.com/repos/example/wiki/actions/runs/101') printf '%s' "$BACKUP_RUN" ;;
        'https://api.github.com/repos/example/wiki/actions/runs/102') printf '%s' "$SCHEMA_RUN" ;;
        'https://api.github.com/repos/example/wiki/compare/${evidenceSha}...${deploymentSha}?per_page=1') printf '%s' "$COMPARISON" ;;
        'https://api.github.com/repos/example/wiki/actions/runs/101/attempts/2/jobs?per_page=100') printf '%s' "$BACKUP_JOBS" ;;
        'https://api.github.com/repos/example/wiki/actions/runs/102/attempts/3/jobs?per_page=100') printf '%s' "$SCHEMA_JOBS" ;;
        *) return 22 ;;
      esac
    }
    export -f curl
    exec bash "$1"
  `, 'production-db-evidence-test', script], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GITHUB_TOKEN: 'fixture-token',
      GITHUB_REPOSITORY: repository.full_name,
      GITHUB_API_URL: 'https://api.github.com',
      GITHUB_SHA: deploymentSha,
      WIKI_VERIFIED_BACKUP_EVIDENCE: backupRef,
      WIKI_SCHEMA_V0_MIGRATION_EVIDENCE: schemaRef,
      BACKUP_RUN: JSON.stringify(backupRun),
      SCHEMA_RUN: JSON.stringify(schemaRun),
      BACKUP_JOBS: JSON.stringify({ jobs: backupJobs }),
      SCHEMA_JOBS: JSON.stringify({ jobs: schemaJobs }),
      COMPARISON: JSON.stringify(comparison),
    },
  });
}

describe('production database evidence', () => {
  it('accepts a fresh verified backup and a verified schema baseline', () => {
    const result = checkEvidence();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('WIKI_VERIFIED_BACKUP_EVIDENCE using run 101 attempt 2');
    expect(result.stdout).toContain('WIKI_SCHEMA_V0_MIGRATION_EVIDENCE using run 102 attempt 3');
  });

  it.each(['', ' ', 'verified backup', '101/jobs'])('rejects an invalid backup reference (%j)', (backupRef) => {
    const result = checkEvidence({ backupRef });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('WIKI_VERIFIED_BACKUP_EVIDENCE must contain a GitHub Actions run ID');
  });

  it('rejects a missing schema reference after a valid backup', () => {
    const result = checkEvidence({ schemaRef: '' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('WIKI_SCHEMA_V0_MIGRATION_EVIDENCE must contain a GitHub Actions run ID');
  });

  it.each([
    { conclusion: 'failure' },
    { status: 'in_progress' },
    { name: 'CI' },
    { path: '.github/workflows/ci.yml' },
    { head_branch: 'Main' },
    { head_repository: { full_name: 'example/fork' } },
    { event: 'pull_request' },
    { created_at: timestamp(25), run_started_at: timestamp(1) },
    { created_at: timestamp(-1) },
    { created_at: 'invalid' },
    { run_attempt: 0 },
  ])('rejects ineligible backup run metadata (%j)', (overrides) => {
    const result = checkEvidence({ backupRun: { ...backup, ...overrides } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('WIKI_VERIFIED_BACKUP_EVIDENCE does not identify a successful, eligible');
  });

  it('rejects a run lookup error', () => {
    const result = checkEvidence({ backupRef: '999' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('WIKI_VERIFIED_BACKUP_EVIDENCE does not identify a successful, eligible');
  });

  it('rejects a successful run from a commit outside the deployment commit history', () => {
    const result = checkEvidence({ comparison: { status: 'diverged', merge_base_commit: { sha: 'c'.repeat(40) } } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('WIKI_VERIFIED_BACKUP_EVIDENCE evidence commit is outside');
  });

  it.each([
    [],
    [job('other-job', schemaId)],
    [{ ...job(schemaJob, schemaId), conclusion: 'skipped' }],
    [job(schemaJob, backupId)],
  ].map((schemaJobs) => ({ schemaJobs })))('rejects missing or unsuccessful schema job (%j)', ({ schemaJobs }) => {
    const result = checkEvidence({ schemaJobs });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('WIKI_SCHEMA_V0_MIGRATION_EVIDENCE lacks the successful verification job');
  });

  it('rejects swapping the two workflow identities', () => {
    const result = checkEvidence({ schemaRun: { ...backup, id: schemaId } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('WIKI_SCHEMA_V0_MIGRATION_EVIDENCE does not identify a successful, eligible');
  });
});
