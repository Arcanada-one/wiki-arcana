'use strict';

const { spawnSync } = require('node:child_process');

const scripts = {
  readiness: 'scripts/ci/wiki-release-readiness.sh',
  activation: 'scripts/ci/wiki-release-activation.sh',
  notify: 'scripts/ci/wiki-deploy-notify.sh',
};
const operation = process.env.INPUT_OPERATION;
const credential = process.env.INPUT_CREDENTIAL ?? '';
if (!Object.hasOwn(scripts, operation) || /[\r\n]/.test(credential) ||
    (operation !== 'notify' && !credential)) {
  throw new Error('Invalid Wiki deployment action inputs');
}

const childEnvironment = {};
for (const name of [
  'PATH', 'HOME', 'GITHUB_API_URL', 'GITHUB_EVENT_NAME', 'GITHUB_OUTPUT',
  'GITHUB_REF', 'GITHUB_REPOSITORY', 'GITHUB_SHA', 'WIKI_AUTO_DEPLOY_ENABLED',
  'RUN_URL', 'VAULT_ADDR',
]) {
  if (process.env[name] !== undefined) childEnvironment[name] = process.env[name];
}
const result = spawnSync('bash', [scripts[operation]], {
  env: childEnvironment,
  input: credential + '\n',
  stdio: ['pipe', 'inherit', 'inherit'],
});
process.exitCode = result.status ?? 1;
