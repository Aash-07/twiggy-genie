# Start here

Twiggy Genie is a food-ordering app you talk to. You type "₹300 ke andar kuch spicy veg, peanuts nahi, 30 min mein" and it finds a real dish from the menu, shows the bill and waits for your yes. Everything is simulated: no money moves and no food arrives.

This page takes you from the zip file to a submitted project. Do the parts in order.

## What you need

| What | Why | When |
|---|---|---|
| [Docker Desktop](https://docs.docker.com/get-started/get-docker/) | Runs the app and its database | Now |
| A language model key, for example from the [Claude Console](https://platform.claude.com) | Lets Genie understand free text properly | Before you test or submit. It costs money per message. |
| A GitHub account | The challenge asks for a public repository | To submit |
| A hosting account that runs Docker and Postgres 16 | Gives you a public `https://` address | To submit |
| [Node.js](https://nodejs.org) 24 | Only to run the tests and the evaluation, or to change code | Before you submit |

The first start downloads several hundred megabytes, so use a good connection.

## 1. Run it on your computer

1. Unzip the file. Open a terminal in the `twiggy-genie` folder. On Windows, open the folder and type `powershell` in the address bar.
2. Copy `.env.example` to a new file called `.env`:

   ```bash
   cp .env.example .env
   ```

3. Open `.env` in a text editor and find `APP_SECRET=`. Type at least 32 random letters and numbers after it, with no spaces. The app does not start without it.
4. Start Docker Desktop, then run:

   ```bash
   docker compose up --build --wait
   ```

   The first time takes a few minutes. It is ready when both lines say `Healthy`.
5. Open <http://localhost:8787>, start as a guest and order something.

It already works at this point, in **basic mode**. Simple rules read your messages, and the page says so.

To stop it: `docker compose down`. Your data stays. To start again: `docker compose up --wait`.

## 2. Connect a language model

Open `.env` and fill in these three lines:

```bash
LLM_PROVIDER=anthropic
LLM_MODEL=claude-opus-5-6
ANTHROPIC_API_KEY=your-key-here
```

Run `docker compose up --wait` again. The basic mode notice should be gone.

- `claude-haiku-5-5` is much cheaper. Try it first if cost matters.
- `claude-opus-5-6` only works if your account allows 30-day data retention.
- Other providers work too, if they offer an OpenAI-compatible address with JSON schemas and tools. See [README.md](README.md#language-model).

**Keep the key private.** It belongs only in `.env` and in your host's settings. Never put it in code, in a chat or on GitHub. Git already ignores `.env`.

**The Claude connection is not proven yet.** It was built from the official SDK and tested against a stand-in server, but never with a real key. The smoke test in part 3 tells you whether the model really answers. If it does not, look for `model call failed` in `docker compose logs app`.

## 3. Check it yourself

These need Node.js. Run `corepack enable` once, then in the project folder:

```bash
pnpm install
pnpm smoke http://localhost:8787
pnpm eval:live --url http://localhost:8787 --note "Claude Opus 5.6"
```

- `smoke` checks the running app from outside in about ten seconds. It fails if a model is set but does not answer.
- `eval:live` sends all 40 supplied messages and 30 harder conversations through the real chat, then attacks the MCP server in 15 ways. It writes `evals/reports/live.md`, replacing the report that came with this zip.

The full evaluation should cost about $1 to $2 with Claude Opus 5.6 and a few cents with Claude Haiku 5.5. That is an estimate from a smaller model's token counts, so set a spending limit in the Console first.

The numbers in [README.md](README.md#measured-results) come from a small free model on a laptop. Replace them with yours, and never keep a number you did not measure.

## 4. Put it on GitHub

The challenge asks for a **new public repository, created after the brief was unlocked**. Create an empty one on GitHub, then:

```bash
git init -b main
git add .
git status
```

Look at the list. **`.env` must not be in it.** Then:

```bash
git commit -m "Twiggy Genie"
git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git
git push -u origin main
```

GitHub then runs all the checks by itself. See the **Actions** tab.

## 5. Put it online

Any host that can build a `Dockerfile` and offers Postgres 16 will do, such as Render, Railway or Fly.io. **None of them has been tested with this project.**

1. Create a Postgres 16 database.
2. Create a web service from your GitHub repository. It finds the `Dockerfile` by itself.
3. Add these settings:

   | Setting | Value |
   |---|---|
   | `DATABASE_URL` | The address your host gives for the database |
   | `APP_SECRET` | A new random text of 32 or more characters, not the one on your computer |
   | `PUBLIC_URL` | Your `https://` address, with no `/` at the end |
   | `TRUST_PROXY_HOPS` | `1` |
   | `LLM_PROVIDER`, `LLM_MODEL`, `ANTHROPIC_API_KEY` | As in part 2 |

4. Set the health check to `/readyz` and keep it at **one** instance. If the host asks for a port, it is `8787`.
5. Choose a plan that does not go to sleep, or the graders may meet a server that is still waking up.
6. Check it from your computer: `pnpm smoke https://your-address`

The site is open to everyone, and every message costs you money. Set a spending limit on your model account.

## 6. Before you submit

- [ ] Compare the project with the **original challenge text**. It was built from a build brief ([docs/BRIEF.md](docs/BRIEF.md)) that mentions requirements M1 to M6 without defining them. The numbering in [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) is a guess.
- [ ] Read the challenge rules on outside help and AI tools. This code was written with Claude Code.
- [ ] Put your app address and MCP address in the table at the top of [README.md](README.md).
- [ ] Put your own evaluation results in [README.md](README.md#measured-results).
- [ ] Run the smoke test against the public address.
- [ ] Rehearse [docs/DEMO.md](docs/DEMO.md) twice, with your model and your address.
- [ ] Be ready to explain how it works. Expect questions.

## What to read to understand it

| Read | You learn | Time |
|---|---|---|
| [README.md](README.md) | What it does and how to connect other clients | 5 min |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How a message becomes an order, and why the model can never place one | 15 min |
| [docs/FAILURES.md](docs/FAILURES.md) | Real failures, their causes and fixes. Good answers for "what went wrong?" | 10 min |
| [docs/DEMO.md](docs/DEMO.md) | What to show in three minutes | 5 min |
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Which test proves which requirement | to look things up |

In the code, start with `packages/agent/src/controller.ts` (what Genie does next), `packages/commerce/src/policy.ts` (the rules no order can break) and `packages/contracts/src/tools.ts` (what other clients see).

## If something does not work

| What you see | What to do |
|---|---|
| `Set APP_SECRET in .env` | Part 1, step 3. The file must be called `.env`, not `.env.txt`. |
| `Cannot connect to the Docker daemon` | Start Docker Desktop and wait until it says it is running. |
| `port is already allocated` | Add `APP_PORT=8790`, `PUBLIC_URL=http://localhost:8790` and `POSTGRES_PORT=5440` to `.env`, replacing the lines that are there. Then open that address. |
| The page says basic mode, but you added a key | Run `docker compose up --wait` again after changing `.env`. |
| `model call failed … HTTP 401` in the log | The key is wrong or was not copied completely. |
| `model call failed … HTTP 400` or `404` | Check the model name, your credit, and for Opus 5.6 the 30-day data retention setting. |
| You want to start from nothing | `docker compose down -v` deletes the database, with every account and order in it. |
