#!/usr/bin/env bash
# One command from a clean clone to a built, seeded project:  ./scripts/bootstrap.sh
# Safe to run again. It never overwrites an existing .env.
set -euo pipefail
cd "$(dirname "$0")/.."

need() { command -v "$1" >/dev/null 2>&1 || { echo "Please install $1 first: $2" >&2; exit 1; }; }
need node https://nodejs.org
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' \
  || { echo "Node 22.13 or newer is needed. You have $(node --version)." >&2; exit 1; }

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
if command -v corepack >/dev/null 2>&1; then pnpm() { corepack pnpm "$@"; }; else need pnpm https://pnpm.io/installation; fi

if [ ! -f .env ]; then
  (umask 077 && sed "s|^APP_SECRET=.*|APP_SECRET=$(node -p 'require("node:crypto").randomBytes(48).toString("base64url")')|" .env.example > .env)
  echo "Created .env with a new APP_SECRET."
fi

pnpm install --frozen-lockfile

# Start the bundled database unless .env already points to one that answers.
if ! node --env-file=.env --input-type=module -e '
  import net from "node:net";
  const { hostname, port } = new URL(process.env.DATABASE_URL);
  net.connect({ host: hostname, port: Number(port || 5432), timeout: 2000 }).on("connect", () => process.exit(0)).on("error", () => process.exit(1)).on("timeout", () => process.exit(1));
'; then
  need docker "https://docs.docker.com/get-docker, or set DATABASE_URL in .env to a Postgres 16 server"
  pnpm db:up
fi

pnpm db:migrate
pnpm db:seed
pnpm build

echo
echo "Ready. Start it with:  corepack pnpm start"
echo "App  http://localhost:8787      MCP  http://localhost:8787/mcp"
grep -q '^LLM_PROVIDER=.' .env || echo "No language model is set, so chat runs in basic mode. See \"Language model\" in README.md."
