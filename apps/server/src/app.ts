import path from 'node:path';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { sql } from 'drizzle-orm';
import { BusinessError } from '@twiggy/contracts';
import type { LlmProvider } from '@twiggy/agent';
import type { CommerceContext } from '@twiggy/commerce';
import { authenticateBearer, sameOrigin } from './auth.ts';
import type { Config } from './config.ts';
import { errorHandler, limiter } from './http.ts';
import type { Logger } from './logger.ts';
import { mcpHandler, mcpMethodNotAllowed, mcpOrigin, rpcError } from './mcp.ts';
import { accountRoutes } from './routes/account.ts';
import { chatRoutes } from './routes/chat.ts';
import { commerceRoutes } from './routes/commerce.ts';
import { groupRoutes } from './routes/group.ts';

export interface AppDeps {
  ctx: CommerceContext;
  config: Config;
  log: Logger;
  /** null runs chat in its labelled basic mode. */
  llm: LlmProvider | null;
}

export function createApp({ ctx, config, log, llm }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: config.secureCookies ? [] : null,
        },
      },
      strictTransportSecurity: config.secureCookies,
    }),
  );

  app.get('/healthz', (_req, res) => void res.json({ status: 'ok' }));
  app.get('/readyz', async (_req, res) => {
    try {
      const { rows } = await ctx.db.execute<{ dishes: number }>(sql`select count(*)::int as dishes from dishes`);
      const dishes = rows[0]?.dishes ?? 0;
      res.status(dishes > 0 ? 200 : 503).json({ status: dishes > 0 ? 'ready' : 'not seeded', dishes });
    } catch {
      res.status(503).json({ status: 'database unavailable' });
    }
  });

  const json = express.json({ limit: '64kb' });

  app.use('/mcp', mcpOrigin(config));
  app.post('/mcp', limiter(1200), authenticateBearer(ctx), json, mcpHandler(ctx, log));
  app.all('/mcp', mcpMethodNotAllowed);
  app.use('/mcp', ((error: Error & { type?: string }, _req, res, next) => {
    if (!(error instanceof BusinessError)) {
      return error.type === 'entity.parse.failed' ? rpcError(res, 400, -32700, 'Parse error') : next(error);
    }
    if (error.code === 'UNAUTHENTICATED') {
      res.set('WWW-Authenticate', 'Bearer realm="twiggy", error="invalid_token"');
      return rpcError(res, 401, -32001, 'Send a valid bearer token in the Authorization header on every request.');
    }
    next(error);
  }) satisfies express.ErrorRequestHandler);

  const api = express.Router();
  api.use(sameOrigin(config), json, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(accountRoutes(ctx, config));
  // Before the commerce routes, whose /cart prefix would otherwise check the session twice.
  api.use(groupRoutes(ctx, config));
  api.use(commerceRoutes(ctx, config, log));
  api.use(chatRoutes({ ctx, config, log, llm }));
  api.use(() => {
    throw new BusinessError('NOT_FOUND', 'No such endpoint.');
  });
  app.use('/api', api);

  if (config.WEB_DIR) {
    const web = path.resolve(config.WEB_DIR);
    app.use('/assets', express.static(path.join(web, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(web, { index: false }));
    app.get('/{*path}', (_req, res) => void res.set('Cache-Control', 'no-cache').sendFile(path.join(web, 'index.html')));
  }
  app.use(errorHandler(log));
  return app;
}
