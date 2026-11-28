# Changelog

## Unreleased

- Establish the server skeleton, storage contracts, authorization model, and relational registry.
- Upgrade `@modelcontextprotocol/sdk` from 1.31.0 to 1.32.1 (GHSA-22jm-h49p-29qw, GHSA-46jr-4wx8-v453).
- Serialize concurrent writes to knowledge spaces and space grants, which could fail with a duplicate key or a deadlock while the derived permission tables were rebuilt (new database migration).

