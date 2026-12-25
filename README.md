# jarvis-ai
My personal JARVIS AI Android assistant

## Memory Power snapshot pagination

Snapshot pagination requires a server-only Worker secret named `MEMORY_CURSOR_SECRET`.
It must contain at least 32 UTF-8 bytes. Never put this value in source control, app
configuration, client code, or a public build artifact.

Generate a 32-byte random secret locally (Node.js):

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Configure it as a Cloudflare Worker secret for the JARVIS Worker:

```sh
npx wrangler secret put MEMORY_CURSOR_SECRET
```

If the secret is missing or shorter than 32 bytes, snapshot list requests fail closed
with HTTP 503. Rotating the secret invalidates already-issued snapshot cursors; users
must reload the memory list to obtain a new cursor.

The snapshot migration adds `jarvis_memory_tombstones` to archive physical deletes
from older Worker versions. The new Worker reads live and archived rows together so
an existing snapshot can still see a row deleted after its watermark. Tombstones are
retained until a separately reviewed retention policy is implemented.

Do not apply `migrations/0002_memory_snapshot_pagination.sql` to production or deploy
the Worker until the migration, Worker secret, and rollout order have been reviewed.
