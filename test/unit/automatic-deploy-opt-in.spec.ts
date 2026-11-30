import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(resolve(import.meta.dirname, '../../.github/workflows/deploy.yml'), 'utf8');
const readyStep = workflow.match(/        id: ready\n[\s\S]*?        run: \|\n((?: {10}[^\n]*\n)+)/)?.[1] ?? '';
const run = readyStep.replace(/^ {10}/gm, '');

function checkOptIn(value?: string, ciExit = 0) {
  const directory = mkdtempSync(join(tmpdir(), 'wiki-auto-opt-in-'));
  const output = join(directory, 'output');
  try {
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-c', `
      bash() {
        [[ "$*" == 'scripts/wait-for-release-ci.sh' ]] || return 90
        echo 'exact CI queried'
        return "$CI_EXIT"
      }
      ${run}
    `], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        CI_EXIT: String(ciExit),
        ...(value === undefined ? {} : { WIKI_AUTO_DEPLOY_ENABLED: value }),
      },
    });
    return { result, authorization: readFileSync(output, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('automatic deployment opt-in', () => {
  it.each([undefined, '', 'false', 'TRUE'])('keeps automatic readiness closed for %j', (value) => {
    const { result, authorization } = checkOptIn(value);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Automatic Wiki deployment is disabled');
    expect(result.stdout).not.toContain('exact CI queried');
    expect(authorization).toBe('');
  });

  it('authorizes only after explicit opt-in and successful exact CI', () => {
    const { result, authorization } = checkOptIn('true');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('exact CI queried');
    expect(authorization).toBe('authorized=true\n');
  });

  it('does not authorize a failed exact CI lookup', () => {
    const { result, authorization } = checkOptIn('true', 1);
    expect(result.status).toBe(1);
    expect(authorization).toBe('');
  });

  it('requires the readiness output for push only and retains dispatch recovery', () => {
    expect(workflow).toContain("if: github.event_name == 'push' && vars.WIKI_AUTO_DEPLOY_ENABLED == 'true'");
    expect(workflow).toContain('authorized: ${{ steps.ready.outputs.authorized }}');
    expect(workflow).toMatch(
      /github\.event_name == 'push' && needs\.release-readiness\.result == 'success' &&\s+needs\.release-readiness\.outputs\.authorized == 'true'/,
    );
    expect(workflow).toContain("github.event_name == 'workflow_dispatch' && needs.release-readiness.result == 'skipped'");
    expect(workflow).toContain('needs: [verify-release]');
  });
});
