import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflows = resolve(import.meta.dirname, '../../.github/workflows');
const workflow = readFileSync(join(workflows, 'deploy.yml'), 'utf8');

const yaml = createRequire(import.meta.url)('js-yaml') as { loadAll(source: string): unknown[] };

// Structural walk adapted from Shared Workflows' pinned credential fixture.
// Deny expression interpolation in run bodies. Shell variables are the handoff.
function runBodies(source: string): string[] {
  const bodies: string[] = [];
  const visited = new WeakSet<object>();

  function visit(value: unknown): void {
    if (value === null || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (key === 'run' && typeof child === 'string') bodies.push(child);
      visit(child);
    }
  }

  for (const document of yaml.loadAll(source)) visit(document);
  return bodies;
}

function checkWorkflow(source: string): void {
  if (runBodies(source).some((body) => body.includes('${{'))) {
    throw new Error('GitHub expression inside a workflow run body');
  }
}

describe('deploy credential handoff', () => {
  it('keeps credential expressions out of every workflow run body', () => {
    for (const file of readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
      expect(() => checkWorkflow(readFileSync(join(workflows, file), 'utf8')), file).not.toThrow();
    }
    expect(workflow.match(/^ {10}WIKI_STEP_CREDENTIAL: \$\{\{ (github\.token|secrets\.OPSBOT_API_KEY) \}\}$/gm)).toHaveLength(3);
    expect(workflow).not.toContain('with: credential');
    expect(workflow).not.toContain('GITHUB_ENV');
  });

  it.each([
    ['quoted key', 'steps:\n  - "run": echo "${{ secrets.CAP }}"'],
    ['flow mapping', "steps: [{run: 'echo ${{ github.token }}'}]"],
    ['folded scalar', 'steps:\n  - run: >-\n      echo\n      "${{ steps.auth.outputs.CAP }}"'],
    ['env alias', 'steps:\n  - env: {CAP: "${{ secrets.X }}"}\n    run: |\n      echo "${{ env.CAP }}"'],
    ['anchored run value', "steps:\n  - note: &body 'echo ${{ needs.proof.outputs.CAP }}'\n    \"run\": *body"],
  ])('rejects expression interpolation through %s', (_form, source) => {
    expect(() => checkWorkflow(source)).toThrow('GitHub expression inside a workflow run body');
  });

  it('permits a scoped env binding with shell variable expansion in the run body', () => {
    expect(() => checkWorkflow('steps:\n  - env: {CAP: "${{ secrets.X }}"}\n    run: |\n      send "$CAP"')).not.toThrow();
  });

  it.each([
    ['wiki-release-readiness.sh', 'fixture-credential'],
    ['wiki-release-activation.sh', 'fixture-credential'],
    ['wiki-deploy-notify.sh', 'fixture-credential'],
    ['wiki-deploy-notify.sh', ''],
  ])('passes %s its exact input only on stdin in an inherited allexport shell', (script, credential) => {
    const body = runBodies(workflow).find((candidate) => candidate.includes('scripts/ci/' + script));
    expect(body).toBeDefined();
    expect(body?.split('\n').slice(0, 2)).toEqual(['set +x', 'set +a']);
    const directory = mkdtempSync(join(tmpdir(), 'wiki-step-boundary-'));
    try {
      writeFileSync(join(directory, 'bash'), `#!/usr/bin/env node
const fs = require('node:fs');
const names = ['WIKI_STEP_CREDENTIAL', 'wiki_credential', 'GH_TOKEN', 'GITHUB_TOKEN',
  'ACTIONS_RUNTIME_TOKEN', 'OPSBOT_API_KEY', 'OPSBOT_API_KEY_FALLBACK', 'OPSBOT_KEY'];
const input = fs.readFileSync(0, 'utf8');
console.log(JSON.stringify({ args: process.argv.slice(2), input, leaked: names.filter((name) => name in process.env) }));
`, { mode: 0o700 });
      const result = spawnSync('/bin/bash', ['-e', '-o', 'pipefail', '-c', body ?? ''], {
        encoding: 'utf8',
        env: {
          PATH: directory + ':' + process.env.PATH,
          SHELLOPTS: 'allexport:xtrace',
          WIKI_STEP_CREDENTIAL: credential,
          wiki_credential: 'fixture-inherited',
          GH_TOKEN: 'fixture-inherited',
          GITHUB_TOKEN: 'fixture-inherited',
          ACTIONS_RUNTIME_TOKEN: 'fixture-inherited',
          OPSBOT_API_KEY: 'fixture-inherited',
          OPSBOT_API_KEY_FALLBACK: 'fixture-inherited',
          OPSBOT_KEY: 'fixture-inherited',
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ args: ['scripts/ci/' + script], input: credential + '\n', leaked: [] });
      expect(result.stderr).not.toContain('fixture-');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
