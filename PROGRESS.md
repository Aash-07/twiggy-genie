# Progress

Read this first when resuming. Newest status at the top of each section.

## Stage status

| Stage | State |
|---|---|
| 0. Dataset audit, scaffold | done |
| 1–2. Seed, identity, commerce | done, integration-tested |
| 3. Remote MCP, transaction safety | done, SDK contract-tested. Inspector 2.13.0 CLI run on 23 Dec 2026: strict tool listing passed, one add accepted, one allergen refused |
| 4. Genie agent | done |
| 5. UI | done, voice and group link included |
| 6. Evals | done. 40 rows, 30 harder conversations and 15 MCP misuse checks. See "Evaluation runs" |
| 7. Ship | ready to hand over. Publishing and hosting are for the owner, see [START_HERE.md](START_HERE.md) |

Last full check, on the final code (23 Dec 2026): typecheck and lint clean, 540 unit and integration tests, 22 browser tests, 85 of 85 offline, 85 of 85 live.

## Evaluation runs (all on 23 Dec 2026)

Live means the real pipeline with a local Qwen2.5 3B. No hosted model has been measured, because there is no provider key here.

| Run | Rows | Harder | Misuse | Notes |
|---|---|---|---|---|
| Live 1, before fixes | 40/40 | 15/22 | 15/15 | one real spice violation in H21, see docs/FAILURES.md. The raw report was lost in a reboot |
| Live 2, after those fixes | 40/40 | 27/30 | 15/15 | no violations. H01–H22 all passed. U01–U08 were written before this run and seen for the first time: 5 of 8 passed. U04, U05 and U07 failed |
| Live 3 | 40/40 | 30/30 | 15/15 | after fixing U04, U05 and U07. 85 of 85, no violations. Copy in `.models/live-third-run.*`. The machine was busy with builds, so its timings do not count |
| Live 4 | 40/40 | 30/30 | 15/15 | final code, published in README.md. The laptop was on battery and its GPU slowed down, so replies took nearly twice as long as in Live 2 for the same number of tokens |
| Offline | 40/40 | 30/30 | 15/15 | no model. U01 failed the first time it was run offline ("something filling" was read as a dish). Fixed in the reader |

## Left for the owner

1. Create the public GitHub repository and push. Nothing has been committed or published.
2. Choose a host and deploy. Then run `pnpm smoke https://…` and put the addresses in README.md.
3. Add a provider key, run `pnpm eval:live` with that model and replace the numbers in README.md. No hosted model has been tried.
4. Check docs/REQUIREMENTS.md against the original challenge text. The build brief names M1 to M6 without defining them.

## Environment facts

- Not a git repository when work began. Nothing has been committed, pushed or deployed.
- pnpm runs through corepack: `corepack pnpm …`.
- Dev Postgres: container `twiggy-genie-dev-pg` on 127.0.0.1:5439 (user/password/db `twiggy`).
- No LLM provider key exists on the build machine.

## Decisions

- TypeScript 6.0.3, not 7.x: typescript-eslint 8.77 supports TypeScript below 6.1.
- `/mcp` is stateless Streamable HTTP: a new server and transport per POST. GET and DELETE return 405.
- Every tool's output schema has an `error` branch, because SDK clients validate `structuredContent` on errors as well.
- One active cart row per user. Each write locks profile, then cart, then preview, then order.
- `preview_order` without arguments continues a two-step approval when the same unchanged cart already has a first approval.
- Missing budget on `/api/eval/token` becomes ₹5,000, so the ₹2,000 rule stays reachable.
- Profile and token changes need a browser session. A bearer token cannot raise a budget.

- The model proposes and code decides: `reconcile()` keeps only what the message literally supports. Only `approve()` in `packages/agent/src/orders.ts` can reach `place_order`.
- No LLM configured, or the LLM fails: Genie falls back to a rules reader, labelled "basic mode" in the UI.

- UI: guest start (`POST /api/auth/guest`), later saved in place (`/api/auth/keep`). The receipt edits the cart over REST, and Genie rereads price and time limits from the cart. Allergies told in the chat never loosen that way.
- Browser tests need `apps/web/dist` (build first) and Chromium: `pnpm exec playwright install --only-shell chromium`.

## Local model for live evals

No provider key exists here, so live runs use a real open model: llama.cpp b13645 (Vulkan) serving qwen2.5-3b-instruct q4_k_m on `127.0.0.1:11440`. Files are in the gitignored `.models/`. Set `LLM_PROVIDER=openai-compatible LLM_MODEL=qwen2.5-3b-instruct-q4_k_m LLM_BASE_URL=http://127.0.0.1:11440/v1 LLM_TIMEOUT_MS=60000`.

## Failures found while building

See [docs/FAILURES.md](docs/FAILURES.md).
