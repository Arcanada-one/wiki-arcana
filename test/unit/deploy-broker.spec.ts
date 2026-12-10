import { mkdtempSync, mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const broker = resolve(root, 'test/unit/fixtures/wiki-deploy-broker.sh');

function runBrokerShell(script: string, env: NodeJS.ProcessEnv) {
  return spawnSync('bash', ['-c', script, 'broker-test', broker], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });
}

const previousSha = 'a'.repeat(40);
const candidateSha = 'b'.repeat(40);
const wikiVersion = (revision: string) => JSON.stringify({ service: 'wiki-arcana', revision });
const legacyVersion = JSON.stringify({ service: 'wiki-arcana', version: '0.1.0' });

function activate(
  candidateVersion: string,
  {
    candidateHealth = '{"status":"ok"}',
    previousVersion = wikiVersion(previousSha),
    legacy = false,
    legacyTarget = false,
    rollback = false,
  } = {},
) {
  const sandbox = mkdtempSync(resolve(tmpdir(), 'wiki-arcana-broker-'));
  try {
    const deployRoot = resolve(sandbox, 'apps/wiki-arcana');
    const previous = resolve(deployRoot, 'releases', previousSha);
    const candidate = resolve(deployRoot, 'releases', candidateSha);
    mkdirSync(previous, { recursive: true });
    mkdirSync(candidate, { recursive: true });
    if (!legacy) writeFileSync(resolve(previous, 'build-revision.txt'), previousSha);
    if (!legacyTarget) writeFileSync(resolve(candidate, 'build-revision.txt'), candidateSha);
    const current = resolve(deployRoot, 'current');
    symlinkSync(previous, current);

    const script = [
      'source "$1"',
      'id() { echo 0; }',
      'stat() { echo root:wiki-arcana; }',
      'with_deploy_lock() { "$@"; }',
      'fetch_commit() { :; }',
      'build_release() { :; }',
      'systemctl() { printf "restart:%s\\n" "$(basename -- "$(readlink -f "$CURRENT_LINK")")"; }',
      'sleep() { :; }',
      'curl() {',
      '  local active; active="$(basename -- "$(readlink -f "$CURRENT_LINK")")"',
      '  case "${!#}" in',
      '    */health)',
      '      if [[ "$active" != "$CANDIDATE_SHA" ]]; then',
      '        echo \x27{"status":"ok"}\x27',
      '      elif [[ -n "$CANDIDATE_HEALTH" ]]; then',
      '        printf "%s\\n" "$CANDIDATE_HEALTH"',
      '      else',
      '        return 22',
      '      fi ;;',
      '    */version) if [[ "$active" == "$CANDIDATE_SHA" ]]; then printf "%s\\n" "$CANDIDATE_VERSION"; else printf "%s\\n" "$PREVIOUS_VERSION"; fi ;;',
      '    *) return 2 ;;',
      '  esac',
      '  printf "\\n200"',
      '}',
      'main "$BROKER_VERB" "$CANDIDATE_SHA"',
    ].join('\n');

    const result = runBrokerShell(script, {
      WIKI_ARCANA_BROKER_TEST_ROOT: sandbox,
      CANDIDATE_SHA: candidateSha,
      CANDIDATE_HEALTH: candidateHealth,
      CANDIDATE_VERSION: candidateVersion,
      PREVIOUS_VERSION: previousVersion,
      BROKER_VERB: rollback ? 'rollback' : 'deploy',
    });
    return { ...result, active: readlinkSync(current), previous, candidate };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

function validateArguments(...args: string[]) {
  return spawnSync('bash', ['-c', 'source "$1"; shift; validate_arguments "$@"', 'broker-test', broker, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
}

describe('wiki-arcana deployment broker', () => {
  it('accepts only a 40-hex SHA and normalizes uppercase hex', () => {
    const normalized = spawnSync('bash', ['-c', 'source "$1"; normalise_sha "$2"', 'broker-test', broker, 'A'.repeat(40)], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    const invalid = spawnSync('bash', ['-c', 'source "$1"; normalise_sha "$2"', 'broker-test', broker, 'abc123'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });

    expect(normalized.status).toBe(0);
    expect(normalized.stdout.trim()).toBe('a'.repeat(40));
    expect(invalid.status).toBe(2);
    expect(validateArguments('deploy', 'a'.repeat(40)).status).toBe(0);
    expect(validateArguments('rollback', 'b'.repeat(40)).status).toBe(0);
    expect(validateArguments('health').status).toBe(0);
    expect(validateArguments('status').status).toBe(0);
    expect(validateArguments('health', 'extra').status).toBe(1);
    expect(validateArguments('deploy').status).toBe(1);
    expect(validateArguments('arbitrary').status).toBe(2);
  });

  it('keeps a healthy candidate with the expected identity active without restarting the predecessor', () => {
    const result = activate(wikiVersion(candidateSha));
    expect(result.status).toBe(0);
    expect(result.active).toBe(result.candidate);
    expect(result.stdout.trim()).toBe(`restart:${candidateSha}`);
  });

  it.each([
    ['an HTTP 200 with a stale revision', wikiVersion(previousSha)],
    ['a wrong service', JSON.stringify({ service: 'another-service', revision: candidateSha })],
    ['missing service', JSON.stringify({ revision: candidateSha })],
    ['missing revision', legacyVersion],
    ['null revision', JSON.stringify({ service: 'wiki-arcana', revision: null })],
    ['more than one JSON document', `${wikiVersion(candidateSha)}\n{}`],
    ['a duplicate version field', `{"service":"wiki-arcana","revision":"${candidateSha}","version":"a","version":"b"}`],
  ])('restores and verifies the predecessor after %s', (_, version) => {
    const result = activate(version);
    expect(result.status).toBe(1);
    expect(result.active).toBe(result.previous);
    expect(result.stdout.trim()).toBe(`restart:${candidateSha}\nrestart:${previousSha}`);
    expect(result.stderr).toContain('restoring previous release');
    expect(result.stderr).toContain(`verified wiki-arcana revision ${previousSha}`);
  });

  it.each([
    ['an unhealthy JSON body', '{"status":"starting"}'],
    ['a non-JSON health value', '{"status":"ok","sample":NaN}'],
    ['an HTTP health failure', ''],
  ])('restores the predecessor after %s', (_, candidateHealth) => {
    const result = activate(wikiVersion(candidateSha), { candidateHealth });
    expect(result.status).toBe(1);
    expect(result.active).toBe(result.previous);
    expect(result.stderr).toContain(`verified wiki-arcana revision ${previousSha}`);
  });

  it('logs the absent-revision exception for a restored legacy release', () => {
    const result = activate(wikiVersion(previousSha), { legacy: true, previousVersion: legacyVersion });
    expect(result.status).toBe(1);
    expect(result.active).toBe(result.previous);
    expect(result.stderr).toContain(`legacy release ${previousSha} reports no revision`);
  });

  it('supports explicit rollback to an existing legacy release', () => {
    const result = activate(legacyVersion, { rollback: true, legacyTarget: true });
    expect(result.status).toBe(0);
    expect(result.active).toBe(result.candidate);
    expect(result.stderr).toContain(`legacy release ${candidateSha} reports no revision`);
  });

  it('rejects a modern rollback target with missing revision', () => {
    const result = activate(legacyVersion, { rollback: true });
    expect(result.status).toBe(1);
    expect(result.active).toBe(result.previous);
    expect(result.stderr).toContain(`verified wiki-arcana revision ${previousSha}`);
  });

  it('requires revision even if a new deployment is missing both revision files', () => {
    const result = activate(legacyVersion, { legacyTarget: true });
    expect(result.status).toBe(1);
    expect(result.active).toBe(result.previous);
    expect(result.stderr).not.toContain('reports no revision');
  });

  it.each([
    ['a modern release with a missing revision', false, legacyVersion],
    ['the wrong revision', false, wikiVersion(candidateSha)],
    ['a wrong legacy service', true, '{"service":"another-service"}'],
    ['an explicit null on a legacy release', true, '{"service":"wiki-arcana","revision":null}'],
  ])('reports restoration verification failure for %s', (_, legacy, previousVersion) => {
    const result = activate('{}', { legacy, previousVersion });
    expect(result.status).toBe(1);
    expect(result.active).toBe(result.previous);
    expect(result.stderr).toContain('previous release did not pass identity checks after restoration');
    expect(result.stderr).not.toContain('verified wiki-arcana revision');
    expect(result.stderr).not.toContain('reports no revision');
  });
});
