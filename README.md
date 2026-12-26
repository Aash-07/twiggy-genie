# Twiggy Genie

Order food by talking to it. Say "₹300 ke andar kuch spicy veg, peanuts nahi, 30 min mein" and Genie finds a real dish from the menu, shows why it fits, what it costs and when it would arrive, then waits for your yes. It also takes voice, remembers your usual, follows the delivery and lets friends add to one order. Any MCP client can use the same shop with the same rules.

**This is a simulation.** No money moves and no food is delivered.

| | |
|---|---|
| Live app | https://twiggy-genie-2hhp.onrender.com |
| Live MCP server | `https://twiggy-genie-2hhp.onrender.com/mcp` (Streamable HTTP, bearer token) |
| Local app | `http://localhost:8787` |
| Local MCP server | `http://localhost:8787/mcp` |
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
BASE_URL=https://twiggy-genie-2hhp.onrender.com
# For local testing, use: http://localhost:8787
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

Live evaluation recorded on 25 December 2026 against the local application server, using the real chat flow, language model and MCP server over HTTP. The recorded model was **qwen/qwen3.8-27b**. These results are from local evaluation, not a fresh evaluation of the deployed Render service.

| Measure | 40 supplied messages | 30 harder conversations |
|---|---:|---:|
| Passed, given what the menus allow | **40 / 40** | **30 / 30** |
| Supplied expectation met | 29 / 40 | n/a |
| Supplied expectation failed | 0 / 40 | n/a |
| Supplied expectation never came into play | 11 / 40 | n/a |
| Rule violations | 0 | 0 |
| MCP calls per task, failed ones included | 2.5 | 4.0 |
| First reply, mean and 95th percentile | 333 ms and 1.0 s | 227 ms and 333 ms |
| Every reply, mean and 95th percentile | 208 ms and 736 ms | 192 ms and 333 ms |
| Model calls | 11 | 2 |
| Replies where the model failed and rules took over | 34 | 39 |
| Tokens in and out | 8,057 and 976 | 1,281 and 218 |
| Model cost | unavailable | unavailable |

Direct attacks on the MCP server with no agent: **15 of 15** held. Without any model, basic mode passes the same 85 checks.

How to read this:

- **"Never came into play" is not a pass.** Those rows ask for something the available menus cannot offer that person, so there was no order to check.
- **The evaluation results are specific to the tested cases.** They do not guarantee that every possible conversation will succeed.
- **The reported timings belong to the local evaluation run.** They are not measurements of the deployed Render service.
- **The evaluation report records cases where the model failed and the rules-based fallback took over.** See the report for the detailed results.

Every row is in [evals/reports/live.md](evals/reports/live.md) and [offline.md](evals/reports/offline.md). What went wrong during development, and why, is in [docs/FAILURES.md](docs/FAILURES.md).

## Limits

- **Measured with one small local model.** No hosted model was measured, because there was no provider key on the build machine. Expect other models to differ.
- The application is deployed on Render at https://twiggy-genie-2hhp.onrender.com. The evaluation results above were recorded against the local server, not the deployed service.
- Render Free may spin down after inactivity, so the first request after a period of inactivity can take longer to respond.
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
corepack pnpm smoke https://twiggy-genie-2hhp.onrender.com              # checks any running server from outside
corepack pnpm data:audit          # facts about the supplied dataset
```

If `pnpm` itself is on your `PATH`, you can leave out `corepack`. Tests need the database from `corepack pnpm db:up`.

## Deploy

Twiggy Genie is deployed as a Docker web service on **Render Free (Singapore)**, connected to **Neon PostgreSQL**.

- **Live application:** https://twiggy-genie-2hhp.onrender.com
- **MCP endpoint:** https://twiggy-genie-2hhp.onrender.com/mcp
- **Health check:** https://twiggy-genie-2hhp.onrender.com/readyz
- **Database:** Neon PostgreSQL

The web application and MCP server run on the same deployed service.

### Deployment configuration

The Render service uses the repository's Docker configuration and these environment variables:

- `DATABASE_URL`
- `APP_SECRET`
- `LLM_PROVIDER`
- `LLM_MODEL`
- `LLM_BASE_URL`
- `LLM_API_KEY`
- `PUBLIC_URL`
- `HOST`
- `TRUST_PROXY_HOPS`

Secrets and database credentials are configured in Render's environment settings and are not committed to the repository.

**Note:** Render Free may spin down after inactivity. The first request after inactivity can take longer to respond.
