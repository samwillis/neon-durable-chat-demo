# Durable Chat

[**Open the live demo →**](https://br-frosty-sunset-bgioxtua-chat.compute.c-9.eu-central-1.aws.neon.tech/)

Shareable chat with Claude Haiku, using Durable Streams on Neon. Conversations
remain available across page refreshes and devices.

Built with **Vite, React, TanStack Router, Base UI, and CSS Modules**. Neon Functions
serve the frontend and API. Haiku runs through **Neon AI Gateway**.

![Durable Chat interface](docs/preview.png)

## How it works

- Each chat has an unguessable sharing capability in its URL fragment. TanStack
  Router keeps it out of page-request URLs. API and stream requests authenticate
  with an authorization header.
- The browser uses **Vercel AI SDK `useChat`** with
  **[`@durable-streams/aisdk-transport`](https://github.com/durable-streams/durable-streams/tree/main/packages/aisdk-transport)**.
  Each generation has its own Durable Stream containing standard AI SDK UI-message
  chunks. The transport replays and follows that stream across refreshes and reconnects.
- A small durable notification stream tells other devices when a turn starts or
  finishes. Those devices discover the active generation and resume it through the
  same AI SDK transport. Generated text is not duplicated in this notification feed.
- The Function embeds
  [`@neon/durable-streams`](https://github.com/neondatabase/neon-pkgs/tree/80f9168a92e26aad6f637483da2903717d0c17e5/packages/durable-streams).
  Postgres stores the stream index and hot appends; Object Storage holds sealed
  chunks; Neon Realtime carries committed payloads to live readers.
- Accepted turns are recorded with an idempotency key before acknowledgement.
  Generation runs under `waitUntil`, independently of readers. Durable writes and
  recovery share a run lock, which fences abandoned workers. The server consumes
  `toUIMessageStream()` and writes bounded batches under that lock rather than
  delegating producer ownership to the transport's convenience server writer.
- Scheduled maintenance recovers abandoned runs and collects expired stream data.
  Chat metadata and streams use the same absolute expiry. Immutable web assets
  live in a separate bucket so older pages can still load their hashed files during deployments.

Sharing grants **read and write access** to the conversation. There are no user
accounts. Treat the link like a password. Do not use this public demo for sensitive
information. Chats expire after 30 days; physical cleanup happens asynchronously.

A reader disconnect does not stop generation. If the generation process dies,
committed partial output stays readable and the run is marked interrupted after
its lease expires. The demo does not repeat that model call automatically. Saved
partial output is included in the context when you send another message.

## Run your own

Use Node.js 24, pnpm 10.32.1, a Neon project with **Postgres 18**, and AI Gateway
credits. Choose a Functions region such as `aws-eu-central-1` or `aws-us-east-2`.

```sh
pnpm install --frozen-lockfile
pnpm exec neon login
pnpm exec neon projects create --name durable-chat-demo \
  --org-id <your-org-id> --region-id aws-eu-central-1 --pg-version 18 --no-secrets
pnpm exec neon link --project-id <project-id> --branch main --no-env-pull -y
pnpm exec neon realtime enable
pnpm exec neon buckets create durable-streams --access-level private
pnpm exec neon buckets create durable-chat-web --access-level private
pnpm exec neon env pull --service postgres --service realtime \
  --service object-storage --service ai-gateway
pnpm db:migrate
pnpm run deploy
pnpm exec neon functions get chat
```

The schemas and buckets must be dedicated to this installation. Enabling Realtime
can restart the branch's computes. Initialization is an explicit operator step;
requests never provision infrastructure or execute DDL.

The deployment command builds the app, uploads and verifies immutable assets, and
then deploys the Function. Runtime credentials come from Neon; Realtime credentials
are forwarded explicitly from `.env.local`. No service secrets or management API
keys are shipped to the browser.

Initialization enables reclamation through the library's administrative recovery
workflow. This demo supports current-state recovery. Restoring an older database
after expired objects have been collected requires matching object backups; branch
cloning alone does not provide those backups.

The library remains unpublished and is included as a packed development dependency.
See [vendor/provenance.json](vendor/provenance.json) for source identities and checksums.

## Development

After initializing a disposable development branch, use two terminals:

```sh
pnpm dev:api
pnpm dev
```

Vite proxies `/api` and `/v1` to the Function on port 8787. Both processes use actual
Neon services. They do not emulate Postgres, Object Storage, or Realtime.

```sh
pnpm typecheck
pnpm test
pnpm build
```

For full qualification, configure a dedicated test project and an empty parent
branch, then run:

```sh
pnpm exec playwright install chromium
NEON_TEST_PROJECT_ID=<test-project-id> \
NEON_TEST_PARENT_BRANCH_ID=<empty-parent-id> pnpm test:neon
```

The runner builds the app, records ownership, creates a disposable branch, enables
its services, checks the empty schemas, initializes and deploys the Function, runs
recovery regressions and browser tests, and deletes its branch in `finally`.
Branches also have a two-hour expiration as a cleanup backstop. Credential files
and reports stay under ignored `.deployment/`; the linked development environment
is not overwritten.

Browser tests cover generation, refresh, independent shared readers, offline
catch-up, retries, concurrent admission, navigation, metadata failure and
cancellation, retained assets, and mobile layout. Recovery checks use actual Neon
and exercise expired leases, ambiguous terminal writes, damaged history, expiry,
and cleanup configuration. CI runs these checks using a project-scoped Neon API
key; fork PRs receive only the checks that do not need that secret.

The adapter is pinned to `0.0.8` with its supported AI SDK 6 and React SDK 3. A
[pnpm patch](patches/@durable-streams__aisdk-transport@0.0.8.patch) forwards existing
headers, custom fetch, and cancellation to durable reads, drains metadata responses,
and marks reconnects as full replays. It does not implement a separate transport.

## Public demo limits

| Limit                                      | Default                                  |
| ------------------------------------------ | ---------------------------------------- |
| Accepted model calls across the deployment | 200 per UTC day                          |
| Concurrent queued/running generations      | 3                                        |
| Per-chat usage                             | 20 turns per hour; 30 total              |
| New chats across the deployment            | 100 per hour                             |
| User message                               | 6,000 characters                         |
| Model output                               | 2,048 tokens; 90-second request deadline |
| Generation lease                           | 3 minutes                                |
| Chat retention                             | 30 days                                  |

`CHAT_MODEL`, `CHAT_DAILY_TURN_LIMIT`, and `CHAT_CONCURRENT_RUN_LIMIT` are configured
in `neon.ts`. Limits apply across Function instances.

Apache-2.0. Copyright Databricks, Inc.
