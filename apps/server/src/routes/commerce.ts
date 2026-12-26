import { Router } from 'express';
import type { Request, Response } from 'express';
import { BusinessError, type ToolName } from '@twiggy/contracts';
import { type CommerceContext, listOrders, ordersSince, verifySession, verifyToken } from '@twiggy/commerce';
import { authenticate, sessionToken } from '../auth.ts';
import type { Config } from '../config.ts';
import { limiter, openEventStream, sendError } from '../http.ts';
import type { Logger } from '../logger.ts';
import { runTool } from '../tools.ts';

const LISTS = new Set(['exclude_allergens', 'exclude_terms', 'preferences']);
const TEXT = new Set(['query', 'city', 'cuisine', 'diet', 'cursor']);

/** Query strings carry text only, so numbers and booleans are read back before validation. */
function readQuery(query: Request['query']): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(query).map(([name, raw]): [string, unknown] => {
      if (LISTS.has(name)) return [name, [raw].flat().flatMap((item) => (typeof item === 'string' ? item.split(',') : [])).filter(Boolean)];
      if (typeof raw !== 'string' || TEXT.has(name)) return [name, raw];
      if (raw === 'true' || raw === 'false') return [name, raw === 'true'];
      return [name, raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw];
    }),
  );
}

export function commerceRoutes(ctx: CommerceContext, config: Config, log: Logger): Router {
  const router = Router();
  router.use(['/restaurants', '/cart', '/orders'], limiter(600), authenticate(ctx, config));

  const call = async (req: Request, res: Response, tool: ToolName, args: unknown, success = 200) => {
    const outcome = await runTool(ctx, log, req.principal!, tool, args, 'rest');
    if (outcome.ok) res.status(success).json(outcome.result);
    else sendError(res, outcome.error);
  };

  router.get('/restaurants', (req, res) => call(req, res, 'search_restaurants', readQuery(req.query)));
  router.get('/restaurants/:id/menu', (req, res) =>
    call(req, res, 'get_menu', { ...readQuery(req.query), restaurant_id: req.params.id }),
  );
  router.get('/cart', (req, res) => call(req, res, 'view_cart', {}));
  router.post('/cart/items', (req, res) => call(req, res, 'add_to_cart', req.body));
  router.post('/cart/edit', (req, res) => call(req, res, 'edit_cart', req.body));
  router.post('/cart/preview', (req, res) => call(req, res, 'preview_order', req.body));
  router.post('/orders', (req, res) => call(req, res, 'place_order', req.body));
  router.get('/orders/history', (req, res) => call(req, res, 'get_order_history', readQuery(req.query)));

  router.get('/orders', async (req, res) => {
    res.json({ orders: await listOrders(ctx, req.principal!) });
  });

  router.get('/orders/events', async (req, res) => {
    const principal = req.principal!;
    const sent = Number(req.headers['last-event-id'] ?? req.query.after ?? 0);
    if (!Number.isSafeInteger(sent) || sent < 0) throw new BusinessError('INVALID_INPUT', 'after must be an event ID.');
    const header = req.headers.authorization?.slice(7);
    const cookie = sessionToken(req, config);
    const stream = openEventStream(res, async () =>
      Boolean(header ? await verifyToken(ctx, header) : cookie && (await verifySession(ctx, cookie))),
    );
    // Subscribe before replaying so nothing falls between the two, then drop duplicates by ID.
    let last = sent;
    let replaying = true;
    const waiting: Parameters<Parameters<typeof ctx.bus.subscribe>[1]>[0][] = [];
    const send = (update: { eventId: number; order: unknown }) => {
      if (update.eventId <= last) return;
      last = update.eventId;
      stream.send('order', update.order, update.eventId);
    };
    const unsubscribe = ctx.bus.subscribe(principal.userId, (update) => (replaying ? waiting.push(update) : send(update)));
    res.on('close', unsubscribe);
    for (const update of await ordersSince(ctx, principal, sent)) send(update);
    replaying = false;
    waiting.forEach(send);
    stream.send('ready', { after: last });
  });

  router.get('/orders/:id', (req, res) => call(req, res, 'track_order', { order_id: req.params.id }));
  router.post('/orders/:id/cancel', (req, res) => call(req, res, 'cancel_order', { order_id: req.params.id }));
  return router;
}
