# Deploy with the root broker

A push to `main` starts CI and the Deploy workflow. Automatic deployment is
disabled when the repository variable `WIKI_AUTO_DEPLOY_ENABLED` is unset.
Keep it unset or `false` until Root has installed or reinstalled the exact
reviewed broker from merged main and verified the installed checksum and
scoped sudo grant, a production backup restore, and the applied schema v0.
Root can then set the variable to `true`. With that opt-in, Deploy waits for a
successful `ci.yml` main-push run with the exact commit SHA, including the
signed release candidate and the storage migration rehearsal in the same CI
attempt. A failed or cancelled CI run, mismatched evidence, or an expired wait
blocks automatic deployment. Production deploy workflows share a queue and
run one at a time. GitHub queues up to 100 pending runs in the group. A
self-hosted CI runner checks the current `main` tip after CI passes and before
authorizing production verification. Before calling the broker, the production
job checks the tip again and verifies the reviewed SHA-256 of both the checkout
and installed broker. A superseded push succeeds with a notice and
skips the remaining deployment work. An unavailable or invalid tip fails the
guard at either check.
Manual `workflow_dispatch` retains release verification and requires the
current `main` revision at both tip checks. To recover to an older release,
use the broker's `rollback` command.

Manual production Deploy succeeded on November 24, 28, 29 and 30, 2026.
The November 30 run logged the broker invocation and verified that the
production host's loopback `/version` reported
`59e3d9fb17862e01d2ed2106e8d08cd1d2cb56e6`.
[Nov 24 run 45388164702](https://github.com/Arcanada-one/wiki-arcana/actions/runs/45388164702) ·
[Nov 28 run 46191817695](https://github.com/Arcanada-one/wiki-arcana/actions/runs/46191817695) ·
[Nov 29 run 46258023431](https://github.com/Arcanada-one/wiki-arcana/actions/runs/46258023431) ·
[Nov 30 run 46422295109](https://github.com/Arcanada-one/wiki-arcana/actions/runs/46422295109)

A verified production backup restore and the applied schema v0 evidence are
still open prerequisites for automatic activation. CI uses a fixture for the
migration rehearsal.

The production deploy workflow runs its host preflight and asks the root-owned
`wiki-arcana-deploy` broker to deploy the workflow commit. The broker fetches a
commit reachable from `main`, builds it as the isolated `wiki-arcana-build`
account, installs a root-owned release, switches `current` atomically, restarts
the service, and probes `/health` and `/version`. A failed activation restores
the previous release and restarts it. The broker checks the exact revision
of the activated release and of a restored revision-stamped release through
`/version`. For legacy releases without revision metadata, recovery checks
service identity and health.

The `ci-runner-deploy` account can invoke only these broker verbs through
passwordless sudo:

```sh
sudo -n /usr/local/sbin/wiki-arcana-deploy deploy <40-hex-sha>
sudo -n /usr/local/sbin/wiki-arcana-deploy health
sudo -n /usr/local/sbin/wiki-arcana-deploy rollback <40-hex-sha>
sudo -n /usr/local/sbin/wiki-arcana-deploy status
```

Before enabling automatic deployment, Root installs or reinstalls the
reviewed identity-checking broker introduced by #84 from the exact merged
main checkout. Run these commands in a dedicated root shell at the checkout
root. The checksum manifest pins the reviewed source and installed bytes.

```bash
set -euo pipefail
test "$(id -u)" -eq 0
command -v jq >/dev/null
head -n 1 deploy/broker/installed.sha256 | sha256sum --check --strict -
bash deploy/broker/install.sh
test -f /usr/local/sbin/wiki-arcana-deploy
test ! -L /usr/local/sbin/wiki-arcana-deploy
test "$(stat -c '%U:%G:%a' /usr/local/sbin/wiki-arcana-deploy)" = root:root:755
sha256sum --check --strict deploy/broker/installed.sha256
visudo -cf /etc/sudoers.d/wiki-arcana-deploy
sha256sum /usr/local/sbin/wiki-arcana-deploy /etc/sudoers.d/wiki-arcana-deploy
source deploy/broker/access-probes.sh
broker=/usr/local/sbin/wiki-arcana-deploy
fixture_sha=0000000000000000000000000000000000000000
probe_sudo_access ci-runner-deploy "$broker" deploy "$fixture_sha"
probe_sudo_access ci-runner-deploy "$broker" rollback "$fixture_sha"
probe_sudo_access ci-runner-deploy "$broker" health
probe_sudo_access ci-runner-deploy "$broker" status
restart_access=0
probe_sudo_access ci-runner-deploy /usr/bin/systemctl restart wiki-arcana.service || restart_access=$?
test "$restart_access" -eq 1
```

The probes inspect allowed commands without invoking them. Keep the opt-in
disabled if installation, SHA-256 readback, or scoped sudo verification
fails. The installer prepares the dedicated build account and release
directories. The existing systemd unit and environment file stay in place.

For an incident, inspect the active release with `status`, check the service
with `health`, and roll back to a known release SHA with `rollback <sha>`. The
workflow also performs its post-deploy health probes and preserves its existing
pre-deploy Vault, Tailscale, time-skew, Docker, memory, load and health checks.

The workflow requires `/version.revision` to equal the exact commit SHA sent
to the broker.
