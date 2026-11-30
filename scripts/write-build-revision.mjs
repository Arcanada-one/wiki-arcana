import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';

const root = new URL('../', import.meta.url);
const archivedRevision = readFileSync(new URL('build-revision.txt', root), 'utf8').trim();
// The deploy broker builds from git archive, which expands the marker and omits .git.
const revision = archivedRevision === '$Format:%H$'
  ? execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
    cwd: fileURLToPath(root),
    encoding: 'utf8',
  }).trim()
  : archivedRevision;

if (!/^[0-9a-f]{40}$/.test(revision)) {
  throw new Error('Build revision must be a full Git commit SHA');
}

writeFileSync(new URL('dist/src/health/build-revision.txt', root), `${revision}\n`);
