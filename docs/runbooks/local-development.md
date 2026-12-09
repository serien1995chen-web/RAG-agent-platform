# Local Development Runbook

## Prerequisites

- WSL2 Ubuntu 22.04 with Node 22.23.2, pnpm 10.33.4 and Docker access.
- Dependency install/update commands are user-owned. Do not run
  `pnpm install/add/update/remove` unless the user explicitly requests it.

## Dependencies

```bash
cd ~/RAG-agent-platform
docker compose -f deploy/docker-compose.yml up -d mongo mongo-init redis pgvector minio
docker compose -f deploy/docker-compose.yml ps
```

The dependency services expose Mongo replica set `rs0`, Redis AOF, PostgreSQL
15 with pgvector, and MinIO. The app itself uses port `3010`.

## Configuration

- App template: `projects/app/.env.example`
- Compose template: `deploy/.env.example`
- Local `.env.local` is gitignored.
- Mock auth/external modes are development-only. Production rejects mock auth.

## Development

```bash
pnpm dev
curl -fsS http://127.0.0.1:3010/healthz
curl -fsS http://127.0.0.1:3010/readyz
```

Keep the Harness page and the embedded knowledge workspace on the same hostname.
Local links use `http://127.0.0.1:3080` and `http://127.0.0.1:3010`; the app
listens on `0.0.0.0:3010` so the Windows browser can reach it over IPv4.

For real AIProxy models, keep credentials outside the repository and run:

```bash
pnpm --filter @kb/app dev:real
```

The launcher requires the provider file at
`~/.config/rag-agent-platform/s11-provider.env` to have mode `0600`, enables
real model mode, and applies the reviewed model profile from
`deploy/config/tokendance-knowledge-models.json`.

Successful probes use the frozen envelope and return the `HealthStatus` object
under `data`. A failed readiness dependency returns 503 with a
`KNOWLEDGE_DEPENDENCY_UNAVAILABLE` Problem, never a fake 200.

## Console Pages

```text
/spaces
/spaces/new
/spaces/[spaceId]/overview
/spaces/[spaceId]/sources
/spaces/[spaceId]/import
/spaces/[spaceId]/segments
/spaces/[spaceId]/segments/[segmentId]
/spaces/[spaceId]/tags
/spaces/[spaceId]/access
/spaces/[spaceId]/jobs
/spaces/[spaceId]/search
/spaces/[spaceId]/images
/spaces/[spaceId]/synonyms
/settings/connectors
/settings/api-keys
/usage
/audit
/system/status
```

All pages call the canonical knowledge API. Local console authentication uses
the development mock fixture from `projects/app/.env.local`; production rejects
mock authentication.

## Gates

```bash
pnpm lint
pnpm format:check
pnpm typecheck
pnpm architecture:check
pnpm forbidden-files:check
pnpm license:check
pnpm openapi:check
pnpm knowledge:inventory
pnpm knowledge:check-runtime
pnpm test:unit
pnpm test:contract
pnpm test:integration
pnpm test:tenant
pnpm test:concurrency
pnpm test:fault
pnpm test:e2e
pnpm build
pnpm build:workers
```

Integration, tenant, concurrency, fault and E2E suites require the four real
dependencies and the `KB_TEST_*` environment variables documented by CI.

## Stop

```bash
docker compose -f deploy/docker-compose.yml down
```

Removing named volumes is destructive and requires explicit confirmation.
