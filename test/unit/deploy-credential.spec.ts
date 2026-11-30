import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflows = resolve(import.meta.dirname, '../../.github/workflows');
const workflow = readFileSync(join(workflows, 'deploy.yml'), 'utf8');

function runBodies(yaml: string): string[] {
  const lines = yaml.split('\n');
  return lines.flatMap((line, index) => {
    const start = /^( *)(- )?run:\s*(.*)$/.exec(line);
    if (!start) return [];
    if (!/^[|>]/.test(start[3])) return [start[3]];
    const indent = start[1].length + (start[2]?.length ?? 0);
    const block: string[] = [];
    for (const following of lines.slice(index + 1)) {
      if (following.trim() && following.length - following.trimStart().length <= indent) break;
      block.push(following.trim());
    }
    return [block.join('\n')];
  });
}

function credentialExpressions(script: string): string[] {
  return [...script.matchAll(/\$\{\{([\s\S]*?)\}\}/g)]
    .map((match) => match[1])
    .filter((expression) => /\bsecrets\b|\b(?:github|env|steps)\b[\s\S]*(?:token|secret|credential|password|api[_-]?key|capability)/i.test(expression));
}

describe('deploy credential handoff', () => {
  it('keeps credential expressions out of every workflow run body', () => {
    expect(credentialExpressions('echo ${{ github.token }}')).toHaveLength(1);
    expect(credentialExpressions('echo ${{ secrets.OPSBOT_API_KEY }}')).toHaveLength(1);
    expect(credentialExpressions('echo ${{ env.WIKI_STEP_CREDENTIAL }}')).toHaveLength(1);
    expect(credentialExpressions('echo ${{ steps.auth.outputs.token }}')).toHaveLength(1);
    for (const file of readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
      const bodies = runBodies(readFileSync(join(workflows, file), 'utf8'));
      for (const body of bodies) expect(credentialExpressions(body), file).toEqual([]);
    }
    expect(workflow.match(/^ {10}WIKI_STEP_CREDENTIAL: \$\{\{ (github\.token|secrets\.OPSBOT_API_KEY) \}\}$/gm)).toHaveLength(3);
    expect(workflow).not.toContain('with: credential');
    expect(workflow).not.toContain('GITHUB_ENV');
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
