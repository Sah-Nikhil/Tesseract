# Storage is SQLite on both desktop and mobile, not a client-server database

The Vault is stored in SQLite — embedded, in-process, single-file — on both the Tauri desktop app (via `rusqlite`) and the Expo mobile app (via `expo-sqlite`/`op-sqlite`), with the `sqlite-vec` extension providing the embedded vector index for semantic search (ADR-0008). Postgres and MySQL were considered and rejected: both are client-server databases built to handle many concurrent clients, replication, and complex server-side logic — none of which this app needs, since there is exactly one writer (the user) from exactly one device at a time. Running a server-based database here would mean adding a background service to keep alive for no benefit, directly working against the "minimal moving parts, laptop-only, no daemon to babysit" direction set in ADR-0009.

## Consequences

Same engine, same schema, same query patterns across desktop and mobile. If the product ever pivots from a personal, laptop-hosted tool to a real hosted multi-tenant service (see the Vault/tenancy discussion in `CONTEXT.md`), a server-side database designed for concurrent multi-tenant access would become the right call at that point — not before.
