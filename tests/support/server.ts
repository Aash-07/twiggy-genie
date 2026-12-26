import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { LlmProvider } from '@twiggy/agent';
import type { Clock, CommerceContext } from '@twiggy/commerce';
import { createApp } from '../../apps/server/src/app.ts';
import { type Config, loadConfig } from '../../apps/server/src/config.ts';
import { createLogger } from '../../apps/server/src/logger.ts';
import { type TestDatabase, type TestProfile, createTestDatabase, testContext } from './db.ts';

export interface TestServer {
  url: string;
  ctx: CommerceContext;
  config: Config;
  token(profile?: TestProfile): Promise<string>;
  stop(): Promise<void>;
}

export async function startServer(options: { clock?: Clock; env?: Record<string, string>; llm?: LlmProvider | null } = {}): Promise<TestServer> {
  const database: TestDatabase = await createTestDatabase();
  const ctx = testContext(database, options.clock ?? { now: () => new Date() });
  // Listen first: the app needs its own address for Origin checks and the agent.
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = loadConfig({
    NODE_ENV: 'test', DATABASE_URL: database.url, PUBLIC_URL: url, AGENT_MCP_URL: `${url}/mcp`, LOG_LEVEL: process.env.TEST_LOG || 'silent', ...options.env,
  });
  server.on('request', createApp({ ctx, config, log: createLogger(config.LOG_LEVEL), llm: options.llm ?? null }));
  return {
    url,
    ctx,
    config,
    async token(profile = {}) {
      const response = await fetch(`${url}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, ...profile }),
      });
      if (!response.ok) throw new Error(`Token request failed: ${response.status}`);
      return ((await response.json()) as { token: string }).token;
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await database.drop();
    },
  };
}

export async function mcpClient(url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'twiggy-contract-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  return client;
}

export interface ToolReply<T> {
  ok: boolean;
  data: T;
  error: { code: string; message: string; details?: Record<string, unknown> };
}

/** Also asserts that the text block carries the same content for older clients. */
export async function callTool<T = Record<string, never>>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolReply<T>> {
  const result = await client.callTool({ name, arguments: args });
  const structured = result.structuredContent as { error?: ToolReply<T>['error'] };
  const [block] = result.content as { type: string; text: string }[];
  if (JSON.stringify(JSON.parse(block!.text)) !== JSON.stringify(structured)) throw new Error('Text and structured content differ.');
  return { ok: !result.isError, data: structured as T, error: structured.error! };
}
