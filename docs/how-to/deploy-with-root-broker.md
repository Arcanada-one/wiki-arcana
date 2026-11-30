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
branches to the single branch `main`. Set these environment variables to decimal
GitHub Actions run IDs from this repository:

- `WIKI_VERIFIED_BACKUP_EVIDENCE` requires the `Production backup` workflow
  (`.github/workflows/production-backup.yml`) with a successful
  `verify-production-backup-restore` job. Refresh the run ID before the original
  run reaches 24 hours.
- `WIKI_SCHEMA_V0_MIGRATION_EVIDENCE` requires the `Production schema v0` workflow
  (`.github/workflows/production-schema-v0.yml`) with a successful
  `verify-production-schema-v0` job.

Deploy checks GitHub for a completed, successful run from this repository's
`main`. The evidence commit must be the deployed commit or one of its ancestors.
The named job must pass in the evidence run's latest attempt. Backup
evidence may come from a scheduled or manually dispatched run. Schema evidence
must come from a manually dispatched run.

These workflow paths define the evidence producer contract. The reviewed backup
producer must demonstrate a restore of the production backup in an isolated
environment. The reviewed schema producer must verify the applied schema on the
production database. Both producers operate outside Deploy. If either producer
or qualifying run is unavailable, Deploy stops before invoking the broker.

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
