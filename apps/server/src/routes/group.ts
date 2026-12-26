import { Router } from 'express';
import type { Request } from 'express';
import { type CartLinkView, GroupPickRequest } from '@twiggy/contracts';
import { type CommerceContext, linkEnded, openCartLink, readCartLink, setGroupPick, stopCartLink, viewGroup } from '@twiggy/commerce';
import { authenticate, linkCode, readLinkCode, requireSession } from '../auth.ts';
import type { Config } from '../config.ts';
import { limiter, parseBody } from '../http.ts';

/**
 * Sharing a cart with friends. Every route needs a person's browser session, so
 * neither Genie nor an outside client with a token can open a cart to others.
 */
export function groupRoutes(ctx: CommerceContext, config: Config): Router {
  const router = Router();
  router.use(['/cart/link', '/group'], limiter(300), authenticate(ctx, config), requireSession);

  const linkView = async (req: Request): Promise<CartLinkView> => {
    const { link, picks } = await readCartLink(ctx, req.principal!);
    return { link: link && { code: linkCode(config, link.id), expires_at: link.expiresAt.toISOString() }, picks };
  };
  router.get('/cart/link', async (req, res) => void res.json(await linkView(req)));
  router.post('/cart/link', async (req, res) => {
    await openCartLink(ctx, req.principal!);
    res.json(await linkView(req));
  });
  router.delete('/cart/link', async (req, res) => {
    await stopCartLink(ctx, req.principal!);
    res.json(await linkView(req));
  });

  // The code travels in a header, never in a path, so it stays out of access logs.
  const invited = (req: Request): string => {
    const id = readLinkCode(config, req.headers['x-group-code']);
    if (!id) throw linkEnded();
    return id;
  };
  router.get('/group', async (req, res) => void res.json(await viewGroup(ctx, req.principal!, invited(req))));
  router.put('/group/picks', async (req, res) => {
    res.json(await setGroupPick(ctx, req.principal!, invited(req), parseBody(GroupPickRequest, req.body)));
  });
  return router;
}
