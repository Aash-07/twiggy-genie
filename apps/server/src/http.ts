import type { ErrorRequestHandler, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { BusinessError, type ErrorBody, httpStatusFor } from '@twiggy/contracts';
import type { Logger } from './logger.ts';
import { invalidInput } from './tools.ts';

export const sendError = (res: Response, error: ErrorBody) => res.status(httpStatusFor(error.code)).json({ error });

export function parseBody<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw invalidInput(parsed.error);
  return parsed.data;
}

export const parseId = (value: unknown): string => {
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) throw new BusinessError('NOT_FOUND', 'Nothing has that ID.');
  return parsed.data;
};

export const limiter = (perMinute: number, key?: (req: Parameters<ErrorRequestHandler>[1]) => string) =>
  rateLimit({
    windowMs: 60_000,
    limit: perMinute,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    ...(key ? { keyGenerator: (req) => key(req) } : {}),
    handler: (_req, res) => sendError(res, { code: 'RATE_LIMITED', message: 'Too many requests. Wait a minute, then try again.' }),
  });

export const errorHandler =
  (log: Logger): ErrorRequestHandler =>
  (error, req, res, _next) => {
    if (res.headersSent) return void res.end();
    if (error instanceof BusinessError) {
      if (error.code === 'UNAUTHENTICATED') res.set('WWW-Authenticate', 'Bearer realm="twiggy"');
      return void sendError(res, error.body);
    }
    const type = (error as { type?: string }).type;
    if (type === 'entity.parse.failed') return void sendError(res, { code: 'INVALID_INPUT', message: 'The body is not valid JSON.' });
    if (type === 'entity.too.large') return void sendError(res, { code: 'INVALID_INPUT', message: 'The body is too large.' });
    log.error({ err: error, method: req.method, path: req.path }, 'request failed');
    sendError(res, { code: 'INTERNAL', message: 'Something went wrong on our side. Try again shortly.' });
  };

/** Server-sent events with proxy buffering off and a heartbeat that also ends dead sessions. */
export function openEventStream(res: Response, stillAllowed: () => Promise<boolean>) {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const beat = setInterval(() => {
    res.write(': keep-alive\n\n');
    stillAllowed().then((ok) => ok || res.end(), () => undefined);
  }, 15_000);
  res.on('close', () => clearInterval(beat));
  return {
    send(event: string, data: unknown, id?: number | string) {
      if (res.writableEnded || res.destroyed) return;
      res.write(`${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end: () => void res.end(),
  };
}
