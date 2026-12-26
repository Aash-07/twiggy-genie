import { type Request, type Response, Router } from 'express';
import { BusinessError, TurnRequest } from '@twiggy/contracts';
import { authenticate } from '../auth.ts';
import { ChatService } from '../chat.ts';
import type { AppDeps } from '../app.ts';
import { limiter, openEventStream, parseBody, parseId } from '../http.ts';

export function chatRoutes(deps: AppDeps): Router {
  const router = Router();
  const chat = new ChatService(deps);
  router.use('/chat', limiter(300), authenticate(deps.ctx, deps.config));

  router.get('/chat', async (req, res) => void res.json(await chat.view(req.principal!)));
  router.post('/chat', async (req, res) => void res.status(201).json(await chat.start(req.principal!)));
  router.get('/chat/:id', async (req, res) => void res.json(await chat.view(req.principal!, parseId(req.params.id))));

  /**
   * One turn as an event stream. Sending the same turn_id again joins the
   * running turn or replays the stored one, and never runs it twice.
   */
  const perUser = limiter(deps.config.NODE_ENV === 'test' ? 10_000 : 60, (req) => req.principal!.userId);
  router.post('/chat/:id/turns', perUser, async (req: Request, res: Response) => {
    const request = parseBody(TurnRequest, req.body);
    if ((request.text === undefined) === (request.action === undefined)) {
      throw new BusinessError('INVALID_INPUT', 'Send either text or one action.');
    }
    const after = Number(req.headers['last-event-id'] ?? -1);
    const live = await chat.submit(req.principal!, parseId(req.params.id), request);
    const stream = openEventStream(res, () => Promise.resolve(true));
    const stop = live.follow(
      Number.isInteger(after) ? after : -1,
      (event) => stream.send(event.type, event, event.seq),
      stream.end,
    );
    res.on('close', stop);
  });
  return router;
}
