# Durable Chat development

This is a public demo of `@neon/durable-streams`, hosted entirely on Neon Functions.
Use Node.js 24, pnpm, React, Vite, TanStack Router, Base UI, and CSS Modules. Keep the
UI dependency surface small. Apache-2.0; copyright Databricks, Inc.

Use the public GitHub identity `Sam Willis <sam.willis@gmail.com>` for this repo.
Never commit `.env*` except `.env.example`, `.neon`, `.deployment`, database URLs,
API keys, gateway tokens, Realtime secrets, or chat capability links.

`web/` is the browser app, `server/` is the Neon Function, `shared/` owns the event
contract and pure reducer, and `scripts/` holds build and explicit migrations.
Vite assets are bundled into the Function; no separate frontend host is required.
`vendor/` temporarily holds provenance-recorded packages until the library is published.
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
