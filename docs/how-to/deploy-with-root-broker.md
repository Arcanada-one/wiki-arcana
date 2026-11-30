# Deploy with the root broker

A push to `main` starts Deploy and CI for the same commit. Deploy waits for a
successful `ci.yml` main-push run with the exact commit SHA, including the
signed release candidate and the storage migration rehearsal in the same CI
attempt. A failed or cancelled CI run, mismatched evidence, or an expired wait
blocks automatic deployment. Production deploy workflows share a queue and
run one at a time. GitHub queues up to 100 pending runs in the group. A
self-hosted CI runner waits for readiness. Just before calling the broker,
the production job reads the current `main` tip. A superseded push succeeds
with a notice and skips deployment and its revision probe.
Manual `workflow_dispatch` remains available for recovery and starts with
the existing release verification.

Verified restoration of a production database backup and evidence that schema
v0 has been applied in production remain open rollout preconditions for the
owner to verify. CI uses a fixture for the migration rehearsal.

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
