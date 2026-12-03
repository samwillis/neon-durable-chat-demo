# Durable Chat

[**Open the live demo →**](https://br-frosty-sunset-bgioxtua-chat.compute.c-9.eu-central-1.aws.neon.tech/)

Shareable chat with Claude Haiku, using Durable Streams on Neon. Conversations
remain available across page refreshes and devices.

Built with **Vite, React, TanStack Router, Base UI, and CSS Modules**, and hosted
entirely on **Neon Functions**. Haiku runs through **Neon AI Gateway**. The Function serves both the
compiled frontend and the API; no separate frontend host is required.

![Durable Chat interface](docs/preview.png)

## How it works

- Every chat has an unguessable sharing capability in its URL fragment. It is sent
  to the API as an authorization header and kept out of ordinary page-request URLs.
  TanStack Router uses hash history for the home and chat routes, including browser
  back/forward navigation and shared links.
- The server embeds [`@neon/durable-streams`](https://github.com/neondatabase/neon-pkgs/tree/5b3c3f0b9dea94e73ad9c411fc643c0909039749/packages/durable-streams), using the same Postgres, Realtime, and Object Storage wiring as the basic Function template.
  One JSON stream records the whole conversation: user turns, assistant text, and
  completion or interruption events.
- The browser uses the official Durable Streams TypeScript client. It replays
  stored history on refresh and resumes live connections from verified offsets.
- Accepted turns are recorded in Postgres with a client idempotency key. Generation
  runs under `waitUntil`, independently of any reader. A minute cron recovers queued
  work, marks abandoned generations, and maintains sealed history.
- Postgres stores hot appends; Object Storage holds sealed chunks; Realtime carries
  committed appends to the Function's live readers.

Sharing grants **read and write access** to the conversation. There are no user
accounts. Treat the link like a password and do not use this public demo for
sensitive information. Chats expire after 30 days.

Durable output and durable execution have different limits: a reader disconnect
does not stop a reply. If the generation process dies, committed partial output
stays readable and the run is marked interrupted after its lease expires. The demo
does not automatically repeat a model call. You can send another message to continue.

## Run your own

Use Node.js 24, pnpm 10.32.1, a Neon project with **Postgres 18**, and gateway credits.
Choose a Functions region such as `aws-eu-central-1` or `aws-us-east-2`.

```sh
pnpm install --frozen-lockfile
pnpm exec neon login
```

Create a project in your organization, or use an existing project dedicated to this
demo. The following creation command prints the project ID without credentials:

```sh
pnpm exec neon projects create --name durable-chat-demo \
  --org-id <your-org-id> --region-id aws-eu-central-1 --pg-version 18 --no-secrets
pnpm exec neon link --project-id <project-id> --branch main --no-env-pull -y
pnpm exec neon realtime enable
pnpm exec neon buckets create durable-streams --access-level private
pnpm exec neon env pull --service postgres --service realtime \
  --service object-storage --service ai-gateway
```

Enabling Realtime can restart the branch's computes. The schema and bucket must be
dedicated to this installation. Do not initialize an unrelated application or
attempt to adopt a cloned installation with this setup command.

Initialize the database explicitly and deploy:

```sh
pnpm db:migrate
pnpm run deploy
pnpm exec neon functions get chat
```

Open the printed Function URL. The gateway and storage credentials are injected by
Neon. Realtime credentials are forwarded explicitly from `.env.local` by `neon.ts`.
No service secrets or management API keys are shipped to the browser.

The unpublished library and matching Realtime build are included as packed
development dependencies. See [vendor/provenance.json](vendor/provenance.json) for
their exact source commit and checksums; no sibling checkout is required.

## Development

After linking, provisioning, and migrating your development branch, use two terminals:

```sh
pnpm dev:api
pnpm dev
```

Vite proxies `/api` and `/v1` to the local Function on port 8787. Both processes use
your linked Neon branch. They do not emulate Postgres, Object Storage, or Realtime.

```sh
pnpm typecheck
pnpm test
pnpm build
```

The eight unit tests cover ordered projection, replay deduplication, terminal
states, interrupted output, and bounded input validation. Browser qualification
uses an owned disposable Neon branch with the actual deployed Function:

```sh
pnpm exec playwright install chromium
DEMO_URL=https://<your-disposable-function-url> pnpm test:e2e
```

It exercises refresh during a generation, sharing between independent browser
contexts, offline catch-up, idempotent retries, concurrent admission, read-only
public stream permissions, home-screen submission, browser navigation, invalid
routes, and mobile layout. Browser artifacts and infrastructure
ownership records are ignored under `.deployment/` and `test-results/`.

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

Set `CHAT_DAILY_TURN_LIMIT`, `CHAT_CONCURRENT_RUN_LIMIT`, or `CHAT_MODEL` in
`.env.local`, then redeploy to change those settings. The first two have hard maxima
of 2,000 and 10. The limits bound admitted calls; they are not an exact currency
budget or a capacity claim. Monitor credits in your Neon organization's billing.

Physical object collection remains disabled. Expiry removes a conversation from
serving; it does not promise immediate physical deletion of its immutable objects.
See the library's recovery and collection contracts before enabling deletion.

## License

Apache-2.0. Copyright 2026 Databricks, Inc.
