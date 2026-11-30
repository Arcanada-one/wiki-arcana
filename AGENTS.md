## Production deployment

Pushes to `main` start Deploy. Use `workflow_dispatch` on `main` for recovery.
Both events require successful CI for the deployed commit and production
database evidence. See [Deploy with the root broker](docs/how-to/deploy-with-root-broker.md).

## Post-merge cleanup
After a merge to `main` and its deploy, delete the merged branch, local worktrees and clones, build outputs, and unused CI artifacts.
Never delete unmerged work; finish it into `main`.
See [the ecosystem mandate](https://github.com/Arcanada-one/arcanada-workspace/blob/main/documentation/mandates/post-merge-cleanup-mandate.md).
