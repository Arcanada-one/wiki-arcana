import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const broker = resolve(import.meta.dirname, '../../deploy/broker/wiki-arcana-deploy');

it.each(['recorded', 'bootstrap'])('rolls back offline from a %s verified state and refuses staged newer releases', (mode) => {
  const directory = mkdtempSync(join(tmpdir(), 'wiki-offline-rollback-'));
  try {
    const result = spawnSync('bash', ['-c', `
      source "$1"
      mkdir -p "$CHECKOUT" "$RELEASES_DIR"
      git -C "$CHECKOUT" init -q
      tree="$(git -C "$CHECKOUT" mktree </dev/null)"
      old="$(git -C "$CHECKOUT" commit-tree "$tree" -m oldest)"
      verified="$(git -C "$CHECKOUT" commit-tree "$tree" -p "$old" -m verified)"
      newer="$(git -C "$CHECKOUT" commit-tree "$tree" -p "$verified" -m staged)"
      for revision in "$old" "$verified" "$newer"; do
        mkdir "$RELEASES_DIR/$revision"
        printf '%s\\n' "$revision" >"$RELEASES_DIR/$revision/build-revision.txt"
      done
      ln -s "$RELEASES_DIR/$verified" "$CURRENT_LINK"
      if [[ "$MODE" == recorded ]]; then record_verified_release "$verified"; fi

      # The recovery path has no network access and uses only the existing objects.
      git() {
        [[ "$*" == *'merge-base --is-ancestor '* && "$GIT_NO_LAZY_FETCH" == 1 ]] || {
          printf 'network git command attempted\\n' >>"$WIKI_ARCANA_BROKER_TEST_ROOT/network"
          return 42
        }
        command git "$@"
      }
      curl() {
        local endpoint
        for endpoint; do :; done
        case "$endpoint" in
          http://127.0.0.1:4110/health) echo '{"status":"ok"}' ;;
          http://127.0.0.1:4110/version)
            printf '{"service":"wiki-arcana","revision":"%s"}\\n' "$(basename "$(readlink -f -- "$CURRENT_LINK")")"
            ;;
          *) printf 'network curl command attempted\\n' >>"$WIKI_ARCANA_BROKER_TEST_ROOT/network"; return 42 ;;
        esac
        printf '\\n200'
      }
      id() { [[ "$*" == '-u' ]] && printf '0\\n'; }
      install() { [[ "$*" == '-d -o root -g root -m 0755 /run/lock' ]]; }
      stat() {
        case "$*" in
          "-c %u:%a -- $VERIFIED_RELEASE") echo '0:600' ;;
          "-c %U:%G "$RELEASES_DIR/*) echo 'root:wiki-arcana' ;;
          *) return 43 ;;
        esac
      }
      systemctl() { echo restart >>"$WIKI_ARCANA_BROKER_TEST_ROOT/restarts"; }

      if main rollback "$newer"; then exit 90; fi
      [[ "$(readlink -f -- "$CURRENT_LINK")" == "$RELEASES_DIR/$verified" ]]
      [[ ! -e "$WIKI_ARCANA_BROKER_TEST_ROOT/restarts" ]]
      main rollback "$old"
      [[ "$(readlink -f -- "$CURRENT_LINK")" == "$RELEASES_DIR/$old" ]]
      [[ "$(cat "$VERIFIED_RELEASE")" == "$old" ]]
      if main rollback "$verified"; then exit 91; fi
      [[ "$(wc -l <"$WIKI_ARCANA_BROKER_TEST_ROOT/restarts")" == 1 ]]
      [[ ! -e "$WIKI_ARCANA_BROKER_TEST_ROOT/network" ]]
      echo 'Verified older recovery without GitHub API or fetch'
    `, 'wiki-offline-rollback', broker], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        MODE: mode,
        WIKI_ARCANA_BROKER_TEST_ROOT: directory,
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Verified older recovery without GitHub API or fetch');
    expect(result.stderr).toContain('rollback must target the last verified revision or an ancestor');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
