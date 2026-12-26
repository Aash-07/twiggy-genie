import { randomBytes } from 'node:crypto';
import { z } from 'zod';

const blank = (value: unknown) => (value === '' ? undefined : value);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blank, schema.optional());

const Env = z.object({
  NODE_ENV: z.preprocess(blank, z.enum(['development', 'test', 'production']).default('development')),
  DATABASE_URL: z.string().min(1),
  PORT: z.preprocess(blank, z.coerce.number().int().min(0).max(65_535).default(8787)),
  HOST: z.preprocess(blank, z.string().default('0.0.0.0')),
  APP_SECRET: optional(z.string().min(32)),
  PUBLIC_URL: optional(z.url()),
  MCP_ALLOWED_ORIGINS: z.preprocess(blank, z.string().default('http://localhost:6274,http://127.0.0.1:6274')),
  AGENT_MCP_URL: optional(z.url()),
  TRUST_PROXY_HOPS: z.preprocess(blank, z.coerce.number().int().min(0).max(5).default(0)),
  WEB_DIR: optional(z.string()),
  LLM_PROVIDER: optional(z.enum(['anthropic', 'openai-compatible'])),
  LLM_MODEL: optional(z.string()),
  LLM_BASE_URL: optional(z.url()),
  LLM_API_KEY: optional(z.string()),
  LLM_EFFORT: z.preprocess(blank, z.enum(['low', 'medium', 'high']).default('low')),
  LLM_TIMEOUT_MS: z.preprocess(blank, z.coerce.number().int().min(1000).max(300_000).default(30_000)),
  LLM_INPUT_PRICE_PER_MTOK: optional(z.coerce.number().nonnegative()),
  LLM_OUTPUT_PRICE_PER_MTOK: optional(z.coerce.number().nonnegative()),
  SIM_SECONDS_PER_MINUTE: z.preprocess(blank, z.coerce.number().positive().max(60).default(6)),
  LOG_LEVEL: z.preprocess(blank, z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info')),
});

export type Config = z.infer<typeof Env> & {
  APP_SECRET: string;
  publicOrigin: string;
  secureCookies: boolean;
  mcpOrigins: ReadonlySet<string>;
  /** Genie's own MCP client connects here: the same endpoint, over loopback unless configured. */
  agentMcpUrl: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    // Name the variables, never their values.
    const names = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid configuration. ${names.join('; ')}`);
  }
  const values = parsed.data;
  if (values.NODE_ENV === 'production' && !values.APP_SECRET) {
    throw new Error('APP_SECRET is required in production. Generate one with: openssl rand -base64 48');
  }
  if (values.LLM_PROVIDER === 'openai-compatible' && !(values.LLM_BASE_URL && values.LLM_MODEL)) {
    throw new Error('LLM_PROVIDER=openai-compatible also needs LLM_BASE_URL and LLM_MODEL.');
  }
  const publicOrigin = new URL(values.PUBLIC_URL ?? `http://localhost:${values.PORT}`).origin;
  return {
    ...values,
    APP_SECRET: values.APP_SECRET ?? randomBytes(48).toString('base64url'),
    publicOrigin,
    secureCookies: publicOrigin.startsWith('https://'),
    agentMcpUrl: values.AGENT_MCP_URL ?? `http://127.0.0.1:${values.PORT}/mcp`,
    mcpOrigins: new Set([publicOrigin, ...values.MCP_ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)]),
  };
}
