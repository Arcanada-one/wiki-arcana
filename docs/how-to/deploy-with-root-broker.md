# Deploy with the root broker

Pushes to `main` start Deploy. For recovery, rerun Deploy for the failed commit
or dispatch it manually from `main` for the current commit. Both events wait
for successful main push CI for the exact commit, including the signed release
candidate and the production storage migration rehearsal, then run
`verify-release`. If CI fails, rerun all CI jobs so both results are recorded
in the same successful attempt before retrying Deploy.
An active Deploy continues when another run is queued.
GitHub Actions may replace a pending run in the deployment concurrency group.

Before merging the workflow, restrict the `production` environment's deployment
branches to `main` and set these environment variables to references to the
verified evidence:

- `WIKI_VERIFIED_BACKUP_EVIDENCE` for the verified production database backup.
- `WIKI_SCHEMA_V0_MIGRATION_EVIDENCE` for the applied production schema baseline.

Deploy requires both references. Verification of the backup and application of
the production migration are operational tasks outside the application deploy.

The production deploy workflow keeps its host preflight and asks the root-owned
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
workflow also runs the pre-deploy Vault, Tailscale, time-skew, Docker, memory,
load and health checks. After deployment, it requires `/health` to respond and
`/version` to report the workflow commit.
