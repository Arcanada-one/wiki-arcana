# Deploy with the root broker

A push to `main` starts CI and the Deploy workflow. Automatic deployment is
disabled when the repository variable `WIKI_AUTO_DEPLOY_ENABLED` is unset.
After Root has verified a production backup restore and the applied schema v0,
Root can set the variable to `true`. With that opt-in, Deploy waits for a
successful `ci.yml` main-push run with the exact commit SHA, including the
signed release candidate and the storage migration rehearsal in the same CI
attempt. A failed or cancelled CI run, mismatched evidence, or an expired wait
blocks automatic deployment. Production deploy workflows share a queue and
run one at a time. GitHub queues up to 100 pending runs in the group. A
self-hosted CI runner checks the current `main` tip after CI passes and before
authorizing production verification. The production job checks the tip again
just before calling the broker. A superseded push succeeds with a notice and
skips the remaining deployment work. An unavailable or invalid tip fails the
guard at either check.
Manual `workflow_dispatch` remains available for recovery and starts with
the existing release verification.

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
the previous release and restarts it.

The `ci-runner-deploy` account can invoke only these broker verbs through
passwordless sudo:

```sh
sudo -n /usr/local/sbin/wiki-arcana-deploy deploy <40-hex-sha>
sudo -n /usr/local/sbin/wiki-arcana-deploy health
sudo -n /usr/local/sbin/wiki-arcana-deploy rollback <40-hex-sha>
sudo -n /usr/local/sbin/wiki-arcana-deploy status
```

Root installs the broker once after reviewing and merging the change by running
`deploy/broker/install.sh` from the repository checkout. The installer is
idempotent and validates the sudoers policy with `visudo`. It prepares the
dedicated build account and release directories; it does not change the systemd
unit. The broker never reads or prints `/etc/wiki-arcana/environment`.

For an incident, inspect the active release with `status`, check the service
with `health`, and roll back to a known release SHA with `rollback <sha>`. The
workflow also performs its post-deploy health probes and preserves its existing
pre-deploy Vault, Tailscale, time-skew, Docker, memory, load and health checks.

The workflow requires `/version.revision` to equal the exact commit SHA sent
to the broker.
