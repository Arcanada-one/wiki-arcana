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
run one at a time. The non-cancelling queue is scoped to the production deploy
job. Readiness has no deployment queue claim. Pending CI is checked on a
self-hosted general runner, and live main is read before the first CI query,
on each subsequent poll and before authorization. A superseded push skips
without taking the production queue. The production job verifies the installed
broker SHA-256 and checks live main again immediately before invoking it.
The broker checks the remote main ref under its lock again after the build,
before switching the release. A push superseded during the build skips.
A stale manual request or a failed or invalid tip lookup refuses activation.

Manual `workflow_dispatch` retains release verification and requires the
current `main` revision at both tip checks. It uses the same production
activation queue as push deploys. This route requires GitHub API access.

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
sudo -n /usr/local/sbin/wiki-arcana-deploy deploy <40-hex-sha> workflow_dispatch
sudo -n /usr/local/sbin/wiki-arcana-deploy health
sudo -n /usr/local/sbin/wiki-arcana-deploy rollback <40-hex-sha>
sudo -n /usr/local/sbin/wiki-arcana-deploy status
```

Before enabling automatic deployment, Root installs or reinstalls the
reviewed identity-checking broker from the exact merged main checkout. The
checksum manifest pins the reviewed source and installed bytes.
The readiness and deployment runners need `python3` and `jq`. The installer
places the HTTP decoder and command supervisor in a root-owned directory.
GitHub authorization
and loopback service checks require a complete HTTP 200 JSON object.
Run these commands in a dedicated root shell at the checkout root.
Drain any in-flight call to the previously installed broker before installation.
The supervisor and an independent custody process jointly hold the broker
state directory lock across deploy or rollback. The custody process retains
the lock and drains the transaction tree if the supervisor itself is killed.
If the calling shell or the transaction shell exits unexpectedly, the
supervisor retains ownership until its child tree has exited, including
workers in separate sessions. This uses Linux child subreaping and the
supervisor's own procfs children list.
Fetch has a 60-second deadline, dependency installation and build 180 seconds,
and the final main-ref read 15 seconds. The command monitor gives descendants
one second to terminate before killing and reaping them. If these operations
fail before cutover, the active release and verified ledger stay as they were.
An interrupted cutover leaves the recovery fence for verified offline rollback.
Fenced recovery waits for the service manager's jobs for `wiki-arcana.service`
to finish before changing the current link or sending another restart. An
unavailable, unrecognized or still-pending job listing leaves the fence in
place. Service-manager completion is required because a submitted restart
can continue after its client exits.

```bash
set -euo pipefail
test "$(id -u)" -eq 0
command -v jq >/dev/null
command -v python3 >/dev/null
grep '  deploy/broker/' deploy/broker/installed.sha256 | sha256sum --check --strict -
bash deploy/broker/install.sh
test -f /usr/local/sbin/wiki-arcana-deploy
test ! -L /usr/local/sbin/wiki-arcana-deploy
test "$(stat -c '%U:%G:%a' /usr/local/sbin/wiki-arcana-deploy)" = root:root:755
test "$(stat -c '%U:%G:%a' /usr/local/lib/wiki-arcana-deploy/decode-http-json.py)" = root:root:644
test "$(stat -c '%U:%G:%a' /usr/local/lib/wiki-arcana-deploy/run-bounded.py)" = root:root:644
sha256sum --check --strict deploy/broker/installed.sha256
visudo -cf /etc/sudoers.d/wiki-arcana-deploy
sha256sum /usr/local/sbin/wiki-arcana-deploy /etc/sudoers.d/wiki-arcana-deploy
source deploy/broker/access-probes.sh
broker=/usr/local/sbin/wiki-arcana-deploy
fixture_sha=0000000000000000000000000000000000000000
probe_sudo_access ci-runner-deploy "$broker" deploy "$fixture_sha" push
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
broker records the exact last verified revision in the root-owned
`/var/lib/wiki-arcana-deploy/verified-release` state file after verified
deployment or rollback. A transaction fence is set before switching. If
verified state publication fails, the broker restores and verifies the
predecessor while leaving its state record intact. An unresolved transaction
reports `recovery=required` and blocks forward deploy and health claims.
A successful explicit recovery clears the fence. The `rollback` command uses only local Git objects,
staged releases and loopback health and identity. It takes the same host lock
as deploy and may select only the recorded revision or a local ancestor of it.
Missing or unrelated commits, including a newer staged release, are refused.
Replacing an existing inactive release uses an atomic directory exchange on
the release filesystem. If exchange fails or is unavailable, the approved
release stays at its original path and the broker refuses activation.
When upgrading and the state file is absent, the broker first requires a
locally healthy current release reporting the exact matching revision and
records it before a forward deployment can create a transaction fence.
If it cannot establish that anchor, deployment stops before the switch.
Verify local recovery while qualifying this broker. GitHub API availability is irrelevant to this recovery command.

The workflow also performs its post-deploy health probes and preserves its existing
pre-deploy Vault, Tailscale, time-skew, Docker, memory, load and health checks.

The workflow requires `/version.revision` to equal the exact commit SHA sent
to the broker.
