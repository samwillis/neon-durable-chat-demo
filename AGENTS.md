# Durable Chat development

This is a public demo of `@neon/durable-streams`, hosted entirely on Neon Functions.
Use Node.js 24, pnpm, React, Vite, TanStack Router, Base UI, and CSS Modules. Keep the
UI dependency surface small. Apache-2.0; copyright Databricks, Inc.

Use the public GitHub identity `Sam Willis <sam.willis@gmail.com>` for this repo.
Never commit `.env*` except `.env.example`, `.neon`, `.deployment`, database URLs,
API keys, gateway tokens, Realtime secrets, or chat capability links.

`web/` is the browser app; `server/` is the Neon Function. `shared/` owns AI SDK
message types, input validation, and bounded model context. `scripts/` holds
build, initialization, deployment, and actual-Neon qualification commands.
Vite assets are bundled into the Function and uploaded to a separate private
`durable-chat-web` bucket before deployment. Keep prior hashed assets available
for rolling deployments; no separate frontend host is required.
Use the published `@neon/durable-streams` package; keep its exact version in the lockfile.
`web/router.tsx` owns typed home/chat routes. Keep hash history: chat capabilities
must stay in the URL fragment, never a page-request path or search parameter.

Chat URLs are bearer capabilities held in the URL fragment. Public stream access is
read-only; only the server appends chat events. Never expose service credentials or
accept tenant identity from the browser. A reader disconnect must not cancel generation.
Persist admission/idempotency before acknowledging a submitted turn. Fence generation
and recovery writes under the same run lock. Do not claim that model calls resume after
process failure: preserve partial output and mark an interrupted run explicitly.

Run `pnpm typecheck`, `pnpm test`, and `pnpm build`. Integration and browser checks
must use actual Neon services on an owned disposable branch. Provisioning records go
under ignored `.deployment/`; preserve the deployed demo, clean owned test branches.
Migrations are explicit, direct-connection operator steps; never run DDL on requests.
Keep global and per-chat inference limits so anonymous access has a bounded budget.

Use the official `@durable-streams/aisdk-transport` with AI SDK 6 and React SDK 3.
Generation streams contain standard `UIMessageChunk` values. The chat `events`
stream contains only generation-discovery notices, not a second copy of text.
Retain the documented pnpm patch until the upstream adapter supports authenticated
reads, cancellation, metadata-response draining, and full-replay resume semantics.
Do not replace this with a handwritten chat transport or a global fetch override.

`pnpm test:neon` owns disposable branches and credentials under `.deployment/`.
It requires an explicitly configured empty test parent and fails on missing services.
Run it before deploying changes to generation, streams, recovery, or the UI transport.
The runner never changes `.neon` or `.env.local`. Keep management keys out of Functions.

Migration enables reclamation via a recorded administrative recovery operation.
All chat streams use the chat's absolute expiry. Do not silently promise historical
PIT recovery after collection; that requires the matching deleted object history.
Initialization or collection-policy changes can fence existing runtimes; deploy
fresh Functions after that operator step. Preserve existing chat data during upgrades.
