# Twiggy Genie

Order food by talking to it. Say "₹300 ke andar kuch spicy veg, peanuts nahi, 30 min mein" and Genie finds a real dish from the menu, shows why it fits, what it costs and when it would arrive, then waits for your yes. It also takes voice, remembers your usual, follows the delivery and lets friends add to one order. Any MCP client can use the same shop with the same rules.

**This is a simulation.** No money moves and no food is delivered.

| | |
|---|---|
| App | `http://localhost:8787` (not deployed yet) |
| MCP server | `http://localhost:8787/mcp` (Streamable HTTP, bearer token) |
| New here? | [START_HERE.md](START_HERE.md), from the zip file to a public address |
| How it works | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Three-minute demo | [docs/DEMO.md](docs/DEMO.md) |
| Requirements and their tests | [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) |

## Start it

You need Node 22.13 or newer and Docker.

```bash
./scripts/bootstrap.sh      # installs, starts Postgres, loads the menu, builds
corepack pnpm start         # http://localhost:8787
```

Or run everything in containers:

```bash
echo "APP_SECRET=$(openssl rand -base64 48)" >> .env
docker compose up --build --wait
```

### Language model

Genie works without a model, in a basic mode that uses simple rules and says so on the page. To connect one, edit `.env` and restart.

```bash
# Anthropic. The default model is claude-opus-5-6, which needs 30-day data retention.
# claude-haiku-5-5 is the low-cost choice.
LLM_PROVIDER=anthropic
LLM_MODEL=claude-opus-5-6
ANTHROPIC_API_KEY=...       # or leave it empty and sign in: ant auth login
                            # ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart

# Or any OpenAI-compatible server that supports JSON schemas and tools, such as llama.cpp or Ollama.
LLM_PROVIDER=openai-compatible
LLM_MODEL=qwen2.5-3b-instruct
LLM_BASE_URL=http://127.0.0.1:11434/v1
```

The key stays on the server. The model never sees tokens, confirmation IDs or addresses.

## Use the MCP server

**1. Get a token.** Every call creates a new test user.

```bash
BASE_URL=http://localhost:8787
curl -fsS "$BASE_URL/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. `allergens` can hold `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg` and `shellfish`. `budget` is optional and becomes ₹5,000. Signed-in people can make their own token in the app under Account.

**2. Connect.** Send the token as `Authorization: Bearer <token>` with every request.

*MCP Inspector, in the browser:*

```bash
npx @modelcontextprotocol/inspector@2.13.0 --transport http \
  --server-url "$BASE_URL/mcp" --header "Authorization: Bearer <token>"
```

*MCP Inspector, in the terminal:*

```bash
npx @modelcontextprotocol/inspector@2.13.0 --cli "$BASE_URL/mcp" --transport http \
  --header "Authorization: Bearer <token>" --method tools/list
```

*The official SDK:* [examples/sdk-client.ts](examples/sdk-client.ts) goes from a new token to a tracked order. Run it with `corepack pnpm example`. A real run is in [docs/CLIENT_RUNS.md](docs/CLIENT_RUNS.md).

Clients tested: TypeScript SDK 1.32.3 and Inspector 2.13.0. Protocol versions tested: 2025-11-25, 2025-06-18 and 2025-03-26. No others have been tried.

**3. Order.** `search_restaurants` or `get_menu`, then `add_to_cart`, `preview_order`, `place_order` and `track_order`. A `confirmation_id` lasts five minutes and works once. Above ₹2,000 the first `place_order` creates no order and asks for a second approval.

### What the server can and cannot promise

The server checks diet, allergies, budget, opening and price on every call, and proves that a confirmation is fresh, unused and matches the cart. **It cannot prove that a person said yes.** An outside assistant holding your token could approve an order on its own. Genie cannot: its approval step is code that runs only on your plain yes, and no model output reaches it. More in [ARCHITECTURE.md](ARCHITECTURE.md#who-is-allowed-to-do-what).

## Measured results

Live run on 23 December 2026: the real chat, a real language model and the real MCP server over HTTP. The model was **Qwen2.5 3B**, a small open model running on a laptop. **No hosted model has been measured.**

| Measure | 40 supplied messages | 30 harder conversations |
|---|---|---|
| Passed, given what the menus allow | **40 / 40** | **30 / 30** |
| Supplied expectation met | 31 / 40 | n/a |
| Supplied expectation failed | 0 / 40 | n/a |
| Supplied expectation never came into play | 9 / 40 | n/a |
| Rule violations (diet, allergen, price, time, spice, place) | 0 | 0 |
| MCP calls per task, failed ones included | 3.5 | 4.8 |
| First reply, mean and 95th percentile | 11.7 s and 18.7 s | 8.6 s and 13.5 s |
| Every reply, mean and 95th percentile | 6.7 s and 17.2 s | 6.8 s and 13.5 s |
| Tokens in and out | 65,418 and 8,598 | 56,600 and 7,296 |
| Model cost | unavailable, a local model has no price | unavailable |

Direct attacks on the MCP server with no agent: **15 of 15** held. Without any model, basic mode passes the same 85 checks.

How to read this:

- **"Never came into play" is not a pass.** Those rows ask for something the menus there cannot offer that person, such as Chinese food without soy, so no order existed to check. Genie said so and offered a next step.
- **100% is not a promise.** The product was fixed on these cases until they passed. The first full run passed 15 of the 22 harder conversations written by then and broke one rule. Eight more, tried before anything was changed for them, passed 5 of 8 the first time.
- **The times belong to this laptop.** It ran on battery and its graphics chip slowed down during the run. The same messages took 6.4 s for a first reply in an earlier run.
- **The model failed once** in 84 replies that used it. The rules took over and gave the right answer.

Every row is in [evals/reports/live.md](evals/reports/live.md) and [offline.md](evals/reports/offline.md). What went wrong on the way, and why, is in [docs/FAILURES.md](docs/FAILURES.md).

## Limits

- **Measured with one small local model.** No hosted model was measured, because there was no provider key on the build machine. Expect other models to differ.
- **Not deployed.** Everything above ran on one laptop. No public address has been tested.
- **The server cannot prove that a person said yes** when an outside assistant holds the token. See above.
- **Allergy checks are only as good as the menu data.** Genie says "no listed peanut", never "safe". It cannot check allergens the data does not track, such as mustard, and it says so.
- **Basic mode understands less.** Without a model, simple rules read English and romanised Hindi. Unusual wording leads to a question, not to a guess.
- **One instance.** Live updates and rate limits are kept in memory. See [ARCHITECTURE.md](ARCHITECTURE.md#known-limits).
- **Voice needs a browser with speech support.** It only fills the message box. It never sends or approves.

## Checks

```bash
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm test                # unit, then Postgres and MCP contract tests
corepack pnpm test:e2e            # browser tests. First: pnpm build:web, pnpm exec playwright install chromium
corepack pnpm eval:offline        # 40 rows, 30 harder conversations, 15 MCP attacks, no model
corepack pnpm eval:live --url http://localhost:8787    # the same with your model
corepack pnpm smoke http://localhost:8787              # checks any running server from outside
corepack pnpm data:audit          # facts about the supplied dataset
```

If `pnpm` itself is on your `PATH`, you can leave out `corepack`. Tests need the database from `corepack pnpm db:up`.

## Deploy it

One container and one Postgres 16 database, behind HTTPS. The container brings the database up to date each time it starts.

1. Build the [Dockerfile](Dockerfile), or point your host at this repository.
2. Set `DATABASE_URL`, `APP_SECRET` (`openssl rand -base64 48`), `PUBLIC_URL` (the `https://` address) and `TRUST_PROXY_HOPS` (usually `1`). Add the model settings if you want one.
3. Use `/readyz` as the health check, and keep it at one instance.
4. Check it from outside: `corepack pnpm smoke https://your-address`. This also catches a proxy that holds back the chat stream.

All settings are in [.env.example](.env.example).
